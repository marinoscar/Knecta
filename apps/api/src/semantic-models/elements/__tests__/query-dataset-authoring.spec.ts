/**
 * #670 (epic #666): create, replace and check a dataset whose source is a
 * query. The authoring, check and remap services run over the real query test
 * and check services; only the Knecta database (in memory) and the warehouse
 * (a scripted read-only session) are stand-ins.
 */
import { HttpException, Logger } from '@nestjs/common';
import { knectaValue, readKnectaExtension } from '../../agent/osi/knecta-extensions';
import { checkOssieDocument } from '../../agent/osi/ossie-document';
import { DatasetQueryCheckService } from '../../dataset-queries/dataset-query-check.service';
import { DatasetQueryTestService } from '../../dataset-queries/dataset-query-test.service';
import { checkElementSchema, datasetFromQuerySchema, createElementSchema, remapFieldSchema, replaceElementSchema } from '../../dto/elements.dto';
import { ElementAuthoringService } from '../element-authoring.service';
import { ElementCheckService } from '../element-check.service';
import { FieldRemapService } from '../field-remap.service';
import { SemanticModelElementsService } from '../semantic-model-elements.service';
import { authoringDocument, typed } from './authoring-fixtures';
import { createFakePrisma } from './fake-prisma';
import { SourceChoiceService } from '../../sources/source-choice';
import { asAdmin } from '../../../../test/helpers/people';

const USER = '00000000-0000-4000-8000-000000000001';
/** A literal of the query: it may never reach a log line or an audit row. */
const MARKER = 'query_marker_670';
const SQL = `SELECT c.customer_id, c.name, o.amount\nFROM public.customers c\nJOIN public.orders o ON o.customer_id = c.customer_id\nWHERE c.region <> '${MARKER}'`;
const OTHER_SQL = `SELECT c.customer_id, c.name\nFROM public.customers c\nWHERE c.region <> '${MARKER}'`;
const WRITE_SQL = `DELETE FROM public.customers WHERE region = '${MARKER}'`;

const RESULT = [
  { name: 'customer_id', dataType: 'text' },
  { name: 'name', dataType: 'text' },
  { name: 'amount', dataType: 'numeric' },
];

interface Options {
  enabled?: boolean;
}

