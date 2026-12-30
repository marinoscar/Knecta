/**
 * #828 over HTTP, through the whole application: each route of the issue whose
 * warehouse or model never answers gets 504 `REQUEST_TIMED_OUT` as JSON within
 * the budget, the statement or call is told to stop, and nothing is changed.
 * The budget is shortened; the discovery calls and the chat model hang until
 * the budget of the request aborts them, as a cancelled statement does.
 * Prisma is mocked over an in-memory store.
 */
import request from 'supertest';
import { randomBytes, randomUUID } from 'crypto';
import { Logger } from '@nestjs/common';
import { TestContext, createTestApp, closeTestApp } from './helpers/test-app.helper';
import { resetPrismaMock } from './mocks/prisma.mock';
import { setupBaseMocks } from './fixtures/mock-setup.helper';
import { createMockAdminUser, authHeader, TestUser } from './helpers/auth-mock.helper';
import { createMockConnection } from './fixtures/test-data.factory';
import { createFakePrisma } from '../src/semantic-models/elements/__tests__/fake-prisma';
import { expr, shopModel } from '../src/semantic-models/elements/__tests__/fixtures';
import { checkOssieDocument } from '../src/semantic-models/agent/osi/ossie-document';
import { validateAndFixModel } from '../src/semantic-models/agent/validation/structural-validator';
import { toYaml } from '../src/semantic-models/agent/osi/yaml-serializer';
import { RequestBudgetInterceptor } from '../src/common/interceptors/request-budget.interceptor';
import { requestBudgetSignal } from '../src/common/request-budget';
import { CatalogService } from '../src/catalog/catalog.service';
import { DiscoveryService } from '../src/discovery/discovery.service';
import { LlmService } from '../src/llm/llm.service';
import { AgentService } from '../src/semantic-models/agent/agent.service';
import { SemanticModelSourcesService } from '../src/semantic-models/sources/semantic-model-sources.service';
import { SystemSettingsService } from '../src/settings/system-settings/system-settings.service';
import { DatasetQueryTestService } from '../src/semantic-models/dataset-queries/dataset-query-test.service';
import { BusinessOntologyReadService } from '../src/ontologies/business/business-ontology-read.service';
import { asAdmin } from './helpers/people';

const BUDGET_MS = 300;
const MODEL_ID = '123e4567-e89b-12d3-a456-426614174828';
const ONTOLOGY_ID = '123e4567-e89b-12d3-a456-426614174829';
const CONNECTION_ID = 'c0a80101-0000-4000-8000-000000000828';
const MODEL = `/api/semantic-models/${MODEL_ID}`;
const SQL = 'SELECT c.customer_id, c.region FROM public.customers c';

/** Every Prisma write that would change something; audit rows and LLM traces record an attempt and are apart. */
const STATE_TABLES = [
  'semanticModel',
  'semanticModelElement',
  'semanticModelSource',
  'semanticModelRun',
  'dataConnection',
  'ontology',
  'ontologyConcept',
  'ontologyBusinessModel',
] as const;
const WRITE_OPS = ['create', 'createMany', 'update', 'updateMany', 'upsert', 'delete', 'deleteMany'] as const;
const DISCOVERY_CALLS = [
  'listDatabases',
  'listSchemas',
  'listTables',
  'searchTables',
  'countTables',
  'listColumns',
  'openReadOnlySession',
  'listTableAccess',
  'canWriteTables',
  'getTableComment',
  'getForeignKeys',
  'listUniqueConstraints',
  'runRelationshipProof',
  'readKeys',
  'validateQuery',
] as const;

const tables = { data: [{ name: 'customers' }, { name: 'orders' }, { name: 'notes' }] };

interface Case {
  route: string;
  method: 'get' | 'post';
  path: () => string;
  body?: () => Record<string, unknown>;
  ifMatch?: boolean;
  hangs: 'warehouse' | 'model';
  /** A catalog listing is everybody's: the request stops waiting, the read goes on for the next caller. */
  shared?: boolean;
}

