/**
 * The discovery driver for Databricks on a fake SDK (SCE.10). It checks the
 * statements the driver sends and what it makes of the answers. NOT VERIFIED
 * on a real workspace: whether Databricks takes these statements is not tested.
 */
import { Logger } from '@nestjs/common';
import { inspect } from 'util';
import { RequestTimedOutException, runWithRequestBudget } from '../../../common/request-budget';
import { DatabricksDriver, DatabricksError, databricksError, DATABRICKS_STATEMENT_TIMEOUT_SECONDS } from '../databricks.driver';
import { ReadOnlyViolationError } from '../read-only-sql';
import { classifyThrownDryRunError, classifyWarehouseError, NoWarehouseError, UnityCatalogRequiredError } from '../warehouse-error';
import { databricksParams, FakeDatabricks, SECRET } from './fake-databricks';

let fake: FakeDatabricks;
let driver: DatabricksDriver;
const params = databricksParams();

beforeEach(() => {
  fake = new FakeDatabricks();
  driver = new DatabricksDriver();
  fake.install(driver);
});
afterEach(() => {
  jest.useRealTimers();
  jest.restoreAllMocks();
});

const last = () => fake.executed[fake.executed.length - 1];
const squash = (sql: string) => sql.replace(/\s+/g, ' ').trim();
const failure = (message: string, extra: Record<string, unknown> = {}) => Object.assign(new Error(message), extra);
/** Every client and session that was opened was closed again. */
const allClosed = () => {
  expect(fake.sessionCloses).toBe(fake.sessionRequests.length);
  expect(fake.clientCloses).toBe(fake.clients);
};

describe('how it connects', () => {
  it('uses the access token by default', async () => {
    await driver.listDatabases(params);
    expect(fake.connects).toEqual([{ host: 'dbc.example.com', path: '/sql/1.0/warehouses/abc', token: SECRET }]);
    allClosed();
  });

  it('uses the client id and secret with oauth_m2m', async () => {
    await driver.listDatabases(databricksParams({}, { authMethod: 'oauth_m2m', oauthClientId: 'client-1' }));
    expect(fake.connects).toEqual([
      { authType: 'databricks-oauth', host: 'dbc.example.com', path: '/sql/1.0/warehouses/abc', oauthClientId: 'client-1', oauthClientSecret: SECRET },
    ]);
  });

  it('says what is missing before it builds a client, without a credential', async () => {
    for (const bad of [databricksParams({}, { httpPath: '' }), databricksParams({}, { authMethod: 'oauth_m2m' })]) {
      const error = await driver.listDatabases(bad).catch((e: Error) => e);
      expect((error as Error).message).toMatch(/is required/);
      expect(inspect(error)).not.toContain(SECRET);
    }
    expect(fake.clients).toBe(0);
  });

  it('closes the client when the connection fails, and keeps the credential out of the error and the log', async () => {
    const logged: unknown[] = [];
    for (const level of ['log', 'warn', 'error', 'debug', 'verbose'] as const) {
      jest.spyOn(Logger.prototype, level).mockImplementation((...a: unknown[]) => void logged.push(a));
    }
    const consoled = (['log', 'warn', 'error'] as const).map((level) => jest.spyOn(console, level).mockImplementation((...a) => void logged.push(a)));
    fake.connectError = failure('Server refused the request', { statusCode: 401 });
    const error = await driver.listDatabases(params).catch((e: any) => e);
    expect(error).toMatchObject({ message: 'Server refused the request', code: '28000' });
    expect(classifyWarehouseError(error).class).toBe('connection');
    expect(fake.clientCloses).toBeGreaterThanOrEqual(1);
    expect(inspect(error, { showHidden: true })).not.toContain(SECRET);
    expect(inspect(logged)).not.toContain(SECRET);
    consoled.forEach((spy) => spy.mockRestore());
  });
});