async function setup(options: Options = {}) {
  const prisma: any = createFakePrisma();
  prisma.ontology = { findMany: async () => [] };
  const model = await prisma.semanticModel.create({
    data: { name: 'shop', model: authoringDocument(), modelVersion: 1, connectionId: 'conn-1', databaseName: 'db', connection: { dbType: 'postgresql' }, sources: [{ key: 'shop', connectionId: 'conn-1', databaseName: 'db', connection: { name: 'Shop', dbType: 'postgresql' } }] },
  });
  const elements = new SemanticModelElementsService(prisma);
  await elements.ensureRows(model.id);

  /** What the scripted warehouse answers; a test changes it. */
  const warehouse = {
    columns: RESULT as { name: string; dataType: string }[] | ((sql: string) => { name: string; dataType: string }[]),
    duplicates: false,
    nulls: false,
    missingTables: [] as string[],
    describeError: null as unknown,
    keyError: null as unknown,
    openError: null as unknown,
    statements: [] as string[],
  };
  const session = {
    readOnlySession: true,
    describe: jest.fn(async (sql: string) => {
      warehouse.statements.push(sql);
      if (warehouse.describeError) throw warehouse.describeError;
      return typeof warehouse.columns === 'function' ? warehouse.columns(sql) : warehouse.columns;
    }),
    query: jest.fn(async (sql: string, _maxRows?: number) => {
      warehouse.statements.push(sql);
      const none = { columns: ['n'], rows: [] as unknown[][], rowCount: 0, truncated: false };
      if (sql.includes('HAVING COUNT(*) > 1') || sql.includes(' IS NULL')) {
        if (warehouse.keyError) throw warehouse.keyError;
        const hit = sql.includes('HAVING') ? warehouse.duplicates : warehouse.nulls;
        return hit ? { ...none, rows: [[1]], rowCount: 1 } : none;
      }
      if (sql.startsWith('SELECT COUNT(*)')) return { columns: ['n'], rows: [['3']], rowCount: 1, truncated: false };
      const columns = typeof warehouse.columns === 'function' ? warehouse.columns(sql) : warehouse.columns;
      return { columns: columns.map((c) => c.name), rows: [['c1', 'Ana Pérez', 10]], rowCount: 1, truncated: false };
    }),
    validate: jest.fn(),
    isAlive: jest.fn(),
    close: jest.fn(async () => undefined),
  };
  const discovery = {
    supportsCatalog: jest.fn(async () => true),
    listTableAccess: jest.fn(async (_c: string, _d: string, tables: { schema: string; table: string }[]) =>
      tables.filter((t) => !warehouse.missingTables.includes(t.table)).map((t) => ({ ...t, readable: true, unreadableColumns: [] })),
    ),
    listTables: jest.fn(async () => ({ data: [{ name: 'customers' }, { name: 'orders' }] })),
    listColumns: jest.fn(async () => ({ data: [] })),
    canWriteTables: jest.fn(async () => false),
    openReadOnlySession: jest.fn(async () => {
      if (warehouse.openError) throw warehouse.openError;
      return session;
    }),
  };
  const sources = { sourcesOf: async () => [{ key: 'shop', connectionId: 'conn-1', connectionName: 'Shop', dbType: 'postgresql', databaseName: 'db' }] };
  const settings: any = {
    getSettings: async () => ({ semanticModel: { queryDatasets: { enabled: options.enabled ?? true } }, dataAgent: {} }),
  };
  // The sources of the model are those of the stub above; no request here names another connection
  const sourceChoice = new SourceChoiceService(prisma, {} as never);
  const tester = new DatasetQueryTestService(prisma, discovery as any, sources as any, settings, sourceChoice);
  const queryChecks = new DatasetQueryCheckService(tester);
  const events: any = { emit: jest.fn() };
  const authoring = new ElementAuthoringService(prisma, elements, sources as any, sourceChoice, events, queryChecks);
  const checks = new ElementCheckService(prisma, discovery as any, settings, sourceChoice, queryChecks);
  const remaps = new FieldRemapService(prisma, discovery as any, elements, events, queryChecks);

  const id = model.id as string;
  const version = () => prisma.models[0].modelVersion as number;
  const def = () => prisma.models[0].model.semantic_model[0];
  const row = (kind: string, key: string) => prisma.elements.find((e: any) => e.kind === kind && e.key === key);
  const dataset = (name: string) => JSON.parse(JSON.stringify(def().datasets.find((d: any) => d.name === name)));
  const driverCalls = () => Object.values(discovery).reduce((n, fn) => n + fn.mock.calls.length, 0) + warehouse.statements.length;
  const fromQuery = (body: unknown, expected: number | undefined = version()) =>
    authoring.createFromQuery(id, datasetFromQuerySchema.parse(body), expected, asAdmin(USER));
  const create = (fragment: unknown) => authoring.create(id, createElementSchema.parse({ kind: 'dataset', fragment }), version(), asAdmin(USER));
  const put = (key: string, fragment: unknown, dryRun = false) =>
    authoring.replace(id, row('dataset', key).id, replaceElementSchema.parse({ fragment, dryRun }), version(), asAdmin(USER));
  const check = (body: unknown) => checks.check(id, checkElementSchema.parse(body), undefined, asAdmin(USER));
  const remap = (key: string, toColumn: string, dryRun = false) =>
    remaps.remap(id, row('field', key).id, remapFieldSchema.parse({ toColumn, dryRun }), version(), { ...asAdmin(USER), canReadOntologies: true });
  const snapshot = () => JSON.stringify([prisma.models, prisma.elements]);
  return { authoring, prisma, warehouse, session, discovery, events, id, version, def, row, dataset, driverCalls, fromQuery, create, put, check, remap, snapshot };
}

async function refusal(p: Promise<unknown>): Promise<any> {
  const e = await p.then(() => null, (x) => x);
  if (!(e instanceof HttpException)) throw e ?? new Error('expected an HTTP error');
  return { status: e.getStatus(), ...(e.getResponse() as object) };
}

/** A query dataset as a person writes its fragment: the query, a key and its fields. */
const queryFragment = (extra: Record<string, unknown> = {}): any => ({
  name: 'customer_orders',
  source: SQL,
  primary_key: ['customer_id'],
  fields: [typed('customer_id', 'text'), typed('name', 'text'), typed('amount', 'numeric')],
  ...extra,
});

