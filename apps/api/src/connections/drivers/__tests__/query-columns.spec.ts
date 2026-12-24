/**
 * #669: the driver capabilities the test of a dataset query needs. Column
 * metadata of a statement (`describe`), a statement time limit per session,
 * and whether a login may write tables.
 */
import { ConnectionParams } from '../driver.interface';

// ─── Mock pg ─────────────────────────────────────────────────────────────────

const pgQuery = jest.fn();
const pgEnd = jest.fn();
const PgClient = jest.fn().mockImplementation(() => ({ connect: jest.fn(async () => undefined), query: pgQuery, end: pgEnd, on: jest.fn() }));
jest.mock('pg', () => ({ Client: jest.fn((...args: unknown[]) => (PgClient as any)(...args)) }));

// ─── Mock snowflake-sdk ──────────────────────────────────────────────────────

const sfExecuted: { sqlText: string; parameters?: Record<string, unknown> }[] = [];
let sfColumns: { getName: () => string; getType?: () => string }[] = [];
const sfConnection = {
  connect: (cb: (err: Error | null, conn: unknown) => void) => cb(null, sfConnection),
  execute: (opts: { sqlText: string; parameters?: Record<string, unknown>; complete: (err: Error | null, stmt: unknown) => void }) => {
    sfExecuted.push({ sqlText: opts.sqlText, parameters: opts.parameters });
    opts.complete(null, { getColumns: () => sfColumns, streamRows: () => { throw new Error('describe must not read rows'); } });
  },
  destroy: (cb: (err: Error | null) => void) => cb(null),
};
jest.mock('snowflake-sdk', () => ({ createConnection: () => sfConnection }));

import { DataLakeSession, LAKE_STATEMENT_TIMEOUT_MS } from '../datalake-base.driver';
import { PG_STATEMENT_TIMEOUT_MS, PostgreSQLDriver } from '../postgresql.driver';
import { isReadOnlyViolation } from '../read-only-sql';
import { SnowflakeDriver } from '../snowflake.driver';

const params: ConnectionParams = { host: 'localhost', port: 5432, databaseName: 'db', username: 'u', password: 'p', useSsl: false };
const ZERO_ROWS = 'SELECT * FROM (\nSELECT id, email, 1 + 1 AS two FROM public.customers\n) AS q LIMIT 0';

beforeEach(() => {
  jest.clearAllMocks();
  sfExecuted.length = 0;
  pgEnd.mockResolvedValue(undefined);
  pgQuery.mockResolvedValue({ fields: [], rows: [] });
});