describe('catalogs, schemas and tables', () => {
  it('lists the catalogs without those of Databricks and the workspace metastore', async () => {
    fake.answer = () => ({
      rows: ['__databricks_internal', 'hive_metastore', 'main', 'sales', 'spark_catalog', 'system'].map((catalog_name) => ({ catalog_name })),
    });
    await expect(driver.listDatabases(params)).resolves.toEqual([{ name: 'main' }, { name: 'sales' }]);
    expect(last().sql).toBe('SELECT c.catalog_name AS catalog_name FROM system.information_schema.catalogs c ORDER BY c.catalog_name');
    expect(last().options.useCloudFetch).toBe(false);
  });

  it('lists the schemas of one catalog, quoted in backticks', async () => {
    fake.answer = () => ({ rows: [{ schema_name: 'default' }] });
    await expect(driver.listSchemas(params, 'sales')).resolves.toEqual([{ name: 'default', database: 'sales' }]);
    expect(squash(last().sql)).toBe(
      "SELECT s.schema_name AS schema_name FROM `sales`.information_schema.schemata s WHERE s.schema_name <> 'information_schema' ORDER BY s.schema_name",
    );
  });

  it('lists tables and views with their comments, the schema as a parameter in lower case', async () => {
    fake.answer = () => ({
      rows: [
        { table_catalog: 'sales', table_schema: 'core', table_name: 'orders', table_type: 'MANAGED', comment: 'All orders' },
        { table_catalog: 'sales', table_schema: 'core', table_name: 'v_orders', table_type: 'VIEW', comment: '' },
        { table_catalog: 'sales', table_schema: 'core', table_name: 'mv', table_type: 'MATERIALIZED_VIEW', comment: null },
        { table_catalog: 'sales', table_schema: 'core', table_name: 'ext', table_type: 'EXTERNAL', comment: null },
      ],
    });
    const tables = await driver.listTables(params, 'sales', 'Core');
    expect(tables.map((t) => [t.name, t.type])).toEqual([['orders', 'TABLE'], ['v_orders', 'VIEW'], ['mv', 'VIEW'], ['ext', 'TABLE']]);
    expect(tables[0]).toEqual({ name: 'orders', schema: 'core', database: 'sales', type: 'TABLE', comment: 'All orders' });
    expect('comment' in tables[1]).toBe(false);
    expect('rowCountEstimate' in tables[0]).toBe(false);
    expect(squash(last().sql)).toContain('FROM `sales`.information_schema.tables t WHERE t.table_schema = ? ORDER BY t.table_name');
    expect(last().options.ordinalParameters).toEqual(['core']);
  });

  it('maps columns and their types, and marks a primary key as not enforced', async () => {
    fake.answer = (sql) =>
      sql.includes('table_constraints')
        ? { rows: [{ column_name: 'ID' }] }
        : {
            rows: [
              { column_name: 'id', data_type: 'LONG', full_data_type: 'bigint', is_nullable: 'NO', numeric_precision: 64, numeric_scale: 0 },
              { column_name: 'amount', data_type: 'DECIMAL', full_data_type: 'decimal(18,2)', is_nullable: 'YES', numeric_precision: '18', numeric_scale: '2' },
              { column_name: 'qty', data_type: 'SHORT', is_nullable: 'YES', character_maximum_length: null },
              { column_name: 'payload', data_type: 'STRUCT', full_data_type: 'struct<a:int>', is_nullable: 'YES', column_default: '', comment: 'Raw' },
            ],
          };
    const columns = await driver.listColumns(params, 'sales', 'Core', 'Orders');
    expect(columns[0]).toMatchObject({ name: 'id', dataType: 'bigint', nativeType: 'bigint', isNullable: false, isPrimaryKey: true, isKeyEnforced: false });
    expect(columns[1]).toMatchObject({ dataType: 'decimal', nativeType: 'decimal(18,2)', isPrimaryKey: false, numericPrecision: 18, numericScale: 2 });
    expect('isKeyEnforced' in columns[1]).toBe(false);
    expect(columns[2]).toMatchObject({ dataType: 'smallint', nativeType: 'smallint', maxLength: undefined });
    expect(columns[3]).toMatchObject({ dataType: 'struct', nativeType: 'struct<a:int>', defaultValue: undefined, comment: 'Raw' });
    expect(fake.executed.map((e) => e.options.ordinalParameters)).toEqual([['core', 'orders'], ['core', 'orders']]);
    expect(squash(fake.executed[0].sql)).toContain('FROM `sales`.information_schema.columns c WHERE c.table_schema = ? AND c.table_name = ? ORDER BY c.ordinal_position');
    expect(squash(fake.executed[1].sql)).toContain("tc.constraint_type = 'PRIMARY KEY' AND tc.table_schema = ? AND tc.table_name = ?");
    // Two statements, one connection
    expect(fake.clients).toBe(1);
    allClosed();
  });

  it('reads the columns of many tables in one statement, and nothing for no table', async () => {
    fake.answer = () => ({ rows: [{ table_name: 'a', column_name: 'x', data_type: 'INT', full_data_type: 'int' }] });
    await expect(driver.listColumnsOfTables(params, 'sales', 'core', ['A', 'b'])).resolves.toEqual([{ table: 'a', name: 'x', dataType: 'int' }]);
    expect(squash(last().sql)).toContain('c.table_name IN (?, ?) ORDER BY c.table_name, c.ordinal_position');
    expect(last().options.ordinalParameters).toEqual(['core', 'a', 'b']);
    await expect(driver.listColumnsOfTables(params, 'sales', 'core', [])).resolves.toEqual([]);
    expect(fake.clients).toBe(1);
  });

  it('counts tables by schema, and says no_warehouse instead of failing', async () => {
    fake.answer = () => ({ rows: [{ table_schema: 'core', tables: '12' }] });
    await expect(driver.countTables(params, 'sales')).resolves.toEqual({ schemas: [{ schema: 'core', tables: 12 }] });
    expect(squash(last().sql)).toContain("WHERE t.table_schema <> 'information_schema' GROUP BY t.table_schema ORDER BY t.table_schema");
    fake.answer = () => failure('The SQL warehouse is stopped');
    await expect(driver.countTables(params, 'sales')).resolves.toEqual({ schemas: null, reason: 'no_warehouse' });
  });

  it('reads a table comment, or null', async () => {
    fake.answer = () => ({ rows: [{ comment: 'Orders' }] });
    await expect(driver.getTableComment(params, 'sales', 'core', 'Orders')).resolves.toBe('Orders');
    expect(last().options.ordinalParameters).toEqual(['core', 'orders']);
    fake.answer = () => ({ rows: [] });
    await expect(driver.getTableComment(params, 'sales', 'core', 'orders')).resolves.toBeNull();
  });

  it('groups foreign keys by table and constraint, columns in order', async () => {
    const row = (constraint_name: string, from_table: string, from_column: string, to_column: string) => ({
      constraint_name, from_schema: 'core', from_table, from_column, to_schema: 'dim', to_table: 'target', to_column,
    });
    fake.answer = () => ({ rows: [row('fk', 'a', 'k1', 't1'), row('fk', 'a', 'k2', 't2'), row('fk', 'b', 'k1', 't1')] });
    await expect(driver.listForeignKeys(params, 'sales', 'core')).resolves.toEqual([
      { constraintName: 'fk', fromSchema: 'core', fromTable: 'a', fromColumns: ['k1', 'k2'], toSchema: 'dim', toTable: 'target', toColumns: ['t1', 't2'] },
      { constraintName: 'fk', fromSchema: 'core', fromTable: 'b', fromColumns: ['k1'], toSchema: 'dim', toTable: 'target', toColumns: ['t1'] },
    ]);
    const sql = squash(last().sql);
    expect(sql).toContain('FROM `sales`.information_schema.referential_constraints rc');
    expect(sql).toContain('p.ordinal_position = f.position_in_unique_constraint');
  });

  it('gives no unique constraint as proof: none is enforced', async () => {
    await expect(driver.listUniqueConstraints(params, 'sales', 'core', 'orders')).resolves.toEqual([]);
    expect(fake.clients).toBe(0);
  });
});

