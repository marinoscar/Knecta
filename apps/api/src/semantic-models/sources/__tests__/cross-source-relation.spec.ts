/**
 * #676: a dataset query over several sources. The rules and the naming
 * (`<source>.<schema>.<table>`), the one statement per table, the row cap,
 * and the run in a locked DuckDB session. The connections are stubs; DuckDB
 * is the real engine.
 */
import {
  DEFAULT_CROSS_SOURCE_ROW_CAP,
  resolveCrossSourceRowCap,
  columnsToRead,
  duckdbTypeOfColumn,
  inputStatement,
  isCrossSourceError,
  prepareCrossSourceQuery,
  prepareCrossSourceRelation,
  withCrossSourceRelation,
  type PreparedCrossSource,
} from '../cross-source-relation';
import { analyzeDatasetQuery, checkDatasetQuery, crossSourceTableName, datasetQueryReads, sourceAlias } from '../dataset-query';
import { datasetReadiness } from '../dataset-relation';
import { isQueryFault, prepareDatasetRelation, relationFailureCode, relationFailureInput, withDatasetRelation } from '../dataset-relation-session';
import { parseDatasetSource, setDatasetQuery, statedSourceKey } from '../dataset-source';
import { placeDataset } from '../source-choice';

const SHOP = { key: 'shop', connectionId: 'c-shop', databaseName: 'shop', dbType: 'postgresql' };
const CRM = { key: 'crm-eu', connectionId: 'c-crm', databaseName: 'CRM', dbType: 'snowflake' };
const LAKE = { key: 'lake', connectionId: 'c-lake', databaseName: null, dbType: 's3' };
const SOURCES = [SHOP, CRM, LAKE];
const KEYS = ['shop', 'crm-eu'];

const SQL = 'SELECT o.id, o.amount, c.name FROM shop.public.orders o JOIN crm_eu.sales.customers c ON c.id = o.customer_id';

const analyze = (sql: string, sourceKeys = KEYS, sources: any[] = SOURCES) => analyzeDatasetQuery(sql, 'duckdb', { sources, sourceKeys, crossSource: true });
const dataset = (sql = SQL, keys = KEYS) => {
  const d: any = { name: 'orders_with_customers', source: 'placeholder', fields: [], primary_key: ['id'] };
  setDatasetQuery(d, sql, keys);
  return d;
};

describe('naming', () => {
  it('writes a source key with `-` as `_`, and a table with its source in front', () => {
    expect(sourceAlias('crm-eu')).toBe('crm_eu');
    expect(crossSourceTableName(SHOP, { schema: 'public', table: 'orders' })).toBe('shop.public.orders');
    // The database only where the source covers several
    expect(crossSourceTableName(SHOP, { database: 'shop', schema: 'public', table: 'orders' })).toBe('shop.public.orders');
    expect(crossSourceTableName(LAKE, { database: 'raw', schema: 'events', table: 'clicks' })).toBe('lake.raw.events.clicks');
    // A name that is no plain identifier, or a reserved word, is quoted
    expect(crossSourceTableName(SHOP, { schema: 'public', table: 'Order Lines' })).toBe('shop.public."Order Lines"');
    expect(crossSourceTableName({ ...SHOP, key: '2024-shop' }, { schema: 'public', table: 'select' })).toBe('"2024_shop".public."select"');
  });

  it('stores `source_keys` of every source and derives the engine', () => {
    expect(parseDatasetSource(dataset(), SOURCES)).toMatchObject({ kind: 'query', engine: 'duckdb', sourceKeys: KEYS });
    expect(parseDatasetSource(dataset('SELECT id FROM public.orders', ['shop']), SOURCES)).toMatchObject({ kind: 'query', engine: 'connection' });
  });
});

