/**
 * BM.19 (#256) against a real PostgreSQL and Neo4j, with a fake chat model:
 * install the fixture suite, generate its semantic model with Knecta's
 * semantic-model agent (unchanged; only the model is fake), build the
 * ontology, score it against gold, reuse the cache, and check that restore
 * keeps the generated variant unless asked and that uninstall removes it.
 *
 * The fake model answers each structured call of the agent (describe,
 * relationships, domains, metrics, verifier) from the gold model, with known
 * mistakes:
 * - relationships: the one join with no declared foreign key
 *   (`stores.manager_id`) is not picked, so it is missed, and one wrong join
 *   is proposed, which the SMQ.7 proof rejects;
 * - metrics: two that match gold by result but not by text (one also under
 *   another name), one wrong one, and one plain single-column sum, which the
 *   SMQ.8 check rejects.
 * The model cannot drop a primary key any more: keys come from the catalog
 * (SMQ.6, `describe/describe-output.ts`), so every gold primary key is found.
 *
 * No LLM or embedding key is used; no token is spent.
 *
 * Opt-in: runs only when BENCHMARK_SUITE_IT=1; the CI job "Benchmarks End to
 * End (fake model)" runs it. A Neo4j that is not there fails it. For a local
 * run without Neo4j only, E2E_MEMORY_GRAPH=1 holds the graph in memory
 * (`helpers/memory-graph.ts`; refused when CI is set).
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
import { RunnableLambda } from '@langchain/core/runnables';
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
import { suiteSchemaTypes } from '../src/benchmarks/generated/suite-column-types';
import { MyJobsService } from '../src/jobs/my-jobs.service';
import type { RequestUser } from '../src/auth/interfaces/authenticated-user.interface';
import { useMemoryGraph } from './helpers/memory-graph';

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

/**
 * A chat model that answers the agent's structured calls by their name. Each
 * call goes through `invoke`, so the run counts its tokens as a provider's.
 */