describe('searchTables', () => {
  const found = (name: string, catalog = 'sales', schema = 'core', total = 3) => ({
    table_catalog: catalog, table_schema: schema, table_name: name, table_type: 'MANAGED', total: String(total),
  });

  it('searches all catalogs in one statement without the hidden ones, one row more than the page', async () => {
    fake.answer = () => ({ rows: [found('a'), found('b'), found('c')] });
    const page = await driver.searchTables(params, { q: 'ord', limit: 2 });
    const sql = squash(last().sql);
    expect(sql).toContain('FROM system.information_schema.tables t');
    expect(sql).toContain("t.table_schema <> 'information_schema' AND t.table_catalog NOT IN ('system', '__databricks_internal')");
    expect(sql).toContain("(t.table_name ILIKE ? ESCAPE '/' OR t.table_schema ILIKE ? ESCAPE '/' OR t.table_catalog ILIKE ? ESCAPE '/')");
    expect(sql).toContain('COUNT(*) OVER () AS total');
    expect(sql.endsWith('ORDER BY m.table_name, m.table_catalog, m.table_schema LIMIT 3')).toBe(true);
    expect(last().options.ordinalParameters).toEqual(['%ord%', '%ord%', '%ord%']);
    expect(page.items.map((t) => [t.database, t.schema, t.name])).toEqual([['sales', 'core', 'a'], ['sales', 'core', 'b']]);
    expect(page.total).toBe(3);
    expect(JSON.parse(page.next!)).toEqual(['b', 'sales', 'core']);
  });

  it('goes on after the cursor, whose values are parameters', async () => {
    fake.answer = () => ({ rows: [found('c')] });
    const page = await driver.searchTables(params, { limit: 2, after: JSON.stringify(['b', 'sales', 'core']) });
    expect(squash(last().sql)).toContain(
      ' m WHERE m.table_name > ? OR (m.table_name = ? AND (m.table_catalog > ? OR (m.table_catalog = ? AND m.table_schema > ?)))',
    );
    expect(last().options.ordinalParameters).toEqual(['b', 'b', 'sales', 'sales', 'core']);
    expect(page.next).toBeNull();
  });

  it('refuses a cursor that is not one, before a connection is opened', async () => {
    for (const after of ['{}', '["a"]', '["a","b",1]', 'nonsense']) {
      await expect(driver.searchTables(params, { limit: 1, after })).rejects.toThrow();
    }
    expect(fake.clients).toBe(0);
  });

  it('counts 0 on an empty first page, and leaves the count out of an empty later page', async () => {
    await expect(driver.searchTables(params, { limit: 2 })).resolves.toEqual({ items: [], next: null, total: 0 });
    await expect(driver.searchTables(params, { limit: 2, after: '["a","b","c"]' })).resolves.toEqual({ items: [], next: null });
  });

  it('searches one catalog and one schema, by table name only', async () => {
    await driver.searchTables(params, { database: 'sales', schema: 'Core', q: 'x', limit: 10 });
    const sql = squash(last().sql);
    expect(sql).toContain('FROM `sales`.information_schema.tables t');
    expect(sql).not.toContain('NOT IN');
    expect(sql).toContain("(t.table_name ILIKE ? ESCAPE '/')");
    expect(last().options.ordinalParameters).toEqual(['core', '%x%']);
  });

  it.each([
    [['VIEW'] as const, "AND t.table_type LIKE '%VIEW%'"],
    [['TABLE'] as const, "AND NOT (t.table_type LIKE '%VIEW%')"],
    [[] as const, 'AND 1 = 0'],
  ])('filters the types %j', async (types, clause) => {
    await driver.searchTables(params, { types: [...types], limit: 1 });
    expect(squash(last().sql)).toContain(clause);
  });

  it('takes %, _ and the escape character of a search as they are', async () => {
    await driver.searchTables(params, { database: 'sales', schema: 'core', q: "100%_a/b\\c'd", limit: 1 });
    expect(last().options.ordinalParameters).toEqual(['core', "%100/%/_a//b\\c'd%"]);
    expect(last().sql).not.toContain('100');
  });

  it('binds all names as one parameter, in lower case, and never in the statement (#1343)', async () => {
    fake.answer = () => ({ rows: [found('pedidos')] });
    const names = ['Pedidos', "o'brien", 'a|b.*', 'x/y'];
    await driver.searchTables(params, { names, database: 'sales', limit: 10 });

    expect(squash(last().sql)).toContain("array_contains(split(?, '/'), t.table_name)");
    // A name with the separator can be no name of a table: it must not become two
    expect(last().options.ordinalParameters).toEqual(["pedidos/o'brien/a|b.*"]);
    expect(last().sql).not.toContain('brien');
  });
});