describe('the rules of a query over several sources', () => {
  it('takes a join of tables of two sources and lists what it reads, names read as each engine would', () => {
    const out = analyze(SQL);
    expect(out.ok).toBe(true);
    expect(out.reads).toEqual([
      { sourceKey: 'shop', database: 'shop', schema: 'public', table: 'orders' },
      // Snowflake reads a bare name in capitals
      { sourceKey: 'crm-eu', database: 'CRM', schema: 'SALES', table: 'CUSTOMERS' },
    ]);
    expect(out.crossSource!.inputs.map((i) => i.name)).toEqual(['knecta_in_0', 'knecta_in_1']);
    expect(out.crossSource!.sql).toBe('SELECT o.id, o.amount, c.name FROM knecta_in_0 o JOIN knecta_in_1 c ON c.id = o.customer_id');
    expect(out.crossSource!.columnNames).toEqual(expect.arrayContaining(['id', 'amount', 'name', 'customer_id']));
  });

  it('reads a quoted name exactly, and one table named twice once', () => {
    const out = analyze('SELECT a."Id" FROM shop.public."Orders" a JOIN shop.public."Orders" b ON a."Id" = b."Id" JOIN crm_eu."sales"."Customers" c ON c.ID = a."Id"');
    expect(out.reads).toEqual([
      { sourceKey: 'shop', database: 'shop', schema: 'public', table: 'Orders' },
      { sourceKey: 'crm-eu', database: 'CRM', schema: 'sales', table: 'Customers' },
    ]);
  });

  it('takes the database after the source where the source covers several', () => {
    const out = analyze('SELECT e.user_id, o.id FROM lake.raw.events.clicks e JOIN shop.public.orders o ON o.id = e.order_id', ['lake', 'shop']);
    expect(out.ok).toBe(true);
    expect(out.reads[0]).toEqual({ sourceKey: 'lake', database: 'raw', schema: 'events', table: 'clicks' });
  });

  it('takes CTEs, subqueries and set operations over inputs', () => {
    const out = analyze(
      'WITH big AS (SELECT id, customer_id FROM shop.public.orders WHERE amount > 10) ' +
        'SELECT b.id FROM big b WHERE b.customer_id IN (SELECT id FROM crm_eu.sales.customers) UNION ALL SELECT id FROM shop.public.returns',
    );
    expect(out.ok).toBe(true);
    expect(out.reads.map((r) => r.table)).toEqual(['orders', 'CUSTOMERS', 'returns']);
  });

  it.each([
    ['an unqualified table', 'SELECT * FROM orders o JOIN crm_eu.sales.customers c ON c.id = o.id', 'unknown_table', 'source_missing'],
    ['a table without its source', 'SELECT * FROM public.orders o JOIN crm_eu.sales.customers c ON c.id = o.id', 'unknown_table', 'source_missing'],
    ['a source the model lacks', 'SELECT * FROM elsewhere.public.orders', 'unknown_table', 'source_missing'],
    ['a source of the model the query does not name', 'SELECT * FROM lake.raw.events.clicks e JOIN shop.public.orders o ON true', 'unknown_table', 'source_not_chosen'],
    ['a function that reads a file', "SELECT * FROM read_csv('/etc/passwd') f JOIN shop.public.orders o ON true", 'unknown_table', 'not_a_table'],
    ['a function that reads the network', "SELECT * FROM shop.public.orders o WHERE o.id IN (SELECT id FROM read_parquet('https://x/y.parquet'))", 'unknown_table', 'not_a_table'],
    ['a file as a table', "SELECT * FROM 'data.parquet' f JOIN shop.public.orders o ON true", 'unknown_table', 'not_a_table'],
    ['a scalar function that reads the environment', "SELECT getenv('HOME') AS h, o.id FROM shop.public.orders o", 'unknown_table', 'not_a_table'],
  ])('refuses %s', (_name, sql, code, reason) => {
    const out = analyze(sql);
    expect(out.ok).toBe(false);
    expect(out.problems[0]).toMatchObject({ code, reason });
    expect(out.reads).toEqual([]);
  });

  it.each([
    ['ATTACH', "ATTACH 'x.db' AS x"],
    ['a write', 'DELETE FROM shop.public.orders'],
    ['a write in a CTE', 'WITH d AS (DELETE FROM shop.public.orders RETURNING id) SELECT * FROM d'],
    ['two statements', 'SELECT 1 FROM shop.public.orders; SELECT 2 FROM crm_eu.sales.customers'],
    ['COPY', "COPY (SELECT * FROM shop.public.orders) TO 'out.csv'"],
    ['INSTALL', 'INSTALL httpfs'],
    ['a row lock', 'SELECT id FROM shop.public.orders FOR UPDATE'],
  ])('refuses %s by the read-only rules, with no table problem', (_name, sql) => {
    const out = checkDatasetQuery(sql, 'duckdb', { sources: SOURCES, sourceKeys: KEYS, crossSource: true });
    expect(out.ok).toBe(false);
    expect(out.problems.every((p) => p.code !== 'unknown_table')).toBe(true);
  });

  it('gives the place of a problem in the query as written', () => {
    const out = analyze('SELECT o.id\nFROM shop.public.orders o\nJOIN nowhere.sales.customers c ON c.id = o.id');
    expect(out.problems[0]).toMatchObject({ code: 'unknown_table', line: 3, column: 6, table: 'nowhere.sales.customers' });
  });

  it('holds the length limit', () => {
    const out = analyzeDatasetQuery(SQL, 'duckdb', { sources: SOURCES, sourceKeys: KEYS, crossSource: true, maxQueryLength: 10 });
    expect(out.problems[0].code).toBe('query_too_long');
  });

  it('reads all columns when the query does not name them', () => {
    for (const sql of [
      'SELECT * FROM shop.public.orders o JOIN crm_eu.sales.customers c ON c.id = o.customer_id',
      'SELECT o.*, c.name FROM shop.public.orders o JOIN crm_eu.sales.customers c ON c.id = o.customer_id',
      'SELECT o, c.name FROM shop.public.orders o JOIN crm_eu.sales.customers c ON c.id = o.customer_id',
    ]) {
      expect(analyze(sql).crossSource!.columnNames).toBeNull();
    }
    // COUNT(*) and a multiplication read no unnamed column; an alias of the select list is no row
    const named = analyze('SELECT o.id, o.amount * 2 AS total, count(*) AS n FROM shop.public.orders o JOIN crm_eu.sales.customers c ON c.id = o.customer_id GROUP BY o.id, o.amount ORDER BY total');
    expect(named.crossSource!.columnNames).not.toBeNull();
  });
});

