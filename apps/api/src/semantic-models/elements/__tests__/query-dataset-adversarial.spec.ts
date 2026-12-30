/**
 * #670, adversarially: stored query text that is not read-only, hostile key
 * names, which texts count as the same query, dropped fields, inconclusive
 * steps and what the stored check says after a write.
 */
import { HttpException, Logger } from '@nestjs/common';
import { validateReadOnly, ReadOnlyViolationError } from '../../../connections/drivers/read-only-sql';
import { DatasetQueryCheckService } from '../../dataset-queries/dataset-query-check.service';
import { DatasetQueryTestService } from '../../dataset-queries/dataset-query-test.service';
import { checkElementSchema, createElementSchema, datasetFromQuerySchema, remapFieldSchema, replaceElementSchema } from '../../dto/elements.dto';
import { DatasetColumnsService } from '../dataset-columns.service';
import { ElementAuthoringService } from '../element-authoring.service';
import { ElementCheckService } from '../element-check.service';
import { FieldRemapService } from '../field-remap.service';
import { MetricRecheckService } from '../metric-recheck.service';
import { RelationshipRecheckService } from '../relationship-recheck.service';
import { SemanticModelElementsService } from '../semantic-model-elements.service';
import { authoringDocument, typed } from './authoring-fixtures';
import { createFakePrisma } from './fake-prisma';
import { expr } from './fixtures';
import { SourceChoiceService } from '../../sources/source-choice';
import { setDatasetQuery, setQuerySources, statedSourceKey, statedSourceKeys } from '../../sources/dataset-source';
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
    // The readers that do not go through the session of #669: the relationship proof and the metric dry run
    runRelationshipProof: jest.fn(async () => ({ data: { kind: 'uniqueness', rows: 3, distinct: 3 } })),
    validateQuery: jest.fn(async () => ({ data: { ok: true }, timings: { elapsedMs: 1, connectMs: 0, reused: true } })),
    executeQuery: jest.fn(async () => ({ data: { columns: [], rows: [[3]], rowCount: 1 }, timings: { elapsedMs: 1, connectMs: 0, reused: true } })),
  };
  /** `semanticModel.queryDatasets.enabled`; a test turns it off while the model has a query dataset. */
  const switches = { enabled: options.enabled ?? true };
  const sources = { sourcesOf: async () => [{ key: 'shop', connectionId: 'conn-1', connectionName: 'Shop', dbType: 'postgresql', databaseName: 'db' }] };
  const settings: any = {
    getSettings: async () => ({ semanticModel: { queryDatasets: { enabled: switches.enabled } }, dataAgent: {} }),
  };
  // The sources of the model are those of the stub above; no request here names another connection
  const sourceChoice = new SourceChoiceService(prisma, { connectionsToUse: async () => [], assertNewSources: async () => undefined } as never);
  const tester = new DatasetQueryTestService(prisma, discovery as any, sources as any, settings, sourceChoice);
  const queryChecks = new DatasetQueryCheckService(tester);
  const events: any = { emit: jest.fn() };
  const authoring = new ElementAuthoringService(prisma, elements, sources as any, sourceChoice, events, queryChecks);
  // One reader of columns for the check and the remap, as in the module (#673)
  const columns = new DatasetColumnsService(prisma, discovery as any, queryChecks);
  const checks = new ElementCheckService(prisma, discovery as any, settings, sourceChoice, queryChecks, columns);
  const remaps = new FieldRemapService(prisma, discovery as any, elements, events, queryChecks, columns);
  prisma.dataConnection = { findUnique: async () => ({ dbType: 'postgresql' }), findMany: async ({ where }: any) => [{ id: where.id, name: 'Other', dbType: 'postgresql' }] };
  const proofs = new RelationshipRecheckService(prisma, discovery as any, settings, events);
  const metricChecks = new MetricRecheckService(prisma, discovery as any, settings, events);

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
  return { switches, columns, queryChecks, proofs, metricChecks, authoring, prisma, warehouse, session, discovery, events, id, version, def, row, dataset, driverCalls, fromQuery, create, put, check, remap, snapshot };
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

type Setup = Awaited<ReturnType<typeof setup>>;
const CO = 'customer_orders';
const BODY = { sql: SQL, name: CO, primaryKey: ['customer_id'] };

async function withQueryDataset(): Promise<Setup> {
  const t = await setup();
  await t.fromQuery(BODY);
  t.events.emit.mockClear();
  t.warehouse.statements.length = 0;
  for (const fn of Object.values(t.discovery)) fn.mockClear();
  t.session.query.mockClear();
  return t;
}

/** The stored query is replaced in the document, as a model stored before the rule, or imported, would hold it. */
function storeSource(t: Setup, source: string): void {
  t.def().datasets.find((d: any) => d.name === CO).source = source;
}

const keyStatements = (t: Setup) => t.warehouse.statements.filter((s) => s.includes('HAVING') || s.includes(' IS NULL'));