describe('Request budget over HTTP (#828)', () => {
  let context: TestContext;
  let user: TestUser;
  let store: any;
  let limit: number;
  /** The signals the hanging dependency was given. */
  let hung: AbortSignal[];
  let discovery: Partial<Record<(typeof DISCOVERY_CALLS)[number], jest.SpyInstance>>;
  let testTimeoutSeconds: number;

  const server = () => context.app.getHttpServer();

  /** Never answers; rejects, as a cancelled statement does, once `signal` aborts. */
  const hang = (signal: AbortSignal | undefined = requestBudgetSignal()) => {
    if (signal) hung.push(signal);
    return new Promise<never>((_, reject) => {
      signal?.addEventListener('abort', () => reject(Object.assign(new Error('canceling statement due to user request'), { code: '57014' })));
    });
  };
  const invoke = jest.fn((_messages: unknown, options?: { signal?: AbortSignal }) => hang(options?.signal));
  const llm = { invoke, withStructuredOutput: () => ({ invoke }) };

  const row = (kind: string, key: string) => store.elements.find((e: any) => e.kind === kind && e.key === key);
  const stateWrites = () =>
    STATE_TABLES.flatMap((t) =>
      WRITE_OPS.filter((op) => (context.prismaMock as any)[t]?.[op]?.mock?.calls.length).map((op) => `${t}.${op}`),
    ).concat((context.prismaMock.$transaction as jest.Mock).mock.calls.length ? ['$transaction'] : []);
  const snapshot = () => JSON.stringify([store.models, store.elements, store.sources]);
  const clearWrites = () => {
    for (const t of STATE_TABLES) for (const op of WRITE_OPS) (context.prismaMock as any)[t]?.[op]?.mockClear?.();
    (context.prismaMock.$transaction as jest.Mock).mockClear();
  };
  const send = (c: Case) => {
    const r = request(server())[c.method](c.path()).set(authHeader(user.accessToken));
    if (c.ifMatch) r.set('If-Match', '4');
    return c.body ? r.send(c.body()) : r;
  };
  const storedDocument = () => {
    const raw = shopModel();
    // A metric the code checks let through to the dry run on the warehouse (a sum over text would not)
    const amount = raw.semantic_model[0].datasets[1].fields.find((f: any) => f.name === 'amount');
    amount.ai_context.data_type = 'numeric';
    raw.semantic_model[0].metrics.push({
      name: 'average_order',
      expression: expr('SUM(orders.amount) / NULLIF(COUNT(DISTINCT orders.order_id), 0)'),
      description: 'Average order',
    });
    validateAndFixModel(raw);
    return checkOssieDocument(raw).document;
  };

  beforeAll(async () => {
    process.env.ENCRYPTION_KEY = randomBytes(32).toString('base64');
    context = await createTestApp({ useMockDatabase: true });
    limit = RequestBudgetInterceptor.limitMs;
  });

  afterAll(async () => {
    RequestBudgetInterceptor.limitMs = limit;
    await closeTestApp(context);
  });

  beforeEach(async () => {
    RequestBudgetInterceptor.limitMs = limit;
    resetPrismaMock();
    setupBaseMocks();
    // The import reads the ontologies on the model (OSL.9); these models have none
    context.prismaMock.ontology.findMany.mockResolvedValue([]);
    jest.restoreAllMocks();
    invoke.mockClear();
    hung = [];
    testTimeoutSeconds = 30;
    for (const level of ['log', 'warn', 'error', 'debug', 'verbose'] as const) jest.spyOn(Logger.prototype, level).mockImplementation(() => undefined);
    await context.app.get(DatasetQueryTestService).limiter.reset();
    await context.app.get(CatalogService, { strict: false }).limiter.reset();

    store = createFakePrisma();
    const source = { key: 'shop', connectionId: CONNECTION_ID, databaseName: 'db', connection: { name: 'Shop', dbType: 'postgresql' } };
    await store.semanticModel.create({
      data: {
        id: MODEL_ID,
        name: 'shop',
        connectionId: CONNECTION_ID,
        databaseName: 'db',
        model: storedDocument(),
        modelVersion: 4,
        sources: [source],
      },
    });
    for (const t of ['semanticModel', 'semanticModelElement', 'semanticModelRun', 'auditEvent'] as const) {
      for (const op of ['findUnique', 'findFirst', 'findMany', 'count', 'create', 'createMany', 'update', 'updateMany', 'deleteMany', 'groupBy']) {
        if (context.prismaMock[t][op] && store[t][op]) {
          (context.prismaMock[t][op] as jest.Mock).mockImplementation((args: any) => store[t][op](args));
        }
      }
    }
    (context.prismaMock.$transaction as jest.Mock).mockImplementation(async (fn: any) => fn(store));
    (context.prismaMock.dataConnection.findUnique as jest.Mock).mockImplementation(async ({ where }: any) =>
      createMockConnection({ id: where.id, dbType: 'postgresql', databaseName: 'db' } as any),
    );
    (context.prismaMock.dataConnection.findMany as jest.Mock).mockImplementation(async (args: any) =>
      ((args?.where?.AND?.[0] ?? args?.where)?.id?.in ?? []).map((id: string) => createMockConnection({ id, dbType: 'postgresql', databaseName: 'db' } as any)),
    );
    (context.prismaMock.llmTrace.create as jest.Mock).mockResolvedValue({ id: randomUUID() });

    discovery = {};
    for (const name of DISCOVERY_CALLS) {
      discovery[name] = jest.spyOn(DiscoveryService.prototype, name as any).mockImplementation((() => hang()) as any) as jest.SpyInstance;
    }
    jest.spyOn(SemanticModelSourcesService.prototype, 'sourcesOf').mockResolvedValue([
      { ...source, connectionName: 'Shop', dbType: 'postgresql' },
    ] as any);
    jest
      .spyOn(SystemSettingsService.prototype, 'getSettings')
      .mockImplementation(async () => ({ semanticModel: { queryDatasets: { testTimeoutSeconds } }, dataAgent: {} }) as any);
    const llmService = context.app.get(LlmService);
    jest.spyOn(context.app.get(AgentService), 'resolveAgentConfig').mockResolvedValue({ provider: 'openai', agentConfig: undefined } as any);
    jest.spyOn(llmService, 'getDefaultProvider').mockResolvedValue('openai');
    jest.spyOn(llmService, 'resolveSemanticModelPhaseConfig').mockResolvedValue({
      config: {},
      info: { model: 'gpt-test', reasoningEffort: null, temperature: 0 },
    } as any);
    jest.spyOn(llmService as any, 'resolveProviderType').mockResolvedValue('openai');
    jest.spyOn(llmService as any, 'resolveModelName').mockResolvedValue('gpt-test');
    jest.spyOn(llmService, 'getChatModel').mockResolvedValue(llm as any);

    user = await createMockAdminUser(context);
    // Element rows are created lazily from the document: not a write of the route under test
    await request(server()).get(`${MODEL}/elements/summary`).set(authHeader(user.accessToken)).expect(200);
  });

  const element = (kind: string, key: string) => `${MODEL}/elements/${row(kind, key).id}`;
  const queryBody = () => ({ sql: SQL });
  /** A connection of its own for each catalog case: a shared read that hangs stays in the cache. */
  const connection = () => `/api/connections/${randomUUID()}`;

  const CASES: Case[] = [
    { route: 'recheck of a relationship', method: 'post', path: () => `${element('relationship', 'orders_to_customers')}/recheck`, ifMatch: true, hangs: 'warehouse' },
    { route: 'recheck of a metric', method: 'post', path: () => `${element('metric', 'average_order')}/recheck`, ifMatch: true, hangs: 'warehouse' },
    { route: 'dataset-queries/test', method: 'post', path: () => `${MODEL}/dataset-queries/test`, body: queryBody, hangs: 'warehouse' },
    {
      route: 'elements/from-query',
      method: 'post',
      path: () => `${MODEL}/elements/from-query`,
      body: () => ({ sql: SQL, name: 'regions', primaryKey: ['customer_id'] }),
      ifMatch: true,
      hangs: 'warehouse',
    },
    {
      route: 'elements/check',
      method: 'post',
      path: () => `${MODEL}/elements/check`,
      body: () => ({
        kind: 'relationship',
        fragment: { name: 'notes_to_orders', from: 'notes', to: 'orders', from_columns: ['note_id'], to_columns: ['order_id'] },
      }),
      hangs: 'warehouse',
    },
    { route: 'drift', method: 'get', path: () => `${MODEL}/drift`, hangs: 'warehouse' },
    { route: 'validate', method: 'post', path: () => `${MODEL}/validate`, body: () => ({}), hangs: 'warehouse' },
    {
      route: 'import',
      method: 'post',
      path: () => `${MODEL}/import`,
      body: () => {
        const doc = storedDocument() as any;
        doc.semantic_model[0].datasets.pop();
        return { document: toYaml(doc), mode: 'replace' };
      },
      ifMatch: true,
      hangs: 'warehouse',
    },
    { route: 'catalog tree', method: 'get', path: () => `/api/catalog/connections/${randomUUID()}/tree?database=db`, hangs: 'warehouse', shared: true },
    { route: 'catalog tables', method: 'get', path: () => `/api/catalog/tables?connectionIds=${randomUUID()}&q=ord`, hangs: 'warehouse', shared: true },
    {
      route: 'catalog tables/resolve',
      method: 'post',
      path: () => '/api/catalog/tables/resolve',
      body: () => ({ filter: { connectionIds: [randomUUID()], q: 'ord' } }),
      hangs: 'warehouse',
      shared: true,
    },
    {
      route: 'catalog columns',
      method: 'get',
      path: () => `/api/catalog/tables/columns?connectionId=${randomUUID()}&database=db&schema=public&table=orders`,
      hangs: 'warehouse',
      shared: true,
    },
    { route: 'databases of a connection', method: 'get', path: () => `${connection()}/databases`, hangs: 'warehouse' },
    { route: 'schemas of a database', method: 'get', path: () => `${connection()}/databases/db/schemas`, hangs: 'warehouse' },
    { route: 'tables of a schema', method: 'get', path: () => `${connection()}/databases/db/schemas/public/tables`, hangs: 'warehouse' },
    { route: 'columns of a table', method: 'get', path: () => `${connection()}/databases/db/schemas/public/tables/orders/columns`, hangs: 'warehouse' },
    {
      route: 'suggestions for one field',
      method: 'post',
      path: () => `${element('field', 'customers.region')}/suggestions`,
      body: () => ({ target: 'synonyms' }),
      hangs: 'model',
    },
    { route: 'elements/draft', method: 'post', path: () => `${MODEL}/elements/draft`, body: () => ({ kind: 'metric', request: 'orders per customer' }), hangs: 'model' },
    {
      route: 'dataset-queries/draft',
      method: 'post',
      path: () => `${MODEL}/dataset-queries/draft`,
      body: () => ({ request: 'customers by region' }),
      hangs: 'model',
    },
    { route: 'domains/suggest of a model', method: 'post', path: () => `${MODEL}/domains/suggest`, body: () => ({}), hangs: 'model' },
    {
      route: 'domains/suggest of an ontology',
      method: 'post',
      path: () => `/api/ontologies/${ONTOLOGY_ID}/business/domains/suggest`,
      body: () => ({}),
      hangs: 'model',
    },
  ];

  /** What a model route reads of the warehouse before it asks the model. */
  const warehouseAnswers = () => {
    discovery.listDatabases!.mockResolvedValue({ data: [{ name: 'db' }] });
    discovery.listSchemas!.mockResolvedValue({ data: [{ name: 'public', database: 'db' }] });
    discovery.listTables!.mockResolvedValue(tables);
    discovery.listColumns!.mockResolvedValue({ data: [{ name: 'customer_id', dataType: 'integer' }, { name: 'region', dataType: 'text' }] });
    discovery.getForeignKeys!.mockResolvedValue({ data: [] });
    discovery.listUniqueConstraints!.mockResolvedValue({ data: [] });
    jest.spyOn(BusinessOntologyReadService.prototype, 'loadLayer').mockResolvedValue({
      ontology: { id: ONTOLOGY_ID, semanticModel: null },
      document: { name: 'shop' },
      concepts: [{ name: 'Customer', document: { concept: 'Customer', type: 'EntityType' }, mapping: null }],
    } as any);
  };

  it.each(CASES)('$route: 504 when the $hangs never answers, and nothing is changed', async (c) => {
    if (c.hangs === 'model') warehouseAnswers();
    const before = snapshot();
    clearWrites();
    RequestBudgetInterceptor.limitMs = BUDGET_MS;

    const started = Date.now();
    const res = await send(c);
    const elapsed = Date.now() - started;

    expect([res.status, res.body.code]).toEqual([504, 'REQUEST_TIMED_OUT']);
    expect(res.headers['content-type']).toContain('application/json');
    expect(res.body.message).toContain('Nothing was changed');
    expect(elapsed).toBeGreaterThanOrEqual(BUDGET_MS - 20);
    expect(elapsed).toBeLessThan(BUDGET_MS + 3000);
    // The dependency was reached, and was told to stop: a model call by the signal of the request
    if (c.shared) {
      expect(Object.values(discovery).some((spy) => spy!.mock.calls.length > 0)).toBe(true);
      expect(hung).toEqual([]);
    } else {
      expect(hung.length).toBeGreaterThan(0);
      expect(hung.every((s) => s.aborted)).toBe(true);
    }
    if (c.hangs === 'model') expect(invoke.mock.calls[0]?.[1]?.signal).toBeInstanceOf(AbortSignal);
    // The handler unwinds after the answer: it must not write then either
    await new Promise((resolve) => setTimeout(resolve, 200));
    expect(stateWrites()).toEqual([]);
    expect(snapshot()).toBe(before);
  });

  describe('a write that has started', () => {
    /** The time of the request at which its write started, and at which it ended. */
    let write: { from: number; to: number };

    /**
     * The clock of the budget stands still until the write has started, so a slow
     * machine cannot use up the budget before it. The write then lasts past the end.
     */
    beforeEach(() => {
      discovery.listTables!.mockResolvedValue(tables);
      RequestBudgetInterceptor.limitMs = BUDGET_MS;
      jest.useFakeTimers({ doNotFake: ['hrtime', 'nextTick', 'performance', 'queueMicrotask', 'setImmediate', 'clearImmediate', 'setInterval', 'clearInterval'] });
      const started = Date.now();
      (context.prismaMock.$transaction as jest.Mock).mockClear().mockImplementation(async (fn: any) => {
        // In the budget of a request, which has not ended
        expect(requestBudgetSignal()?.aborted).toBe(false);
        const from = Date.now() - started;
        const saved = await fn(store);
        await jest.advanceTimersByTimeAsync(BUDGET_MS * 2);
        write = { from, to: Date.now() - started };
        return saved;
      });
    });

    afterEach(() => {
      jest.useRealTimers();
    });

    const expectWrittenPastTheBudget = () => {
      expect(context.prismaMock.$transaction).toHaveBeenCalledTimes(1);
      expect(write.from).toBeLessThan(BUDGET_MS);
      expect(write.to).toBeGreaterThan(BUDGET_MS);
    };

    it('answers normally past the budget (validate storing its result)', async () => {
      const res = await request(server()).post(`${MODEL}/validate`).set(authHeader(user.accessToken)).send({}).expect(200);

      expectWrittenPastTheBudget();
      expect(res.body.data.stored).toBe(true);
    });

    it('answers normally past the budget (a slow transaction of an import), with what was saved', async () => {
      const doc = storedDocument() as any;
      doc.semantic_model[0].datasets.pop();

      const res = await request(server())
        .post(`${MODEL}/import`)
        .set(authHeader(user.accessToken))
        .set('If-Match', '4')
        .send({ document: toYaml(doc), mode: 'replace' })
        .expect(200);

      expectWrittenPastTheBudget();
      expect(res.body.data).toMatchObject({ dryRun: false, modelVersion: 5 });
      expect(store.models[0].modelVersion).toBe(5);
    });
  });

  describe('testTimeoutSeconds', () => {
    beforeEach(() => {
      testTimeoutSeconds = 300;
      discovery.listTableAccess!.mockImplementation(async (_c: string, _d: string, wanted: any[]) => wanted);
      discovery.listTables!.mockResolvedValue(tables);
      discovery.listColumns!.mockResolvedValue({ data: [{ name: 'customer_id' }, { name: 'region' }] });
      discovery.openReadOnlySession!.mockRejectedValue(new Error('no session'));
    });

    const limitsSent = () => discovery.openReadOnlySession!.mock.calls.map((c) => c[2].statementTimeoutMs);

    it('is at most 45 seconds for a statement of a request', async () => {
      await request(server()).post(`${MODEL}/dataset-queries/test`).set(authHeader(user.accessToken)).send(queryBody()).expect(200);
      expect(limitsSent()).toEqual([45_000]);
    });

    it('is the setting outside a request', async () => {
      await context.app.get(DatasetQueryTestService).test(MODEL_ID, queryBody(), asAdmin(user.id));
      expect(limitsSent()).toEqual([300_000]);
    });
  });
});