describe('hostile names', () => {
  const hostile = "a`b\"c\\d'; DROP TABLE t; --";

  it('stay inside backticks or in parameters', async () => {
    await driver.listTables(params, hostile, hostile);
    expect(last().sql).toContain("`a``b\"c\\d'; DROP TABLE t; --`.information_schema.tables");
    expect(last().sql.split('DROP TABLE').length).toBe(2);
    expect(last().options.ordinalParameters).toEqual([hostile.toLowerCase()]);

    await driver.getSampleData(params, 'c', 's', 'x` ; DROP TABLE t; --', 3);
    expect(last().sql).toBe('SELECT * FROM `c`.`s`.`x`` ; DROP TABLE t; --` LIMIT 3');
  });

  it('are refused, before anything connects, when they cannot be quoted', async () => {
    for (const name of ['', 'a\0b', '\ud800']) {
      await expect(driver.listSchemas(params, name)).rejects.toThrow('Cannot');
      await expect(driver.listTables(params, 'c', name)).rejects.toThrow('Cannot');
      await expect(driver.getSampleData(params, 'c', 's', name)).rejects.toThrow('Cannot');
      await expect(driver.getColumnStats(params, 'c', 's', 't', name)).rejects.toThrow('Cannot');
    }
    expect(fake.clients).toBe(0);
  });
});

