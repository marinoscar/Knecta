/**
 * #1395 (MDL.9): a whole benchmark on registered models, through the real HTTP
 * API: estimate, start, trials, scorecard and AI usage. Real PostgreSQL with
 * the data of the built-in suite, and a model server as a stub on 127.0.0.1.
 * The arms are schema-only: they ask the model and the database, no graph.
 *
 * Opt-in: MIGRATION_IT=1 or SEMANTIC_AUTHORING_IT=1.
 *   MIGRATION_IT=1 npx jest --config ./test/jest.config.js benchmark-registered-models-run -w 1
 */
import { JwtService } from '@nestjs/jwt';
import { randomUUID } from 'crypto';
import type { PrismaService } from '../src/prisma/prisma.service';
import { ApiClient, RealApp, bootRealApp, createFreshDatabase, dropDatabase, migrateDatabase, pgSettings, seedDatabase, useEnvironment } from './helpers/auth-pg.helper';
import { startModelServer, type ModelServerStub, type StubReply } from './helpers/model-server.stub';

const describeIfDb = process.env.MIGRATION_IT === '1' || process.env.SEMANTIC_AUTHORING_IT === '1' ? describe : describe.skip;
const DB = 'knecta_1395_benchmark';
const SUITE_DB = 'knecta_1395_benchmark_suite';
const SUITE = 'knecta-fixture';
/** Two questions about one table each. */
const QUESTIONS = ['st_active_products', 'st_customer_count'];

