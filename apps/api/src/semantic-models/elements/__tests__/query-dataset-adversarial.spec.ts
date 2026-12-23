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
import { ElementAuthoringService } from '../element-authoring.service';
import { ElementCheckService } from '../element-check.service';
import { FieldRemapService } from '../field-remap.service';
import { SemanticModelElementsService } from '../semantic-model-elements.service';
import { authoringDocument, typed } from './authoring-fixtures';
import { createFakePrisma } from './fake-prisma';
import { expr } from './fixtures';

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
    data: { name: 'shop', model: authoringDocument(), modelVersion: 1, connectionId: 'conn-1', databaseName: 'db', connection: { dbType: 'postgresql' }, sources: [] },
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
  const tester = new DatasetQueryTestService(prisma, discovery as any, sources as any, settings);
  const queryChecks = new DatasetQueryCheckService(tester);
  const events: any = { emit: jest.fn() };
  const authoring = new ElementAuthoringService(prisma, elements, events, queryChecks);
  const checks = new ElementCheckService(prisma, discovery as any, settings, queryChecks);
  const remaps = new FieldRemapService(prisma, discovery as any, elements, events, queryChecks);

  const id = model.id as string;
  const version = () => prisma.models[0].modelVersion as number;
  const def = () => prisma.models[0].model.semantic_model[0];
  const row = (kind: string, key: string) => prisma.elements.find((e: any) => e.kind === kind && e.key === key);
  const dataset = (name: string) => JSON.parse(JSON.stringify(def().datasets.find((d: any) => d.name === name)));
  const driverCalls = () => Object.values(discovery).reduce((n, fn) => n + fn.mock.calls.length, 0) + warehouse.statements.length;
  const fromQuery = (body: unknown, expected: number | undefined = version()) =>
    authoring.createFromQuery(id, datasetFromQuerySchema.parse(body), expected, USER);
  const create = (fragment: unknown) => authoring.create(id, createElementSchema.parse({ kind: 'dataset', fragment }), version(), USER);
  const put = (key: string, fragment: unknown, dryRun = false) =>
    authoring.replace(id, row('dataset', key).id, replaceElementSchema.parse({ fragment, dryRun }), version(), USER);
  const check = (body: unknown) => checks.check(id, checkElementSchema.parse(body), undefined, USER);
  const remap = (key: string, toColumn: string, dryRun = false) =>
    remaps.remap(id, row('field', key).id, remapFieldSchema.parse({ toColumn, dryRun }), version(), { id: USER, canReadOntologies: true });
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
        USER,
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

    it('DEFECT: a changed query keeps the stored check "passed", though its key was never proven', async () => {
      const t = await withQueryDataset();
      t.warehouse.duplicates = true;
      await t.put(CO, { ...t.dataset(CO), source: `${SQL} OR 1 = 1` });
      expect(keyStatements(t)).toEqual([]);
      expect(t.row('dataset', CO).checkStatus).not.toBe('passed');
    });

    it('DEFECT: a changed primary key keeps the stored check "passed" with the evidence of the old key', async () => {
      const t = await withQueryDataset();
      await t.put(CO, { ...t.dataset(CO), primary_key: ['name'] });
      expect(t.row('dataset', CO).checkStatus).not.toBe('passed');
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
