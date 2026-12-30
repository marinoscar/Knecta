/**
 * SMA.3 (#621): HTTP contract of `GET tables/available` and `POST
 * elements/from-table`: permissions, query and body, every error code, the
 * warnings, the relationships from foreign keys, and that nothing is written
 * and no model is called. Prisma is mocked and the catalog calls of discovery
 * are stubbed; `semantic-model-authoring-tables.pg` reads a real server.
 */
import request from 'supertest';
import { randomBytes } from 'crypto';
import { TestContext, createTestApp, closeTestApp } from './helpers/test-app.helper';
import { resetPrismaMock } from './mocks/prisma.mock';
import { setupBaseMocks } from './fixtures/mock-setup.helper';
import { createMockContributorUser, createMockViewerUser, authHeader } from './helpers/auth-mock.helper';
import { NoWarehouseError, UnityCatalogRequiredError } from '../src/connections/drivers/warehouse-error';
import { DiscoveryService } from '../src/discovery/discovery.service';
import { LlmService } from '../src/llm/llm.service';
import { checkOssieDocument } from '../src/semantic-models/agent/osi/ossie-document';
import { validateAndFixModel } from '../src/semantic-models/agent/validation/structural-validator';
import { AuthoringTablesService } from '../src/semantic-models/authoring-tables/authoring-tables.service';
import { SemanticModelElementsService } from '../src/semantic-models/elements/semantic-model-elements.service';

const MODEL_ID = '123e4567-e89b-12d3-a456-4266141740cc';
const CONNECTION_ID = 'c0a80101-0000-4000-8000-000000000001';

const column = (name: string, dataType = 'integer', extra: Record<string, unknown> = {}) => ({
  name,
  dataType,
  nativeType: dataType,
  isNullable: true,
  isPrimaryKey: false,
  ...extra,
});

const field = (name: string, expression = name) => ({
  name,
  expression: { dialects: [{ dialect: 'ANSI_SQL', expression }] },
});

/** A stored model, in the shape the schema check leaves it. */
const storedModel = () => {
  const raw = {
    semantic_model: [
      {
        name: 'shop',
        datasets: [
          { name: 'customers', source: 'db.public.customers', primary_key: ['customer_id'], fields: [field('customer_id')] },
          { name: 'orders', source: 'db.public.Orders', primary_key: ['order_key'], fields: [field('order_key', 'order_id'), field('customer_id')] },
          { name: 'notes', source: 'db.sales.notes', primary_key: ['note_id'], fields: [field('note_id'), field('return_id')] },
        ],
        relationships: [
          { name: 'orders_to_customers', from: 'orders', to: 'customers', from_columns: ['customer_id'], to_columns: ['customer_id'] },
        ],
      },
    ],
  };
  validateAndFixModel(raw);
  return checkOssieDocument(raw).document as any;
};

const RETURN_COLUMNS = () => [
  column('return_id', 'integer', { isPrimaryKey: true }),
  column('order_id', 'integer', { comment: 'Order of the return' }),
  column('outside_id'),
  column('parent_id'),
  column('code', 'character varying'),
  column('returned_at', 'timestamp with time zone'),
];

const fk = (from: string, fromColumn: string, to: string, toColumn: string) => {
  const [fromSchema, fromTable] = from.split('.');
  const [toSchema, toTable] = to.split('.');
  return { constraintName: `${fromTable}_${fromColumn}_fkey`, fromSchema, fromTable, fromColumns: [fromColumn], toSchema, toTable, toColumns: [toColumn] };
};

const CATALOG_METHODS = ['supportsCatalog', 'listSchemas', 'listTables', 'listColumns', 'getTableComment', 'listUniqueConstraints', 'getForeignKeys'] as const;
/** Calls that would read rows or values of the warehouse. */
const DATA_METHODS = ['getSampleData', 'getColumnStats', 'executeQuery', 'getDistinctColumnValues', 'profileColumnStats', 'getTopColumnValues', 'getTopValuesOfColumns', 'countUniqueColumns', 'getColumnValueOverlap', 'runRelationshipProof'] as const;