describeIfDb('A benchmark on registered models (PostgreSQL, HTTP, #1395)', () => {
  jest.setTimeout(120_000);
  const environmentBefore = { ...process.env };
  const admin = randomUUID();
  let app: RealApp;
  let api: ApiClient;
  let prisma: PrismaService;
  let server: ModelServerStub;
  let reference: Map<string, { question: string; sql: string }>;
  let provider: string;
  let priced: string;
  let unpriced: string;
  /** Runs once, while the model writes its first answer. */
  let during: (() => Promise<unknown>) | null = null;

  async function answer(body: any): Promise<StubReply> {
    const change = during;
    during = null;
    await change?.();
    const text = JSON.stringify(body.messages);
    const found = [...reference.values()].find(({ question }) => text.includes(question));
    return { text: JSON.stringify(found ? { status: 'answer', sql: found.sql } : { status: 'cannot_answer', reason: 'not in the schema' }) };
  }

  const send = async (method: 'get' | 'post', path: string, body?: object) => {
    const token = app.module.get(JwtService).sign({ sub: admin, email: 'admin@example.com', roles: ['admin'] });
    const res = await api.send(method, `/api${path}`, { token, body });
    return { status: res.status, body: res.body, data: res.body?.data, text: res.text };
  };
  const arm = (modelId: string) => ({ modelId, mode: 'schema_only' });
  const request = (over: object = {}) => ({ name: 'Compare', suite: SUITE, questionIds: QUESTIONS, trialsPerQuestion: 1, budgetUsd: 20, ...over });
  /** Starts a benchmark, waits for its end, and gives what the API says of it. */
  const run = async (body: object) => {
    server.requests.length = 0;
    const started = await send('post', '/benchmarks', body);
    expect({ status: started.status, text: started.status === 201 ? '' : started.text }).toEqual({ status: 201, text: '' });
    const { id } = started.data;
    for (;;) {
      const { data } = await send('get', `/benchmarks/${id}`);
      if (['completed', 'failed', 'cancelled'].includes(data.status)) break;
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
    return {
      benchmark: (await send('get', `/benchmarks/${id}`)).data,
      scorecard: (await send('get', `/benchmarks/${id}/scorecard`)).data,
      trials: (await send('get', `/benchmarks/${id}/trials`)).data.items as any[],
      csv: (await send('get', `/benchmarks/${id}/export?format=csv`)).text,
      limits: server.completions().map(({ body: sent }) => [sent.model, sent.max_tokens]),
      asked: server.completions().map(({ body: sent }) => [sent.model, sent.temperature, sent.reasoning_effort]),
    };
  };

  beforeAll(async () => {
    useEnvironment(DB, { OPENAI_API_KEY: 'sk-environment', LLM_DEFAULT_PROVIDER: undefined, BENCHMARK_DB_NAME: SUITE_DB });
    await createFreshDatabase(DB);
    await createFreshDatabase(SUITE_DB);
    migrateDatabase(DB);
    seedDatabase(DB);
    server = await startModelServer(({ body }) => answer(body));
    app = await bootRealApp();
    api = new ApiClient(app.app);
    prisma = app.module.get(require('../src/prisma/prisma.service').PrismaService);

    await prisma.user.create({ data: { id: admin, email: 'admin@example.com', displayName: 'Admin' } });
    const role = await prisma.role.findUniqueOrThrow({ where: { name: 'admin' } });
    await prisma.userRole.create({ data: { userId: admin, roleId: role.id } });

    // The suite as an install leaves it, without the graph
    const { SuiteRegistry } = require('../src/benchmarks/suites/suite-registry');
    const { SuiteDatabase } = require('../src/benchmarks/suites/suite-database');
    const { hashSemanticModel, hashVerifiedExamples } = require('../src/semantic-models/utils/semantic-model-hash');
    const suite = app.module.get<any>(SuiteRegistry, { strict: false }).load(SUITE);
    reference = new Map(suite.questions.filter((q: any) => QUESTIONS.includes(q.id)).map((q: any) => [q.id, { question: q.question, sql: q.referenceSql }]));
    await new SuiteDatabase({ ...pgSettings, database: SUITE_DB }).loadData(suite.manifest, suite.schemaSql);
    const { ConnectionsService } = require('../src/connections/connections.service');
    const connection = await app.module.get<any>(ConnectionsService, { strict: false }).create(
      { name: 'Suite', dbType: 'postgresql', host: pgSettings.host, port: pgSettings.port, databaseName: SUITE_DB, username: pgSettings.user, password: pgSettings.password, useSsl: false },
      admin,
    );
    const gold = suite.manifest.buildSemanticModel();
    const model = await prisma.semanticModel.create({ data: { name: 'Suite', status: 'ready', model: gold, connectionId: connection.id, databaseName: SUITE_DB, createdByUserId: admin } as any });
    const ontology = await prisma.ontology.create({
      data: { name: 'Suite', status: 'ready', semanticModelId: model.id, sourceModelHash: hashSemanticModel(gold), createdByUserId: admin } as any,
    });
    await prisma.benchmarkSuiteInstall.create({
      data: {
        suiteKey: SUITE,
        suiteVersion: String(suite.manifest.version),
        status: 'ready',
        connectionId: connection.id,
        semanticModelId: model.id,
        ontologyId: ontology.id,
        databaseName: SUITE_DB,
        factoryModelHash: hashSemanticModel(gold),
        factoryExamplesHash: hashVerifiedExamples(suite.verifiedQueries),
      },
    });
  }, 240_000);

  afterAll(async () => {
    await app?.close();
    await server?.close();
    await dropDatabase(DB);
    await dropDatabase(SUITE_DB);
    for (const key of Object.keys(process.env)) if (!(key in environmentBefore)) delete process.env[key];
    Object.assign(process.env, environmentBefore);
  });

  beforeEach(async () => {
    const { encrypt, getEncryptionKey } = require('../src/common/utils/encryption.util');
    await prisma.llmProvider.deleteMany();
    ({ id: provider } = await prisma.llmProvider.create({
      data: { type: 'openai_compatible', name: 'Own server', enabled: true, encryptedConfig: encrypt(JSON.stringify({ baseUrl: server.baseUrl, sendsReasoningEffort: true }), getEncryptionKey()) },
    }));
    // The stub counts 7 tokens in and 3 out: 1 USD a call
    const stated = { inputPerMTok: 100_000, outputPerMTok: 100_000 };
    ({ id: priced } = await prisma.llmModel.create({
      data: { providerId: provider, model: 'model-a', name: 'Large', enabled: true, prices: stated, steps: { sql: { model: 'model-a-sql', reasoningLevel: 'high' } } },
    }));
    // The price of a model a step names is its own
    await prisma.llmModel.create({ data: { providerId: provider, model: 'model-a-sql', name: 'Large, SQL', enabled: false, prices: stated, contextWindow: 16_384 } });
    ({ id: unpriced } = await prisma.llmModel.create({ data: { providerId: provider, model: 'model-b', name: 'Trial', enabled: false } }));
  });

  it('measures two models, one of them off: names, steps, prices, and a cost that is not known', async () => {
    const body = request({ arms: [arm(priced), arm(unpriced)] });
    expect((await send('post', '/benchmarks/estimate', body)).data).toMatchObject({
      trials: 4,
      costKnown: false,
      perArm: [{ modelId: priced, modelName: 'Large', spendUsd: { low: expect.any(Number) } }, { modelId: unpriced, modelName: 'Trial', spendUsd: null }],
    });
    expect((await send('post', '/benchmarks/estimate', request({ arms: [arm(unpriced)] }))).data).toMatchObject({ spendUsd: null, mayExceedBudget: null });

    const { benchmark, scorecard, trials, csv, asked, limits } = await run(body);
    expect(new Map(limits as [string, number][])).toEqual(new Map([['model-a-sql', 4_096], ['model-b', 16_000]]));
    expect(benchmark).toMatchObject({ status: 'completed', spentUsd: 2, costKnown: false });
    expect(benchmark.arms).toMatchObject([
      { label: 'Large (control)', provider: 'openai_compatible', model: 'model-a', modelId: priced, modelName: 'Large' },
      { label: 'Trial (control)', provider: 'openai_compatible', model: 'model-b', modelId: unpriced, modelName: 'Trial' },
    ]);
    expect(trials.map((t) => t.verdict)).toEqual(['pass', 'pass', 'pass', 'pass']);
    expect(asked.map((a) => a.join()).sort()).toEqual(['model-a-sql,0,high', 'model-a-sql,0,high', 'model-b,0,', 'model-b,0,']);
    const costs = Object.fromEntries(scorecard.arms.map((a: any) => [a.label, a.cost]));
    expect(costs).toMatchObject({ 'Large (control)': { totalUsd: 2, perCorrectUsd: 1, atLeast: false }, 'Trial (control)': { totalUsd: null, perCorrectUsd: null } });
    expect(csv).toContain('Trial');

    const { settingsSnapshot } = await prisma.benchmark.findUniqueOrThrow({ where: { id: benchmark.id } });
    expect((settingsSnapshot as any).models[priced]).toMatchObject({ model: 'model-a', steps: { sql: { model: 'model-a-sql', reasoningLevel: 'high' } } });
    const secret = JSON.stringify(settingsSnapshot);
    for (const hidden of ['127.0.0.1', String(server.port)]) expect(secret).not.toContain(hidden);
  });

  it('a model changed, then deleted while it is measured: the run goes on as it began', async () => {
    during = async () => {
      await prisma.llmModel.update({ where: { id: priced }, data: { model: 'model-z', name: 'Other', enabled: false, steps: {}, prices: { inputPerMTok: 0, outputPerMTok: 0 } } });
      await prisma.llmModel.deleteMany({ where: { model: { not: 'model-b' } } });
    };
    const { benchmark, trials, asked, limits } = await run(request({ arms: [arm(priced)] }));
    expect(trials.map((t) => t.verdict)).toEqual(['pass', 'pass']);
    // A quarter of the window stated when it began, on the model of the step (#1455)
    expect(limits).toEqual([['model-a-sql', 4_096], ['model-a-sql', 4_096]]);
    expect(asked).toEqual([['model-a-sql', 0, 'high'], ['model-a-sql', 0, 'high']]);
    expect(benchmark).toMatchObject({ spentUsd: 2, costKnown: true, arms: [{ modelName: 'Large' }] });
  });

  it('the stated price counts toward the budget', async () => {
    const { trials, asked } = await run(request({ arms: [arm(priced)], budgetUsd: 0.5 }));
    expect(trials.map((t) => t.status).sort()).toEqual(['completed', 'skipped']);
    expect(asked).toHaveLength(1);
  });

  it('its provider deleted while it is measured: the next trial is an error, and no other model answers', async () => {
    const other = await prisma.llmProvider.create({ data: { ...(await prisma.llmProvider.findUniqueOrThrow({ where: { id: provider } })), id: randomUUID(), name: 'Other', isDefault: true } });
    await prisma.llmModel.create({ data: { providerId: other.id, model: 'other', name: 'Other', enabled: true, isDefault: true } });
    const { LlmProviderService } = require('../src/llm/llm-provider.service');
    during = () => app.module.get<any>(LlmProviderService, { strict: false }).delete(provider, admin);
    const { benchmark, trials, asked } = await run(request({ arms: [arm(priced)] }));
    expect(asked).toEqual([['model-a-sql', 0, 'high']]);
    expect(trials.map((t) => t.verdict)).toEqual(['pass', 'error']);
    expect(trials[1].failureReason).toBe('provider_error');
    expect(benchmark.headlineWithheld).toBe(true);
  });

  it('AI usage names the models it counted', async () => {
    await run(request({ arms: [arm(unpriced)] }));
    const { byModel } = (await send('get', '/ai-usage/summary')).data;
    expect(byModel.find((m: any) => m.model === 'model-b')).toMatchObject({ provider: 'openai_compatible', displayName: 'Trial', providerName: 'Own server' });
  });
});