class FakeSemanticLlm extends BaseChatModel {
  /** The name of every call, in order. */
  readonly names: string[] = [];
  constructor(private readonly answer: (name: string, prompt: string) => unknown) {
    super({});
  }
  get calls(): number {
    return this.names.length;
  }
  _llmType(): string {
    return 'fake-semantic';
  }
  async _generate(messages: BaseMessage[], options: this['ParsedCallOptions']): Promise<ChatResult> {
    const name = (options as { fakeCall?: string }).fakeCall ?? 'unstructured';
    this.names.push(name);
    const prompt = messages.map((m) => (typeof m.content === 'string' ? m.content : JSON.stringify(m.content))).join('\n');
    const text = JSON.stringify(this.answer(name, prompt));
    const message = new AIMessage({ content: text, usage_metadata: { input_tokens: IN, output_tokens: OUT, total_tokens: IN + OUT } });
    return { generations: [{ text, message }], llmOutput: {} };
  }
  withStructuredOutput(_schema: unknown, options?: { name?: string }): any {
    return RunnableLambda.from(async (messages: BaseMessage[], config) => {
      const raw = await this.invoke(messages, { ...config, fakeCall: options?.name } as any);
      return { raw, parsed: JSON.parse(raw.content as string) };
    });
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
  let watching: NodeJS.Timeout;
  /** Every job type that `GET /api/jobs/mine` gave the person while this spec ran (#830). */
  const listed = new Set<string>();
  const myJobs = async () => {
    const { items, unavailable } = await app.get(MyJobsService).list(user);
    for (const type of [...items.map((job) => job.type), ...unavailable]) listed.add(type);
    return items;
  };

  const gold = () => app.get(SuiteRegistry).load(KEY).manifest.buildSemanticModel();

  /** A metric as `propose_metrics` returns it: columns named `dataset.field`, as its prompt asks. */
  const metric = (name: string, expression: string, dataset: string) => ({
    name,
    expression,
    datasets: [dataset],
    description: name.replace(/_/g, ' '),
    question: `What is the ${name.replace(/_/g, ' ')}?`,
    synonyms: [],
  });

  function answer(call: string, prompt: string): unknown {
    const def = gold().semantic_model[0];
    if (call === 'describe_dataset') {
      const name = /^Table: (?:\w+\.)?(\w+)$/m.exec(prompt)![1];
      const dataset = def.datasets.find((d) => d.name === name)!;
      return {
        dataset: { name, label: name, description: dataset.description, synonyms: [], instructions: null },
        fields: (dataset.fields ?? []).map((f) => ({
          name: f.name,
          label: f.name,
          description: f.description,
          is_time: f.dimension?.is_time === true,
          synonyms: [],
        })),
      };
    }
    // SMQ.7: declared foreign keys are always kept and proven; the fake picks
    // no other candidate (so the undeclared manager join is missed) and
    // proposes one wrong join, which the proof rejects.
    if (call === 'generate_relationships') {
      return {
        selected_candidate_ids: [],
        proposed_relationships: [{ from: 'orders', from_columns: ['store_id'], to: 'employees', to_columns: ['employee_id'] }],
        model_metrics: [],
        model_ai_context: null,
      };
    }
    if (call === 'suggest_domains') return { domains: [], unassigned: def.datasets.map((d) => d.name) };
    if (call === 'propose_metrics') {
      return {
        metrics: [
          // Gold's gross_revenue and units_sold by result: every quantity is positive
          metric('gross_revenue', 'SUM(CASE WHEN order_items.quantity > 0 THEN order_items.line_total ELSE 0 END)', 'order_items'),
          metric('units', 'SUM(CASE WHEN order_items.quantity > 0 THEN order_items.quantity ELSE 0 END)', 'order_items'),
          // Wrong: no gold metric has this value
          metric('average_stock', 'AVG(CASE WHEN inventory.units_on_hand > 0 THEN inventory.units_on_hand END)', 'inventory'),
          // A default aggregation, not a metric (SMQ.8)
          metric('line_quantity', 'SUM(order_items.quantity)', 'order_items'),
        ],
      };
    }
    // SMQ.9: the verify_model reviewer finds nothing (no repair pass)
    if (call === 'verify_model') return { findings: [] };
    throw new Error(`Unexpected model call: ${call}`);
  }

  async function cleanSuite() {
    const row = await prisma.benchmarkSuiteInstall.findUnique({ where: { suiteKey: KEY } });
    if (row) {
      await prisma.benchmarkSuiteInstall.update({ where: { id: row.id }, data: { status: 'failed', generatedStatus: 'none' } });
      await suites.uninstall(KEY, user).catch(() => prisma.benchmarkSuiteInstall.deleteMany({ where: { suiteKey: KEY } }));
      await suites.waitForIdle(KEY);
    }
    await admin(async (c) => {
      await c.query(`DROP DATABASE IF EXISTS "${BENCH_DB}" WITH (FORCE)`);
      await c.query(`DROP ROLE IF EXISTS "${BENCH_DB}_ro"`);
    });
  }

  beforeAll(async () => {
    process.env.BENCHMARK_DB_NAME = BENCH_DB;
    if (process.env.E2E_MEMORY_GRAPH === '1') useMemoryGraph(() => prisma);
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
      permissions: ['benchmarks:read', 'benchmarks:run', 'ontologies:write', 'ontologies:read', 'semantic_models:read'],
      isActive: true,
    };
    await cleanSuite();
    watching = setInterval(() => void myJobs().catch(() => listed.add('read failed')), 50);
    await suites.install(KEY, user);
    await suites.waitForIdle(KEY);
    const row = await prisma.benchmarkSuiteInstall.findUniqueOrThrow({ where: { suiteKey: KEY } });
    expect(row.status).toBe('ready');
  });

  afterAll(async () => {
    clearInterval(watching);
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
    // one describe call per table (13, none wide enough to batch), then one call each
    expect(fake.names).toEqual([
      ...Array(13).fill('describe_dataset'),
      'generate_relationships',
      'suggest_domains',
      'propose_metrics',
      'verify_model',
    ]);
    expect(status.run).toMatchObject({
      status: 'completed',
      llmCalls: fake.calls,
      promptTokens: IN * fake.calls,
      completionTokens: OUT * fake.calls,
      totalTokens: (IN + OUT) * fake.calls,
      llmProvider: PROVIDER,
      llmModel: MODEL,
    });
    // #821: the generation starts and ends its run like any other, and leaves none live
    expect(await prisma.semanticModelRun.count({ where: { status: { in: ['pending', 'planning', 'executing'] } } })).toBe(0);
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
    // Keys come from the catalog: all 13 gold keys, the composite one of the bridge table too
    expect(score.primaryKeys).toMatchObject({ gold: 13, generated: 13, matched: 13, missed: [], extra: [] });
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
    // The plain sum is a rejected proposal row, not part of the document (SMQ.8)
    const rejectedMetrics = await prisma.semanticModelElement.findMany({ where: { semanticModelId: first.semanticModelId, kind: 'metric', inModel: false } });
    expect(rejectedMetrics.map((r) => [r.key, r.checkStatus, r.reasonCode])).toEqual([['line_quantity', 'failed', 'plain_aggregate']]);

    // The stored score is what scoring the stored model gives
    const model = await prisma.semanticModel.findUniqueOrThrow({ where: { id: first.semanticModelId } });
    const install = await prisma.benchmarkSuiteInstall.findUniqueOrThrow({ where: { suiteKey: KEY } });
    // SMQ.10: the datatype reference is the suite schema (all 66 columns); the two rejected rows are counted
    expect(score.datatypes).toMatchObject({ status: 'scored', reference: 'schema', compared: 66, correct: 66 });
    expect(score.rejected).toEqual({ total: 2, byKind: { metric: { plain_aggregate: 1 }, relationship: { no_better_than_chance: 1 } } });
    const again = await scoreSemanticModel(gold(), model.model, generated.metricRunner(install.connectionId!, install.databaseName!), {
      schemaTypes: suiteSchemaTypes(app.get(SuiteRegistry).load(KEY).manifest),
      elements: await prisma.semanticModelElement.findMany({
        where: { semanticModelId: first.semanticModelId },
        select: { kind: true, inModel: true, reasonCode: true },
      }),
    });
    expect(again).toEqual(score);

    const audit = await prisma.auditEvent.findFirst({ where: { action: 'benchmark.suite_generated', targetId: install.id } });
    expect(audit?.meta).toMatchObject({ outcome: 'ready', ontologyId: first.ontologyId, llmCalls: fake.calls });
  });

