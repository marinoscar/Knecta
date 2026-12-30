/**
 * #647: the HTTP contract of naming the source of a table on `GET
 * tables/available`, `POST elements/from-table`, `POST elements/check` and
 * `POST elements`: every refusal, and a single-source model answered as before.
 * The real services run on an in-memory store; catalog calls are stubbed. A
 * real transaction is covered by the pg specs.
 */
import request from 'supertest';
import { randomBytes } from 'crypto';
import { TestContext, createTestApp, closeTestApp } from './helpers/test-app.helper';
import { resetPrismaMock } from './mocks/prisma.mock';
import { setupBaseMocks } from './fixtures/mock-setup.helper';
import { createMockContributorUser, authHeader } from './helpers/auth-mock.helper';
import { createFakePrisma } from '../src/semantic-models/elements/__tests__/fake-prisma';
import { authoringDocument, returnsDataset, returnsToOrders } from '../src/semantic-models/elements/__tests__/authoring-fixtures';
import { expr } from '../src/semantic-models/elements/__tests__/fixtures';
import { DiscoveryService } from '../src/discovery/discovery.service';
import { AuthoringTablesService } from '../src/semantic-models/authoring-tables/authoring-tables.service';
import { SemanticModelElementsService } from '../src/semantic-models/elements/semantic-model-elements.service';
import { statedSourceKey } from '../src/semantic-models/sources/dataset-source';

const MODEL_ID = '123e4567-e89b-12d3-a456-426614174647';
const SHOP = 'c0a80101-0000-4000-8000-000000000647';
const LAKE = 'c0a80101-0000-4000-8000-000000000648';
const UNTESTED = 'c0a80101-0000-4000-8000-000000000649';
const MISSING = 'c0a80101-0000-4000-8000-000000000650';
const CONNECTIONS: Record<string, any> = {
  [SHOP]: { id: SHOP, name: 'shop', dbType: 'postgresql', lastTestResult: true },
  [LAKE]: { id: LAKE, name: 'lake', dbType: 'postgresql', lastTestResult: true },
  [UNTESTED]: { id: UNTESTED, name: 'untested', dbType: 'postgresql', lastTestResult: null },
};

const column = (name: string, dataType = 'integer') => ({ name, dataType, nativeType: dataType, isNullable: true, isPrimaryKey: name === 'return_id' });
const sourceRow = (key: string, connectionId: string, databaseName: string) => ({
  key,
  connectionId,
  databaseName,
  connection: { name: key, dbType: 'postgresql' },
});