describe('datasets from a query: create, replace and check (#670)', () => {
  let logs: string[];
  beforeEach(() => {
    logs = [];
    for (const level of ['log', 'warn', 'error', 'debug', 'verbose'] as const) {
      jest.spyOn(Logger.prototype, level).mockImplementation(((...args: unknown[]) => void logs.push(JSON.stringify(args))) as any);
    }
  });
  afterEach(() => jest.restoreAllMocks());

  describe('POST elements/from-query', () => {
    it('creates a dataset with one field per column and the query as its source, and the document validates', async () => {
      const t = await setup();
      const r = await t.fromQuery({ sql: SQL, name: 'customer_orders', primaryKey: ['customer_id'] });

      expect(r.modelVersion).toBe(2);
      expect(r.element).toMatchObject({ kind: 'dataset', key: 'customer_orders' });
      expect(r.fields!.map((f) => f.key)).toEqual(['customer_orders.customer_id', 'customer_orders.name', 'customer_orders.amount']);
      expect(r.relationships).toEqual([]);
      expect(r.warnings).toEqual([]);
      expect(r.check).toMatchObject({ status: 'passed', reasonCode: null });

      const stored = t.dataset('customer_orders');
      expect(r.fragment).toEqual(stored);
      expect(stored.source).toBe(SQL);
      expect(stored.primary_key).toEqual(['customer_id']);
      expect(readKnectaExtension(stored)).toMatchObject({ source_kind: 'query', source_keys: ['shop'] });
      expect(readKnectaExtension(stored)).not.toHaveProperty('source_key');
      expect(stored.fields.map((f: any) => [f.name, f.expression.dialects[0].expression, knectaValue(f, 'data_type')])).toEqual([
        ['customer_id', 'customer_id', 'text'],
        ['name', 'name', 'text'],
        ['amount', 'amount', 'numeric'],
      ]);
      expect(checkOssieDocument(JSON.parse(JSON.stringify(t.prisma.models[0].model))).schema.valid).toBe(true);

      expect(t.row('dataset', 'customer_orders')).toMatchObject({ origin: 'user', reviewStatus: 'needs_review', checkStatus: 'passed', reasonCode: null, inModel: true });
      expect(t.row('field', 'customer_orders.amount')).toMatchObject({ origin: 'user', reviewStatus: 'needs_review', checkStatus: 'not_checked' });
      expect(t.events.emit).toHaveBeenCalledTimes(1);
    });

    it('tests on the server, in the read-only session, and reads at most one row per key statement', async () => {
      const t = await setup();
      await t.fromQuery({ sql: SQL, name: 'customer_orders', primaryKey: ['customer_id', 'name'] });
      // The test of #669 (rows and count), then the check: zero rows, the key twice
      expect(t.discovery.openReadOnlySession).toHaveBeenCalledTimes(2);
      const key = t.session.query.mock.calls.filter(([sql]) => sql.includes('HAVING') || sql.includes('IS NULL'));
      expect(key.map(([sql, maxRows]) => [sql.split('\n) AS q')[1].trim(), maxRows])).toEqual([
        ['WHERE "customer_id" IS NULL OR "name" IS NULL LIMIT 1', 1],
        ['GROUP BY "customer_id", "name" HAVING COUNT(*) > 1 LIMIT 1', 1],
      ]);
      expect(t.session.close).toHaveBeenCalledTimes(2);
    });

    it('audits the test and the create with sourceKind "query", and never writes the query to a log or an audit row', async () => {
      const t = await setup();
      await t.fromQuery({ sql: SQL, name: 'customer_orders', primaryKey: ['customer_id'] });
      const audits = t.prisma.audits.map((a: any) => a.action);
      expect(audits).toEqual(['semantic_model.dataset_query_tested', 'semantic_model.element_created']);
      expect(t.prisma.audits[1].meta).toMatchObject({ kind: 'dataset', key: 'customer_orders', fields: 3, sourceKind: 'query', checkStatus: 'passed', modelVersion: 2 });
      expect(JSON.stringify(t.prisma.audits)).not.toContain(MARKER);
      expect(logs.join('\n')).not.toContain(MARKER);
      expect(JSON.stringify(t.prisma.elements)).not.toContain(MARKER);
    });

    it('answers 422 PRIMARY_KEY_REQUIRED without a primary key, before anything runs', async () => {
      const t = await setup();
      for (const body of [{ sql: SQL, name: 'q' }, { sql: SQL, name: 'q', primaryKey: [] }]) {
        expect(await refusal(t.fromQuery(body))).toMatchObject({ status: 422, code: 'PRIMARY_KEY_REQUIRED' });
      }
      expect(t.driverCalls()).toBe(0);
      expect(t.version()).toBe(1);
    });

    it('answers 422 PRIMARY_KEY_REQUIRED for a key that is no result column, and creates nothing', async () => {
      const t = await setup();
      const before = t.snapshot();
      expect(await refusal(t.fromQuery({ sql: SQL, name: 'q', primaryKey: ['customer_id', 'region'] }))).toMatchObject({
        status: 422,
        code: 'PRIMARY_KEY_REQUIRED',
        details: { unknownColumns: ['region'] },
      });
      expect(t.snapshot()).toBe(before);
    });

    it('refuses a query that is not read-only with 422 QUERY_NOT_READ_ONLY and no driver call', async () => {
      const t = await setup();
      const before = t.snapshot();
      const r = await refusal(t.fromQuery({ sql: WRITE_SQL, name: 'q', primaryKey: ['customer_id'] }));
      expect(r).toMatchObject({ status: 422, code: 'QUERY_NOT_READ_ONLY' });
      expect(r.details.problems.length).toBeGreaterThan(0);
      expect(JSON.stringify(r)).not.toContain(MARKER);
      expect(t.driverCalls()).toBe(0);
      expect(t.snapshot()).toBe(before);
    });

    it('maps a failed test to 422: a missing table, a query that does not run', async () => {
      const t = await setup();
      t.warehouse.missingTables = ['orders'];
      expect(await refusal(t.fromQuery({ sql: SQL, name: 'q', primaryKey: ['customer_id'] }))).toMatchObject({
        status: 422,
        code: 'QUERY_TABLE_NOT_FOUND',
        details: { problems: [{ code: 'unknown_table', table: 'public.orders' }] },
      });
      t.warehouse.missingTables = [];
      t.warehouse.describeError = Object.assign(new Error('division by zero'), { code: '22012' });
      expect(await refusal(t.fromQuery({ sql: SQL, name: 'q', primaryKey: ['customer_id'] }))).toMatchObject({ status: 422, code: 'QUERY_FAILS' });
      expect(await refusal(t.fromQuery({ sql: 'SELECT c.name FROM customers c', name: 'q', primaryKey: ['name'] }))).toMatchObject({
        status: 422,
        code: 'QUERY_TABLE_NOT_FOUND',
      });
      expect(t.version()).toBe(1);
    });

    it('maps an inconclusive test to 503 CONNECTION_UNAVAILABLE and creates nothing', async () => {
      const t = await setup();
      t.warehouse.openError = Object.assign(new Error('connect ECONNREFUSED'), { code: 'ECONNREFUSED' });
      const before = t.snapshot();
      expect(await refusal(t.fromQuery({ sql: SQL, name: 'q', primaryKey: ['customer_id'] }))).toMatchObject({
        status: 503,
        code: 'CONNECTION_UNAVAILABLE',
        details: { reason: 'connection_unavailable' },
      });
      expect(t.snapshot()).toBe(before);
      expect(t.events.emit).not.toHaveBeenCalled();
    });

    it('stores the dataset with a failed check when the key is not unique', async () => {
      const t = await setup();
      t.warehouse.duplicates = true;
      const r = await t.fromQuery({ sql: SQL, name: 'customer_orders', primaryKey: ['customer_id'] });
      expect(r.check).toMatchObject({ status: 'failed', reasonCode: 'KEY_NOT_UNIQUE' });
      expect(r.warnings).toEqual([{ code: 'KEY_NOT_UNIQUE', message: expect.any(String) }]);
      expect(t.row('dataset', 'customer_orders')).toMatchObject({ checkStatus: 'failed', reasonCode: 'KEY_NOT_UNIQUE', reviewStatus: 'needs_review' });
      expect(t.version()).toBe(2);
    });

    it('answers 409 MODEL_VERSION_STALE for a stale If-Match and 428 for none, before anything runs', async () => {
      const t = await setup();
      const body = { sql: SQL, name: 'q', primaryKey: ['customer_id'] };
      expect(await refusal(t.fromQuery(body, 7))).toMatchObject({ status: 409, code: 'MODEL_VERSION_STALE' });
      expect((await refusal(authoringOf(t).createFromQuery(t.id, datasetFromQuerySchema.parse(body), undefined, asAdmin(USER)))).status).toBe(428);
      expect(t.driverCalls()).toBe(0);
    });

    it('answers 409 ELEMENT_EXISTS for a taken name and for the same query, comments and white space aside', async () => {
      const t = await setup();
      await t.fromQuery({ sql: SQL, name: 'customer_orders', primaryKey: ['customer_id'] });
      const calls = t.driverCalls();
      expect(await refusal(t.fromQuery({ sql: OTHER_SQL, name: 'customer_orders', primaryKey: ['customer_id'] }))).toMatchObject({
        status: 409,
        code: 'ELEMENT_EXISTS',
        details: { pointer: '/name' },
      });
      const same = `-- the same\n${SQL.replace(/\n/g, '   \n\t')} ;`;
      expect(await refusal(t.fromQuery({ sql: same, name: 'again', primaryKey: ['customer_id'] }))).toMatchObject({
        status: 409,
        code: 'ELEMENT_EXISTS',
        details: { key: 'customer_orders', pointer: '/source' },
      });
      // A literal written another way is another query
      expect(t.driverCalls()).toBe(calls);
      await t.fromQuery({ sql: SQL.replace(MARKER, MARKER.toUpperCase()), name: 'again', primaryKey: ['customer_id'] });
      expect(t.version()).toBe(3);
    });

    it('lets a query dataset read the table of a table dataset', async () => {
      const t = await setup();
      t.warehouse.columns = [
        { name: 'customer_id', dataType: 'text' },
        { name: 'name', dataType: 'text' },
      ];
      const r = await t.fromQuery({ sql: 'SELECT customer_id, name FROM db.public.customers', name: 'customers_view', primaryKey: ['customer_id'] });
      expect(r.modelVersion).toBe(2);
      expect(t.dataset('customers').source).toBe('db.public.customers');
    });

    it('answers 403 QUERY_DATASETS_DISABLED when the setting is off', async () => {
      const t = await setup({ enabled: false });
      expect(await refusal(t.fromQuery({ sql: SQL, name: 'q', primaryKey: ['customer_id'] }))).toMatchObject({ status: 403, code: 'QUERY_DATASETS_DISABLED' });
      expect(t.driverCalls()).toBe(0);
    });
  });

  describe('POST elements with a query dataset', () => {
    it('stores it when the rules pass, without a statement on the warehouse', async () => {
      const t = await setup();
      const r = await t.create(queryFragment());
      expect(r.element).toMatchObject({ kind: 'dataset', key: 'customer_orders' });
      expect(readKnectaExtension(t.dataset('customer_orders'))).toMatchObject({ source_kind: 'query', source_keys: ['shop'] });
      expect(t.row('dataset', 'customer_orders')).toMatchObject({ origin: 'user', reviewStatus: 'needs_review', checkStatus: 'not_checked' });
      expect(t.driverCalls()).toBe(0);
      expect(t.prisma.audits.at(-1).meta).toMatchObject({ sourceKind: 'query' });
      expect(JSON.stringify(t.prisma.audits)).not.toContain(MARKER);
      expect(t.events.emit).toHaveBeenCalledTimes(1);
    });

    it('refuses a write with QUERY_NOT_READ_ONLY, an unknown table with QUERY_TABLE_NOT_FOUND and no key with PRIMARY_KEY_REQUIRED', async () => {
      const t = await setup();
      const before = t.snapshot();
      expect(await refusal(t.create(queryFragment({ source: WRITE_SQL, custom_extensions: [{ vendor_name: 'COMMON', data: '{"knecta":{"source_kind":"query"}}' }] })))).toMatchObject({
        status: 422,
        code: 'QUERY_NOT_READ_ONLY',
      });
      expect(await refusal(t.create(queryFragment({ source: 'SELECT c.customer_id, c.name, 1 AS amount FROM customers c' })))).toMatchObject({
        status: 422,
        code: 'QUERY_TABLE_NOT_FOUND',
      });
      expect(await refusal(t.create(queryFragment({ primary_key: [] })))).toMatchObject({ status: 422, code: 'PRIMARY_KEY_REQUIRED' });
      expect(t.driverCalls()).toBe(0);
      expect(t.snapshot()).toBe(before);
    });

    it('answers 403 QUERY_DATASETS_DISABLED when the setting is off, and still takes a table dataset', async () => {
      const t = await setup({ enabled: false });
      expect(await refusal(t.create(queryFragment()))).toMatchObject({ status: 403, code: 'QUERY_DATASETS_DISABLED' });
      await t.create({ name: 'returns', source: 'db.public.returns', primary_key: ['return_id'], fields: [typed('return_id')] });
      expect(t.version()).toBe(2);
    });
  });

  describe('PUT elements/:elementId on a query dataset', () => {
    async function withQueryDataset() {
      const t = await setup();
      await t.fromQuery({ sql: SQL, name: 'customer_orders', primaryKey: ['customer_id'] });
      t.events.emit.mockClear();
      t.warehouse.statements.length = 0;
      for (const fn of Object.values(t.discovery)) fn.mockClear();
      t.session.query.mockClear();
      return t;
    }

    it('a change that keeps the query runs nothing on the warehouse', async () => {
      const t = await withQueryDataset();
      const fragment = { ...t.dataset('customer_orders'), description: 'Customers with their orders' };
      const r = await t.put('customer_orders', fragment);
      expect(r.modelVersion).toBe(3);
      expect(t.dataset('customer_orders').description).toBe('Customers with their orders');
      expect(t.driverCalls()).toBe(0);
      expect(t.prisma.audits.at(-1)).toMatchObject({ action: 'semantic_model.element_replaced', meta: { sourceKind: 'query' } });
      expect(t.events.emit).toHaveBeenCalledTimes(1);
    });

    it('refuses a query that is not read-only with QUERY_NOT_READ_ONLY and no driver call', async () => {
      const t = await withQueryDataset();
      const before = t.snapshot();
      expect(await refusal(t.put('customer_orders', { ...t.dataset('customer_orders'), source: WRITE_SQL }))).toMatchObject({ status: 422, code: 'QUERY_NOT_READ_ONLY' });
      expect(t.driverCalls()).toBe(0);
      expect(t.snapshot()).toBe(before);
    });

    it('answers 409 QUERY_DROPS_FIELDS with the fields when a field loses its column, also on a dry run', async () => {
      const t = await withQueryDataset();
      t.warehouse.columns = RESULT.slice(0, 2);
      const before = t.snapshot();
      for (const dryRun of [true, false]) {
        const r = await refusal(t.put('customer_orders', { ...t.dataset('customer_orders'), source: OTHER_SQL }, dryRun));
        expect(r).toMatchObject({ status: 409, code: 'QUERY_DROPS_FIELDS', details: { fields: ['amount'], dependents: [] } });
      }
      expect(t.snapshot()).toBe(before);
      expect(t.events.emit).not.toHaveBeenCalled();
      // Only the zero-row run: no row of the new query was read
      expect(t.session.query).not.toHaveBeenCalled();
    });

    it('lists what names a dropped field', async () => {
      const t = await withQueryDataset();
      await authoringOf(t).create(
        t.id,
        createElementSchema.parse({
          kind: 'relationship',
          fragment: { name: 'orders_to_customer_orders', from: 'orders', to: 'customer_orders', from_columns: ['customer_id'], to_columns: ['customer_id'] },
        }),
        t.version(),
        asAdmin(USER),
      );
      await authoringOf(t).create(
        t.id,
        createElementSchema.parse({ kind: 'metric', fragment: { name: 'buyers', expression: { dialects: [{ dialect: 'ANSI_SQL', expression: 'COUNT(DISTINCT customer_orders.customer_id)' }] } } }),
        t.version(),
        asAdmin(USER),
      );
      t.warehouse.columns = [{ name: 'name', dataType: 'text' }, { name: 'amount', dataType: 'numeric' }];
      const r = await refusal(t.put('customer_orders', { ...t.dataset('customer_orders'), source: 'SELECT c.name, o.amount FROM public.customers c JOIN public.orders o ON true' }));
      expect(r).toMatchObject({
        status: 409,
        code: 'QUERY_DROPS_FIELDS',
        details: { fields: ['customer_id'] },
      });
      // `customer_count` reads customers.customer_id, a column of another dataset: it is not listed
      expect(r.details.dependents).toEqual([
        { kind: 'relationship', key: 'orders_to_customer_orders', change: 'none', needsEdit: true },
        { kind: 'metric', key: 'buyers', change: 'none', needsEdit: true },
      ]);
    });

    it('takes the new query when the fragment removes the fields whose column is gone', async () => {
      const t = await withQueryDataset();
      t.warehouse.columns = RESULT.slice(0, 2);
      const fragment = t.dataset('customer_orders');
      fragment.source = OTHER_SQL;
      fragment.fields = fragment.fields.filter((f: any) => f.name !== 'amount');
      const r = await t.put('customer_orders', fragment);
      expect(r.modelVersion).toBe(3);
      expect(t.dataset('customer_orders').source).toBe(OTHER_SQL);
      expect(t.dataset('customer_orders').fields.map((f: any) => f.name)).toEqual(['customer_id', 'name']);
      expect(t.row('field', 'customer_orders.amount')).toBeUndefined();
      expect(t.row('dataset', 'customer_orders')).toMatchObject({ editedByUser: true });
      expect(t.events.emit).toHaveBeenCalledTimes(1);
    });

    it('still answers 422 FIELDS_REMOVED for a field whose column the new query returns', async () => {
      const t = await withQueryDataset();
      const fragment = t.dataset('customer_orders');
      fragment.source = `${SQL} AND c.name IS NOT NULL`;
      fragment.fields = fragment.fields.filter((f: any) => f.name !== 'amount');
      expect(await refusal(t.put('customer_orders', fragment))).toMatchObject({ status: 422, code: 'FIELDS_REMOVED', details: { fields: ['amount'] } });
    });

    it('writes nothing when the new query cannot be run (503) or fails (422)', async () => {
      const t = await withQueryDataset();
      const before = t.snapshot();
      const fragment = { ...t.dataset('customer_orders'), source: OTHER_SQL };
      t.warehouse.openError = Object.assign(new Error('connect ECONNREFUSED'), { code: 'ECONNREFUSED' });
      expect(await refusal(t.put('customer_orders', fragment))).toMatchObject({ status: 503, code: 'CONNECTION_UNAVAILABLE' });
      t.warehouse.openError = null;
      t.warehouse.describeError = Object.assign(new Error('column c.nam does not exist'), { code: '42703' });
      expect(await refusal(t.put('customer_orders', fragment))).toMatchObject({ status: 422, code: 'QUERY_FAILS' });
      expect(t.snapshot()).toBe(before);
    });

    it('answers 422 PRIMARY_KEY_REQUIRED when the key is taken away', async () => {
      const t = await withQueryDataset();
      expect(await refusal(t.put('customer_orders', { ...t.dataset('customer_orders'), primary_key: [] }))).toMatchObject({ status: 422, code: 'PRIMARY_KEY_REQUIRED' });
    });

    it('leaves a table dataset as it was: no query service is asked', async () => {
      const t = await withQueryDataset();
      const r = await t.put('notes', { ...t.dataset('notes'), description: 'Notes of customers' });
      expect(r.modelVersion).toBe(3);
      expect(t.driverCalls()).toBe(0);
      expect(t.prisma.audits.at(-1).meta).not.toHaveProperty('sourceKind');
    });
  });

  describe('POST elements/check on a query dataset', () => {
    it('passes when every field has its column, the types fit and the key is unique and not null', async () => {
      const t = await setup();
      const before = t.snapshot();
      const r = await t.check({ kind: 'dataset', fragment: queryFragment() });
      expect(r).toMatchObject({ valid: true, problems: [], check: { status: 'passed', reasonCode: null } });
      expect(r.check!.evidence).toMatchObject({ fields: 3, computedFields: 0, resultColumns: 3, primaryKey: ['customer_id'], readOnlySession: 'in_place' });
      // The catalog is asked for the tables of the query, never for the "table" of the dataset
      expect(t.discovery.listColumns).not.toHaveBeenCalled();
      expect(t.snapshot()).toBe(before);
      expect(t.prisma.audits.at(-1)).toMatchObject({ action: 'semantic_model.candidate_checked', meta: { sourceKind: 'query', checkStatus: 'passed' } });
      expect(JSON.stringify(t.prisma.audits)).not.toContain(MARKER);
      expect(logs.join('\n')).not.toContain(MARKER);
    });

    it('fails with KEY_NOT_UNIQUE when the join duplicates rows, and with KEY_HAS_NULLS for a null key', async () => {
      const t = await setup();
      t.warehouse.duplicates = true;
      expect((await t.check({ kind: 'dataset', fragment: queryFragment() })).check).toMatchObject({ status: 'failed', reasonCode: 'KEY_NOT_UNIQUE' });
      t.warehouse.duplicates = false;
      t.warehouse.nulls = true;
      expect((await t.check({ kind: 'dataset', fragment: queryFragment() })).check).toMatchObject({ status: 'failed', reasonCode: 'KEY_HAS_NULLS' });
    });

    it('refuses a query that is not read-only with QUERY_NOT_READ_ONLY and no driver call', async () => {
      const t = await setup();
      const r = await t.check({
        kind: 'dataset',
        fragment: queryFragment({ source: WRITE_SQL, custom_extensions: [{ vendor_name: 'COMMON', data: '{"knecta":{"source_kind":"query"}}' }] }),
      });
      expect(r.valid).toBe(false);
      expect(r.problems).toEqual([expect.objectContaining({ pointer: '/source', code: 'query' })]);
      expect(r.check).toMatchObject({ status: 'failed', reasonCode: 'QUERY_NOT_READ_ONLY' });
      expect(JSON.stringify(r)).not.toContain(MARKER);
      expect(t.driverCalls()).toBe(0);
    });

    it('names the step that fails: the table, the run, a column, a type', async () => {
      const t = await setup();
      const reason = async (fragment = queryFragment()) => (await t.check({ kind: 'dataset', fragment })).check;
      t.warehouse.missingTables = ['orders'];
      expect(await reason()).toMatchObject({ status: 'failed', reasonCode: 'QUERY_TABLE_NOT_FOUND' });
      t.warehouse.missingTables = [];
      t.warehouse.describeError = Object.assign(new Error('syntax error'), { code: '42601' });
      expect(await reason()).toMatchObject({ status: 'failed', reasonCode: 'QUERY_FAILS' });
      t.warehouse.describeError = null;
      t.warehouse.columns = RESULT.slice(0, 2);
      expect(await reason()).toMatchObject({ status: 'failed', reasonCode: 'QUERY_COLUMN_MISSING', evidence: { missingColumns: ['amount'] } });
      t.warehouse.columns = [RESULT[0], RESULT[1], { name: 'amount', dataType: 'date' }];
      expect(await reason()).toMatchObject({
        status: 'failed',
        reasonCode: 'QUERY_TYPE_MISMATCH',
        evidence: { mismatched: [{ field: 'amount', column: 'amount', expected: 'numeric', actual: 'date' }] },
      });
      // No key statement ran for a dataset whose fields do not fit
      expect(t.session.query).not.toHaveBeenCalled();
    });

    it('is inconclusive, never passed, when a step cannot run', async () => {
      const t = await setup();
      t.warehouse.openError = Object.assign(new Error('connect ECONNREFUSED'), { code: 'ECONNREFUSED' });
      expect((await t.check({ kind: 'dataset', fragment: queryFragment() })).check).toMatchObject({ status: 'inconclusive', reasonCode: 'connection_unavailable' });
      t.warehouse.openError = null;
      t.warehouse.keyError = Object.assign(new Error('canceling statement due to statement timeout'), { code: '57014' });
      const r = (await t.check({ kind: 'dataset', fragment: queryFragment() })).check!;
      expect(r.status).toBe('inconclusive');
      expect(r.evidence).toMatchObject({ step: 'key_not_null' });
      // The read-only session of the database refusing a write is a failure of the query, not an open step
      t.warehouse.keyError = Object.assign(new Error('cannot execute INSERT in a read-only transaction'), { code: '25006' });
      expect((await t.check({ kind: 'dataset', fragment: queryFragment() })).check).toMatchObject({ status: 'failed', reasonCode: 'QUERY_NOT_READ_ONLY' });
    });

    it('says a missing primary key is a problem of the fragment, and runs nothing', async () => {
      const t = await setup();
      const r = await t.check({ kind: 'dataset', fragment: queryFragment({ primary_key: [] }) });
      expect(r).toMatchObject({ valid: false, check: { status: 'failed', reasonCode: 'PRIMARY_KEY_REQUIRED' } });
      expect(r.problems[0]).toMatchObject({ pointer: '/primary_key' });
      expect(t.driverCalls()).toBe(0);
    });

    it('answers 403 QUERY_DATASETS_DISABLED when the setting is off', async () => {
      const t = await setup({ enabled: false });
      expect(await refusal(t.check({ kind: 'dataset', fragment: queryFragment() }))).toMatchObject({ status: 403, code: 'QUERY_DATASETS_DISABLED' });
    });

    it('checks a field of a query dataset against the result of the query', async () => {
      const t = await setup();
      await t.fromQuery({ sql: SQL, name: 'customer_orders', primaryKey: ['customer_id'] });
      const field = (name: string) => t.check({ kind: 'field', dataset: 'customer_orders', fragment: typed(name, 'text') });
      t.warehouse.columns = [...RESULT, { name: 'region', dataType: 'text' }];
      expect((await field('region')).check).toMatchObject({ status: 'passed', evidence: { column: 'region', dataType: 'text' } });
      expect((await field('city')).check).toMatchObject({ status: 'failed', reasonCode: 'QUERY_COLUMN_MISSING' });
    });
  });

  describe('remap of a field of a query dataset', () => {
    it('points the field at another column of the result of the query', async () => {
      const t = await setup();
      await t.fromQuery({ sql: SQL, name: 'customer_orders', primaryKey: ['customer_id'] });
      t.warehouse.columns = [RESULT[0], { name: 'full_name', dataType: 'text' }, RESULT[2]];
      t.events.emit.mockClear();
      for (const fn of Object.values(t.discovery)) fn.mockClear();

      expect(await refusal(t.remap('customer_orders.name', 'region'))).toMatchObject({ status: 409, code: 'COLUMN_NOT_FOUND' });
      const r = await t.remap('customer_orders.name', 'full_name');
      expect(r).toMatchObject({ from: 'name', to: 'full_name', typeTo: 'text', modelVersion: 3 });
      const field = t.dataset('customer_orders').fields.find((f: any) => f.name === 'name');
      expect(field.expression.dialects[0].expression).toBe('full_name');
      // The columns are those of the query, never of a table of the catalog
      expect(t.discovery.listColumns).not.toHaveBeenCalled();
      expect(t.prisma.audits.at(-1)).toMatchObject({ action: 'semantic_model.field_remapped', meta: { toColumn: 'full_name', sourceKind: 'query' } });
      expect(t.events.emit).toHaveBeenCalledTimes(1);
    });

    it('writes nothing when the columns of the result cannot be read', async () => {
      const t = await setup();
      await t.fromQuery({ sql: SQL, name: 'customer_orders', primaryKey: ['customer_id'] });
      t.warehouse.openError = Object.assign(new Error('connect ECONNREFUSED'), { code: 'ECONNREFUSED' });
      const before = t.snapshot();
      expect(await refusal(t.remap('customer_orders.name', 'full_name'))).toMatchObject({ status: 503, code: 'CATALOG_UNAVAILABLE' });
      expect(t.snapshot()).toBe(before);
    });
  });
});

/** The authoring service of a setup, for a call the helpers do not make. */
function authoringOf(t: Awaited<ReturnType<typeof setup>>): ElementAuthoringService {
  return (t as any).authoring as ElementAuthoringService;
}