describe('samples, statistics and overlap', () => {
  it('reads sample rows as arrays in column order', async () => {
    fake.answer = () => ({ columns: [{ name: 'b', position: 2 }, { name: 'a', position: 1 }], rows: [{ a: 1, b: 2 }] });
    await expect(driver.getSampleData(params, 'c', 's', 't', 2.7)).resolves.toEqual({ columns: ['a', 'b'], rows: [[1, 2]] });
    expect(last().sql).toBe('SELECT * FROM `c`.`s`.`t` LIMIT 2');
  });

  it('reads the statistics of a column', async () => {
    fake.answer = (sql) =>
      sql.includes('distinct_count')
        ? { rows: [{ distinct_count: '3', null_count: 1, total_count: 10, min_value: 'a', max_value: 'c' }] }
        : { rows: [{ sample_value: 'a' }, { sample_value: 'b' }] };
    await expect(driver.getColumnStats(params, 'c', 's', 't', 'x`y')).resolves.toEqual({
      distinctCount: 3, nullCount: 1, totalCount: 10, sampleValues: ['a', 'b'], min: 'a', max: 'c',
    });
    expect(squash(fake.statements[0])).toBe(
      'SELECT COUNT(DISTINCT `x``y`) AS distinct_count, COUNT(*) - COUNT(`x``y`) AS null_count, COUNT(*) AS total_count, ' +
        'CAST(MIN(`x``y`) AS STRING) AS min_value, CAST(MAX(`x``y`) AS STRING) AS max_value FROM `c`.`s`.`t`',
    );
    expect(fake.statements[1]).toBe('SELECT DISTINCT CAST(`x``y` AS STRING) AS sample_value FROM `c`.`s`.`t` WHERE `x``y` IS NOT NULL LIMIT 10');
  });

  it('measures the overlap of two columns', async () => {
    fake.answer = () => ({ rows: [{ child_distinct: '4', child_null: '1', child_total: '10', parent_distinct: '8', overlap: '2' }] });
    await expect(driver.getColumnValueOverlap(params, 'c', 's', 'child', 'fk', 'p', 'parent', 'id', 50)).resolves.toEqual({
      childDistinctCount: 4, childNullCount: 1, childSampleSize: 10, parentDistinctCount: 8, overlapCount: 2, overlapRatio: 0.5, nullRatio: 0.1,
    });
    const sql = squash(last().sql);
    expect(sql).toContain('SELECT `fk` AS val FROM `c`.`s`.`child` LIMIT 50');
    expect(sql).toContain('SELECT DISTINCT CAST(`id` AS STRING) AS val FROM `c`.`p`.`parent` WHERE `id` IS NOT NULL LIMIT 50');
  });
});