describe('Source of a table on the authoring routes (Integration, #647)', () => {
  let context: TestContext;
  let store: any;
  let token: string;
  let userId: string;
  const catalog: Record<string, jest.SpyInstance> = {};

  const base = `/api/semantic-models/${MODEL_ID}`;
  const server = () => context.app.getHttpServer();
  const get = (query: string) => request(server()).get(`${base}/tables/available${query}`).set(authHeader(token));
  const post = (path: string, body: object, ifMatch?: string) => {
    const r = request(server()).post(`${base}/${path}`).set(authHeader(token));
    return (ifMatch ? r.set('If-Match', ifMatch) : r).send(body);
  };
  const connectionForm = (connectionId: string, database = 'lake') => ({ connectionId, database });
  const query = (choice: Record<string, string>) => `?${new URLSearchParams(choice).toString()}`;

  /** The four routes that take a source, each with the source in its own place. */
  const ROUTES: Array<[string, (choice: any) => request.Test]> = [
    ['tables/available', (c) => get(query(c))],
    ['elements/from-table', (c) => post('elements/from-table', { table: 'public.returns', ...c })],
    ['elements/check', (c) => post('elements/check', { kind: 'dataset', fragment: returnsDataset(), run: false, datasetSource: c })],
    ['POST elements', (c) => post('elements', { kind: 'dataset', fragment: returnsDataset(), datasetSource: c }, '1')],
  ];

  const model = () => store.models[0];
  const snapshot = () => JSON.stringify([store.models, store.elements, store.sources, store.audits]);
  const codeOf = (res: request.Response) => [res.status, res.body.code];
  const warehouseConnections = () =>
    new Set(Object.entries(catalog).filter(([m]) => m !== 'supportsCatalog').flatMap(([, s]) => s.mock.calls.map((c: unknown[]) => c[0])));

  const withSources = async (...rows: ReturnType<typeof sourceRow>[]) => {
    await store.semanticModel.create({
      data: { id: MODEL_ID, name: 'shop', model: authoringDocument(), modelVersion: 1, sources: rows },
    });
    // The review rows exist, so that no route creates them while it is refused
    await context.module.get(SemanticModelElementsService).ensureRows(MODEL_ID);
  };
  const one = () => withSources(sourceRow('shop', SHOP, 'db'));
  const two = () => withSources(sourceRow('shop', SHOP, 'db'), sourceRow('lake', LAKE, 'lake'));

  beforeAll(async () => {
    process.env.ENCRYPTION_KEY = randomBytes(32).toString('base64');
    context = await createTestApp({ useMockDatabase: true });
    const discovery: any = context.module.get(DiscoveryService);
    for (const m of ['supportsCatalog', 'listSchemas', 'listTables', 'listColumns', 'getTableComment', 'listUniqueConstraints', 'getForeignKeys', 'listTableAccess']) {
      catalog[m] = jest.spyOn(discovery, m);
    }
  });

  afterAll(async () => {
    await closeTestApp(context);
  });

  beforeEach(async () => {
    resetPrismaMock();
    setupBaseMocks();
    const tables = context.module.get(AuthoringTablesService);
    await tables.listLimiter.reset();
    await tables.fromTableLimiter.reset();
    for (const spy of Object.values(catalog)) spy.mockReset();
    catalog.supportsCatalog.mockResolvedValue(true);
    catalog.listSchemas.mockResolvedValue({ data: [{ name: 'public' }] });
    catalog.listTables.mockResolvedValue({ data: ['customers', 'orders', 'notes', 'returns'].map((name) => ({ name, type: 'TABLE' })) });
    catalog.listColumns.mockResolvedValue({ data: [column('return_id'), column('order_id'), column('reason', 'text')] });
    catalog.getTableComment.mockResolvedValue({ data: null });
    catalog.listUniqueConstraints.mockResolvedValue({ data: [] });
    catalog.getForeignKeys.mockResolvedValue({ data: [] });
    catalog.listTableAccess.mockResolvedValue([]);

    store = createFakePrisma();
    for (const t of ['semanticModel', 'semanticModelSource', 'semanticModelElement', 'semanticModelRun', 'auditEvent'] as const) {
      for (const op of Object.keys(store[t])) {
        if (typeof store[t][op] === 'function') (context.prismaMock as any)[t][op]?.mockImplementation?.((args: any) => store[t][op](args));
      }
    }
    (context.prismaMock.$transaction as jest.Mock).mockImplementation(async (fn: any) => store.$transaction(fn));
    (context.prismaMock.dataConnection.findUnique as jest.Mock).mockImplementation(async ({ where }: any) => CONNECTIONS[where.id] ?? null);
    (context.prismaMock.dataConnection.findMany as jest.Mock).mockImplementation(async ({ where }: any) =>
      [(where.AND ? where.AND[0] : where).id].flatMap((id: any) => (typeof id === 'string' ? [id] : id.in)).flatMap((id: string) => CONNECTIONS[id] ?? []),
    );
    (context.prismaMock.dataImport.findFirst as jest.Mock).mockResolvedValue(null);
    const user = await createMockContributorUser(context);
    token = user.accessToken;
    userId = user.id;
  });

  const withoutConnectionsRead = async () => {
    const stored: any = await context.prismaMock.user.findUnique({ where: { id: userId } } as any);
    for (const ur of stored.userRoles) {
      ur.role.rolePermissions = ur.role.rolePermissions.filter((rp: any) => rp.permission.name !== 'connections:read');
    }
  };

  describe.each(ROUTES)('%s', (_name, send) => {
    it('400 UNKNOWN_SOURCE for a key the model does not have', async () => {
      await one();
      const before = snapshot();
      const res = await send({ sourceKey: 'nope' });
      expect(codeOf(res)).toEqual([400, 'UNKNOWN_SOURCE']);
      expect(res.body.details).toEqual({ keys: ['nope'] });
      expect(snapshot()).toBe(before);
      expect(warehouseConnections()).toEqual(new Set());
    });

    it('403 for a connection without connections:read, and not for a sourceKey', async () => {
      await one();
      await withoutConnectionsRead();
      const before = snapshot();
      expect((await send(connectionForm(LAKE))).status).toBe(403);
      expect(snapshot()).toBe(before);
      expect(warehouseConnections()).toEqual(new Set());
      expect((await send({ sourceKey: 'shop' })).status).toBeLessThan(300);
    });

    it('404 for a connection that does not exist', async () => {
      await one();
      const before = snapshot();
      expect((await send(connectionForm(MISSING))).status).toBe(404);
      expect(snapshot()).toBe(before);
    });

    it('422 SOURCE_NOT_DISCOVERABLE for a connection that was never tested', async () => {
      await one();
      const before = snapshot();
      const res = await send(connectionForm(UNTESTED));
      expect(codeOf(res)).toEqual([422, 'SOURCE_NOT_DISCOVERABLE']);
      expect(res.body.details).toEqual({ connectionId: UNTESTED, reason: 'not_tested' });
      expect(snapshot()).toBe(before);
      expect(warehouseConnections()).toEqual(new Set());
    });

    it('400 for both forms at once', async () => {
      await one();
      expect((await send({ sourceKey: 'shop', ...connectionForm(LAKE) })).status).toBe(400);
    });

    it('400 for a connection without its database, or a database alone', async () => {
      await one();
      expect((await send({ connectionId: LAKE })).status).toBe(400);
      expect((await send({ database: 'lake' })).status).toBe(400);
    });
  });

  describe('a source the model does not have yet', () => {
    it('is read by the list, the fragment and the check, and stored by none of them', async () => {
      await one();
      const before = snapshot();
      await get(query(connectionForm(LAKE))).expect(200);
      const built = await post('elements/from-table', { table: 'public.returns', ...connectionForm(LAKE) }).expect(200);
      expect(built.body.data.fragment.source).toBe('lake.public.returns');
      expect(statedSourceKey(built.body.data.fragment)).toBe('lake');
      const checked = await post('elements/check', {
        kind: 'dataset',
        fragment: built.body.data.fragment,
        datasetSource: connectionForm(LAKE),
      }).expect(200);
      expect(checked.body.data).toMatchObject({ valid: true, check: { status: 'passed' } });
      expect(warehouseConnections()).toEqual(new Set([LAKE]));
      expect([store.sources.length, store.models[0].modelVersion]).toEqual([1, 1]);
      expect(store.sources.map((s: any) => s.key)).toEqual(['shop']);
      expect(JSON.parse(snapshot())[0]).toEqual(JSON.parse(before)[0]);
    });

    it('is added by the create, and a third one after it', async () => {
      await one();
      await post('elements', { kind: 'dataset', fragment: returnsDataset({ source: 'lake.public.returns' }), datasetSource: connectionForm(LAKE) }, '1').expect(201);
      await post('elements', { kind: 'dataset', fragment: returnsDataset({ name: 'returns_3', source: 'third.public.returns' }), datasetSource: connectionForm(LAKE, 'third') }, '2').expect(201);
      expect(store.sources.map((s: any) => [s.key, s.connectionId, s.databaseName, s.position])).toEqual([
        ['shop', SHOP, 'db', 0],
        ['lake', LAKE, 'lake', 1],
        ['lake-third', LAKE, 'third', 2],
      ]);
      expect(model().model.semantic_model[0].datasets.map((d: any) => statedSourceKey(d))).toEqual(['shop', 'shop', 'shop', 'lake', 'lake-third']);
    });

    it('stores nothing with a stale version', async () => {
      await one();
      const before = snapshot();
      const res = await post('elements', { kind: 'dataset', fragment: returnsDataset(), datasetSource: connectionForm(LAKE) }, '7');
      expect(codeOf(res)).toEqual([409, 'MODEL_VERSION_STALE']);
      expect(snapshot()).toBe(before);
    });
  });

  describe('422 SOURCE_REQUIRED', () => {
    const nowhere = () => returnsDataset({ source: 'nowhere.public.returns' });
    const unknownKey = () => ({ ...returnsDataset(), custom_extensions: [{ vendor_name: 'COMMON', data: JSON.stringify({ knecta: { source_key: 'gone' } }) }] });

    it.each([
      ['a database that no source covers', nowhere],
      ['a source key the model does not have', unknownKey],
    ])('on check and create for %s, nothing written', async (_what, fragment) => {
      await two();
      const before = snapshot();
      for (const res of [
        await post('elements/check', { kind: 'dataset', fragment: fragment(), run: false }),
        await post('elements/check', { kind: 'relationship', fragment: returnsToOrders(), datasetFragment: fragment(), run: false }),
        await post('elements', { kind: 'dataset', fragment: fragment() }, '1'),
      ]) {
        expect(codeOf(res)).toEqual([422, 'SOURCE_REQUIRED']);
        expect(res.body.details).toEqual({ dataset: 'returns' });
      }
      expect(snapshot()).toBe(before);
    });

    it('is not raised when the database tells', async () => {
      await two();
      await post('elements', { kind: 'dataset', fragment: returnsDataset({ source: 'lake.public.returns' }) }, '1').expect(201);
      expect(statedSourceKey(model().model.semantic_model[0].datasets.at(-1))).toBe('lake');
    });
  });

  describe('400 for datasetSource where it does not apply', () => {
    const datasetSource = { sourceKey: 'shop' };

    it.each([
      ['field', { kind: 'field', dataset: 'orders', fragment: { name: 'x', expression: expr('x') } }],
      ['relationship', { kind: 'relationship', fragment: returnsToOrders() }],
      ['metric', { kind: 'metric', fragment: { name: 'm', expression: expr('COUNT(*)') } }],
    ])('create and check of a %s', async (_kind, body) => {
      await one();
      await post('elements', { ...body, datasetSource }, '1').expect(400);
      await post('elements/check', { ...body, datasetSource }).expect(400);
    });

    it('check of a stored dataset (elementId)', async () => {
      await one();
      const body = { kind: 'dataset', fragment: returnsDataset(), elementId: '7a1b2c3d-0000-4000-8000-000000000001', run: false };
      await post('elements/check', { ...body, datasetSource }).expect(400);
      expect((await post('elements/check', body)).status).toBe(404);
    });
  });

  describe('a model with one source', () => {
    it('answers the same with and without its sourceKey, on the same connection and database, with no source key', async () => {
      await one();
      const calls = () => JSON.stringify(Object.entries(catalog).map(([m, s]) => [m, s.mock.calls]));
      const run = async (choice: object) => {
        for (const spy of Object.values(catalog)) spy.mockClear();
        const list = await get(query(choice as Record<string, string>)).expect(200);
        const built = await post('elements/from-table', { table: 'public.returns', ...choice }).expect(200);
        return { list: list.body.data, built: built.body.data, calls: calls() };
      };
      const without = await run({});
      expect(await run({ sourceKey: 'shop' })).toEqual(without);
      expect(without.built.fragment.source).toBe('db.public.returns');
      expect(statedSourceKey(without.built.fragment)).toBeNull();
      expect(warehouseConnections()).toEqual(new Set([SHOP]));
    });

    it('creates the same dataset with and without datasetSource, with no source key and no new source', async () => {
      await one();
      await post('elements', { kind: 'dataset', fragment: returnsDataset() }, '1').expect(201);
      const without = model().model;
      store.models.length = 0;
      store.elements.length = 0;
      store.sources.length = 0;
      await one();
      await post('elements', { kind: 'dataset', fragment: returnsDataset(), datasetSource: { sourceKey: 'shop' } }, '1').expect(201);
      expect(model().model).toEqual(without);
      expect(model().model.semantic_model[0].datasets.map((d: any) => statedSourceKey(d))).toEqual([null, null, null, null]);
      expect(store.sources).toHaveLength(1);
    });
  });
});