  it('is one job for the person: the run and the build inside it are in nobody\'s list, and the audit names the person', async () => {
    const items = await myJobs();
    expect(items.map(({ type, progress, subject }) => [type, progress.kind, progress.status, subject.id])).toEqual([
      ['benchmark_generated', 'generate', 'completed', KEY],
      ['benchmark_suite', 'install', 'completed', KEY],
    ]);
    const run = await prisma.semanticModelRun.findUniqueOrThrow({ where: { id: first.runId } });
    const build = await prisma.ontologyBuild.findUniqueOrThrow({ where: { ontologyId: first.ontologyId } });
    expect([run.createdByUserId, build.startedByUserId]).toEqual([null, null]);
    expect(await prisma.auditEvent.count({ where: { action: 'semantic_models:run:create', targetId: first.runId, actorUserId: user.id } })).toBe(1);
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
    expect(check.metrics).toMatchObject({ relationshipsF1: 0.9714, primaryKeysF1: 1, metricsRecall: 0.2857 });
    // SMQ.10 (#318) appends unique keys, time dimensions, datatypes (graded) and rejected proposals (skipped)
    expect(check.perQuestion.slice(0, 3).map((q) => [q.questionId, q.outcome])).toEqual([
      ['relationships', 'failed'],
      ['metrics', 'failed'],
      ['primary_keys', 'passed'],
    ]);
    expect(check.perQuestion.slice(3).map((q) => [q.questionId, q.outcome])).toEqual([
      // The declared promo_code key, and customers.email too: unique on the 120 profiled rows
      ['unique_keys', 'failed'],
      ['time_dimensions', 'passed'],
      ['datatypes', 'passed'],
      // Reported, never graded
      ['rejected_proposals', 'skipped'],
    ]);
    expect(check.perQuestion[3].data).toMatchObject({ gold: 1, generated: 2, matched: 1, missed: [], extra: ['customers(email)'] });
    expect(check.perQuestion[4].data).toMatchObject({ gold: 9, generated: 9, matched: 9 });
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
    // The runs of a model go with it (#826)
    expect(await prisma.semanticModelRun.findUnique({ where: { id: first.runId } })).toBeNull();
  });

  it('uninstall removes a generated variant with the suite', async () => {
    await generated.generate(KEY, user);
    await generated.waitForIdle(KEY);
    const row = await prisma.benchmarkSuiteInstall.findUniqueOrThrow({ where: { suiteKey: KEY } });
    expect(row.generatedStatus).toBe('ready');
    const ontologyId = row.generatedOntologyId!;
    const modelId = row.generatedSemanticModelId!;

    await suites.uninstall(KEY, user);
    await suites.waitForIdle(KEY);
    expect(await prisma.ontology.findUnique({ where: { id: ontologyId } })).toBeNull();
    expect(await prisma.semanticModel.findUnique({ where: { id: modelId } })).toBeNull();
    expect((await neo.getGraph(ontologyId)).nodes).toHaveLength(0);
    expect(await prisma.benchmarkSuiteInstall.findUnique({ where: { suiteKey: KEY } })).toBeNull();
  });

  it('at no moment showed the work inside a suite operation as a job of its own (#830)', () => {
    clearInterval(watching);
    expect([...listed].sort()).toEqual(['benchmark_generated', 'benchmark_suite']);
  });
});