describe('agent SQL', () => {
  const rows = (n: number) => ({ columns: [{ name: 'id', type: 4 }], rows: Array.from({ length: n }, (_, i) => ({ id: i })) });

  it('sends the statement unchanged with the time limit and reads at most maxRows + 1 rows', async () => {
    fake.answer = () => rows(50_000);
    const result = await driver.executeReadOnlyQuery(params, 'SELECT id FROM t ORDER BY id LIMIT 100', 500);
    expect(fake.executed.map((e) => e.sql)).toEqual([
      `SET STATEMENT_TIMEOUT = ${DATABRICKS_STATEMENT_TIMEOUT_SECONDS}`,
      'SELECT id FROM t ORDER BY id LIMIT 100',
    ]);
    expect(last().options).toMatchObject({ maxRows: 501, useCloudFetch: false, queryTimeout: 30 });
    // The first is the SET of the session
    expect(fake.fetchSizes.slice(1)).toEqual([501]);
    expect(result).toMatchObject({ rowCount: 500, truncated: true });
    expect(result.columns).toEqual(['id']);
    allClosed();
    expect(fake.operationCloses).toBe(fake.executed.length);
  });

  it('reads a larger result in chunks of 10,000 and says when nothing was cut', async () => {
    fake.answer = () => rows(25_000);
    const result = await driver.executeReadOnlyQuery(params, 'SELECT id FROM t', 25_000);
    expect(result).toMatchObject({ rowCount: 25_000, truncated: false });
    expect(Math.max(...fake.fetchSizes)).toBe(10_000);
  });

  it.each([[60_000, 60], [1, 1], [10_000_000, 3600], [Number.NaN, 30]])('takes the time limit %d ms as %d s', async (ms, seconds) => {
    await (await driver.openSession(params, { statementTimeoutMs: ms })).close();
    expect(fake.executed[0].sql).toBe(`SET STATEMENT_TIMEOUT = ${seconds}`);
  });

  it('names the catalog of the connection when the session opens', async () => {
    await driver.executeReadOnlyQuery(databricksParams({ databaseName: 'sales' }), 'SELECT 1');
    expect(fake.sessionRequests).toEqual([{ initialCatalog: 'sales' }]);
  });

  it('refuses a write before anything reaches the SDK', async () => {
    await expect(driver.executeReadOnlyQuery(params, 'DELETE FROM t')).rejects.toBeInstanceOf(ReadOnlyViolationError);
    await expect(driver.validateQuery(params, 'DROP TABLE t')).rejects.toBeInstanceOf(ReadOnlyViolationError);
    expect(fake.clients).toBe(0);
  });

  it('uses one session for several statements and catalog calls, and closes it once', async () => {
    const session = await driver.openSession(params);
    await session.query('SELECT 1', 1);
    await driver.listDatabases(params, session);
    await driver.listSchemas(params, 'sales', session);
    await expect(session.isAlive!()).resolves.toBe(true);
    await expect((session as any).describe('SELECT id FROM t LIMIT 0')).resolves.toEqual([]);
    expect(fake.clients).toBe(1);
    expect(fake.sessionCloses).toBe(0);
    await session.close();
    await session.close();
    expect([fake.sessionCloses, fake.clientCloses]).toEqual([1, 1]);
    await expect(session.query('SELECT 1', 1)).rejects.toThrow('connection closed');
    await expect(session.isAlive!()).resolves.toBe(false);
  });

  it('refuses a write on an open session too, and by describe', async () => {
    const session = await driver.openSession(params);
    const sent = fake.executed.length;
    for (const call of [() => session.query('DELETE FROM t', 1), () => session.validate('DELETE FROM t'), () => (session as any).describe('DELETE FROM t')]) {
      await expect(call()).rejects.toBeInstanceOf(ReadOnlyViolationError);
    }
    expect(fake.executed).toHaveLength(sent);
    await session.close();
  });

  it('closes the session when setting it up fails', async () => {
    fake.answer = () => ({ rows: [] });
    const session = jest.spyOn(require('../databricks.driver').DatabricksSession.prototype, 'setUp').mockRejectedValueOnce(new Error('no'));
    await expect(driver.openSession(params)).rejects.toThrow('no');
    allClosed();
    session.mockRestore();
  });
});

