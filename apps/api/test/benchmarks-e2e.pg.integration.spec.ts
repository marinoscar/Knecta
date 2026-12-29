/**
 * BM.24 (#261): the whole benchmark feature, end to end, on a real
 * PostgreSQL and Neo4j, through the real HTTP API, with a fake chat model.
 * No provider key and no network: embeddings come from a fake provider and
 * the chat model is a deterministic fake that answers from the pack's
 * reference SQL, with chosen mistakes so the scorecard holds passes and fails.
 *
 * Path: install the knecta-fixture suite, run the component checks, run a
 * two-arm benchmark (ontology and schema-only control), read the scorecard,
 * run a second one and compare it with the first, edit the semantic model
 * (state "modified"), restore it (state "factory").
 *
 * Opt-in: runs only when BENCHMARK_E2E_IT=1. Needs a migrated, throwaway
 * Knecta database (POSTGRES_*, a user that can create databases and roles),
 * Neo4j (NEO4J_*) and BENCHMARK_DB_NAME naming a database the test may
 * create and drop.
 *
 *   BENCHMARK_E2E_IT=1 POSTGRES_HOST=127.0.0.1 POSTGRES_DB=appdb_261 \
 *   BENCHMARK_DB_NAME=knecta_benchmark_261 NEO4J_HOST=127.0.0.1 NEO4J_PASSWORD=... \
 *   npx jest --config ./test/jest.config.js benchmarks-e2e.pg -w 1
 */
import { createHash, randomUUID } from 'crypto';
import { Client } from 'pg';
import { Test } from '@nestjs/testing';
import { JwtService } from '@nestjs/jwt';
import { FastifyAdapter, NestFastifyApplication } from '@nestjs/platform-fastify';
import { BaseChatModel } from '@langchain/core/language_models/chat_models';
import { AIMessage, type BaseMessage } from '@langchain/core/messages';
import type { ChatResult } from '@langchain/core/outputs';
import { RunnableLambda } from '@langchain/core/runnables';
import { AppModule } from '../src/app.module';
import { PrismaService } from '../src/prisma/prisma.service';
import { EmbeddingService } from '../src/embedding/embedding.service';
import { LlmService } from '../src/llm/llm.service';
import { SuiteRegistry } from '../src/benchmarks/suites/suite-registry';
import { SuiteInstallService } from '../src/benchmarks/suites/suite-install.service';
import { ComponentChecksService } from '../src/benchmarks/checks/component-checks.service';
import { BenchmarksService } from '../src/benchmarks/runner/benchmarks.service';
import { scorecardSchema } from '../src/benchmarks/scorecard/scorecard.schema';
import { benchmarkCheckRunResultsSchema } from '../src/benchmarks/benchmarks.schemas';

const enabled = process.env.BENCHMARK_E2E_IT === '1';
const describeIf = enabled ? describe : describe.skip;

const KEY = 'knecta-fixture';
const BENCH_DB = process.env.BENCHMARK_DB_NAME || 'knecta_benchmark_e2e_it';
const pg = {
  host: process.env.POSTGRES_HOST || '127.0.0.1',
  port: parseInt(process.env.POSTGRES_PORT || '5432', 10),
  user: process.env.POSTGRES_USER || 'postgres',
  password: process.env.POSTGRES_PASSWORD || 'postgres',
  database: process.env.POSTGRES_DB || 'appdb',
};
const PERMISSIONS = ['benchmarks:read', 'benchmarks:run', 'ontologies:read', 'ontologies:write', 'data_agent:read'];

// Questions of the run: two single-table and two two-table ones.
const QUESTIONS = ['st_customer_count', 'st_active_products', 'j2_products_per_category', 'j2_orders_per_store'];
/** Questions each arm gets wrong on purpose. */
const WRONG: Record<'ontology' | 'control', string[]> = {
  ontology: ['st_active_products'],
  control: ['j2_products_per_category', 'j2_orders_per_store'],
};
const WRONG_SQL = 'SELECT 0 AS wrong';

const fakeEmbeddings = {
  getDimensions: () => 1536,
  getProviderName: () => 'fake',
  generateEmbedding: async (text: string) => vector(text),
  generateEmbeddings: async (texts: string[]) => texts.map(vector),
};
function vector(text: string): number[] {
  const seed = createHash('sha256').update(text).digest();
  return Array.from({ length: 1536 }, (_, i) => (seed[i % 32] - 128) / 128 + (i % 7) / 100);
}