describe('PostgreSQL', () => {
  it('sets the statement time limit the caller asks for, and the default without one', async () => {
    await new PostgreSQLDriver().openSession(params, { statementTimeoutMs: 45_000 });
    expect(pgQuery.mock.calls[0][0]).toBe('SET statement_timeout = 45000');
    // The client gives up only after the server has
    expect(PgClient.mock.calls[0][0].query_timeout).toBeGreaterThan(45_000);

    jest.clearAllMocks();
    pgQuery.mockResolvedValue({ fields: [], rows: [] });
    await new PostgreSQLDriver().openSession(params);
    expect(pgQuery.mock.calls[0][0]).toBe(`SET statement_timeout = ${PG_STATEMENT_TIMEOUT_MS}`);
    expect(pgQuery.mock.calls[1][0]).toBe('SET default_transaction_read_only = on');
  });

  it('says its session is read-only', async () => {
    expect((await new PostgreSQLDriver().openSession(params)).readOnlySession).toBe(true);
  });

  it('describes a statement in a read-only transaction: type names, and the table only of a plain column', async () => {
    const session = await new PostgreSQLDriver().openSession(params);
    pgQuery.mockImplementation(async (q: unknown) => {
      if (typeof q === 'object' && (q as { text: string }).text === ZERO_ROWS) {
        return {
          rows: [],
          fields: [
            { name: 'id', dataTypeID: 23, tableID: 16400, columnID: 1 },
            { name: 'email', dataTypeID: 1043, tableID: 16400, columnID: 2 },
            { name: 'two', dataTypeID: 23, tableID: 0, columnID: 0 },
          ],
        };
      }
      if (typeof q === 'string' && q.includes('format_type')) {
        return {
          rows: [
            { kind: 'type', id: 23, name: 'integer', schema: null },
            { kind: 'type', id: 1043, name: 'character varying', schema: null },
            { kind: 'table', id: 16400, name: 'customers', schema: 'public' },
          ],
        };
      }
      return { fields: [], rows: [] };
    });
    pgQuery.mockClear();

    const columns = await session.describe!(ZERO_ROWS);

    expect(columns).toEqual([
      { name: 'id', dataType: 'integer', fromTable: { schema: 'public', table: 'customers' } },
      { name: 'email', dataType: 'character varying', fromTable: { schema: 'public', table: 'customers' } },
      { name: 'two', dataType: 'integer' },
    ]);
    const sent = pgQuery.mock.calls.map((c) => c[0]);
    expect(sent[0]).toBe('BEGIN TRANSACTION READ ONLY');
    expect(sent[1]).toMatchObject({ text: ZERO_ROWS, queryMode: 'extended' });
    expect(pgQuery.mock.calls[2][1]).toEqual([[23, 1043], [16400]]);
    expect(sent[3]).toBe('COMMIT');
  });

  it('rolls back and passes the error on when the statement fails', async () => {
    const session = await new PostgreSQLDriver().openSession(params);
    const refused = Object.assign(new Error('column "emial" does not exist'), { code: '42703', position: '24' });
    pgQuery.mockImplementation(async (q: unknown) => {
      if (typeof q === 'object') throw refused;
      return { fields: [], rows: [] };
    });
    pgQuery.mockClear();

    await expect(session.describe!(ZERO_ROWS)).rejects.toBe(refused);
    expect(pgQuery.mock.calls.map((c) => c[0]).pop()).toBe('ROLLBACK');
  });

  it('refuses a write before anything is sent', async () => {
    const session = await new PostgreSQLDriver().openSession(params);
    pgQuery.mockClear();
    const error = await session.describe!('DELETE FROM public.customers').catch((e) => e);
    expect(isReadOnlyViolation(error)).toBe(true);
    expect(pgQuery).not.toHaveBeenCalled();
  });

  it('asks the catalog whether the login may write the tables', async () => {
    pgQuery.mockResolvedValue({ rows: [{ writable: true }] });
    const tables = [{ schema: 'public', table: 'customers' }, { schema: 'sales', table: 'orders' }];
    expect(await new PostgreSQLDriver().canWriteTables(params, 'db', tables)).toBe(true);
    const [text, values] = pgQuery.mock.calls[0];
    expect(text).toContain("has_table_privilege(c.oid, 'INSERT, UPDATE, DELETE, TRUNCATE')");
    expect(values).toEqual([['public', 'sales'], ['customers', 'orders']]);
    expect(pgEnd).toHaveBeenCalled();

    pgQuery.mockResolvedValue({ rows: [{ writable: false }] });
    expect(await new PostgreSQLDriver().canWriteTables(params, 'db', tables)).toBe(false);
  });

  it('asks nothing for no tables', async () => {
    expect(await new PostgreSQLDriver().canWriteTables(params, 'db', [])).toBe(false);
    expect(PgClient).not.toHaveBeenCalled();
  });
});

describe('Snowflake', () => {
  const sfParams: ConnectionParams = { ...params, host: 'acct.snowflakecomputing.com', port: 443, options: { account: 'acct', warehouse: 'WH' } };

  it('sets the statement time limit the caller asks for, in whole seconds', async () => {
    await new SnowflakeDriver().openSession(sfParams, { statementTimeoutMs: 45_500 });
    expect(sfExecuted[0].sqlText).toBe('ALTER SESSION SET STATEMENT_TIMEOUT_IN_SECONDS = 46');
  });

  it('offers no read-only session and cannot tell whether a login may write', async () => {
    const driver = new SnowflakeDriver();
    expect((await driver.openSession(sfParams)).readOnlySession).toBeFalsy();
    expect((driver as { canWriteTables?: unknown }).canWriteTables).toBeUndefined();
  });

  it('describes a statement from its column metadata, as one statement, without reading a row', async () => {
    sfColumns = [
      { getName: () => 'ID', getType: () => 'FIXED' },
      { getName: () => 'EMAIL', getType: () => 'text' },
      { getName: () => 'OLD_SDK' },
    ];
    const session = await new SnowflakeDriver().openSession(sfParams);
    const columns = await session.describe!(ZERO_ROWS);

    expect(columns).toEqual([
      { name: 'ID', dataType: 'fixed' },
      { name: 'EMAIL', dataType: 'text' },
      { name: 'OLD_SDK', dataType: 'unknown' },
    ]);
    expect(sfExecuted[1]).toEqual({ sqlText: ZERO_ROWS, parameters: { MULTI_STATEMENT_COUNT: 1 } });
  });

  it('refuses a write before anything is sent', async () => {
    const session = await new SnowflakeDriver().openSession(sfParams);
    const before = sfExecuted.length;
    const error = await session.describe!('DELETE FROM PUBLIC.CUSTOMERS').catch((e) => e);
    expect(isReadOnlyViolation(error)).toBe(true);
    expect(sfExecuted).toHaveLength(before);
  });
});