describe('dry run', () => {
  it('explains a query and never runs it', async () => {
    fake.answer = () => ({ rows: [{ plan: '== Physical Plan ==' }] });
    await expect(driver.validateQuery(params, 'SELECT id FROM t')).resolves.toEqual({ ok: true });
    expect(fake.statements).toEqual(['EXPLAIN\nSELECT id FROM t\n']);
  });

  it('reads the error that Spark writes into the plan', async () => {
    fake.answer = () => ({ rows: [{ plan: 'Error occurred during query planning:\n[UNRESOLVED_COLUMN] no column `x`. SQLSTATE: 42703' }] });
    await expect(driver.validateQuery(params, 'SELECT x FROM t')).resolves.toMatchObject({ ok: false, code: '42703' });
  });

  it('skips a statement that cannot be explained', async () => {
    await expect(driver.validateQuery(params, 'SHOW TABLES')).resolves.toEqual({ ok: true, skipped: true });
    expect(fake.statements).toEqual([]);
  });

  it('reports a refused statement with its SQLSTATE', async () => {
    fake.answer = () => failure('bad syntax', { response: { sqlState: '42601' } });
    await expect(driver.validateQuery(params, 'SELECT x FROM t')).resolves.toEqual({ ok: false, error: 'bad syntax', code: '42601' });
  });
});

describe('time limits and cancelling', () => {
  it('cancels a statement over the time limit of the call', async () => {
    fake.answer = () => 'hang';
    jest.useFakeTimers();
    const session = await driver.openSession(params);
    const result = session.query('SELECT 1 FROM slow', 1, { timeoutMs: 2_000 }).catch((e: any) => e);
    await jest.advanceTimersByTimeAsync(2_001);
    const error = await result;
    expect(error).toMatchObject({ code: '57014' });
    expect(classifyWarehouseError(error).class).toBe('timeout');
    expect(fake.cancels).toBe(1);
  });

  it('cancels a statement whose handle arrives after its time limit', async () => {
    fake.holdExecute = /slow/;
    jest.useFakeTimers();
    const session = await driver.openSession(params);
    const result = session.query('SELECT 1 FROM slow', 1, { timeoutMs: 1_000 }).catch((e: any) => e);
    await jest.advanceTimersByTimeAsync(1_001);
    await expect(result).resolves.toMatchObject({ code: '57014' });
    expect(fake.cancels).toBe(0);
    fake.releaseExecute();
    await jest.advanceTimersByTimeAsync(1);
    expect(fake.cancels).toBe(1);
  });

  it('cancels the running statement when the session is closed, and reports it closed', async () => {
    fake.answer = () => 'hang';
    const session = await driver.openSession(params);
    const result = session.query('SELECT 1', 1).catch((e: Error) => e.message);
    await new Promise((resolve) => setImmediate(resolve));
    await session.cancel!();
    await expect(result).resolves.toBe('connection closed: the session was closed');
    expect(fake.cancels).toBe(1);
    allClosed();
  });

  it('cancels the statement when the budget of the request ends (#828)', async () => {
    fake.answer = () => 'hang';
    const request = runWithRequestBudget(30, () => driver.executeReadOnlyQuery(params, 'SELECT 1'));
    await expect(request).rejects.toBeInstanceOf(RequestTimedOutException);
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(fake.cancels).toBe(1);
    allClosed();
  });

  it('opens nothing once the budget has ended', async () => {
    await runWithRequestBudget(10, async () => {
      await new Promise((resolve) => setTimeout(resolve, 30));
      await expect(driver.listDatabases(params)).rejects.toBeInstanceOf(RequestTimedOutException);
    }).catch(() => undefined);
    await new Promise((resolve) => setTimeout(resolve, 40));
    expect(fake.clients).toBe(0);
  });

  it('takes a session that does not open in 15 seconds for a warehouse that does not run, and closes a late one', async () => {
    fake.holdOpen = true;
    jest.useFakeTimers();
    const result = driver.listDatabases(params).catch((e: unknown) => e);
    await jest.advanceTimersByTimeAsync(14_999);
    await jest.advanceTimersByTimeAsync(2);
    const error = await result;
    expect(error).toBeInstanceOf(NoWarehouseError);
    expect(classifyWarehouseError(error).class).toBe('unavailable');
    expect(fake.executed).toEqual([]);
    expect(fake.clientCloses).toBeGreaterThanOrEqual(1);
    fake.releaseOpen();
    await jest.advanceTimersByTimeAsync(1);
    expect(fake.sessionCloses).toBe(1);
  });
});

