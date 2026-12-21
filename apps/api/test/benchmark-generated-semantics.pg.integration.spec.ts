/**
 * BM.19 (#256) against a real PostgreSQL and Neo4j, with a fake chat model:
 * install the fixture suite, generate its semantic model with Knecta's
 * semantic-model agent (unchanged; only the model is fake), build the
 * ontology, score it against gold, reuse the cache, and check that restore
 * keeps the generated variant unless asked and that uninstall removes it.
 *
 * The fake model answers from the gold model with known mistakes: one
 * relationship missed and one wrong one proposed (rejected by the SMQ.7
 * relationship proof, so it never reaches the model), one primary key dropped, and
 * metrics that match gold by result but not by text, plus a wrong one. No
 * LLM or embedding key is used; no token is spent.
 *
 * Opt-in: runs only when BENCHMARK_SUITE_IT=1 (same requirements as
 * benchmark-suites.pg.integration.spec.ts).
 *
 *   BENCHMARK_SUITE_IT=1 POSTGRES_HOST=127.0.0.1 POSTGRES_DB=appdb_256 \
 *   BENCHMARK_DB_NAME=knecta_benchmark_256 NEO4J_HOST=127.0.0.1 NEO4J_PASSWORD=... \
 *   npx jest --config ./test/jest.config.js benchmark-generated-semantics.pg -w 1
 */
import { createHash, randomUUID } from 'crypto';
import { Client } from 'pg';
import { Test } from '@nestjs/testing';
import { FastifyAdapter, NestFastifyApplication } from '@nestjs/platform-fastify';
import { BaseChatModel } from '@langchain/core/language_models/chat_models';
import { AIMessage, type BaseMessage } from '@langchain/core/messages';
import type { ChatResult } from '@langchain/core/outputs';
import { AppModule } from '../src/app.module';
import { PrismaService } from '../src/prisma/prisma.service';
import { EmbeddingService } from '../src/embedding/embedding.service';
import { LlmService } from '../src/llm/llm.service';
import { NeoOntologyService } from '../src/ontologies/neo-ontology.service';
import { SuiteInstallService } from '../src/benchmarks/suites/suite-install.service';
import { SuiteRegistry } from '../src/benchmarks/suites/suite-registry';
import { GeneratedSemanticsService } from '../src/benchmarks/generated/generated-semantics.service';
import { ComponentChecksService } from '../src/benchmarks/checks/component-checks.service';
import { scoreSemanticModel } from '../src/benchmarks/generated/semantic-model-score';
import type { RequestUser } from '../src/auth/interfaces/authenticated-user.interface';

const enabled = process.env.BENCHMARK_SUITE_IT === '1';
const describeIf = enabled ? describe : describe.skip;

const KEY = 'knecta-fixture';
const BENCH_DB = process.env.BENCHMARK_DB_NAME || 'knecta_benchmark_it';
const pg = {
  host: process.env.POSTGRES_HOST || '127.0.0.1',
  port: parseInt(process.env.POSTGRES_PORT || '5432', 10),
  user: process.env.POSTGRES_USER || 'postgres',
  password: process.env.POSTGRES_PASSWORD || 'postgres',
  database: process.env.POSTGRES_DB || 'appdb',
};
const PROVIDER = 'anthropic';
const MODEL = 'claude-sonnet-5-5'; // $2 in, $10 out per million tokens in the built-in price table
const IN = 1000;
const OUT = 200;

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

/** A chat model that answers the agent's three kinds of prompt from the gold model, with known mistakes. */
class FakeSemanticLlm extends BaseChatModel {
  calls = 0;
  constructor(private readonly answer: (prompt: string) => string) {
    super({});
  }
  _llmType(): string {
    return 'fake-semantic';
  }
  async _generate(messages: BaseMessage[]): Promise<ChatResult> {
    this.calls += 1;
    const prompt = messages.map((m) => (typeof m.content === 'string' ? m.content : JSON.stringify(m.content))).join('\n');
    const text = this.answer(prompt);
    const message = new AIMessage({ content: text, usage_metadata: { input_tokens: IN, output_tokens: OUT, total_tokens: IN + OUT } });
    return { generations: [{ text, message }], llmOutput: {} };
  }
}

async function admin<T>(fn: (c: Client) => Promise<T>): Promise<T> {
  const c = new Client(pg);
  await c.connect();
  try {
    return await fn(c);
  } finally {
    await c.end();
  }
}