describe('a query over one source is as before', () => {
  const ONE = 'SELECT o.id, o.amount FROM public.orders o';

  it('is checked in the dialect of its connection, with tables named `schema.table`', () => {
    const before = analyzeDatasetQuery(ONE, 'postgresql', { sources: SOURCES, sourceKeys: ['shop'] });
    expect(before).toEqual({ ok: true, problems: [], reads: [{ sourceKey: 'shop', database: 'shop', schema: 'public', table: 'orders' }] });
    expect(before.crossSource).toBeUndefined();
    expect(datasetQueryReads(ONE, 'postgresql', SOURCES, { sourceKeys: ['shop'] })).toHaveLength(1);
  });

  it('does not take the naming of several sources', () => {
    // `shop.public.orders` is database.schema.table there, as it always was
    expect(analyzeDatasetQuery('SELECT id FROM shop.public.orders', 'postgresql', { sources: SOURCES, sourceKeys: ['shop'] }).reads).toEqual([
      { sourceKey: 'shop', database: 'shop', schema: 'public', table: 'orders' },
    ]);
    expect(analyzeDatasetQuery('SELECT id FROM crm_eu.sales.customers', 'postgresql', { sources: SOURCES, sourceKeys: ['shop'] }).ok).toBe(false);
  });

  it('is prepared for its own connection, never for DuckDB', () => {
    const one: any = { name: 'q', source: 'x', fields: [] };
    setDatasetQuery(one, ONE, ['shop']);
    expect(prepareDatasetRelation(one, SOURCES, { crossSource: true })).toMatchObject({ ok: true, dialect: 'postgresql', database: 'shop' });
    expect((prepareDatasetRelation(one, SOURCES, { crossSource: true }) as any).crossSource).toBeUndefined();
    expect(datasetReadiness(one, 'postgresql', SOURCES)).toEqual({ kind: 'query' });
  });
});

describe('prepareCrossSourceRelation', () => {
  it('takes a stored query over several sources', () => {
    const out = prepareCrossSourceRelation(dataset(), SOURCES) as PreparedCrossSource;
    expect(out.ok).toBe(true);
    expect(out.inputs.map((i) => [i.sourceKey, i.dialect, i.schema, i.table])).toEqual([
      ['shop', 'postgresql', 'public', 'orders'],
      ['crm-eu', 'snowflake', 'SALES', 'CUSTOMERS'],
    ]);
  });

  it.each([
    ['a table dataset', { name: 't', source: 'shop.public.orders' }, SOURCES, 'not_a_query'],
    ['a query over one source', dataset('SELECT id FROM public.orders', ['shop']), SOURCES, 'not_cross_source'],
    ['a source the model lacks', dataset(SQL, ['shop', 'gone']), SOURCES, 'source_unresolved'],
    ['an engine with no dataset queries', dataset(), [SHOP, { ...CRM, dbType: 'mysql' }], 'engine_not_supported'],
    ['a query that writes', dataset('DELETE FROM shop.public.orders'), SOURCES, 'query_not_read_only'],
    ['a table of no source', dataset('SELECT * FROM public.orders'), SOURCES, 'query_table_not_in_model'],
  ])('refuses %s', (_name, d, sources, reasonCode) => {
    expect(prepareCrossSourceRelation(d, sources as any)).toMatchObject({ ok: false, reasonCode });
  });

  it('is opt-in for the readers of a stored query dataset', () => {
    expect(prepareDatasetRelation(dataset(), SOURCES)).toMatchObject({ ok: false, reasonCode: 'multi_source_not_supported' });
    expect(prepareDatasetRelation(dataset(), SOURCES, { crossSource: true })).toMatchObject({ ok: true, dialect: 'duckdb', crossSource: { ok: true } });
    expect(prepareDatasetRelation(dataset('DROP TABLE shop.public.orders'), SOURCES, { crossSource: true })).toMatchObject({ ok: false, reasonCode: 'query_not_read_only' });
  });

  it('is never ready for a statement of one connection', () => {
    expect(datasetReadiness(dataset(), 'postgresql', SOURCES)).toEqual({ kind: 'several_sources' });
    expect(datasetReadiness(dataset('DELETE FROM shop.public.orders'), 'postgresql', SOURCES)).toMatchObject({ kind: 'refused' });
  });
});