const textOf = (m: BaseMessage) => (typeof m.content === 'string' ? m.content : JSON.stringify(m.content));

/**
 * A deterministic chat model. The router (structured output) answers "simple"
 * with the question's reference SQL; the control arm (JSON text) answers with
 * the same SQL; either gets the chosen questions wrong. Anything else is a
 * short plain text. It counts calls and spends no token.
 */
class FakeBenchmarkLlm extends BaseChatModel {
  calls = 0;
  constructor(
    private readonly sqlFor: (question: string, arm: 'ontology' | 'control') => string | null,
    /** The datasets and declared relationships a query reads, as the router reports them. */
    private readonly usedBy: (sql: string) => { datasets: string[]; relationships: string[] } = () => ({ datasets: [], relationships: [] }),
  ) {
    super({});
  }
  _llmType(): string {
    return 'fake-benchmark';
  }
  private usage() {
    return { input_tokens: 500, output_tokens: 100, total_tokens: 600 };
  }
  async _generate(messages: BaseMessage[]): Promise<ChatResult> {
    this.calls += 1;
    const system = messages.find((m) => m._getType() === 'system');
    const human = [...messages].reverse().find((m) => m._getType() === 'human');
    let text = 'Done.';
    if (system && human && textOf(system).includes('You answer questions about a database by writing ONE read-only SQL query')) {
      const sql = this.sqlFor(textOf(human), 'control');
      text = JSON.stringify(sql ? { status: 'answer', sql } : { status: 'cannot_answer', reason: 'not in the schema' });
    }
    const message = new AIMessage({ content: text, usage_metadata: this.usage() });
    return { generations: [{ text, message }], llmOutput: {} };
  }
  withStructuredOutput(schema: any): any {
    const shape = schema?.shape ?? {};
    return RunnableLambda.from(async (messages: BaseMessage[]) => {
      this.calls += 1;
      const human = [...messages].reverse().find((m) => m._getType() === 'human');
      const raw = new AIMessage({ content: '', usage_metadata: this.usage() });
      const sql = this.sqlFor(human ? textOf(human) : '', 'ontology');
      const used = this.usedBy(sql ?? WRONG_SQL);
      const query = {
        sql: sql ?? WRONG_SQL,
        description: 'Answer from the reference query',
        datasetsUsed: used.datasets,
        relationshipsUsed: used.relationships,
        measureDatasets: [],
        groupByColumns: [],
        expectedColumns: [],
        reconcileSql: null,
        chart: null,
        assumptions: [],
        timeWindow: null,
        filters: [],
      };
      if ('route' in shape) {
        return {
          raw,
          parsed: {
            route: 'simple',
            intent: 'Answer the question',
            ambiguities: [],
            confidenceLevel: 'high',
            clarificationQuestions: [],
            followUpOf: null,
            query,
            requiredConcepts: [],
          },
        };
      }
      return { raw, parsed: query };
    });
  }
}