describeIf('Generated semantics (PostgreSQL + Neo4j integration, fake chat model)', () => {
  jest.setTimeout(15 * 60 * 1000);

  let app: NestFastifyApplication;
  let prisma: PrismaService;
  let suites: SuiteInstallService;
  let generated: GeneratedSemanticsService;
  let neo: NeoOntologyService;
  let fake: FakeSemanticLlm;
  let user: RequestUser;

  const gold = () => app.get(SuiteRegistry).load(KEY).manifest.buildSemanticModel();

  function answer(prompt: string): string {
    const def = gold().semantic_model[0];
    const schema = app.get(SuiteRegistry).load(KEY).manifest.schemaName;
    const table = /## Table: ([\w.]+)/.exec(prompt)?.[1];
    if (table) {
      const name = table.split('.').pop()!;
      const dataset: any = JSON.parse(JSON.stringify(def.datasets.find((d) => d.name === name)));
      dataset.source = `${BENCH_DB}.${schema}.${name}`;
      if (name === 'promotions') delete dataset.primary_key; // a missed primary key
      const metrics: any[] = [];
      const m = (n: string, e: string) => metrics.push({ name: n, expression: { dialects: [{ dialect: 'ANSI_SQL', expression: e } ] } });
      // schema.table.column, as the agent's prompt asks
      if (name === 'order_items') {
        m('gross_revenue', `SUM(${schema}.order_items.line_total)`); // same as gold
        m('units', `SUM(${schema}.order_items.quantity)`); // gold units_sold under another name
      }
      if (name === 'inventory') m('average_stock', `AVG(${schema}.inventory.units_on_hand)`); // wrong: extra
      return JSON.stringify({ dataset, metrics });
    }
    // SMQ.9: the verify_model reviewer finds nothing (no repair pass)
    if (prompt.startsWith('You review a semantic model')) return JSON.stringify({ findings: [] });
    // Relationships (SMQ.7): declared foreign keys are always kept and proven;
    // the fake picks no other candidate (so the undeclared manager join is
    // missed) and proposes one wrong join, which the proof rejects.
    return JSON.stringify({
      selected_candidate_ids: [],
      proposed_relationships: [{ from: 'orders', from_columns: ['store_id'], to: 'employees', to_columns: ['employee_id'] }],
      model_metrics: [],
      model_ai_context: null,
    });
  }

  async function cleanSuite() {
    const row = await prisma.benchmarkSuiteInstall.findUnique({ where: { suiteKey: KEY } });
    if (row) {
      await prisma.benchmarkSuiteInstall.update({ where: { id: row.id }, data: { status: 'failed', generatedStatus: 'none' } });
      await suites.uninstall(KEY, user).catch(() => prisma.benchmarkSuiteInstall.deleteMany({ where: { suiteKey: KEY } }));
    }
    await admin(async (c) => {
      await c.query(`DROP DATABASE IF EXISTS "${BENCH_DB}" WITH (FORCE)`);
      await c.query(`DROP ROLE IF EXISTS "${BENCH_DB}_ro"`);
    });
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
    prisma = app.get(PrismaService);
    suites = app.get(SuiteInstallService);
    suites.pollMs = 200;
    generated = app.get(GeneratedSemanticsService);
    neo = app.get(NeoOntologyService);

    fake = new FakeSemanticLlm(answer);
    const llm = app.get(LlmService);
    jest.spyOn(llm, 'getChatModel').mockResolvedValue(fake);
    jest.spyOn(llm, 'getDefaultProvider').mockResolvedValue(PROVIDER);
    jest.spyOn(llm, 'resolveModelName').mockResolvedValue(MODEL);

    const u = await prisma.user.create({ data: { email: `gen-it-${randomUUID()}@example.com`, isActive: true } });
    user = {
      id: u.id,
      email: u.email,
      roles: ['Admin'],
      permissions: ['benchmarks:read', 'benchmarks:run', 'ontologies:write', 'ontologies:read'],
      isActive: true,
    };
    await cleanSuite();
    await suites.install(KEY, user);
    await suites.waitForIdle(KEY);
    const row = await prisma.benchmarkSuiteInstall.findUniqueOrThrow({ where: { suiteKey: KEY } });
    expect(row.status).toBe('ready');
  });

  afterAll(async () => {
    if (!app || !prisma) return;
    await cleanSuite().catch(() => undefined);
    await prisma.auditEvent.deleteMany({ where: { actorUserId: user.id } });
    await prisma.semanticModelRun.deleteMany({ where: { createdByUserId: user.id } });
    await prisma.user.deleteMany({ where: { id: user.id } });
    await app.close();
  });

  let first: { ontologyId: string; semanticModelId: string; runId: string };

  it('generates with the agent, builds a switched-off ontology, records tokens and cost, and scores against gold', async () => {
    const accepted = await generated.generate(KEY, user);
    expect(accepted).toMatchObject({ status: 'generating', reused: false });
    await generated.waitForIdle(KEY);

    const status = await generated.status(KEY);
    expect(status.errorMessage).toBeNull();
    expect(status.status).toBe('ready');
    expect(status.stale).toBe(false);
    expect(status.ontology).toMatchObject({ status: 'ready', dataAgentEnabled: false });
    first = { ontologyId: status.ontology!.id, semanticModelId: status.semanticModelId!, runId: status.run!.id };
    const version = String(app.get(SuiteRegistry).load(KEY).manifest.version);
    expect(status.settings).toMatchObject({ provider: PROVIDER, model: MODEL, suiteVersion: version });

    // Tokens on the run row: every call of the agent, priced call by call
    expect(fake.calls).toBeGreaterThan(10);
    expect(status.run).toMatchObject({
      status: 'completed',
      llmCalls: fake.calls,
      promptTokens: IN * fake.calls,
      completionTokens: OUT * fake.calls,
      totalTokens: (IN + OUT) * fake.calls,
      llmProvider: PROVIDER,
      llmModel: MODEL,
    });
    expect(status.cost!.known).toBe(true);
    expect(status.cost!.usd).toBeCloseTo((fake.calls * (IN * 2 + OUT * 10)) / 1_000_000, 9);

    // The graph exists in Neo4j
    expect((await neo.getGraph(first.ontologyId)).nodes.length).toBeGreaterThan(0);

    // Score: the fake's known mistakes, and nothing else
    const score = status.score!;
    expect(score.relationships.missed).toEqual(['employees.employee_id = stores.manager_id']);
    expect(score.relationships.extra).toEqual([]);
    expect(score.relationships).toMatchObject({ gold: 18, generated: 17, matched: 17 });
    // The wrong join is a rejected proposal row, not part of the document (SMQ.7)
    const rejected = await prisma.semanticModelElement.findMany({ where: { semanticModelId: first.semanticModelId, kind: 'relationship', inModel: false } });
    expect(rejected.map((r) => [r.checkStatus, r.reasonCode, r.reviewStatus])).toEqual([['failed', 'no_better_than_chance', 'rejected']]);
    expect(score.primaryKeys.missed).toEqual(['promotions(promotion_id)']);
    expect(score.primaryKeys.extra).toEqual([]);
    expect(score.metrics.status).toBe('scored');
    expect(score.metrics.pairs).toEqual(
      expect.arrayContaining([
        { gold: 'gross_revenue', generated: 'gross_revenue' },
        { gold: 'units_sold', generated: 'units' },
      ]),
    );
    expect(score.metrics).toMatchObject({ gold: 7, generated: 3, matched: 2, precision: 0.6667, recall: 0.2857 });
    expect(score.metrics.extra).toEqual(['average_stock']);
    expect(score.metrics.unevaluated).toEqual([]);

    // The stored score is what scoring the stored model gives
    const model = await prisma.semanticModel.findUniqueOrThrow({ where: { id: first.semanticModelId } });
    const install = await prisma.benchmarkSuiteInstall.findUniqueOrThrow({ where: { suiteKey: KEY } });
    const again = await scoreSemanticModel(gold(), model.model, generated.metricRunner(install.connectionId!, install.databaseName!));
    expect(again).toEqual(score);

    const audit = await prisma.auditEvent.findFirst({ where: { action: 'benchmark.suite_generated', targetId: install.id } });
    expect(audit?.meta).toMatchObject({ outcome: 'ready', ontologyId: first.ontologyId, llmCalls: fake.calls });
  });

  it('asking again reuses the cached variant and spends nothing', async () => {
    const calls = fake.calls;
    const models = await prisma.semanticModel.count();
    const res = await generated.generate(KEY, user);
    expect(res).toMatchObject({ status: 'ready', reused: true });
    expect(fake.calls).toBe(calls);
    expect(await prisma.semanticModel.count()).toBe(models);
    expect(await generated.estimate(KEY)).toMatchObject({ cached: true, needsGeneration: false, usd: 0, basis: 'cached' });
  });

  it('a settings change makes it stale; the estimate prices a new generation from the last run', async () => {
    jest.spyOn(app.get(LlmService), 'resolveModelName').mockResolvedValueOnce('claude-opus-5-5').mockResolvedValueOnce('claude-opus-5-5');
    const status = await generated.status(KEY);
    expect(status.stale).toBe(true);
    const estimate = await generated.estimate(KEY);
    expect(estimate).toMatchObject({ cached: false, needsGeneration: true, basis: 'last_generation', known: true });
    expect(estimate.usd).toBeCloseTo((fake.calls * (IN * 2 + OUT * 10)) / 1_000_000, 9);
  });

  it('the component check scores the generated model', async () => {
    const suite = app.get(SuiteRegistry).load(KEY);
    const install = await prisma.benchmarkSuiteInstall.findUniqueOrThrow({ where: { suiteKey: KEY } });
    const check = await app.get(ComponentChecksService).semanticModelCheck({ suite, install });
    expect(check).toMatchObject({ name: 'semantic_model_vs_gold', outcome: 'failed' });
    expect(check.metrics).toMatchObject({ relationshipsF1: 0.9714, primaryKeysF1: expect.any(Number), metricsRecall: 0.2857 });
    // SMQ.10 (#318) appends unique keys, time dimensions, datatypes (graded) and rejected proposals (skipped)
    expect(check.perQuestion.slice(0, 3).map((q) => [q.questionId, q.outcome])).toEqual([
      ['relationships', 'failed'],
      ['metrics', 'failed'],
      ['primary_keys', 'failed'],
    ]);
    expect(check.perQuestion.slice(3).map((q) => q.questionId)).toEqual(['unique_keys', 'time_dimensions', 'datatypes', 'rejected_proposals']);
    expect(check.total).toBe(6);
  });

  it('restore factory settings keeps the generated variant', async () => {
    await suites.restore(KEY, user);
    await suites.waitForIdle(KEY);
    const row = await prisma.benchmarkSuiteInstall.findUniqueOrThrow({ where: { suiteKey: KEY } });
    expect(row.status).toBe('ready');
    expect(row).toMatchObject({ generatedStatus: 'ready', generatedOntologyId: first.ontologyId, generatedSemanticModelId: first.semanticModelId });
    expect(await prisma.ontology.findUnique({ where: { id: first.ontologyId } })).not.toBeNull();
    expect((await generated.status(KEY)).stale).toBe(false);
  });

  it('restore with removeGenerated deletes the variant: model, ontology and graph', async () => {
    await suites.restore(KEY, user, { removeGenerated: true });
    await suites.waitForIdle(KEY);
    const row = await prisma.benchmarkSuiteInstall.findUniqueOrThrow({ where: { suiteKey: KEY } });
    expect(row).toMatchObject({ status: 'ready', generatedStatus: 'none', generatedOntologyId: null, generatedSemanticModelId: null, generatedScore: null });
    expect(await prisma.ontology.findUnique({ where: { id: first.ontologyId } })).toBeNull();
    expect(await prisma.semanticModel.findUnique({ where: { id: first.semanticModelId } })).toBeNull();
    expect((await neo.getGraph(first.ontologyId)).nodes).toHaveLength(0);
    // The run row stays, with its tokens: the spend happened
    expect((await prisma.semanticModelRun.findUniqueOrThrow({ where: { id: first.runId } })).promptTokens).toBeGreaterThan(0);
  });

  it('uninstall removes a generated variant with the suite', async () => {
    await generated.generate(KEY, user);
    await generated.waitForIdle(KEY);
    const row = await prisma.benchmarkSuiteInstall.findUniqueOrThrow({ where: { suiteKey: KEY } });
    expect(row.generatedStatus).toBe('ready');
    const ontologyId = row.generatedOntologyId!;
    const modelId = row.generatedSemanticModelId!;

    await suites.uninstall(KEY, user);
    expect(await prisma.ontology.findUnique({ where: { id: ontologyId } })).toBeNull();
    expect(await prisma.semanticModel.findUnique({ where: { id: modelId } })).toBeNull();
    expect((await neo.getGraph(ontologyId)).nodes).toHaveLength(0);
    expect(await prisma.benchmarkSuiteInstall.findUnique({ where: { suiteKey: KEY } })).toBeNull();
  });
});