describe('Tables of a semantic model (Integration, SMA.3)', () => {
  let context: TestContext;
  let service: AuthoringTablesService;
  const catalog = {} as Record<(typeof CATALOG_METHODS)[number], jest.SpyInstance>;
  let dataCalls: jest.SpyInstance[];
  let llmCalls: jest.SpyInstance[];
  let document: any;
  let tables: Record<string, { name: string; type: 'TABLE' | 'VIEW'; rowCountEstimate?: number }[]>;
  let auth: { Authorization: string };

  const server = () => context.app.getHttpServer();
  const list = (query = '', headers: any = auth) =>
    request(server()).get(`/api/semantic-models/${MODEL_ID}/tables/available${query}`).set(headers);
  const fromTable = (table: unknown, headers: any = auth) =>
    request(server()).post(`/api/semantic-models/${MODEL_ID}/elements/from-table`).set(headers).send({ table } as object);
  const names = (res: request.Response) => res.body.data.items.map((i: any) => i.table);
  const codeOf = (res: request.Response) => [res.status, res.body.code];

  beforeAll(async () => {
    process.env.ENCRYPTION_KEY = randomBytes(32).toString('base64');
    context = await createTestApp({ useMockDatabase: true });
    const discovery: any = context.module.get(DiscoveryService);
    for (const m of CATALOG_METHODS) catalog[m] = jest.spyOn(discovery, m);
    dataCalls = DATA_METHODS.map((m) => jest.spyOn(discovery, m));
    const llm: any = context.module.get(LlmService);
    llmCalls = ['getChatModel', 'getChatModelFromConfig', 'getChatModelForPhase'].map((m) => jest.spyOn(llm, m));
    service = context.module.get(AuthoringTablesService);
  });

  afterAll(async () => {
    await closeTestApp(context);
  });

  beforeEach(async () => {
    resetPrismaMock();
    setupBaseMocks();
    await service.listLimiter.reset();
    await service.fromTableLimiter.reset();
    document = storedModel();
    tables = {
      public: [
        { name: 'Orders', type: 'TABLE', rowCountEstimate: 10 },
        { name: 'customers', type: 'TABLE', rowCountEstimate: 5 },
        { name: 'outside', type: 'TABLE', rowCountEstimate: -1 },
        { name: 'returns', type: 'TABLE', rowCountEstimate: 3 },
        { name: 'returns_v', type: 'VIEW' },
      ],
      sales: [{ name: 'notes', type: 'TABLE' }, { name: 'orders', type: 'TABLE' }],
      empty_one: [],
    };
    for (const spy of [...Object.values(catalog), ...dataCalls, ...llmCalls]) spy.mockReset();
    catalog.supportsCatalog.mockResolvedValue(true);
    catalog.listSchemas.mockImplementation(async () => ({ data: Object.keys(tables).map((name) => ({ name, database: 'db' })) }));
    catalog.listTables.mockImplementation(async (_c: string, _d: string, schema: string) => ({ data: tables[schema] ?? [] }));
    catalog.listColumns.mockImplementation(async (_c: string, _d: string, schema: string) => ({
      data: schema === 'sales' ? [column('id', 'integer', { comment: 'sales id' }), column('at', 'date')] : RETURN_COLUMNS(),
    }));
    catalog.getTableComment.mockResolvedValue({ data: 'Items sent back' });
    catalog.listUniqueConstraints.mockResolvedValue({ data: [['code']] });
    catalog.getForeignKeys.mockImplementation(async (_c: string, _d: string, schema: string) => ({
      data:
        schema === 'public'
          ? [
              fk('public.Orders', 'customer_id', 'public.customers', 'customer_id'),
              fk('public.returns', 'order_id', 'public.Orders', 'order_id'),
              fk('public.returns', 'outside_id', 'public.outside', 'outside_id'),
              fk('public.returns', 'parent_id', 'public.returns', 'return_id'),
            ]
          : [fk('sales.notes', 'return_id', 'public.returns', 'return_id')],
    }));
    (context.prismaMock.semanticModel.findUnique as jest.Mock).mockImplementation(async ({ where }: any) =>
      where.id === MODEL_ID
        ? { id: MODEL_ID, model: document, sources: [{ key: 'shop', connectionId: CONNECTION_ID, databaseName: 'db', connection: { name: 'shop', dbType: 'postgresql' } }] }
        : null,
    );
    auth = authHeader((await createMockContributorUser(context)).accessToken);
  });

  /** Neither route writes a row, writes an audit entry, reads warehouse rows or calls a model. */
  afterEach(() => {
    const prisma = context.prismaMock;
    for (const table of ['semanticModel', 'semanticModelElement', 'semanticModelRun', 'auditEvent'] as const) {
      for (const op of ['create', 'createMany', 'update', 'updateMany', 'upsert', 'delete', 'deleteMany']) {
        if (prisma[table]?.[op]) expect(prisma[table][op]).not.toHaveBeenCalled();
      }
    }
    for (const spy of [...dataCalls, ...llmCalls]) expect(spy).not.toHaveBeenCalled();
  });

  describe('permissions', () => {
    it('401 without a token on both routes', async () => {
      await list('', {}).expect(401);
      await fromTable('public.returns', {}).expect(401);
      expect(catalog.listSchemas).not.toHaveBeenCalled();
    });

    it('403 without semantic_models:write on both routes', async () => {
      const viewer = authHeader((await createMockViewerUser(context)).accessToken);
      await list('', viewer).expect(403);
      await fromTable('public.returns', viewer).expect(403);
      expect(catalog.listSchemas).not.toHaveBeenCalled();
    });
  });

  // SCE.10: not verified on a real workspace
  describe('a warehouse that does not run, a workspace without Unity Catalog', () => {
    it.each([
      [new NoWarehouseError(), 503, 'CATALOG_UNAVAILABLE', 'no_warehouse'],
      [new UnityCatalogRequiredError(), 422, 'SOURCE_NOT_DISCOVERABLE', 'unity_catalog_required'],
    ])('%s: both routes answer %d', async (error, status, code, reason) => {
      catalog.listSchemas.mockRejectedValue(error);
      for (const res of [await list(), await fromTable('public.returns')]) {
        expect(codeOf(res)).toEqual([status, code]);
        expect(JSON.stringify(res.body)).toContain(reason);
      }
    });
  });

  describe('GET tables/available', () => {
    it('lists the first schema the model uses, without its datasets, and marks the schemas in use', async () => {
      const res = await list().expect(200);
      expect(res.body.data).toEqual({
        schemas: [
          { name: 'public', inModel: true },
          { name: 'sales', inModel: true },
          { name: 'empty_one', inModel: false },
        ],
        schema: 'public',
        // `db.public.Orders` is the table `Orders`; an estimate of -1 is none
        items: [
          { schema: 'public', table: 'outside', type: 'TABLE' },
          { schema: 'public', table: 'returns', type: 'TABLE', rowCountEstimate: 3 },
          { schema: 'public', table: 'returns_v', type: 'VIEW' },
        ],
        total: 3,
        page: 1,
        pageSize: 50,
        totalPages: 1,
        // #676: the database that was read, for a table name that needs it, and whether the source fixes it
        database: 'db',
        databaseFixed: true,
      });
    });

    it('treats an empty schema and q as none', async () => {
      expect(names(await list('?schema=&q=').expect(200))).toEqual(['outside', 'returns', 'returns_v']);
    });

    it('takes the schema without letter case and leaves out only the table of that schema', async () => {
      const res = await list('?schema=SALES').expect(200);
      expect(res.body.data.schema).toBe('sales');
      expect(names(res)).toEqual(['orders']);
    });

    it('searches by name without letter case and pages the matches', async () => {
      const res = await list('?q=RET&page=2&pageSize=1').expect(200);
      expect(res.body.data.total).toBe(2);
      expect(names(res)).toEqual(['returns_v']);
      const past = await list('?page=9').expect(200);
      expect(past.body.data).toMatchObject({ items: [], total: 3 });
    });

    it('gives 50 per page by default', async () => {
      tables.public = Array.from({ length: 60 }, (_, i) => ({ name: `t${i}`, type: 'TABLE' as const }));
      const res = await list().expect(200);
      expect(res.body.data.items).toHaveLength(50);
      expect(res.body.data.total).toBe(60);
    });

    it('answers an empty schema and a database without schemas with no items', async () => {
      expect((await list('?schema=empty_one').expect(200)).body.data).toMatchObject({ schema: 'empty_one', items: [], total: 0 });
      tables = {};
      // (#676: with the database that was read, and whether the source fixes it)
      expect((await list().expect(200)).body.data).toEqual({ schemas: [], schema: null, items: [], total: 0, page: 1, pageSize: 50, totalPages: 0, database: 'db', databaseFixed: true });
    });

    it('404 SCHEMA_NOT_FOUND for a schema the database does not have', async () => {
      expect(codeOf(await list('?schema=nope'))).toEqual([404, 'SCHEMA_NOT_FOUND']);
    });

    it('400 for a bad page or page size', async () => {
      await list('?pageSize=101').expect(400);
      await list('?pageSize=0').expect(400);
      await list('?page=0').expect(400);
      expect(catalog.listSchemas).not.toHaveBeenCalled();
    });

    it('503 CATALOG_UNAVAILABLE when the schemas or the tables cannot be read', async () => {
      catalog.listTables.mockRejectedValue(new Error('permission denied for schema public'));
      const denied = await list();
      expect(codeOf(denied)).toEqual([503, 'CATALOG_UNAVAILABLE']);
      expect(denied.body.details).toEqual({ reason: 'permission_denied' });
      catalog.listSchemas.mockRejectedValue(new Error('connect ECONNREFUSED 10.0.0.1:5432'));
      const down = await list();
      expect(codeOf(down)).toEqual([503, 'CATALOG_UNAVAILABLE']);
      expect(JSON.stringify(down.body)).not.toContain('ECONNREFUSED');
    });
  });

  describe('POST elements/from-table', () => {
    it('returns the dataset of the table with no warning', async () => {
      const res = await fromTable('public.returns').expect(200);
      const { fragment, warnings } = res.body.data;
      expect(warnings).toEqual([]);
      expect(fragment).toMatchObject({
        name: 'returns',
        source: 'db.public.returns',
        primary_key: ['return_id'],
        unique_keys: [['code']],
        description: 'Items sent back',
      });
      expect(fragment.fields.map((f: any) => f.name)).toEqual(RETURN_COLUMNS().map((c) => c.name));
      expect(fragment.fields[1].description).toBe('Order of the return');
      expect(fragment.fields[5].dimension).toEqual({ is_time: true });
    });

    it('returns the foreign keys in both directions, only between the new dataset and the model', async () => {
      const { relationships } = (await fromTable('public.returns').expect(200)).body.data;
      expect(relationships.map((r: any) => r.source)).toEqual(['foreign_key', 'foreign_key']);
      expect(relationships.map((r: any) => [r.fragment.from, r.fragment.from_columns, r.fragment.to, r.fragment.to_columns])).toEqual([
        ['returns', ['order_id'], 'orders', ['order_key']],
        ['notes', ['return_id'], 'returns', ['return_id']],
      ]);
      // Both the table's schema and each schema of the model are read for keys, once
      expect(catalog.getForeignKeys.mock.calls.map((c) => c[2]).sort()).toEqual(['public', 'sales']);
    });

    it('gives a fragment that is stored unchanged when inserted in the model with its relationships', async () => {
      const { fragment, relationships } = (await fromTable('public.returns').expect(200)).body.data;
      const doc = storedModel();
      doc.semantic_model[0].datasets.push(fragment);
      doc.semantic_model[0].relationships.push(...relationships.map((r: any) => r.fragment));
      const elements = context.module.get(SemanticModelElementsService);
      const checked: any = elements.checkForStore(MODEL_ID, doc, 'adding a dataset');
      const stored = checked.document.semantic_model[0];
      expect(stored.datasets.find((d: any) => d.name === 'returns')).toEqual(fragment);
      expect(stored.relationships.map((r: any) => r.name)).toEqual(doc.semantic_model[0].relationships.map((r: any) => r.name));
    });

    it('accepts a table with no key and no comment, and passes the store check', async () => {
      catalog.listColumns.mockResolvedValue({ data: [column('a'), column('b', 'text')] });
      catalog.getTableComment.mockResolvedValue({ data: null });
      catalog.listUniqueConstraints.mockResolvedValue({ data: [] });
      const { fragment, warnings } = (await fromTable('public.outside').expect(200)).body.data;
      expect(warnings).toEqual([]);
      expect(fragment.description).toBeUndefined();
      const doc = storedModel();
      doc.semantic_model[0].datasets.push(fragment);
      expect(() => context.module.get(SemanticModelElementsService).checkForStore(MODEL_ID, doc, 'adding a dataset')).not.toThrow();
    });

    it('takes the table without letter case and prefixes the schema when the name is taken', async () => {
      const { fragment } = (await fromTable('SALES.ORDERS').expect(200)).body.data;
      expect(fragment).toMatchObject({ name: 'sales_orders', source: 'db.sales.orders' });
      expect(catalog.listColumns).toHaveBeenCalledWith(CONNECTION_ID, 'db', 'sales', 'orders');
    });

    it('409 TABLE_IN_MODEL, ignoring letter case, before the catalog is read', async () => {
      expect(codeOf(await fromTable('public.orders'))).toEqual([409, 'TABLE_IN_MODEL']);
      expect(codeOf(await fromTable('Sales.Notes'))).toEqual([409, 'TABLE_IN_MODEL']);
      expect(catalog.listSchemas).not.toHaveBeenCalled();
    });

    it('404 TABLE_NOT_FOUND for an unknown table or schema', async () => {
      expect(codeOf(await fromTable('public.nope'))).toEqual([404, 'TABLE_NOT_FOUND']);
      expect(codeOf(await fromTable('nope.returns'))).toEqual([404, 'TABLE_NOT_FOUND']);
      expect(catalog.listColumns).not.toHaveBeenCalled();
    });

    it('400 for a table that is not schema.table, or a body with anything else', async () => {
      await fromTable('returns').expect(400);
      await fromTable('.returns').expect(400);
      await fromTable(undefined).expect(400);
      await request(server())
        .post(`/api/semantic-models/${MODEL_ID}/elements/from-table`)
        .set(auth)
        .send({ table: 'public.returns', sample: true })
        .expect(400);
      expect(catalog.listSchemas).not.toHaveBeenCalled();
    });

    it('503 CATALOG_UNAVAILABLE when the columns cannot be read or none is listed', async () => {
      catalog.listColumns.mockRejectedValue(new Error('timeout'));
      expect(codeOf(await fromTable('public.returns'))).toEqual([503, 'CATALOG_UNAVAILABLE']);
      catalog.listColumns.mockResolvedValue({ data: [] });
      const none = await fromTable('public.returns');
      expect(codeOf(none)).toEqual([503, 'CATALOG_UNAVAILABLE']);
      expect(none.body.details).toEqual({ reason: 'columns_not_listed' });
    });

    it('503 CATALOG_UNAVAILABLE when the tables of the schema cannot be listed', async () => {
      catalog.listTables.mockRejectedValue(new Error('down'));
      expect(codeOf(await fromTable('public.returns'))).toEqual([503, 'CATALOG_UNAVAILABLE']);
    });

    it('warns, and still answers, when keys and comments cannot be read', async () => {
      catalog.getTableComment.mockRejectedValue(new Error('no'));
      catalog.listUniqueConstraints.mockRejectedValue(new Error('no'));
      catalog.getForeignKeys.mockRejectedValue(new Error('no'));
      const res = await fromTable('public.returns').expect(200);
      const { fragment, warnings, relationships } = res.body.data;
      expect(warnings.map((w: any) => w.code)).toEqual(['table_comment_unreadable', 'unique_keys_unreadable', 'foreign_keys_unreadable']);
      expect(warnings.every((w: any) => typeof w.message === 'string' && w.message.length > 0)).toBe(true);
      expect(fragment.description).toBeUndefined();
      expect(fragment.unique_keys).toBeUndefined();
      expect(relationships).toEqual([]);
    });

    it('keeps the keys it could read and warns when one schema cannot be read', async () => {
      const read = catalog.getForeignKeys.getMockImplementation()!;
      catalog.getForeignKeys.mockImplementation(async (c: string, d: string, schema: string) => {
        if (schema === 'sales') throw new Error('permission denied');
        return read(c, d, schema);
      });
      const { warnings, relationships } = (await fromTable('public.returns').expect(200)).body.data;
      expect(warnings.map((w: any) => w.code)).toEqual(['foreign_keys_unreadable']);
      expect(relationships.map((r: any) => r.fragment.to)).toEqual(['orders']);
    });
  });

  describe('the model and the connection', () => {
    it('404 for a model that does not exist, 400 for an id that is no UUID', async () => {
      const other = '123e4567-e89b-12d3-a456-4266141740dd';
      await request(server()).get(`/api/semantic-models/${other}/tables/available`).set(auth).expect(404);
      await request(server()).post(`/api/semantic-models/${other}/elements/from-table`).set(auth).send({ table: 'a.b' }).expect(404);
      await request(server()).get('/api/semantic-models/abc/tables/available').set(auth).expect(400);
    });

    it('409 MODEL_EMPTY for a model without a document', async () => {
      document = null;
      expect(codeOf(await list())).toEqual([409, 'MODEL_EMPTY']);
      expect(codeOf(await fromTable('public.returns'))).toEqual([409, 'MODEL_EMPTY']);
    });

    it('400 for a connection type without schema discovery', async () => {
      catalog.supportsCatalog.mockResolvedValue(false);
      await list().expect(400);
      await fromTable('public.returns').expect(400);
      expect(catalog.listSchemas).not.toHaveBeenCalled();
    });
  });

  describe('rate limit', () => {
    it('429 with the retry time after 60 requests a minute, counted per route', async () => {
      catalog.supportsCatalog.mockResolvedValue(false);
      for (let i = 0; i < 60; i++) await list().expect(400);
      const limited = await list();
      expect(codeOf(limited)).toEqual([429, 'TOO_MANY_REQUESTS']);
      expect(limited.body.details.retryAfterSeconds).toBeGreaterThan(0);
      // The other route has its own count
      for (let i = 0; i < 60; i++) await fromTable('public.returns').expect(400);
      expect(codeOf(await fromTable('public.returns'))).toEqual([429, 'TOO_MANY_REQUESTS']);
    });
  });
});