describe('the statement of one table', () => {
  const prepared = prepareCrossSourceRelation(dataset(), SOURCES) as PreparedCrossSource;

  it('reads the columns the query names, by name, from the table in the SQL of its engine', () => {
    const [orders, customers] = prepared.inputs;
    expect(columnsToRead(['id', 'customer_id', 'amount', 'note'], prepared.plan)).toEqual(['id', 'customer_id', 'amount']);
    expect(inputStatement(orders, ['id', 'amount'], SOURCES, 'all')).toBe('SELECT t."id", t."amount" FROM "public"."orders" AS t');
    expect(inputStatement(customers, ['ID'], SOURCES, 'none')).toBe('SELECT t."ID" FROM "CRM"."SALES"."CUSTOMERS" AS t LIMIT 0');
  });

  it('reads all columns when the query names none, and one when it uses none of the table', () => {
    expect(columnsToRead(['a', 'b'], { columnNames: null })).toEqual(['a', 'b']);
    expect(columnsToRead(['a', 'b'], { columnNames: ['zzz'] })).toEqual(['a']);
  });

  it('loads a column with the type of its catalog', () => {
    expect(duckdbTypeOfColumn('integer', false)).toBe('BIGINT');
    expect(duckdbTypeOfColumn('character varying(20)', true)).toBe('VARCHAR');
    expect(duckdbTypeOfColumn('timestamp with time zone', true)).toBe('TIMESTAMPTZ');
    // The values decide the scale of an exact decimal
    expect(duckdbTypeOfColumn('numeric(12,2)', true)).toBeNull();
    expect(duckdbTypeOfColumn('numeric(12,2)', false)).toBe('DECIMAL(38,9)');
  });
});

// ─── The run ─────────────────────────────────────────────────────────────────

const CATALOG: Record<string, { name: string; dataType: string }[]> = {
  'c-shop:orders': [
    { name: 'id', dataType: 'integer' },
    { name: 'customer_id', dataType: 'integer' },
    { name: 'amount', dataType: 'numeric' },
    { name: 'note', dataType: 'text' },
  ],
  'c-crm:CUSTOMERS': [
    { name: 'ID', dataType: 'NUMBER' },
    { name: 'NAME', dataType: 'TEXT' },
    { name: 'EMAIL', dataType: 'TEXT' },
  ],
};
const ROWS: Record<string, Record<string, unknown>[]> = {
  'c-shop:orders': [
    { id: 1, customer_id: 10, amount: '12.50', note: 'a' },
    { id: 2, customer_id: 11, amount: '7.25', note: 'b' },
    { id: 3, customer_id: 10, amount: '1.00', note: 'c' },
  ],
  'c-crm:CUSTOMERS': [
    { ID: 10, NAME: 'Ada', EMAIL: 'ada@example.test' },
    { ID: 11, NAME: 'Bo', EMAIL: 'bo@example.test' },
  ],
};

function discovery(rows = ROWS) {
  const sent: { connectionId: string; sql: string; maxRows: number }[] = [];
  const close = jest.fn(async () => undefined);
  const openReadOnlySession = jest.fn(async (connectionId: string) => ({
    readOnlySession: connectionId === 'c-shop',
    query: async (sql: string, maxRows: number) => {
      sent.push({ connectionId, sql, maxRows });
      const table = /FROM (?:"\w+"\.)+"(\w+)" AS t/.exec(sql)![1];
      const names = [...sql.matchAll(/t\."(\w+)"/g)].map((m) => m[1]);
      const all = /LIMIT 0$/.test(sql) ? [] : rows[`${connectionId}:${table}`];
      const kept = all.slice(0, maxRows);
      return { columns: names, rows: kept.map((r) => names.map((n) => r[n])), rowCount: kept.length, truncated: all.length > maxRows };
    },
    close,
  }));
  const listColumns = jest.fn(async (connectionId: string, _db: string, _schema: string, table: string) => ({ data: CATALOG[`${connectionId}:${table}`] ?? [] }));
  return { openReadOnlySession, listColumns, close, sent };
}