describe('no warehouse, no Unity Catalog', () => {
  it.each([
    'The SQL warehouse is stopped.',
    'Warehouse abc was deleted',
    'The endpoint cannot be started',
    'SQL warehouse is not running',
  ])('%s', async (message) => {
    fake.answer = () => failure(message);
    await expect(driver.listDatabases(params)).rejects.toBeInstanceOf(NoWarehouseError);
    allClosed();
  });

  it('does not take a refused statement that only mentions a warehouse for a stopped one', () => {
    const error = databricksError(failure('column warehouse is stopped is not found', { response: { sqlState: '42703' } }));
    expect(error).toMatchObject({ code: '42703' });
  });

  it.each([
    '[UC_NOT_ENABLED] Unity Catalog is not enabled on this cluster.',
    '[TABLE_OR_VIEW_NOT_FOUND] The table or view `system`.`information_schema`.`catalogs` cannot be found.',
    "Catalog 'system' not found",
  ])('needs Unity Catalog: %s', async (message) => {
    fake.answer = () => failure(message);
    const error = await driver.listDatabases(params).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(UnityCatalogRequiredError);
    expect(classifyWarehouseError(error).class).toBe('unsupported');
  });

  it('keeps a catalog that does not exist a refused statement', async () => {
    fake.answer = () => failure('[NO_SUCH_CATALOG_EXCEPTION] Catalog nope was not found. SQLSTATE: 42704');
    const error = await driver.listSchemas(params, 'nope').catch((e: unknown) => e);
    expect(error).not.toBeInstanceOf(UnityCatalogRequiredError);
    expect(error).toMatchObject({ code: '42704' });
  });

  it.each(['hive_metastore', 'HIVE_METASTORE', 'spark_catalog'])('refuses %s before it connects', async (database) => {
    for (const call of [
      () => driver.listSchemas(params, database),
      () => driver.listTables(params, database, 's'),
      () => driver.listColumns(params, database, 's', 't'),
      () => driver.listForeignKeys(params, database, 's'),
      () => driver.countTables(params, database),
      () => driver.searchTables(params, { database, limit: 1 }),
    ]) {
      await expect(call()).rejects.toBeInstanceOf(UnityCatalogRequiredError);
    }
    expect(fake.clients).toBe(0);
  });
});

describe('errors of the SDK', () => {
  it('keeps the SQLSTATE, the timeout and a refused credential as codes', () => {
    expect(databricksError(failure('x', { response: { sqlState: '42P01' } }))).toMatchObject({ code: '42P01' });
    expect(databricksError(failure('x', { errorCode: 'TIMEOUT' }))).toMatchObject({ code: '57014' });
    expect(databricksError(failure('x', { statusCode: 403 }))).toMatchObject({ code: '28000' });
    expect(databricksError(failure('boom SQLSTATE: 22012'))).toMatchObject({ code: '22012' });
    const plain = new Error('something else');
    expect(databricksError(plain)).toBe(plain);
    expect(classifyThrownDryRunError(plain).class).toBe('connection');
  });

  it('reads what is no Error', () => {
    expect(databricksError(undefined)).toMatchObject({ message: 'Databricks gave no reason' });
    expect(databricksError({ response: { errorMessage: 'refused' } })).toBeInstanceOf(DatabricksError);
    expect(databricksError({ response: { errorMessage: 'refused' } }).message).toBe('refused');
  });
});
