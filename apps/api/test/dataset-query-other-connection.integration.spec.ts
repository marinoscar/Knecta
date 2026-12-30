/**
 * #1325 over HTTP: `datasetSource` on the routes of a dataset from a query
 * (`dataset-queries/test`, `dataset-queries/draft`, `elements/from-query`,
 * `elements/check`), through the whole application: a connection needs
 * `connections:read` and is refused before anything is read, both ways to name
 * a source are 400, and the codes of a connection that cannot be used. What is
 * stored is proven on a real database in
 * semantic-model-sources-query-connection.pg.integration.spec.ts.
 */
import request from 'supertest';
import { randomUUID } from 'crypto';
import { Logger } from '@nestjs/common';
import { TestContext, createTestApp, closeTestApp } from './helpers/test-app.helper';
import { resetPrismaMock } from './mocks/prisma.mock';
import { setupBaseMocks } from './fixtures/mock-setup.helper';
import { createMockContributorUser, authHeader, TestUser } from './helpers/auth-mock.helper';
import { DiscoveryService } from '../src/discovery/discovery.service';
import { LlmService } from '../src/llm/llm.service';
import { AgentService } from '../src/semantic-models/agent/agent.service';
import { DatasetQueryDraftService } from '../src/semantic-models/dataset-queries/dataset-query-draft.service';
import { DatasetQueryTestService } from '../src/semantic-models/dataset-queries/dataset-query-test.service';
import { SemanticModelSourcesService } from '../src/semantic-models/sources/semantic-model-sources.service';
import { SystemSettingsService } from '../src/settings/system-settings/system-settings.service';
import { fakeSuggestLlm } from '../src/semantic-models/suggestions/__tests__/fake-suggest-llm';
import { createFakePrisma } from '../src/semantic-models/elements/__tests__/fake-prisma';
import { authoringDocument, typed } from '../src/semantic-models/elements/__tests__/authoring-fixtures';
import { statedSourceKeys } from '../src/semantic-models/sources/dataset-source';

const MODEL_ID = '123e4567-e89b-12d3-a456-426614171325';
const BASE = `/api/semantic-models/${MODEL_ID}`;
const MARKER = 'query_marker_http_1325';
const SQL = `SELECT c.customer_id, c.name FROM public.customers c WHERE c.region <> '${MARKER}'`;
const SHOP = { key: 'shop', connectionId: 'c0a80101-0000-4000-8000-000000000001', connectionName: 'Shop', dbType: 'postgresql', databaseName: 'db' };
const CRM = { connectionId: 'c0a80101-0000-4000-8000-000000000002', database: 'crm' };
const RESULT = [
  { name: 'customer_id', dataType: 'text' },
  { name: 'name', dataType: 'text' },
];
const fragment = { name: 'crm_customers', source: SQL, primary_key: ['customer_id'], fields: RESULT.map((c) => typed(c.name, c.dataType)) };

const ROUTES = {
  test: { url: '/dataset-queries/test', body: { sql: SQL }, ok: 200 },
  draft: { url: '/dataset-queries/draft', body: { request: `Customers ${MARKER}` }, ok: 200 },
  'from-query': { url: '/elements/from-query', body: { sql: SQL, name: 'crm_customers', primaryKey: ['customer_id'] }, ok: 201 },
  check: { url: '/elements/check', body: { kind: 'dataset', fragment }, ok: 200 },
} as const;
type Route = keyof typeof ROUTES;
const ALL = Object.keys(ROUTES) as Route[];
const WITH_SOURCE_KEYS: Route[] = ['test', 'draft', 'from-query'];