describe('withCrossSourceRelation', () => {
  const sql = 'SELECT o.id, o.amount, c.name FROM shop.public.orders o JOIN crm_eu.sales.customers c ON c.id = o.customer_id';
  const prepared = prepareCrossSourceQuery(sql, KEYS, SOURCES) as PreparedCrossSource;

  it('reads each table on its own connection with one statement of the columns used, and joins in DuckDB', async () => {
    const d = discovery();
    const out = await withCrossSourceRelation(d as any, prepared, { statementTimeoutMs: 10_000 }, async (s) => ({
      columns: await s.columns(),
      rows: await s.query(`SELECT * FROM ${s.relation('q')} ORDER BY 1`, 50),
      count: await s.query(`SELECT COUNT(*) AS n FROM ${s.relation('q')}`, 1),
      inputs: s.inputs,
      readOnly: s.inputsReadOnly,
      joinMs: s.joinMs(),
    }));
    expect(d.sent.map((s) => [s.connectionId, s.sql, s.maxRows])).toEqual([
      // A numeric is read as the text PostgreSQL writes, so no digit depends on the driver
      ['c-shop', 'SELECT t."id", t."customer_id", t."amount"::text AS "amount" FROM "public"."orders" AS t', 10_000],
      ['c-crm', 'SELECT t."ID", t."NAME" FROM "CRM"."SALES"."CUSTOMERS" AS t', 10_000],
    ]);
    expect(d.openReadOnlySession).toHaveBeenCalledWith('c-shop', 'shop', { statementTimeoutMs: 10_000 });
    expect(d.close).toHaveBeenCalledTimes(2);
    expect(out.columns.map((c) => c.name)).toEqual(['id', 'amount', 'NAME']);
    expect(out.rows.rows.map((r) => [Number(r[0]), Number(r[1]), r[2]])).toEqual([
      [1, 12.5, 'Ada'],
      [2, 7.25, 'Bo'],
      [3, 1, 'Ada'],
    ]);
    expect(Number(out.count.rows[0][0])).toBe(3);
    expect(out.inputs).toEqual([
      { sourceKey: 'shop', table: 'public.orders', rows: 3, durationMs: expect.any(Number) },
      { sourceKey: 'crm-eu', table: 'SALES.CUSTOMERS', rows: 2, durationMs: expect.any(Number) },
    ]);
    // One of the two connections has no read-only session of its own
    expect(out.readOnly).toBe(false);
    expect(out.joinMs).toBeGreaterThanOrEqual(0);
  });

  it('reads no row for a dry run: every table statement ends in LIMIT 0', async () => {
    const d = discovery();
    const columns = await withCrossSourceRelation(d as any, prepared, { statementTimeoutMs: 10_000, rows: 'none' }, (s) => s.columns());
    expect(d.sent.every((s) => / LIMIT 0$/.test(s.sql))).toBe(true);
    // The names are those of the tables: Snowflake's are in capitals
    expect(columns).toEqual([
      { name: 'id', dataType: expect.any(String) },
      { name: 'amount', dataType: expect.any(String) },
      { name: 'NAME', dataType: expect.any(String) },
    ]);
  });

  it('is `input_too_large` over the cap, names the source and the table, and runs nothing', async () => {
    const d = discovery();
    const work = jest.fn();
    const failure: any = await withCrossSourceRelation(d as any, prepared, { statementTimeoutMs: 10_000, rowCap: 2 }, work).catch((e: any) => e);
    expect(isCrossSourceError(failure)).toBe(true);
    expect(relationFailureCode(failure)).toBe('input_too_large');
    expect(relationFailureInput(failure)).toEqual({ sourceKey: 'shop', table: 'public.orders' });
    expect(work).not.toHaveBeenCalled();
    // The second table was never read, and the connection is closed
    expect(d.sent).toHaveLength(1);
    expect(d.close).toHaveBeenCalledTimes(1);
    // Neither the query nor a value is in the error
    expect(String(failure.message)).toBe('cross-source relation: input_too_large');
  });

  it('refuses a statement that writes before DuckDB sees it', async () => {
    const d = discovery();
    const failure: any = await withCrossSourceRelation(d as any, prepared, { statementTimeoutMs: 10_000 }, (s) => s.query('DROP TABLE knecta_in_0', 1)).catch((e: any) => e);
    expect(relationFailureCode(failure)).toBe('query_not_read_only');
  });

  it('holds nothing but the loaded tables: no file is read in the session', async () => {
    const d = discovery();
    const failure: any = await withCrossSourceRelation(d as any, prepared, { statementTimeoutMs: 10_000 }, (s) => s.query("SELECT * FROM read_csv('/etc/passwd')", 1)).catch((e: any) => e);
    expect(isCrossSourceError(failure)).toBe(true);
    expect(String(failure.message)).not.toMatch(/passwd|root/);
  });

  it('reduces a failure of a connection to a code and the table', async () => {
    const d = discovery();
    d.openReadOnlySession.mockRejectedValueOnce(Object.assign(new Error('password authentication failed for user "secret_login"'), { code: 'ECONNREFUSED' }));
    const failure: any = await withCrossSourceRelation(d as any, prepared, { statementTimeoutMs: 10_000 }, jest.fn()).catch((e: any) => e);
    expect(isCrossSourceError(failure)).toBe(true);
    expect(failure.input).toEqual({ sourceKey: 'shop', table: 'public.orders' });
    expect(String(failure.message)).not.toContain('secret_login');
  });

  it('is `query_table_missing` for a table the catalog no longer has', async () => {
    const d = discovery();
    d.listColumns.mockResolvedValueOnce({ data: [] });
    const failure: any = await withCrossSourceRelation(d as any, prepared, { statementTimeoutMs: 10_000 }, jest.fn()).catch((e: any) => e);
    expect(relationFailureCode(failure)).toBe('query_table_missing');
    // The engine was asked, with a statement that reads nothing: it did not say the login lacks a grant
    expect(d.sent).toEqual([{ connectionId: 'c-shop', sql: 'SELECT 1 FROM "public"."orders" AS t LIMIT 0', maxRows: 0 }]);
    expect(failure.input).toEqual({ sourceKey: 'shop', table: 'public.orders' });
  });

  it('is `permission_denied`, never a missing table, when the engine says the login may not read a table its catalog hides', async () => {
    const d = discovery();
    d.listColumns.mockResolvedValueOnce({ data: [] });
    d.openReadOnlySession.mockResolvedValueOnce({
      readOnlySession: true,
      query: async () => {
        throw Object.assign(new Error('permission denied for table orders'), { code: '42501' });
      },
      close: d.close,
    } as any);
    const failure: any = await withCrossSourceRelation(d as any, prepared, { statementTimeoutMs: 10_000 }, jest.fn()).catch((e: any) => e);
    expect(relationFailureCode(failure)).toBe('permission_denied');
    expect(isQueryFault(relationFailureCode(failure))).toBe(false);
    expect(failure.input).toEqual({ sourceKey: 'shop', table: 'public.orders' });
    expect(d.close).toHaveBeenCalled();
  });

  it('names the connection and the column of a column the query reads and the table no longer has', async () => {
    const d = discovery();
    d.listColumns.mockResolvedValueOnce({ data: CATALOG['c-shop:orders'].filter((c) => c.name !== 'amount') });
    const failure: any = await withCrossSourceRelation(d as any, prepared, { statementTimeoutMs: 10_000 }, jest.fn()).catch((e: any) => e);
    expect(relationFailureCode(failure)).toBe('query_column_missing');
    expect(failure.input).toEqual({ sourceKey: 'shop', table: 'public.orders', column: 'amount' });
  });

  it('refuses a column whose type cannot be loaded exactly, before a row is read', async () => {
    const d = discovery();
    d.listColumns.mockResolvedValueOnce({ data: CATALOG['c-shop:orders'].map((c) => (c.name === 'amount' ? { ...c, dataType: 'interval' } : c)) });
    const failure: any = await withCrossSourceRelation(d as any, prepared, { statementTimeoutMs: 10_000 }, jest.fn()).catch((e: any) => e);
    expect(relationFailureCode(failure)).toBe('input_type_not_supported');
    expect(isQueryFault(relationFailureCode(failure))).toBe(false);
    expect(failure.input).toEqual({ sourceKey: 'shop', table: 'public.orders', column: 'amount' });
    expect(d.sent).toEqual([]);
  });

  it('returns at once when cancelled during a slow read of a table, and closes the session', async () => {
    const d = discovery();
    const controller = new AbortController();
    d.openReadOnlySession.mockResolvedValueOnce({ readOnlySession: true, query: () => new Promise(() => undefined), close: d.close } as any);
    const started = Date.now();
    const pending = withCrossSourceRelation(d as any, prepared, { statementTimeoutMs: 60_000, signal: controller.signal }, jest.fn()).catch((e: any) => e);
    setTimeout(() => controller.abort(), 20);
    const failure = await pending;
    expect(Date.now() - started).toBeLessThan(2_000);
    expect(isCrossSourceError(failure)).toBe(false);
    expect(d.close).toHaveBeenCalled();
  });

  it('stops when cancelled, before any connection', async () => {
    const d = discovery();
    const controller = new AbortController();
    controller.abort();
    await expect(withCrossSourceRelation(d as any, prepared, { statementTimeoutMs: 10_000, signal: controller.signal }, jest.fn())).rejects.toBeDefined();
    expect(d.listColumns).not.toHaveBeenCalled();
    expect(d.openReadOnlySession).not.toHaveBeenCalled();
  });

  it('fails with `timeout` past the time limit of a statement in DuckDB and closes the session', async () => {
    const d = discovery();
    const close = jest.fn(async () => undefined);
    const never = new Promise<never>(() => undefined);
    const engine: any = { exec: async () => undefined, query: () => never, queryCapped: () => never, appendRows: async () => undefined, lockDown: async () => undefined, close, interrupt: jest.fn() };
    const failure: any = await withCrossSourceRelation(d as any, prepared, { statementTimeoutMs: 30, openEngine: async () => engine }, (s) => s.query(`SELECT * FROM ${s.relation()}`, 1)).catch((e: any) => e);
    expect(relationFailureCode(failure)).toBe('timeout');
    expect(engine.interrupt).toHaveBeenCalled();
    expect(close).toHaveBeenCalled();
  });

  it('serves the readers of a stored dataset through `withDatasetRelation`', async () => {
    const d = discovery();
    const stored = prepareDatasetRelation(dataset(sql), SOURCES, { crossSource: true }) as any;
    const out = await withDatasetRelation(d as any, stored, { statementTimeoutMs: 10_000, rows: 'none' }, async (s) => ({ columns: await s.columns(), inputs: s.inputs, dialect: s.dialect }));
    expect(out.dialect).toBe('duckdb');
    expect(out.columns.map((c) => c.name)).toEqual(['id', 'amount', 'NAME']);
    expect(out.inputs).toHaveLength(2);
  });

  describe('the options of `withDatasetRelation` on this path', () => {
    const stored = () => prepareDatasetRelation(dataset(sql), SOURCES, { crossSource: true }) as any;

    it('`sampleRows` reads the rows of the dataset in DuckDB, tells how many and returns none', async () => {
      const d = discovery();
      const counted = await withDatasetRelation(d as any, stored(), { statementTimeoutMs: 10_000 }, (s) => s.sampleRows(2));
      expect(counted).toBe(2);
      // No more than there are
      expect(await withDatasetRelation(discovery() as any, stored(), { statementTimeoutMs: 10_000 }, (s) => s.sampleRows(50))).toBe(3);
      // The sample is taken of the join, not sent to a connection: each got its one table statement
      expect(d.sent).toHaveLength(2);
    });

    it('`sampleRows` rejects with what only rows raise', async () => {
      const failing = prepareDatasetRelation(dataset('SELECT o.id, 1 / (o.id - o.id) AS broken FROM shop.public.orders o JOIN crm_eu.sales.customers c ON c.id = o.customer_id'), SOURCES, { crossSource: true }) as any;
      // DuckDB gives NULL for a division by zero; a value that does not cast is an error of the rows
      const casts = prepareDatasetRelation(dataset("SELECT o.id, CAST(c.name AS INTEGER) AS broken FROM shop.public.orders o JOIN crm_eu.sales.customers c ON c.id = o.customer_id"), SOURCES, { crossSource: true }) as any;
      expect(await withDatasetRelation(discovery() as any, failing, { statementTimeoutMs: 10_000 }, (s) => s.sampleRows(5))).toBe(3);
      const failure: any = await withDatasetRelation(discovery() as any, casts, { statementTimeoutMs: 10_000 }, (s) => s.sampleRows(5)).catch((e: any) => e);
      expect(isCrossSourceError(failure) || failure instanceof Error).toBe(true);
      expect(relationFailureCode(failure, false)).toBe('query_fails');
      // With no row read, the same query is not judged by its rows
      expect((await withDatasetRelation(discovery() as any, casts, { statementTimeoutMs: 10_000, rows: 'none' }, (s) => s.columns())).map((c) => c.name)).toEqual(['id', 'broken']);
    });

    it('`onOpened` is called once a connection has answered, and never when the first cannot be reached', async () => {
      const onOpened = jest.fn();
      await withDatasetRelation(discovery() as any, stored(), { statementTimeoutMs: 10_000, rows: 'none', onOpened }, (s) => s.columns());
      expect(onOpened).toHaveBeenCalled();

      const down = discovery();
      down.listColumns.mockRejectedValueOnce(Object.assign(new Error('connect ECONNREFUSED 10.0.0.1:5432'), { code: 'ECONNREFUSED' }));
      const never = jest.fn();
      const failure: any = await withDatasetRelation(down as any, stored(), { statementTimeoutMs: 10_000, rows: 'none', onOpened: never }, jest.fn()).catch((e: any) => e);
      expect(never).not.toHaveBeenCalled();
      // The failure has its own code and its table, whether or not the caller saw a session open
      expect(relationFailureCode(failure, true)).toBe(relationFailureCode(failure, false));
      expect(relationFailureCode(failure, true)).not.toMatch(/^query_/);
      expect(relationFailureInput(failure)).toEqual({ sourceKey: 'shop', table: 'public.orders' });
      expect(String(failure.message)).not.toContain('10.0.0.1');
      expect(down.openReadOnlySession).not.toHaveBeenCalled();
    });

    it('`onOpened` was called when the second connection fails: the first had answered', async () => {
      const d = discovery();
      d.listColumns.mockImplementation(async (connectionId: string, _db: string, _schema: string, table: string) => {
        if (connectionId === 'c-crm') throw Object.assign(new Error('boom'), { code: 'ECONNRESET' });
        return { data: CATALOG[`${connectionId}:${table}`] ?? [] };
      });
      const onOpened = jest.fn();
      const failure: any = await withDatasetRelation(d as any, stored(), { statementTimeoutMs: 10_000, onOpened }, jest.fn()).catch((e: any) => e);
      expect(onOpened).toHaveBeenCalled();
      expect(relationFailureInput(failure)).toMatchObject({ sourceKey: 'crm-eu' });
      expect(relationFailureCode(failure, false)).not.toMatch(/^query_/);
      // Every session that was opened is closed
      expect(d.close).toHaveBeenCalledTimes(d.openReadOnlySession.mock.calls.length);
    });

    it('`deadlineAt`: a statement gets no more time than is left, and none left is `timeout` with no session opened', async () => {
      const d = discovery();
      await withDatasetRelation(d as any, stored(), { statementTimeoutMs: 60_000, rows: 'none', deadlineAt: Date.now() + 5_000 }, (s) => s.columns());
      for (const call of d.openReadOnlySession.mock.calls as any[]) {
        expect(call[2].statementTimeoutMs).toBeLessThanOrEqual(5_000);
        expect(call[2].statementTimeoutMs).toBeGreaterThan(0);
      }

      const late = discovery();
      const work = jest.fn();
      const failure: any = await withDatasetRelation(late as any, stored(), { statementTimeoutMs: 60_000, rows: 'none', deadlineAt: Date.now() - 1 }, work).catch((e: any) => e);
      expect(relationFailureCode(failure, false)).toBe('timeout');
      expect(late.openReadOnlySession).not.toHaveBeenCalled();
      expect(work).not.toHaveBeenCalled();
    });

    it('`rowCap` is the most rows a table may have: one over it is `input_too_large`, whatever the caller then asks', async () => {
      const work = jest.fn();
      const failure: any = await withDatasetRelation(discovery() as any, stored(), { statementTimeoutMs: 10_000, rowCap: 2 }, work).catch((e: any) => e);
      expect(relationFailureCode(failure, false)).toBe('input_too_large');
      expect(relationFailureInput(failure)).toEqual({ sourceKey: 'shop', table: 'public.orders' });
      expect(work).not.toHaveBeenCalled();
    });

    it('with no `rowCap`, the cap is the setting the discovery service reads; a caller\'s own number wins', async () => {
      const capped = Object.assign(discovery(), { crossSourceRowCap: jest.fn(async () => 2) });
      const failure: any = await withDatasetRelation(capped as any, stored(), { statementTimeoutMs: 10_000 }, jest.fn()).catch((e: any) => e);
      expect(relationFailureCode(failure, false)).toBe('input_too_large');
      expect(capped.sent[0].maxRows).toBe(2);

      const own = Object.assign(discovery(), { crossSourceRowCap: jest.fn(async () => 2) });
      expect(await withDatasetRelation(own as any, stored(), { statementTimeoutMs: 10_000, rowCap: 100 }, (s) => s.sampleRows(10))).toBe(3);
      expect(own.crossSourceRowCap).not.toHaveBeenCalled();
    });

    it('the cap falls back to the default when the setting cannot be read', async () => {
      expect(await resolveCrossSourceRowCap(null)).toBe(DEFAULT_CROSS_SOURCE_ROW_CAP);
      expect(await resolveCrossSourceRowCap({ crossSourceRowCap: async () => { throw new Error('down'); } })).toBe(DEFAULT_CROSS_SOURCE_ROW_CAP);
      expect(await resolveCrossSourceRowCap({ crossSourceRowCap: async () => Number.NaN })).toBe(DEFAULT_CROSS_SOURCE_ROW_CAP);
      expect(await resolveCrossSourceRowCap({ crossSourceRowCap: async () => 500 })).toBe(500);
      expect(await resolveCrossSourceRowCap({ crossSourceRowCap: async () => 500 }, 0)).toBe(1);
    });
  });
});