describe('file connections (DuckDB)', () => {
  const fakeDuck = (query: jest.Mock) => ({ query, queryCapped: jest.fn(), interrupt: jest.fn(), registerView: jest.fn(), registerPartitionedView: jest.fn(), close: jest.fn() });

  it('describes a statement with DESCRIBE, which reads no row', async () => {
    const query = jest.fn(async () => ({
      columns: ['column_name', 'column_type', 'null'],
      rows: [
        ['id', 'INTEGER', 'YES'],
        ['email', 'VARCHAR', 'YES'],
      ],
    }));
    const session = new DataLakeSession(fakeDuck(query) as any, async () => []);

    expect(await session.describe(`${ZERO_ROWS};`)).toEqual([
      { name: 'id', dataType: 'integer' },
      { name: 'email', dataType: 'varchar' },
    ]);
    expect(query).toHaveBeenCalledWith(`DESCRIBE\n${ZERO_ROWS}\n`);
    expect((session as { readOnlySession?: boolean }).readOnlySession).toBeFalsy();
  });

  it('interrupts a statement past the time limit and fails with a timeout', async () => {
    const duck = fakeDuck(jest.fn());
    duck.queryCapped.mockImplementation(() => new Promise(() => undefined));
    const session = new DataLakeSession(duck as any, async () => [], 20);

    await expect(session.query('SELECT 1 AS a', 5)).rejects.toThrow('statement timeout');
    expect(duck.interrupt).toHaveBeenCalledTimes(1);
  });

  it.each<[string, (session: DataLakeSession) => Promise<unknown>, string]>([
    ['a view that is registered', (s) => s.query('SELECT 1 AS a FROM t', 5), 'registerView'],
    ['the view of a dry run', (s) => s.validate('SELECT 1 AS a FROM t'), 'registerView'],
    ['a dry run', (s) => s.validate('SELECT 1 AS a FROM t'), 'query'],
    ['a describe', (s) => s.describe('SELECT 1 AS a FROM t'), 'query'],
  ])('the limit covers %s: a timeout is thrown and the session is dead', async (_name, call, hangs) => {
    const duck = fakeDuck(jest.fn());
    (duck as any)[hangs].mockImplementation(() => new Promise(() => undefined));
    const view = { ref: { database: null, schema: null, name: 't' }, uri: 's3://lake/t.parquet', partitioned: false };
    const session = new DataLakeSession(duck as any, async () => [view], 20);

    await expect(call(session)).rejects.toThrow(/^statement timeout$/);
    expect(duck.interrupt).toHaveBeenCalledTimes(1);
    expect(await session.isAlive()).toBe(false);
    await expect(session.validate('SELECT 1 AS a FROM t')).rejects.toThrow('connection closed');
  });

  it('a ping that hangs ends the session', async () => {
    const duck = fakeDuck(jest.fn(() => new Promise(() => undefined)));
    const session = new DataLakeSession(duck as any, async () => [], 20);
    expect(await session.isAlive()).toBe(false);
    expect(duck.interrupt).toHaveBeenCalledTimes(1);
  });

  it('a dry run on a process that is gone throws: the statement was not judged', async () => {
    const duck = fakeDuck(jest.fn(async () => Promise.reject(new Error('connection closed: the DuckDB process ended (SIGKILL)'))));
    await expect(new DataLakeSession(duck as any, async () => []).validate('SELECT 1 AS a FROM t')).rejects.toThrow('connection closed');
  });

  it('has a limit above that of the databases when none is asked for', async () => {
    const timer = jest.spyOn(global, 'setTimeout');
    const duck = fakeDuck(jest.fn());
    duck.queryCapped.mockResolvedValue({ columns: ['a'], rows: [[1]] });
    const session = new DataLakeSession(duck as any, async () => []);

    expect(await session.query('SELECT 1 AS a', 5)).toEqual({ columns: ['a'], rows: [[1]], rowCount: 1, truncated: false });
    expect(timer.mock.calls.map((call) => call[1])).toEqual([LAKE_STATEMENT_TIMEOUT_MS]);
    expect(LAKE_STATEMENT_TIMEOUT_MS).toBeGreaterThan(PG_STATEMENT_TIMEOUT_MS);
    expect(duck.interrupt).not.toHaveBeenCalled();
    timer.mockRestore();
  });
});