describe('A connection for a dataset query (HTTP, #1325)', () => {
  let context: TestContext;
  let user: TestUser;
  let fake: any;
  let llm: ReturnType<typeof fakeSuggestLlm>;
  let discovery: Record<string, jest.SpyInstance>;
  let connections: any[];
  let logged: unknown[];

  const post = (route: Route, extra: object = {}, ifMatch = '"1"') =>
    request(context.app.getHttpServer())
      .post(`${BASE}${ROUTES[route].url}`)
      .set(authHeader(user.accessToken))
      .set('If-Match', ifMatch)
      .send({ ...ROUTES[route].body, ...extra });
  const work = () => Object.values(discovery).reduce((n, spy) => n + spy.mock.calls.length, 0) + llm.prompts.length;
  /** The rows of the elements the model already has are made on first use; a new one would show. */
  const snapshot = () => JSON.stringify([fake.models, fake.elements.filter((e: any) => e.key.startsWith('crm_customers'))]);
  const withoutConnectionsRead = async () => {
    const stored: any = await context.prismaMock.user.findUnique({ where: { id: user.id } } as any);
    for (const ur of stored.userRoles) ur.role.rolePermissions = ur.role.rolePermissions.filter((rp: any) => rp.permission.name !== 'connections:read');
  };

  beforeAll(async () => {
    process.env.ENCRYPTION_KEY = randomUUID().replace(/-/g, '');
    context = await createTestApp({ useMockDatabase: true });
  });
  afterAll(() => closeTestApp(context));

  beforeEach(async () => {
    resetPrismaMock();
    setupBaseMocks();
    jest.restoreAllMocks();
    await context.app.get(DatasetQueryTestService).limiter.reset();
    await context.app.get(DatasetQueryDraftService).limiter.reset();

    fake = createFakePrisma();
    await fake.semanticModel.create({
      data: { id: MODEL_ID, name: 'shop', model: authoringDocument(), modelVersion: 1, connectionId: SHOP.connectionId, databaseName: 'db', connection: { dbType: 'postgresql' }, sources: [{ key: 'shop', connectionId: SHOP.connectionId, databaseName: 'db', connection: { name: 'Shop', dbType: 'postgresql' } }] },
    });
    const mock = context.prismaMock as any;
    for (const name of ['semanticModel', 'semanticModelElement', 'auditEvent']) {
      for (const [method, impl] of Object.entries(fake[name])) if (typeof impl === 'function') mock[name][method].mockImplementation(impl);
    }
    mock.$transaction.mockImplementation((fn: any) => fake.$transaction(fn));
    mock.ontology.findMany.mockResolvedValue([]);
    mock.dataImport.findFirst.mockResolvedValue(null);
    mock.llmTrace.create.mockResolvedValue({ id: 'trace-1' });
    connections = [{ id: CRM.connectionId, name: 'CRM', dbType: 'postgresql', lastTestResult: true }];
    mock.dataConnection.findUnique.mockImplementation(async ({ where }: any) => connections.find((c) => c.id === where.id) ?? null);
    mock.dataConnection.findMany.mockImplementation(async ({ where }: any) => {
      const { id } = where.AND ? where.AND[0] : where;
      const ids = typeof id === 'string' ? [id] : id.in;
      return connections.filter((c) => ids.includes(c.id));
    });

    logged = [];
    for (const level of ['log', 'warn', 'error', 'debug', 'verbose'] as const) {
      jest.spyOn(Logger.prototype, level).mockImplementation((...args: unknown[]) => void logged.push(args));
    }
    const session = {
      readOnlySession: true,
      describe: jest.fn(async () => RESULT),
      query: jest.fn(async (sql: string) => {
        if (sql.includes('HAVING COUNT(*) > 1') || sql.includes(' IS NULL')) return { columns: ['n'], rows: [], rowCount: 0, truncated: false };
        if (sql.startsWith('SELECT COUNT(*)')) return { columns: ['n'], rows: [['1']], rowCount: 1, truncated: false };
        return { columns: RESULT.map((c) => c.name), rows: [['c1', 'Ana']], rowCount: 1, truncated: false };
      }),
      close: jest.fn(async () => undefined),
    };
    const spy = (name: string, impl: (...args: any[]) => any) => jest.spyOn(DiscoveryService.prototype, name as any).mockImplementation(impl as any) as any;
    discovery = {
      supportsCatalog: spy('supportsCatalog', async () => true),
      listTableAccess: spy('listTableAccess', async (_c, _d, tables: any[]) => tables.map((t) => ({ ...t, readable: true, unreadableColumns: [] }))),
      listSchemas: spy('listSchemas', async () => ({ data: [{ name: 'public' }] })),
      listTables: spy('listTables', async () => ({ data: [{ name: 'customers', type: 'TABLE' }] })),
      listColumns: spy('listColumns', async () => ({ data: RESULT.map((c) => ({ ...c, isNullable: true, isPrimaryKey: false })) })),
      getForeignKeys: spy('getForeignKeys', async () => ({ data: [] })),
      listUniqueConstraints: spy('listUniqueConstraints', async () => ({ data: [] })),
      canWriteTables: spy('canWriteTables', async () => false),
      openReadOnlySession: spy('openReadOnlySession', async () => session),
    };
    jest.spyOn(SemanticModelSourcesService.prototype, 'sourcesOf').mockImplementation(async () => [SHOP] as any);
    jest.spyOn(SystemSettingsService.prototype, 'getSettings').mockImplementation(async () => ({ semanticModel: { queryDatasets: {} }, dataAgent: {} }) as any);
    llm = fakeSuggestLlm(() => ({ sql: SQL, explanation: 'One row each.', write_requested: false }));
    jest.spyOn(context.app.get(AgentService), 'resolveAgentConfig').mockResolvedValue({ provider: 'openai', agentConfig: undefined } as any);
    jest.spyOn(context.app.get(LlmService) as any, 'resolveSemanticModelPhaseConfig').mockResolvedValue({ config: {}, info: { model: 'gpt-test' } } as never);
    jest.spyOn(context.app.get(LlmService), 'getChatModel').mockImplementation(async () => llm.llm);
    user = await createMockContributorUser(context);
  });

  afterEach(() => {
    expect(JSON.stringify([logged, fake.audits])).not.toContain(MARKER);
  });

  it.each(ALL)('%s: works on a connection the model does not have, in that connection only', async (route) => {
    const before = snapshot();
    const res = await post(route, { datasetSource: CRM });
    expect([res.status, res.body.code]).toEqual([ROUTES[route].ok, undefined]);
    for (const name of ['listTableAccess', 'openReadOnlySession', 'listTables', 'listColumns']) {
      for (const call of discovery[name].mock.calls) expect(call.slice(0, 2)).toEqual([CRM.connectionId, 'crm']);
    }
    if (route !== 'from-query') expect(snapshot()).toBe(before);
    expect(JSON.stringify(res.body)).not.toContain(CRM.connectionId);
  });

  it('from-query: stores the dataset with the key of the new source, and audits the source', async () => {
    const res = await post('from-query', { datasetSource: CRM }).expect(201);
    const def = fake.models[0].model.semantic_model[0];
    const stored = def.datasets.find((d: any) => d.name === 'crm_customers');
    expect(statedSourceKeys(stored)).toEqual(statedSourceKeys(res.body.data.fragment));
    expect(statedSourceKeys(stored)).not.toEqual(['shop']);
    expect(JSON.stringify(fake.models[0].model)).not.toContain(CRM.connectionId);
    expect(fake.audits.at(-1)).toMatchObject({ action: 'semantic_model.element_created', actorUserId: user.id, meta: { sourcesAdded: [expect.objectContaining({ connectionId: CRM.connectionId })] } });
  });

  it.each(ALL)('%s: 403 for a connection without connections:read, before anything is read or run; a key needs no more', async (route) => {
    await withoutConnectionsRead();
    const before = snapshot();
    await post(route, { datasetSource: CRM }).expect(403);
    await post(route, { datasetSource: { connectionId: SHOP.connectionId, database: 'db' } }).expect(403);
    expect(work()).toBe(0);
    expect(context.prismaMock.dataConnection.findUnique).not.toHaveBeenCalled();
    expect(context.prismaMock.dataConnection.findMany).not.toHaveBeenCalled();
    expect(fake.audits).toEqual([]);
    expect(snapshot()).toBe(before);
    await post(route, { datasetSource: { sourceKey: 'shop' } }).expect(ROUTES[route].ok);
  });

  it.each(WITH_SOURCE_KEYS)('%s: 400 for sourceKeys and datasetSource together; an empty list is no choice', async (route) => {
    for (const datasetSource of [CRM, { sourceKey: 'shop' }]) await post(route, { sourceKeys: ['shop'], datasetSource }).expect(400);
    expect(work()).toBe(0);
    await post(route, { sourceKeys: [], datasetSource: CRM }).expect(ROUTES[route].ok);
  });

  it.each(ALL)('%s: 400 for a malformed or unknown source, 404 and 422 for a connection that cannot be used', async (route) => {
    const before = snapshot();
    for (const datasetSource of [{ connectionId: CRM.connectionId }, { ...CRM, sourceKey: 'shop' }, { connectionId: 'x', database: 'crm' }]) await post(route, { datasetSource }).expect(400);
    expect((await post(route, { datasetSource: { sourceKey: 'nope' } }).expect(400)).body.code).toBe('UNKNOWN_SOURCE');
    await post(route, { datasetSource: { connectionId: randomUUID(), database: 'crm' } }).expect(404);
    connections[0].lastTestResult = false;
    expect((await post(route, { datasetSource: CRM }).expect(422)).body).toMatchObject({ code: 'SOURCE_NOT_DISCOVERABLE', details: { connectionId: CRM.connectionId, reason: 'not_tested' } });
    expect(work()).toBe(0);
    expect(snapshot()).toBe(before);
  });

  it('POST elements still refuses a connection for a query dataset, and says where to send it', async () => {
    const before = snapshot();
    const res = await request(context.app.getHttpServer())
      .post(`${BASE}/elements`)
      .set(authHeader(user.accessToken))
      .set('If-Match', '"1"')
      .send({ kind: 'dataset', fragment, datasetSource: CRM })
      .expect(422);
    expect(res.body.code).toBe('QUERY_DATASET_SOURCE_NOT_ALLOWED');
    expect(res.body.message).toContain('elements/from-query');
    expect(work()).toBe(0);
    expect(snapshot()).toBe(before);
  });

  it('from-query: the same query on another connection is another dataset; on the same one it is 409, before anything runs', async () => {
    await post('from-query', { name: 'crm_customers_own' }).expect(201);
    const second = await post('from-query', { datasetSource: CRM }, '"2"').expect(201);
    expect(second.body.data.fragment.source).toBe(SQL);
    const datasets = fake.models[0].model.semantic_model[0].datasets.filter((d: any) => d.source === SQL);
    expect(datasets.map((d: any) => statedSourceKeys(d))).toEqual([['shop'], statedSourceKeys(second.body.data.fragment)]);

    const calls = work();
    const before = snapshot();
    const [own, key] = [datasets[0], statedSourceKeys(datasets[1])[0]];
    jest.spyOn(SemanticModelSourcesService.prototype, 'sourcesOf').mockImplementation(async () => [SHOP, { ...CRM, key, connectionName: 'CRM', databaseName: 'crm', dbType: 'postgresql' }] as any);
    for (const [extra, taken] of [
      [{ datasetSource: CRM }, 'crm_customers'],
      [{ datasetSource: { sourceKey: key } }, 'crm_customers'],
      [{ sourceKeys: [key] }, 'crm_customers'],
      [{ datasetSource: { sourceKey: 'shop' } }, own.name],
      [{ sourceKeys: ['shop'] }, own.name],
    ] as const) {
      const res = await post('from-query', { name: 'crm_customers_3', sql: `-- again\n${SQL};`, ...extra }, '"3"').expect(409);
      expect(res.body).toMatchObject({ code: 'ELEMENT_EXISTS', details: { kind: 'dataset', key: taken, pointer: '/source' } });
    }
    expect(work()).toBe(calls);
    expect(snapshot()).toBe(before);
  });

  it('from-query: 409 for a stale version, before anything runs', async () => {
    expect((await post('from-query', { datasetSource: CRM }, '"9"').expect(409)).body.code).toBe('MODEL_VERSION_STALE');
    expect(work()).toBe(0);
  });
});