describe('a query that writes opens no connection', () => {
  it.each([
    'DELETE FROM shop.public.orders',
    'WITH d AS (DELETE FROM shop.public.orders RETURNING id) SELECT d.id FROM d JOIN crm_eu.sales.customers c ON c.id = d.id',
    "COPY (SELECT * FROM shop.public.orders) TO '/tmp/x.csv'",
    "ATTACH 'postgres://x' AS pg",
  ])('%s', async (sql) => {
    const d = discovery();
    const prepared = prepareDatasetRelation(dataset(sql), SOURCES, { crossSource: true });
    expect(prepared.ok).toBe(false);
    expect(prepareCrossSourceQuery(sql, KEYS, SOURCES).ok).toBe(false);
    expect(d.openReadOnlySession).not.toHaveBeenCalled();
    expect(d.listColumns).not.toHaveBeenCalled();
  });
});

describe('placing a query dataset over several sources in the document', () => {
  const run = SOURCES.map((s) => ({ ...s, connectionName: s.key })) as any[];

  it('is in no one source: its `source_keys` stay, and no `source_key` is written', () => {
    const fragment = dataset();
    const placed = placeDataset({ semantic_model: [{ name: 'm', datasets: [] }] }, fragment, run, null);
    expect(statedSourceKey(placed.fragment)).toBeNull();
    expect(parseDatasetSource(placed.fragment, SOURCES)).toMatchObject({ kind: 'query', sourceKeys: KEYS });
  });

  it('is refused when it names a source the model does not have', () => {
    expect(() => placeDataset({ semantic_model: [{ name: 'm', datasets: [] }] }, dataset(SQL, ['shop', 'elsewhere']), run, null)).toThrow(/does not tell which/);
  });
});