describe('datasets from a query, adversarially (#670)', () => {
  let logs: string[];
  beforeEach(() => {
    logs = [];
    for (const level of ['log', 'warn', 'error', 'debug', 'verbose'] as const) {
      jest.spyOn(Logger.prototype, level).mockImplementation(((...args: unknown[]) => void logs.push(JSON.stringify(args))) as any);
    }
  });
  afterEach(() => jest.restoreAllMocks());

  describe('a stored query that is not read-only runs nowhere', () => {
    const STORED: [string, string][] = [
      ['a write', `DELETE FROM public.customers WHERE region = '${MARKER}'`],
      ['two statements', 'SELECT c.customer_id, c.name, 1 AS amount FROM public.customers c; DROP TABLE public.customers'],
      ['a locking clause', 'SELECT c.customer_id, c.name, 1 AS amount FROM public.customers c FOR SHARE'],
      ['a quoted denied function', `SELECT "pg_sleep"(9) AS customer_id, c.name, 1 AS amount FROM public.customers c`],
    ];

    it.each(STORED)('check, field check, remap and a PUT that keeps it refuse %s with no driver call', async (_name, sql) => {
      const t = await withQueryDataset();
      storeSource(t, sql);
      const before = t.snapshot();
      const stored = t.dataset(CO);

      const whole = await t.check({ kind: 'dataset', fragment: stored, elementId: t.row('dataset', CO).id });
      expect(whole).toMatchObject({ valid: false, check: { status: 'failed', reasonCode: 'QUERY_NOT_READ_ONLY' } });

      const field = await t.check({ kind: 'field', dataset: CO, fragment: typed('extra', 'text') });
      expect(field.check).toMatchObject({ status: 'failed', reasonCode: 'QUERY_NOT_READ_ONLY' });

      for (const dryRun of [true, false]) {
        expect(await refusal(t.remap(`${CO}.name`, 'full_name', dryRun))).toMatchObject({ status: 503, code: 'CATALOG_UNAVAILABLE' });
        expect(await refusal(t.put(CO, { ...stored, description: 'd' }, dryRun))).toMatchObject({ status: 422, code: 'QUERY_NOT_READ_ONLY' });
      }

      expect(t.driverCalls()).toBe(0);
      expect(t.session.query).not.toHaveBeenCalled();
      expect(t.snapshot()).toBe(before);
      expect(t.events.emit).not.toHaveBeenCalled();
      expect(logs.join('\n')).not.toContain(MARKER);
      expect(JSON.stringify([t.prisma.audits, whole, field])).not.toContain(MARKER);
    });

    it('a PUT that replaces it with a read-only query never sends the stored text', async () => {
      const t = await withQueryDataset();
      storeSource(t, STORED[0][1]);
      await t.put(CO, { ...t.dataset(CO), source: SQL });
      expect(t.warehouse.statements.length).toBeGreaterThan(0);
      expect(t.warehouse.statements.filter((s) => /delete/i.test(s))).toEqual([]);
      expect(t.dataset(CO).source).toBe(SQL);
    });
  });

  describe('primary key names in the key statements', () => {
    const HOSTILE = [
      'id"; DROP TABLE x; --',
      'a"b',
      "o'brien",
      'x) OR 1=1 --',
      'sp ace',
      'semi;colon',
      `long_${'k'.repeat(400)}`,
    ];

    it.each(HOSTILE)('quotes the result column %j and sends nothing but the two read-only statements', async (name) => {
      const t = await setup();
      t.warehouse.columns = [{ name, dataType: 'text' }, RESULT[1]];
      const quoted = `"${name.replace(/"/g, '""')}"`;
      const r = await t.fromQuery({ sql: OTHER_SQL, name: 'q', primaryKey: [name] });
      expect(r.check).toMatchObject({ status: 'passed' });

      const sent = keyStatements(t);
      expect(sent).toHaveLength(2);
      expect(sent[0].split('\n) AS q')[1]).toBe(` WHERE ${quoted} IS NULL LIMIT 1`);
      expect(sent[1].split('\n) AS q')[1]).toBe(` GROUP BY ${quoted} HAVING COUNT(*) > 1 LIMIT 1`);
      for (const sql of sent) expect(() => validateReadOnly(sql, { dialect: 'postgresql' })).not.toThrow();
      // Every statement starts as the test's own: the name never leads one
      for (const sql of t.warehouse.statements) expect(sql).toMatch(/^SELECT (\*|1 AS n|COUNT\(\*\) AS n) FROM \(/);
    });

    // A backslash before the closing quote reads differently under another engine's rules, so the
    // validator every read-only session runs refuses the key statement: fail closed, nothing is sent
    it('a key column that ends in a backslash gives statements the read-only validator refuses', async () => {
      const t = await setup();
      t.warehouse.columns = [{ name: 'a\\', dataType: 'text' }, RESULT[1]];
      await t.fromQuery({ sql: OTHER_SQL, name: 'q', primaryKey: ['a\\'] });
      const sent = keyStatements(t);
      expect(sent.length).toBeGreaterThan(0);
      for (const sql of sent) expect(() => validateReadOnly(sql, { dialect: 'postgresql' })).toThrow(ReadOnlyViolationError);
    });

    it.each(['id"; DROP TABLE x; --', `customer_id || 'x'`, 'lower(customer_id)', 'not_a_column'])(
      'from-query refuses the key %j, which is no result column, without a key statement',
      async (key) => {
        const t = await setup();
        const before = t.snapshot();
        expect(await refusal(t.fromQuery({ sql: SQL, name: 'q', primaryKey: [key] }))).toMatchObject({ status: 422, code: 'PRIMARY_KEY_REQUIRED' });
        expect(keyStatements(t)).toEqual([]);
        expect(t.snapshot()).toBe(before);
      },
    );

    it.each(['id"; DROP TABLE x; --', `customer_id || 'x'`, 'k'.repeat(5000)])(
      'check, POST elements and PUT send no statement that holds the key %j',
      async (key) => {
        const t = await setup();
        const fragment = queryFragment({ primary_key: [key] });
        const r = await t.check({ kind: 'dataset', fragment });
        expect(r.check?.status).not.toBe('passed');
        await t.create(fragment).catch(() => undefined);
        expect(keyStatements(t)).toEqual([]);
        expect(t.warehouse.statements.filter((s) => s.includes(key))).toEqual([]);
      },
    );
  });

  describe('which query is "the same" (ELEMENT_EXISTS)', () => {
    it.each([
      ['comments', `/* one */ -- two\n${SQL} -- three`],
      ['a comment between tokens', SQL.replace('FROM ', 'FROM /* x */ ')],
      ['white space', SQL.replace(/\n/g, ' \r\n\t ')],
      ['trailing semicolons', `${SQL};;\n;`],
      ['spaces around a dot and a comma', SQL.replace('c.customer_id, ', 'c . customer_id ,')],
    ])('%s: the same query, on from-query, POST elements and check, with nothing run', async (_name, sql) => {
      const t = await withQueryDataset();
      expect(await refusal(t.fromQuery({ ...BODY, sql, name: 'again' }))).toMatchObject({ status: 409, code: 'ELEMENT_EXISTS', details: { key: CO } });
      expect(await refusal(t.create(queryFragment({ name: 'again', source: sql })))).toMatchObject({ status: 409, code: 'ELEMENT_EXISTS' });
      expect(t.driverCalls()).toBe(0);
      const r = await t.check({ kind: 'dataset', fragment: queryFragment({ name: 'again', source: sql }) });
      expect(r.valid).toBe(false);
      expect(r.problems).toEqual(expect.arrayContaining([expect.objectContaining({ pointer: '/source' })]));
    });

    it.each([
      ['keywords in another case', SQL.replace('SELECT', 'select').replace('FROM', 'from')],
      ['another operator', SQL.replace('<>', '=')],
      ['a literal with other white space', SQL.replace(MARKER, ` ${MARKER}`)],
      ['another column order', SQL.replace('c.customer_id, c.name', 'c.name, c.customer_id')],
    ])('%s: another query (the text is compared as written)', async (_name, sql) => {
      const t = await withQueryDataset();
      const r = await t.fromQuery({ ...BODY, sql, name: 'again' });
      expect(r.modelVersion).toBe(3);
    });

    it('a PUT cannot take the query of another dataset', async () => {
      const t = await withQueryDataset();
      await t.fromQuery({ sql: `${SQL} AND 1 = 1`, name: 'second', primaryKey: ['customer_id'] });
      expect(await refusal(t.put('second', { ...t.dataset('second'), source: `-- c\n${SQL};` }))).toMatchObject({
        status: 409,
        code: 'ELEMENT_EXISTS',
        details: { key: CO },
      });
    });

    it('a query over the table of a table dataset is allowed, and so is that table dataset beside it', async () => {
      const t = await setup();
      t.warehouse.columns = [RESULT[0]];
      await t.fromQuery({ sql: 'SELECT customer_id FROM public.returns', name: 'returns_query', primaryKey: ['customer_id'] });
      const r = await t.create({ name: 'returns', source: 'db.public.returns', primary_key: ['return_id'], fields: [typed('return_id')] });
      expect(r.element.key).toBe('returns');
    });
  });

  describe('a replace whose query drops fields', () => {
    it('lists every dropped field, a remapped one by its field name, and never a computed one', async () => {
      const t = await setup();
      await t.create(
        queryFragment({
          fields: [
            typed('customer_id', 'text'),
            typed('full_name', 'text', 'name'),
            typed('AMOUNT', 'numeric'),
            { name: 'label', expression: expr("name || ' x'") },
          ],
        }),
      );
      t.warehouse.columns = [RESULT[0]];
      const stored = t.dataset(CO);
      expect(await refusal(t.put(CO, { ...stored, source: OTHER_SQL }))).toMatchObject({
        status: 409,
        code: 'QUERY_DROPS_FIELDS',
        details: { fields: ['full_name', 'AMOUNT'] },
      });
      // Removing one of the two is not enough
      const one = { ...stored, source: OTHER_SQL, fields: stored.fields.filter((f: any) => f.name !== 'AMOUNT') };
      expect(await refusal(t.put(CO, one))).toMatchObject({ code: 'QUERY_DROPS_FIELDS', details: { fields: ['full_name'] } });
      const both = { ...one, fields: one.fields.filter((f: any) => f.name !== 'full_name') };
      await t.put(CO, both);
      expect(t.dataset(CO).fields.map((f: any) => f.name)).toEqual(['customer_id', 'label']);
    });

    it('lets only the fields with a lost column go: another one left out is FIELDS_REMOVED', async () => {
      const t = await withQueryDataset();
      t.warehouse.columns = RESULT.slice(0, 2);
      const fragment = t.dataset(CO);
      fragment.source = OTHER_SQL;
      fragment.fields = fragment.fields.filter((f: any) => f.name === 'customer_id');
      expect(await refusal(t.put(CO, fragment))).toMatchObject({ status: 422, code: 'FIELDS_REMOVED', details: { fields: ['name'] } });
    });

    it('a metric over a removed field is not left as checked', async () => {
      const t = await withQueryDataset();
      await t.authoring.create(
        t.id,
        createElementSchema.parse({ kind: 'metric', fragment: { name: 'total', expression: expr(`SUM(${CO}.amount)`) } }),
        t.version(),
        asAdmin(USER),
      );
      Object.assign(t.row('metric', 'total'), { checkStatus: 'passed' });
      t.warehouse.columns = RESULT.slice(0, 2);
      const fragment = t.dataset(CO);
      fragment.source = OTHER_SQL;
      fragment.fields = fragment.fields.filter((f: any) => f.name !== 'amount');
      const r = await t.put(CO, fragment);
      expect(r.dependents).toEqual([expect.objectContaining({ kind: 'metric', key: 'total', change: 'check_reset' })]);
      expect(t.row('metric', 'total').checkStatus).toBe('not_checked');
    });

    it('turning a table dataset into a query dataset follows the same rule', async () => {
      const t = await setup();
      t.warehouse.columns = [{ name: 'nothing_else', dataType: 'text' }];
      const notes = t.dataset('notes');
      const sql = 'SELECT c.name AS nothing_else FROM public.customers c';
      const key = notes.primary_key ?? [notes.fields[0].name];
      expect(await refusal(t.put('notes', { ...notes, primary_key: key, source: sql }))).toMatchObject({ status: 409, code: 'QUERY_DROPS_FIELDS' });
    });
  });

  describe('a step that cannot run is inconclusive, never passed', () => {
    const failing: [string, (t: Setup) => void, string][] = [
      ['the duplicate statement times out', (t) => failStatement(t, 'HAVING', '57014'), 'key_unique'],
      ['the null statement loses the connection', (t) => failStatement(t, ' IS NULL', 'ECONNRESET'), 'key_not_null'],
      ['the login may not read', (t) => failStatement(t, 'HAVING', '42501'), 'key_unique'],
    ];

    it.each(failing)('check and create when %s', async (_name, arrange, step) => {
      const t = await setup();
      arrange(t);
      const r = await t.check({ kind: 'dataset', fragment: queryFragment() });
      expect(r.check).toMatchObject({ status: 'inconclusive', evidence: { step } });
      const created = await t.fromQuery(BODY);
      expect(created.check.status).toBe('inconclusive');
      expect(created.warnings).toHaveLength(1);
      expect(t.row('dataset', CO).checkStatus).toBe('inconclusive');
    });

    it('the connection drops between the test and the check of a create: stored inconclusive', async () => {
      const t = await setup();
      t.discovery.openReadOnlySession
        .mockImplementationOnce(async () => t.session)
        .mockImplementation(async () => {
          throw Object.assign(new Error('connect ECONNREFUSED'), { code: 'ECONNREFUSED' });
        });
      const r = await t.fromQuery(BODY);
      expect(r.check).toMatchObject({ status: 'inconclusive', reasonCode: 'connection_unavailable' });
      expect(t.row('dataset', CO)).toMatchObject({ checkStatus: 'inconclusive', reasonCode: 'connection_unavailable' });
      expect(t.events.emit).toHaveBeenCalledTimes(1);
    });

    // Only a function that writes for some rows gets past the test's first rows: the database
    // refuses it, and the create stores the outcome as a failed check, as for any failed key check
    it('a read-only refusal of a key statement (SQLSTATE 25006) is stored as failed, never passed', async () => {
      const t = await setup();
      failStatement(t, ' IS NULL', '25006');
      const r = await t.fromQuery(BODY);
      expect(r.check).toMatchObject({ status: 'failed', reasonCode: 'QUERY_NOT_READ_ONLY' });
      expect(t.row('dataset', CO)).toMatchObject({ checkStatus: 'failed', reasonCode: 'QUERY_NOT_READ_ONLY', reviewStatus: 'needs_review' });
      expect((await t.check({ kind: 'dataset', fragment: t.dataset(CO), elementId: t.row('dataset', CO).id })).check?.status).toBe('failed');
    });
  });

  describe('the stored check after a write', () => {
    it('a change of the description keeps the passed check', async () => {
      const t = await withQueryDataset();
      await t.put(CO, { ...t.dataset(CO), description: 'd' });
      expect(t.row('dataset', CO).checkStatus).toBe('passed');
    });

    it('a changed query does not keep the stored check "passed": its key was never proven', async () => {
      const t = await withQueryDataset();
      t.warehouse.duplicates = true;
      await t.put(CO, { ...t.dataset(CO), source: `${SQL} OR 1 = 1` });
      expect(keyStatements(t)).toEqual([]);
      expect(t.row('dataset', CO).checkStatus).not.toBe('passed');
    });

    it('a changed primary key does not keep the stored check "passed" with the evidence of the old key', async () => {
      const t = await withQueryDataset();
      await t.put(CO, { ...t.dataset(CO), primary_key: ['name'] });
      expect(t.row('dataset', CO).checkStatus).not.toBe('passed');
    });
  });

  describe('a replace and the stored check of the dataset (review of #670)', () => {
    it('a changed query sets a passed check back to not_checked, without reason or old evidence, and proves nothing', async () => {
      const t = await withQueryDataset();
      expect(t.row('dataset', CO)).toMatchObject({ checkStatus: 'passed', reviewStatus: 'needs_review' });
      await t.put(CO, { ...t.dataset(CO), source: `${SQL} OR 1 = 1` });
      const row = t.row('dataset', CO);
      expect(row).toMatchObject({ checkStatus: 'not_checked', reasonCode: null, reviewStatus: 'needs_review' });
      expect(row.evidence).toEqual({ queryEdited: true });
      expect(keyStatements(t)).toEqual([]);
    });

    it('a failed check also resets: the old reason code and evidence are about the old query', async () => {
      const t = await setup();
      t.warehouse.duplicates = true;
      await t.fromQuery(BODY);
      expect(t.row('dataset', CO)).toMatchObject({ checkStatus: 'failed', reasonCode: 'KEY_NOT_UNIQUE' });
      t.warehouse.statements.length = 0;
      await t.put(CO, { ...t.dataset(CO), source: `${SQL} OR 1 = 1` });
      const row = t.row('dataset', CO);
      expect(row).toMatchObject({ checkStatus: 'not_checked', reasonCode: null });
      expect(row.evidence).toEqual({ queryEdited: true });
      expect(keyStatements(t)).toEqual([]);
    });

    it('a failed check resets on a changed primary key too', async () => {
      const t = await setup();
      t.warehouse.nulls = true;
      await t.fromQuery(BODY);
      expect(t.row('dataset', CO)).toMatchObject({ checkStatus: 'failed', reasonCode: 'KEY_HAS_NULLS' });
      await t.put(CO, { ...t.dataset(CO), primary_key: ['customer_id', 'name'] });
      const row = t.row('dataset', CO);
      expect(row).toMatchObject({ checkStatus: 'not_checked', reasonCode: null });
      expect(row.evidence).toEqual({ primaryKeyEdited: true });
    });

    it('the same query with other comments and white space, the same key, and a new name keep the check', async () => {
      const t = await withQueryDataset();
      const evidence = JSON.stringify(t.row('dataset', CO).evidence);
      await t.put(CO, { ...t.dataset(CO), source: `/* note */ ${SQL.replace(/\n/g, '  \n ')} ;`, primary_key: ['CUSTOMER_ID'] });
      expect(t.row('dataset', CO).checkStatus).toBe('passed');
      await t.put(CO, { ...t.dataset(CO), name: 'customer_totals' });
      expect(t.row('dataset', 'customer_totals').checkStatus).toBe('passed');
      expect(JSON.stringify(t.row('dataset', 'customer_totals').evidence)).toBe(evidence);
    });

    it('a dry run of a changed query writes nothing', async () => {
      const t = await withQueryDataset();
      const before = t.snapshot();
      await t.put(CO, { ...t.dataset(CO), source: `${SQL} OR 1 = 1` }, true);
      expect(t.snapshot()).toBe(before);
    });

    it('a table dataset is not touched by the rule', async () => {
      const t = await setup();
      const before = { ...t.row('dataset', 'orders') };
      await t.put('orders', { ...t.dataset('orders'), primary_key: ['order_id', 'customer_id'] });
      expect(t.row('dataset', 'orders')).toMatchObject({ checkStatus: before.checkStatus, reasonCode: before.reasonCode });
    });
  });

  describe('a replace that describes a new query counts as a query test (review of #670)', () => {
    const OTHER_USER = '00000000-0000-4000-8000-000000000002';
    const putAs = (t: Setup, fragment: unknown, dryRun = true) =>
      t.authoring.replace(t.id, t.row('dataset', CO).id, replaceElementSchema.parse({ fragment, dryRun }), t.version(), asAdmin(OTHER_USER));

    it('the 21st in a minute is 429 RATE_LIMITED before anything runs; a replace that keeps the query is not counted', async () => {
      const t = await withQueryDataset();
      const changed = { ...t.dataset(CO), source: `${SQL} OR 1 = 1` };
      t.session.describe.mockClear();
      // Not counted, however many: no statement runs
      for (let i = 0; i < 25; i++) await putAs(t, { ...t.dataset(CO), description: `d${i}` });
      expect(t.session.describe).not.toHaveBeenCalled();
      for (let i = 0; i < 20; i++) await putAs(t, changed);
      expect(t.session.describe).toHaveBeenCalledTimes(20);
      const before = t.snapshot();
      expect(await refusal(putAs(t, changed))).toMatchObject({ status: 429, code: 'RATE_LIMITED' });
      expect(await refusal(putAs(t, changed, false))).toMatchObject({ status: 429, code: 'RATE_LIMITED' });
      expect(t.session.describe).toHaveBeenCalledTimes(20);
      expect(t.snapshot()).toBe(before);
      // Still allowed: it runs nothing
      await putAs(t, { ...t.dataset(CO), description: 'still' }, false);
      expect(t.dataset(CO).description).toBe('still');
    });

    it('the limit is the one of the query test: a test counts against the replaces of the same user', async () => {
      const t = await withQueryDataset();
      const queryChecks: DatasetQueryCheckService = (t.authoring as any).queryChecks;
      // As the controllers of the test and of the create do, once per request
      for (let i = 0; i < 5; i++) await queryChecks.checkRateLimit(USER);
      const changed = { ...t.dataset(CO), source: `${SQL} OR 1 = 1` };
      for (let i = 0; i < 15; i++) await t.put(CO, changed, true);
      expect(await refusal(t.put(CO, changed, true))).toMatchObject({ status: 429, code: 'RATE_LIMITED' });
      await expect(queryChecks.checkRateLimit(USER)).rejects.toThrow(HttpException);
    });
  });

  describe('the proof and the dry run read a query dataset through its query (#673)', () => {
    const toCustomers = (extra: Record<string, unknown> = {}) => ({ name: 'co_to_customers', from: CO, to: 'customers', from_columns: ['customer_id'], to_columns: ['customer_id'], ...extra });
    const toQuery = { name: 'orders_to_co', from: 'orders', to: CO, from_columns: ['customer_id'], to_columns: ['customer_id'] };
    const metric = (name: string, formula: string) => ({ name, expression: expr(formula) });
    /** A warehouse on which every key is unique and every row has its match. */
    const proving = (t: Setup) =>
      t.discovery.runRelationshipProof.mockImplementation((async (_c: string, _d: string, request: any) => {
        if (request.kind === 'probe') return { data: { hit: true } };
        if (request.kind === 'containment') {
          // Only the join under test matches; a decoy column of the target holds none of the keys
          const matched = request.to.columns[0] === 'customer_id' ? 3 : 0;
          return { data: { fromRows: 3, fromDistinct: 3, matchedDistinct: matched, orphanRows: 3 - matched } };
        }
        if (request.kind === 'integer_range') return { data: { distinct: 3, span: 300 } };
        return { data: { rows: 3, distinct: 3 } };
      }) as never);
    const requests = (t: Setup): any[] => t.discovery.runRelationshipProof.mock.calls.map((c: any[]) => c[2]);
    /** Every table or query a proof request reads. */
    const sides = (t: Setup): any[] => requests(t).flatMap((r) => (r.from ? [r.from, r.to] : [r]));
    const noWarehouse = (t: Setup) => {
      expect(t.discovery.runRelationshipProof).not.toHaveBeenCalled();
      expect(t.discovery.validateQuery).not.toHaveBeenCalled();
      expect(t.discovery.executeQuery).not.toHaveBeenCalled();
      expect(t.discovery.openReadOnlySession).not.toHaveBeenCalled();
      expect(t.warehouse.statements).toEqual([]);
      expect(t.driverCalls()).toBe(0);
    };

    it.each([
      ['from a query dataset', toCustomers()],
      ['to a query dataset', toQuery],
    ])('check of a relationship %s: the proof reads the query, never the name of the dataset as a table', async (_name, fragment) => {
      const t = await withQueryDataset();
      proving(t);
      const r = await t.check({ kind: 'relationship', fragment });
      expect(r.valid).toBe(true);
      expect(r.check).toMatchObject({ status: 'passed' });
      const read = sides(t);
      const ofQuery = read.filter((s) => s.relation);
      expect(ofQuery.length).toBeGreaterThan(0);
      for (const side of ofQuery) {
        expect(side).toMatchObject({ schema: '', table: CO });
        expect(side.relation.dataset.source).toBe(SQL);
        expect(side.relation.sources.map((x: any) => x.key)).toEqual(['shop']);
      }
      // The table end is named as before, with no query
      const ofTable = read.filter((s) => !s.relation);
      expect(ofTable.length).toBeGreaterThan(0);
      for (const side of ofTable) expect(side).toMatchObject({ schema: 'public' });
      expect(JSON.stringify([r, t.prisma.audits, logs])).not.toContain(MARKER);
    });

    it('a failed proof over a query dataset keeps its reason code', async () => {
      const t = await withQueryDataset();
      t.discovery.runRelationshipProof.mockImplementation((async (_c: string, _d: string, request: any) => {
        if (request.kind === 'probe') return { data: { hit: false } };
        return { data: { rows: 3, distinct: 3 } };
      }) as never);
      const r = await t.check({ kind: 'relationship', fragment: toCustomers() });
      expect(r.check).toMatchObject({ status: 'failed', reasonCode: 'join_empty' });
    });

    it('check of a relationship to a query dataset that is not saved yet (datasetFragment): proved over its query, no catalog lookup of a table', async () => {
      const t = await setup();
      proving(t);
      const r = await t.check({ kind: 'relationship', fragment: toQuery, datasetFragment: queryFragment() });
      expect(r.check).toMatchObject({ status: 'passed' });
      expect(t.discovery.listTables).not.toHaveBeenCalled();
      expect(sides(t).some((s) => s.relation?.dataset.source === SQL)).toBe(true);
    });

    const NOT_READ_ONLY: [string, string][] = [
      ['a write', WRITE_SQL],
      ['two statements', 'SELECT c.customer_id, c.name, 1 AS amount FROM public.customers c; DROP TABLE public.customers'],
      ['a locking clause', 'SELECT c.customer_id, c.name, 1 AS amount FROM public.customers c FOR SHARE'],
      ['a quoted denied function', 'SELECT "pg_sleep"(9) AS customer_id, c.name, 1 AS amount FROM public.customers c'],
    ];

    it.each(NOT_READ_ONLY)('a stored query that is no longer read-only (%s): the proof is inconclusive with QUERY_NOT_READ_ONLY and sends nothing', async (_name, sql) => {
      const t = await withQueryDataset();
      storeSource(t, sql);
      const r = await t.check({ kind: 'relationship', fragment: toCustomers() });
      expect(r.check).toMatchObject({ status: 'inconclusive', reasonCode: 'QUERY_NOT_READ_ONLY' });
      expect((r.check!.evidence as any).warehouseQueries).toBe(0);
      const m = await t.check({ kind: 'metric', fragment: metric('co_average', 'SUM(customer_orders.amount) / COUNT(DISTINCT customer_orders.customer_id)') });
      expect(m.check).toMatchObject({ status: 'inconclusive', reasonCode: 'QUERY_NOT_READ_ONLY' });
      noWarehouse(t);
      expect(JSON.stringify([r, m, t.prisma.audits, logs])).not.toContain(MARKER);
    });

    it('a relationship between two tables is still proven on the warehouse, with no query in its requests', async () => {
      const t = await withQueryDataset();
      await t.check({ kind: 'relationship', fragment: { name: 'orders_customers_again', from: 'orders', to: 'customers', from_columns: ['customer_id'], to_columns: ['customer_id'] }, elementId: undefined });
      expect(t.discovery.runRelationshipProof).toHaveBeenCalled();
      const sent = JSON.stringify(t.discovery.runRelationshipProof.mock.calls);
      expect(sent).not.toContain('SELECT');
      expect(sent).not.toContain(MARKER);
    });

    it('"Run the proof again" on a stored relationship with a query dataset: proved over the query and stored', async () => {
      const t = await withQueryDataset();
      await t.authoring.create(t.id, createElementSchema.parse({ kind: 'relationship', fragment: toCustomers() }), t.version(), asAdmin(USER));
      for (const fn of Object.values(t.discovery)) fn.mockClear();
      proving(t);
      const row = t.row('relationship', 'co_to_customers');
      const r = await t.proofs.recheck(t.id, row.id, t.version(), asAdmin(USER));
      expect(r.element).toMatchObject({ checkStatus: 'passed' });
      expect(t.row('relationship', 'co_to_customers')).toMatchObject({ checkStatus: 'passed', reviewStatus: 'needs_review' });
      expect(t.row('relationship', 'co_to_customers').evidence.warehouseQueries).toBeGreaterThan(0);
      expect(sides(t).some((s) => s.relation?.dataset.source === SQL)).toBe(true);
      expect(JSON.stringify([r, t.prisma.audits, logs])).not.toContain(MARKER);
    });

    it('"Run the proof again" when the stored query is no longer read-only: stored inconclusive, no driver call', async () => {
      const t = await withQueryDataset();
      await t.authoring.create(t.id, createElementSchema.parse({ kind: 'relationship', fragment: toCustomers() }), t.version(), asAdmin(USER));
      storeSource(t, WRITE_SQL);
      for (const fn of Object.values(t.discovery)) fn.mockClear();
      const r = await t.proofs.recheck(t.id, t.row('relationship', 'co_to_customers').id, t.version(), asAdmin(USER));
      expect(r.element).toMatchObject({ checkStatus: 'inconclusive', reasonCode: 'QUERY_NOT_READ_ONLY' });
      expect(t.row('relationship', 'co_to_customers').evidence.warehouseQueries).toBe(0);
      noWarehouse(t);
    });

    const dryRunSql = (t: Setup): string[] => [...t.discovery.validateQuery.mock.calls, ...t.discovery.executeQuery.mock.calls].map((c: any[]) => c.find((a) => typeof a === 'string' && /select/i.test(a)) as string);

    it('check of a metric over a query dataset: the dry run reads the query in brackets under the name of the dataset', async () => {
      const t = await withQueryDataset();
      const r = await t.check({ kind: 'metric', fragment: metric('co_average', 'SUM(customer_orders.amount) / COUNT(DISTINCT customer_orders.customer_id)') });
      expect(r.valid).toBe(true);
      expect(r.check).toMatchObject({ status: 'passed' });
      expect((r.check!.evidence as any).checks.dry_run).toBe('passed');
      const sent = dryRunSql(t);
      expect(sent.length).toBeGreaterThan(0);
      for (const sql of sent) {
        expect(sql).toContain(`FROM (\n${SQL}\n) AS customer_orders`);
        // The dataset is never named as a table
        expect(sql).not.toMatch(/FROM\s+"?customer_orders"?\s/i);
        expect(sql).not.toContain('"public"."customer_orders"');
      }
      expect(JSON.stringify([r, t.prisma.audits, logs])).not.toContain(MARKER);
    });

    it('"Check again" on a stored metric over a query dataset: dry-run over the query and stored', async () => {
      const t = await withQueryDataset();
      await t.authoring.create(t.id, createElementSchema.parse({ kind: 'metric', fragment: metric('co_average', 'SUM(customer_orders.amount) / COUNT(DISTINCT customer_orders.customer_id)') }), t.version(), asAdmin(USER));
      for (const fn of Object.values(t.discovery)) fn.mockClear();
      const row = t.row('metric', 'co_average');
      const r = await t.metricChecks.recheck(t.id, row.id, t.version(), asAdmin(USER));
      expect(r.element).toMatchObject({ checkStatus: 'passed' });
      expect(dryRunSql(t).every((sql) => sql.includes(`(\n${SQL}\n) AS customer_orders`))).toBe(true);
      expect(dryRunSql(t).length).toBeGreaterThan(0);
    });

    it('a metric over tables alone still dry-runs in a model that has a query dataset, and its statement names no query dataset', async () => {
      const t = await withQueryDataset();
      const r = await t.check({ kind: 'metric', fragment: metric('order_average', 'SUM(orders.amount) / COUNT(DISTINCT orders.customer_id)') });
      expect(r.check?.status).toBe('passed');
      expect(t.discovery.validateQuery).toHaveBeenCalled();
      const sent = JSON.stringify([t.discovery.validateQuery.mock.calls, t.discovery.executeQuery.mock.calls]);
      expect(sent).not.toContain(CO);
      expect(sent).not.toContain(MARKER);
    });
  });

  describe('the columns of a query dataset are read once per model version (#673)', () => {
    /** Zero-row runs since the dataset was created. */
    const describes = (t: Setup) => t.warehouse.statements.length;
    const columnsOf = (t: Setup) => t.columns.ofElement(t.id, t.row('dataset', CO).id, asAdmin(USER), () => t.queryChecks.checkRateLimit(USER));

    it('"Add from columns" on a query dataset: the columns and types of the zero-row run, then the remembered answer', async () => {
      const t = await withQueryDataset();
      const first = await columnsOf(t);
      expect(first).toEqual({ modelVersion: t.version(), dataset: CO, sourceKind: 'query', columns: RESULT, cached: false });
      expect(describes(t)).toBe(1);
      // Zero rows: the statement of the run asks for none
      expect(t.warehouse.statements.every((sql) => /LIMIT 0/i.test(sql))).toBe(true);
      expect(t.session.query).not.toHaveBeenCalled();

      const second = await columnsOf(t);
      expect(second).toEqual({ ...first, cached: true });
      expect(describes(t)).toBe(1);
      expect(t.discovery.openReadOnlySession).toHaveBeenCalledTimes(1);
      expect(JSON.stringify([first, logs])).not.toContain(MARKER);
    });

    it('the check of a field and the remap of a field use the same remembered columns', async () => {
      const t = await withQueryDataset();
      t.warehouse.columns = [...RESULT, { name: 'full_name', dataType: 'text' }];
      await columnsOf(t);
      expect(describes(t)).toBe(1);
      const field = await t.check({ kind: 'field', dataset: CO, fragment: typed('full_name', 'text') });
      expect(field.check?.status).toBe('passed');
      await t.remap(`${CO}.name`, 'full_name', true);
      expect(describes(t)).toBe(1);
    });

    it('a new model version reads the columns again, and the old answer is dropped', async () => {
      const t = await withQueryDataset();
      t.warehouse.columns = [...RESULT, { name: 'full_name', dataType: 'text' }];
      await columnsOf(t);
      expect(t.columns.cache.size).toBe(1);
      // The remap writes the model: version + 1. It finds its column in the remembered answer
      await t.remap(`${CO}.name`, 'full_name');
      expect(describes(t)).toBe(1);
      const after = await columnsOf(t);
      expect(after.cached).toBe(false);
      expect(describes(t)).toBe(2);
      expect(t.columns.cache.size).toBe(1);
    });

    it('a column the remembered answer lacks is looked for in a run made now, never refused from memory', async () => {
      const t = await withQueryDataset();
      await columnsOf(t);
      // The table under the query gains a column; the model does not change
      t.warehouse.columns = [...RESULT, { name: 'full_name', dataType: 'text' }];
      const field = await t.check({ kind: 'field', dataset: CO, fragment: typed('full_name', 'text') });
      expect(field.check?.status).toBe('passed');
      expect(describes(t)).toBe(2);
      await t.remap(`${CO}.name`, 'full_name', true);
      expect(describes(t)).toBe(2);
      // A column that is nowhere: asked again, and refused by that run
      expect(await refusal(t.remap(`${CO}.name`, 'nowhere', true))).toMatchObject({ status: 409, code: 'COLUMN_NOT_FOUND' });
      expect(describes(t)).toBe(3);
    });

    it('a query that fails is not remembered: the next read asks again', async () => {
      const t = await withQueryDataset();
      t.warehouse.describeError = Object.assign(new Error(`relation gone ${MARKER}`), { code: '42P01' });
      const failed = await refusal(columnsOf(t));
      expect(failed).toMatchObject({ status: 503, code: 'CATALOG_UNAVAILABLE' });
      expect(JSON.stringify(failed)).not.toContain(MARKER);
      expect(t.columns.cache.size).toBe(0);
      t.warehouse.describeError = null;
      expect((await columnsOf(t)).cached).toBe(false);
    });

    it('a stored query that is no longer read-only: no driver call, and nothing remembered', async () => {
      const t = await withQueryDataset();
      storeSource(t, WRITE_SQL);
      expect(await refusal(columnsOf(t))).toMatchObject({ status: 503, code: 'CATALOG_UNAVAILABLE' });
      expect(t.discovery.openReadOnlySession).not.toHaveBeenCalled();
      expect(t.warehouse.statements).toEqual([]);
      expect(t.columns.cache.size).toBe(0);
    });

    it('only a read that runs the query counts toward the limit of the query test', async () => {
      const t = await withQueryDataset();
      const counted = jest.fn();
      await t.columns.ofElement(t.id, t.row('dataset', CO).id, asAdmin(USER), counted);
      await t.columns.ofElement(t.id, t.row('dataset', CO).id, asAdmin(USER), counted);
      await t.columns.ofElement(t.id, t.row('dataset', CO).id, asAdmin(USER), counted);
      expect(counted).toHaveBeenCalledTimes(1);
    });

    it('a table dataset answers the live columns of its table, and an element that is no dataset is refused', async () => {
      const t = await withQueryDataset();
      t.discovery.listColumns.mockResolvedValue({ data: [{ name: 'customer_id', dataType: 'text', nativeType: 'text', isNullable: false, isPrimaryKey: true }] } as never);
      const r = await t.columns.ofElement(t.id, t.row('dataset', 'customers').id, asAdmin(USER));
      expect(r).toMatchObject({ dataset: 'customers', sourceKind: 'table', cached: false, columns: [{ name: 'customer_id', dataType: 'text' }] });
      expect(t.discovery.openReadOnlySession).not.toHaveBeenCalled();
      expect(await refusal(t.columns.ofElement(t.id, t.row('field', `${CO}.name`).id, asAdmin(USER)))).toMatchObject({ status: 400, code: 'NOT_A_DATASET' });
    });
  });

  describe('the switch holds on remembered columns: authoring is refused, the other readers go on (#673)', () => {
    const columnsOf = (t: Setup) => t.columns.ofElement(t.id, t.row('dataset', CO).id, asAdmin(USER), () => t.queryChecks.checkRateLimit(USER));
    const DISABLED = { status: 403, code: 'QUERY_DATASETS_DISABLED' };

    /** A query dataset whose columns are remembered, a relationship and a metric over it; then the switch is turned off. */
    async function switchedOffWithMemory(): Promise<Setup> {
      const t = await withQueryDataset();
      t.warehouse.columns = [...RESULT, { name: 'full_name', dataType: 'text' }];
      await t.authoring.create(t.id, createElementSchema.parse({ kind: 'relationship', fragment: { name: 'co_to_customers', from: CO, to: 'customers', from_columns: ['customer_id'], to_columns: ['customer_id'] } }), t.version(), asAdmin(USER));
      expect((await columnsOf(t)).cached).toBe(false);
      expect((await columnsOf(t)).cached).toBe(true);
      t.warehouse.statements.length = 0;
      for (const fn of Object.values(t.discovery)) fn.mockClear();
      t.switches.enabled = false;
      return t;
    }

    it('"Add from columns", the remap of a field and the check of a field answer 403 from memory, with no driver call and nothing changed', async () => {
      const t = await switchedOffWithMemory();
      const before = t.snapshot();
      expect(await refusal(columnsOf(t))).toMatchObject(DISABLED);
      expect(await refusal(t.remap(`${CO}.name`, 'full_name', true))).toMatchObject(DISABLED);
      expect(await refusal(t.remap(`${CO}.name`, 'full_name'))).toMatchObject(DISABLED);
      expect(await refusal(t.check({ kind: 'field', dataset: CO, fragment: typed('full_name', 'text') }))).toMatchObject(DISABLED);
      // A column the memory lacks is not looked for either
      expect(await refusal(t.remap(`${CO}.name`, 'not_remembered', true))).toMatchObject(DISABLED);
      expect(t.driverCalls()).toBe(0);
      expect(t.snapshot()).toBe(before);
      expect(JSON.stringify(logs)).not.toContain(MARKER);
    });

    it('the remembered columns are kept: they answer again when the switch is turned back on, without a run', async () => {
      const t = await switchedOffWithMemory();
      await refusal(columnsOf(t));
      expect(t.columns.cache.size).toBe(1);
      t.switches.enabled = true;
      expect((await columnsOf(t)).cached).toBe(true);
      await t.remap(`${CO}.name`, 'full_name', true);
      expect(t.warehouse.statements).toEqual([]);
    });

    it('a table dataset is not behind the switch: its columns, the check of its field and a remap', async () => {
      const t = await switchedOffWithMemory();
      const live = [
        { name: 'customer_id', dataType: 'text', nativeType: 'text', isNullable: false, isPrimaryKey: true },
        { name: 'nickname', dataType: 'text', nativeType: 'text', isNullable: true, isPrimaryKey: false },
      ];
      t.discovery.listColumns.mockResolvedValue({ data: live } as never);
      expect(await t.columns.ofElement(t.id, t.row('dataset', 'customers').id, asAdmin(USER))).toMatchObject({ sourceKind: 'table', columns: [{ name: 'customer_id' }, { name: 'nickname' }] });
      const field = await t.check({ kind: 'field', dataset: 'customers', fragment: typed('nickname', 'text') });
      expect(field.check?.status).toBe('passed');
    });

    it('the proof of a relationship over the stored query still runs with the switch off', async () => {
      const t = await switchedOffWithMemory();
      const r = await t.proofs.recheck(t.id, t.row('relationship', 'co_to_customers').id, t.version(), asAdmin(USER));
      expect(r.element.checkStatus).not.toBe('inconclusive');
      expect(t.discovery.runRelationshipProof).toHaveBeenCalled();
      const sent = t.discovery.runRelationshipProof.mock.calls.flatMap((c: any[]) => c.flatMap((a) => (a && typeof a === 'object' ? [a.relation, a.from?.relation, a.to?.relation] : []))).filter(Boolean);
      expect(sent.some((relation: any) => relation.dataset?.source === SQL)).toBe(true);
    });
  });

  describe('the datasetSource of a query dataset: a key of the model, and a connection only where the query is run (#673, #1325)', () => {
    const ELSEWHERE = { connectionId: '00000000-0000-4000-8000-0000000000c2', database: 'other' };
    /** The connection and database the model already reads, named as a connection. */
    const SAME_AS_CONNECTION = { connectionId: '00000000-0000-4000-8000-0000000000c1', database: 'db' };

    it('POST elements with `{ sourceKey }` of a source of the model: created as with `source_keys: [key]` in the fragment', async () => {
      const t = await setup();
      const body = createElementSchema.parse({ kind: 'dataset', fragment: queryFragment(), datasetSource: { sourceKey: 'shop' } });
      await t.authoring.create(t.id, body, t.version(), asAdmin(USER));
      const withChoice = t.dataset(CO);
      expect(statedSourceKeys(withChoice)).toEqual(['shop']);
      expect(statedSourceKey(withChoice)).toBeNull();

      const u = await setup();
      const stated = queryFragment();
      setQuerySources(stated, ['shop']);
      await u.create(stated);
      expect(withChoice).toEqual(u.dataset(CO));
      // No connection is opened for a create, and no source is added
      expect(t.driverCalls()).toBe(0);
      expect(JSON.stringify(t.prisma.audits)).not.toContain('sourcesAdded');
    });

    it('the same key in the fragment and in datasetSource is taken; another key in the fragment is 422, nothing read or written', async () => {
      const t = await setup();
      const same = queryFragment();
      setQuerySources(same, ['shop']);
      await t.authoring.create(t.id, createElementSchema.parse({ kind: 'dataset', fragment: same, datasetSource: { sourceKey: 'shop' } }), t.version(), asAdmin(USER));
      expect(t.row('dataset', CO)).toBeTruthy();

      const u = await setup();
      const before = u.snapshot();
      const other = queryFragment();
      setQuerySources(other, ['ops']);
      const error = await refusal(u.authoring.create(u.id, createElementSchema.parse({ kind: 'dataset', fragment: other, datasetSource: { sourceKey: 'shop' } }), u.version(), asAdmin(USER)));
      expect(error).toMatchObject({ status: 422, code: 'QUERY_DATASET_SOURCE_NOT_ALLOWED', details: { pointer: '/datasetSource' } });
      expect(JSON.stringify(error)).not.toContain(MARKER);
      expect(u.snapshot()).toBe(before);
      expect(u.driverCalls()).toBe(0);
    });

    it('a key the model does not have is 400 UNKNOWN_SOURCE, nothing read or written', async () => {
      const t = await setup();
      const before = t.snapshot();
      const error = await refusal(t.authoring.create(t.id, createElementSchema.parse({ kind: 'dataset', fragment: queryFragment(), datasetSource: { sourceKey: 'ops' } }), t.version(), asAdmin(USER)));
      expect(error).toMatchObject({ status: 400, code: 'UNKNOWN_SOURCE' });
      expect(t.snapshot()).toBe(before);
      expect(t.driverCalls()).toBe(0);
    });

    it('the check of an unsaved query dataset with the key of a source runs on that source', async () => {
      const t = await setup();
      const r = await t.check({ kind: 'dataset', fragment: queryFragment(), datasetSource: { sourceKey: 'shop' } });
      expect(r).toMatchObject({ valid: true, check: { status: 'passed' } });
      const relationship = { kind: 'relationship', fragment: { name: 'orders_to_co', from: 'orders', to: CO, from_columns: ['customer_id'], to_columns: ['customer_id'] }, datasetFragment: queryFragment(), datasetSource: { sourceKey: 'shop' } };
      expect((await t.check({ ...relationship, run: false })).valid).toBe(true);
      expect(await refusal(t.check({ kind: 'dataset', fragment: queryFragment(), datasetSource: { sourceKey: 'ops' } }))).toMatchObject({ status: 400, code: 'UNKNOWN_SOURCE' });
    });

    it.each([
      ['a new connection', ELSEWHERE],
      ['the connection the model already reads, named as a connection', SAME_AS_CONNECTION],
    ])('POST elements with a query dataset and %s: 422 QUERY_DATASET_SOURCE_NOT_ALLOWED, nothing read or written', async (_name, datasetSource) => {
      const t = await setup();
      const before = t.snapshot();
      const body = createElementSchema.parse({ kind: 'dataset', fragment: queryFragment(), datasetSource });
      const error = await refusal(t.authoring.create(t.id, body, t.version(), asAdmin(USER)));
      expect(error).toMatchObject({ status: 422, code: 'QUERY_DATASET_SOURCE_NOT_ALLOWED' });
      expect(JSON.stringify(error)).not.toContain(MARKER);
      expect(t.snapshot()).toBe(before);
      expect(t.driverCalls()).toBe(0);
      expect(t.prisma.audits).toEqual([]);
    });

    it('a query dataset that only its text gives away is refused the same way', async () => {
      const t = await setup();
      const fragment = { ...queryFragment(), custom_extensions: undefined };
      delete (fragment as any).custom_extensions;
      const error = await refusal(t.authoring.create(t.id, createElementSchema.parse({ kind: 'dataset', fragment, datasetSource: ELSEWHERE }), t.version(), asAdmin(USER)));
      expect(error).toMatchObject({ status: 422, code: 'QUERY_DATASET_SOURCE_NOT_ALLOWED' });
      expect(t.driverCalls()).toBe(0);
      // ...and with the key of a source it is taken as a query dataset over that source
      await t.authoring.create(t.id, createElementSchema.parse({ kind: 'dataset', fragment, datasetSource: { sourceKey: 'shop' } }), t.version(), asAdmin(USER));
      expect(statedSourceKeys(t.dataset(CO))).toEqual(['shop']);
    });

    // #1325: the check runs the query, so it may name a connection; POST elements, which runs nothing, still refuses one
    it('the check of an unsaved query dataset with a connection runs there, and stores nothing', async () => {
      const t = await setup();
      const before = t.snapshot();
      expect(await t.check({ kind: 'dataset', fragment: queryFragment(), datasetSource: ELSEWHERE })).toMatchObject({ valid: true, check: { status: 'passed' } });
      expect(t.discovery.openReadOnlySession.mock.calls.map((c: any[]) => c.slice(0, 2))).toEqual([[ELSEWHERE.connectionId, ELSEWHERE.database]]);
      expect(t.snapshot()).toBe(before);
      expect(JSON.stringify(t.prisma.audits)).not.toContain(MARKER);
    });

    it('a check with a connection and a fragment that states another source is refused before any statement', async () => {
      const t = await setup();
      const fragment = queryFragment();
      setQuerySources(fragment, ['shop']);
      expect(await refusal(t.check({ kind: 'dataset', fragment, datasetSource: ELSEWHERE }))).toMatchObject({ status: 422, code: 'QUERY_DATASET_SOURCE_NOT_ALLOWED' });
      expect(t.driverCalls()).toBe(0);
    });

    it('a relationship with a query dataset that breaks a rule on a new connection is inconclusive, and nothing is sent', async () => {
      const t = await setup();
      const datasetFragment = queryFragment({ source: `DELETE FROM public.customers WHERE region = '${MARKER}'` });
      setDatasetQuery(datasetFragment, datasetFragment.source, []);
      const relationship = { kind: 'relationship', fragment: { name: 'orders_to_co', from: 'orders', to: CO, from_columns: ['customer_id'], to_columns: ['customer_id'] }, datasetFragment, datasetSource: ELSEWHERE };
      const r = await t.check(relationship);
      expect(r.check).toMatchObject({ status: 'inconclusive', reasonCode: 'QUERY_NOT_READ_ONLY', evidence: { dataset: CO } });
      expect(t.driverCalls()).toBe(0);
      expect(JSON.stringify([r.check, t.prisma.audits])).not.toContain(MARKER);
    });

    it('without a datasetSource the query dataset is created in the source its query reads', async () => {
      const t = await setup();
      await t.create(queryFragment());
      expect(t.row('dataset', CO)).toBeTruthy();
    });
  });
});

function failStatement(t: Setup, marker: string, code: string): void {
  const answer = t.session.query.getMockImplementation()!;
  t.session.query.mockImplementation(async (sql: string, maxRows?: number) => {
    if (sql.includes(marker)) throw Object.assign(new Error('the database says no'), { code });
    return answer(sql, maxRows);
  });
}