describeIf('Benchmarks end to end (PostgreSQL + Neo4j, fake chat model, HTTP API)', () => {
  jest.setTimeout(20 * 60 * 1000);

  let app: NestFastifyApplication;
  let prisma: PrismaService;
  let suites: SuiteInstallService;
  let checks: ComponentChecksService;
  let runner: BenchmarksService;
  let fake: FakeBenchmarkLlm;
  let userId: string;
  let roleId: string;
  let token: string;
  const benchmarkIds: string[] = [];

  async function api(method: 'GET' | 'POST' | 'PATCH' | 'DELETE', url: string, payload?: unknown) {
    const res = await app.inject({
      method,
      url: `/api${url}`,
      headers: payload === undefined ? { authorization: `Bearer ${token}` } : { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
      payload: payload === undefined ? undefined : JSON.stringify(payload),
    });
    let body: any = null;
    try {
      body = res.body ? JSON.parse(res.body) : null;
    } catch {
      body = res.body;
    }
    return { status: res.statusCode, body, data: body && typeof body === 'object' && 'data' in body ? body.data : body };
  }

  async function until<T>(what: string, read: () => Promise<T>, done: (v: T) => boolean, timeoutMs = 10 * 60 * 1000): Promise<T> {
    const stop = Date.now() + timeoutMs;
    for (;;) {
      const v = await read();
      if (done(v)) return v;
      if (Date.now() > stop) throw new Error(`Timed out waiting for ${what}: ${JSON.stringify(v).slice(0, 500)}`);
      await new Promise((r) => setTimeout(r, 300));
    }
  }

  async function dropBenchDb() {
    const c = new Client(pg);
    await c.connect();
    try {
      await c.query(`DROP DATABASE IF EXISTS "${BENCH_DB}" WITH (FORCE)`);
      await c.query(`DROP ROLE IF EXISTS "${BENCH_DB}_ro"`);
    } finally {
      await c.end();
    }
  }

  async function cleanSuite() {
    const row = await prisma.benchmarkSuiteInstall.findUnique({ where: { suiteKey: KEY } });
    if (row) {
      await prisma.benchmarkSuiteInstall.update({ where: { id: row.id }, data: { status: 'failed' } });
      await suites
        .uninstall(KEY, { id: userId, email: 'e2e', roles: ['admin'], permissions: PERMISSIONS, isActive: true } as any)
        .catch(() => prisma.benchmarkSuiteInstall.deleteMany({ where: { suiteKey: KEY } }));
      await suites.waitForIdle(KEY);
    }
    await dropBenchDb();
  }

  /** Starts a two-arm benchmark over the four questions and waits until it ends. */
  async function runBenchmark(name: string) {
    const started = await api('POST', '/benchmarks', {
      name,
      suite: KEY,
      questionIds: QUESTIONS,
      trialsPerQuestion: 1,
      budgetUsd: 50,
      orderSeed: 7,
      arms: [
        { ref: 'ontology', label: 'Ontology', provider: 'openai', model: 'fake-model', mode: 'ontology' },
        { ref: 'control', label: 'Control', provider: 'openai', model: 'fake-model', mode: 'schema_only' },
      ],
    });
    expect(started.status).toBe(201);
    expect(['queued', 'running']).toContain(started.data.status);
    const id: string = started.data.id;
    benchmarkIds.push(id);
    await runner.waitForIdle(id);
    const done = await until(
      'the benchmark to end',
      async () => (await api('GET', `/benchmarks/${id}`)).data,
      (b) => ['completed', 'failed', 'cancelled'].includes(b.status),
    );
    return done;
  }

  beforeAll(async () => {
    process.env.BENCHMARK_DB_NAME = BENCH_DB;
    const moduleRef = await Test.createTestingModule({ imports: [AppModule] })
      .overrideProvider(EmbeddingService)
      .useValue({
        getProvider: () => fakeEmbeddings,
        getEnabledProviders: () => [{ name: 'fake', enabled: true, dimensions: 1536, isDefault: true }],
        getDefaultProvider: () => 'fake',
      })
      .compile();
    app = moduleRef.createNestApplication<NestFastifyApplication>(new FastifyAdapter());
    app.setGlobalPrefix('api');
    await app.init();
    await app.getHttpAdapter().getInstance().ready();
    prisma = app.get(PrismaService);
    suites = app.get(SuiteInstallService);
    suites.pollMs = 200;
    checks = app.get(ComponentChecksService);
    runner = app.get(BenchmarksService);

    // The reference SQL by question text
    const loaded = app.get(SuiteRegistry).load(KEY);
    const byText = new Map<string, { id: string; sql: string }>();
    for (const q of loaded.questions as Array<{ id: string; question: string; referenceSql?: string }>) {
      if (q.referenceSql) byText.set(q.question, { id: q.id, sql: q.referenceSql });
    }

    // A fake chat model and a configured provider, without a key
    const osi = loaded.manifest.buildSemanticModel().semantic_model[0] as any;
    const datasetNames: string[] = osi.datasets.map((d: any) => d.name);
    fake = new FakeBenchmarkLlm(
      (question, arm) => {
        const q = byText.get(question.trim());
        if (!q) return arm === 'control' ? null : WRONG_SQL;
        return WRONG[arm].includes(q.id) ? WRONG_SQL : q.sql;
      },
      (sql) => {
        const datasets = datasetNames.filter((n) => new RegExp(`\\b${n}\\b`, 'i').test(sql));
        const relationships = (osi.relationships as Array<{ name: string; from: string; to: string }>)
          .filter((r) => datasets.includes(r.from) && datasets.includes(r.to))
          .map((r) => r.name);
        return { datasets, relationships };
      },
    );
    const llm = app.get(LlmService);
    jest.spyOn(llm, 'getEnabledProviders').mockResolvedValue([{ id: 'fake-openai', name: 'openai', type: 'openai', enabled: true, isDefault: true } as any]);
    jest.spyOn(llm, 'getChatModel').mockResolvedValue(fake);
    jest.spyOn(llm, 'getPhaseModels').mockImplementation(async (provider, config) => {
      const keys = ['default', 'router', 'planner', 'sql', 'repair', 'verifier', 'explainer'] as const;
      const models: any = {};
      const info: any = {};
      for (const k of keys) {
        models[k] = fake;
        info[k] = { model: 'fake-model', reasoningEffort: null, temperature: 0 };
      }
      return { models, info };
    });

    // An admin user with the benchmark permissions, signed in with a real JWT
    const permissions = [];
    for (const name of PERMISSIONS) {
      permissions.push(await prisma.permission.upsert({ where: { name }, update: {}, create: { name } }));
    }
    const role = await prisma.role.create({
      data: { name: `e2e-benchmarks-${randomUUID()}`, rolePermissions: { create: permissions.map((p) => ({ permissionId: p.id })) } },
    });
    roleId = role.id;
    // As in the product: only an administrator does this, and is owner of everything
    const administrator = await prisma.role.upsert({ where: { name: 'admin' }, update: {}, create: { name: 'admin' } });
    const user = await prisma.user.create({
      data: { email: `benchmarks-e2e-${randomUUID()}@example.com`, isActive: true, userRoles: { create: [{ roleId }, { roleId: administrator.id }] } },
    });
    userId = user.id;
    token = app.get(JwtService, { strict: false }).sign({ sub: user.id, email: user.email, roles: [role.name] });
    await cleanSuite();
  });

  afterAll(async () => {
    if (!app) return;
    await runner?.waitForIdle?.(benchmarkIds[benchmarkIds.length - 1] ?? '').catch(() => undefined);
    await checks.waitForIdle(KEY).catch(() => undefined);
    await cleanSuite().catch(() => undefined);
    await prisma.benchmark.deleteMany({ where: { id: { in: benchmarkIds } } });
    await prisma.benchmarkCheckRun.deleteMany({ where: { suiteKey: KEY } });
    await prisma.auditEvent.deleteMany({ where: { actorUserId: userId } });
    await prisma.user.deleteMany({ where: { id: userId } });
    await prisma.role.deleteMany({ where: { id: roleId } });
    await app.close();
  });

  it('1. installs the suite through the API and waits until it is ready', async () => {
    expect((await api('GET', `/benchmarks/suites/${KEY}`)).data.state).toBe('not_installed');
    const accepted = await api('POST', `/benchmarks/suites/${KEY}/install`);
    expect(accepted.status).toBe(202);
    const detail = await until(
      'the suite install',
      async () => (await api('GET', `/benchmarks/suites/${KEY}`)).data,
      (d) => !['not_installed', 'installing'].includes(d.state),
    );
    expect(detail.state).toBe('factory');
    expect(detail.install.status).toBe('ready');
    expect(detail.install.errorMessage).toBeNull();
  });

  it('2. runs the component checks and reads their results', async () => {
    const started = await api('POST', '/benchmarks/checks', { suite: KEY });
    expect(started.status).toBe(202);
    const run = await until(
      'the checks',
      async () => (await api('GET', `/benchmarks/checks/${started.data.id}`)).data,
      (r) => r.status !== 'queued' && r.status !== 'running',
    );
    expect(run.status).toBe('completed');
    const results = benchmarkCheckRunResultsSchema.parse(run.results);
    expect(results.checks.map((c) => c.name).sort()).toEqual(['context_pack_recall', 'join_paths', 'semantic_model_vs_gold', 'value_index_matches']);
    expect(results.checks.find((c) => c.name === 'join_paths')!.outcome).toBe('passed');
    const latest = await api('GET', `/benchmarks/checks/latest?suite=${KEY}`);
    expect(latest.data.id).toBe(run.id);
    expect(fake.calls).toBe(0); // the checks call no chat model
  });

  let first: any;

  it('3-4. runs a two-arm benchmark and reads a valid scorecard with both passes and fails', async () => {
    first = await runBenchmark('e2e first');
    expect(first.status).toBe('completed');
    expect(first.progress).toMatchObject({ total: 8, done: 8 });

    const res = await api('GET', `/benchmarks/${first.id}/scorecard`);
    expect(res.status).toBe(200);
    const card = scorecardSchema.parse(res.data);
    const ontology = card.arms.find((a) => a.ref === 'ontology')!;
    const control = card.arms.find((a) => a.ref === 'control')!;
    expect(ontology.control).toBe(false);
    expect(control.control).toBe(true);
    expect(ontology.trials).toBe(4);
    expect(control.trials).toBe(4);
    expect(card.health.errorRate ?? 0).toBe(0);

    const verdicts = async (arm: string) =>
      Object.fromEntries(
        (await api('GET', `/benchmarks/${first.id}/trials?arm=${arm}&pageSize=50`)).data.items.map((t: any) => [t.questionId, t.verdict]),
      );
    expect(await verdicts('ontology')).toEqual({
      st_customer_count: 'pass',
      st_active_products: 'fail',
      j2_products_per_category: 'pass',
      j2_orders_per_store: 'pass',
    });
    expect(await verdicts('control')).toEqual({
      st_customer_count: 'pass',
      st_active_products: 'pass',
      j2_products_per_category: 'fail',
      j2_orders_per_store: 'fail',
    });

    expect(ontology.accuracy.passes).toBe(3);
    expect(control.accuracy.passes).toBe(2);
    // Lift: the ontology arm against the control
    expect(card.ontologyLift).toHaveLength(1);
    expect(card.ontologyLift![0]).toMatchObject({ ontologyArmRef: 'ontology', controlArmRef: 'control' });
    expect(card.ontologyLift![0].accuracyDeltaPoints).toBeCloseTo(25, 5);
    expect(card.ontologyLift![0].fixedQuestionIds.sort()).toEqual(['j2_orders_per_store', 'j2_products_per_category']);
    expect(card.ontologyLift![0].brokenQuestionIds).toEqual(['st_active_products']);
    expect(fake.calls).toBeGreaterThan(0);
  });

  it('5. a second run compares with the first', async () => {
    const second = await runBenchmark('e2e second');
    expect(second.status).toBe('completed');

    const res = await api('GET', `/benchmarks/${second.id}/compare?baseline=${first.id}`);
    expect(res.status).toBe(200);
    const cmp = res.data;
    expect(cmp.format).toBe('benchmark-compare');
    expect(cmp.current.id).toBe(second.id);
    expect(cmp.baseline.id).toBe(first.id);
    expect(cmp.arms.map((a: any) => a.current.ref).sort()).toEqual(['control', 'ontology']);
    expect(cmp.unmatchedArms).toEqual({ current: [], baseline: [] });
    for (const arm of cmp.arms) {
      expect(arm.comparedQuestions).toBe(4);
      expect(arm.flipped).toEqual({ fixed: [], broken: [] }); // deterministic model: nothing flips
      expect(arm.deltas).toBeDefined();
    }
    const accuracy = cmp.arms.find((a: any) => a.current.ref === 'ontology').deltas.accuracy;
    expect(accuracy).toMatchObject({ direction: 'same', withinNoise: true });
    expect(accuracy.delta).toBeCloseTo(0, 5);

    // Remember the baseline, then compare without naming it
    const patched = await api('PATCH', `/benchmarks/${second.id}`, { baselineId: first.id });
    expect(patched.status).toBe(200);
    expect((await api('GET', `/benchmarks/${second.id}/compare`)).data.baseline.id).toBe(first.id);
  });

  it('6. editing the semantic model makes the suite "modified"; restore brings "factory" back', async () => {
    const row = await prisma.benchmarkSuiteInstall.findUniqueOrThrow({ where: { suiteKey: KEY } });
    const model = await prisma.semanticModel.findUniqueOrThrow({ where: { id: row.semanticModelId! } });
    const edited: any = JSON.parse(JSON.stringify(model.model));
    edited.semantic_model[0].datasets[0].description = 'Edited by the end-to-end test';
    await prisma.semanticModel.update({ where: { id: model.id }, data: { model: edited } });

    const modified = await api('GET', `/benchmarks/suites/${KEY}`);
    expect(modified.data.state).toBe('modified');
    const changes = await api('GET', `/benchmarks/suites/${KEY}/changes`);
    expect(changes.data.state).toBe('modified');
    expect(changes.data.changes.some((c: any) => c.kind === 'dataset' && c.change === 'changed')).toBe(true);

    const accepted = await api('POST', `/benchmarks/suites/${KEY}/restore`);
    expect(accepted.status).toBe(202);
    const restored = await until(
      'the restore',
      async () => (await api('GET', `/benchmarks/suites/${KEY}`)).data,
      (d) => d.state !== 'restoring' && d.state !== 'modified',
    );
    expect(restored.state).toBe('factory');
    expect((await api('GET', `/benchmarks/suites/${KEY}/changes`)).data.changes).toEqual([]);
  });
});
