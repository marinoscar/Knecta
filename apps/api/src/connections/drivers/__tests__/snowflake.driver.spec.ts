import { Readable } from 'stream';
import { ConnectionParams } from '../driver.interface';

// ==========================================
// Fake snowflake-sdk connection with a streamed result ("fake cursor")
// ==========================================

interface Executed {
  sqlText: string;
  parameters?: Record<string, unknown>;
  streamResult?: boolean;
}

const executed: Executed[] = [];
const streamed: Array<{ start?: number; end?: number; emitted: number }> = [];
let table: Record<string, unknown>[] = [];
let failWith: ((sql: string) => Error | null) | null = null;
/** Rows per statement; `undefined` falls back to the shared `table`. */
let answer: ((sql: string) => Record<string, unknown>[] | undefined) | null = null;
const mockDestroy = jest.fn((cb: (err: Error | null) => void) => cb(null));
const mockIsValidAsync = jest.fn(async () => true);
/** A statement whose text says so never ends by itself; cancelling it fails it, as Snowflake does. */
const HANGS = /never_ends/;
const running: Array<(err: Error) => void> = [];
const mockCancel = jest.fn((cb: (err: Error | null) => void) => {
  running.splice(0).forEach((fail) => fail(new Error('SQL execution canceled')));
  cb(null);
});

function makeStatement() {
  return {
    cancel: mockCancel,
    getColumns: () => (table[0] ? Object.keys(table[0]) : ['ID']).map((name) => ({ getName: () => name })),
    getNumRows: () => table.length,
    streamRows: (opts: { start?: number; end?: number } = {}) => {
      const start = opts.start ?? 0;
      const end = opts.end ?? table.length - 1;
      const record = { ...opts, emitted: 0 };
      streamed.push(record);
      let i = start;
      return new Readable({
        objectMode: true,
        read() {
          if (i > end || i >= table.length) {
            this.push(null);
            return;
          }
          record.emitted++;
          this.push(table[i++]);
        },
      });
    },
  };
}

const fakeConnection = {
  connect: (cb: (err: Error | null, conn: unknown) => void) => cb(null, fakeConnection),
  execute: (opts: Executed & { complete: (err: Error | null, stmt: unknown, rows?: unknown[]) => void }) => {
    executed.push({ sqlText: opts.sqlText, parameters: opts.parameters, streamResult: opts.streamResult });
    const statement = makeStatement();
    if (HANGS.test(opts.sqlText)) {
      running.push((error) => opts.complete(error, statement));
      return statement;
    }
    const err = failWith?.(opts.sqlText) ?? null;
    if (err) {
      opts.complete(err, statement);
      return statement;
    }
    opts.complete(null, statement, opts.streamResult ? undefined : (answer?.(opts.sqlText) ?? table));
    return statement;
  },
  destroy: mockDestroy,
  isValidAsync: mockIsValidAsync,
};
/** A new object each time, as the SDK gives: the driver remembers what it stopped per connection. */
const mockCreateConnection = jest.fn(() => {
  const connection: typeof fakeConnection = { ...fakeConnection, connect: (cb) => cb(null, connection) };
  return connection;
});

jest.mock('snowflake-sdk', () => ({ createConnection: (...a: unknown[]) => mockCreateConnection(...(a as [])) }));

import { RequestTimedOutException, runWithRequestBudget } from '../../../common/request-budget';
import { randomBytes } from 'crypto';
import { encrypt, getEncryptionKey } from '../../../common/utils/encryption.util';
import { DiscoveryService } from '../../../discovery/discovery.service';
import { WarehouseConnectionPool } from '../../pool/warehouse-connection-pool.service';
import { SnowflakeDriver, SNOWFLAKE_STATEMENT_TIMEOUT_SECONDS } from '../snowflake.driver';

const params: ConnectionParams = {
  host: 'acct.snowflakecomputing.com',
  port: 443,
  databaseName: 'DB',
  username: 'u',
  password: 'p',
  useSsl: true,
  options: { account: 'acct', warehouse: 'WH' },
};

const rowsOf = (n: number) => Array.from({ length: n }, (_, i) => ({ ID: i, NAME: `n${i}` }));

beforeEach(() => {
  jest.clearAllMocks();
  executed.length = 0;
  streamed.length = 0;
  table = rowsOf(3);
  failWith = null;
  answer = null;
  running.length = 0;
});

describe('SnowflakeDriver.executeReadOnlyQuery', () => {
  it('takes a time limit from the caller, 30 seconds without one (#759)', async () => {
    const driver = new SnowflakeDriver();
    await driver.executeReadOnlyQuery(params, 'SELECT ID FROM T', 1, { statementTimeoutMs: 60_000 });
    await driver.executeReadOnlyQuery(params, 'SELECT ID FROM T', 1);
    expect(executed.map((e) => e.sqlText).filter((sql) => sql.startsWith('ALTER SESSION'))).toEqual([
      'ALTER SESSION SET STATEMENT_TIMEOUT_IN_SECONDS = 60',
      'ALTER SESSION SET STATEMENT_TIMEOUT_IN_SECONDS = 30',
    ]);
  });

  it('sets the timeout, sends one statement with MULTI_STATEMENT_COUNT = 1 and streams the result', async () => {
    const result = await new SnowflakeDriver().executeReadOnlyQuery(params, 'SELECT ID, NAME FROM T', 2);
    expect(executed.map((e) => e.sqlText)).toEqual([
      `ALTER SESSION SET STATEMENT_TIMEOUT_IN_SECONDS = ${SNOWFLAKE_STATEMENT_TIMEOUT_SECONDS}`,
      'SELECT ID, NAME FROM T',
    ]);
    expect(executed[1]).toMatchObject({ parameters: { MULTI_STATEMENT_COUNT: 1 }, streamResult: true });
    expect(result).toEqual({ columns: ['ID', 'NAME'], rows: [[0, 'n0'], [1, 'n1']], rowCount: 2, truncated: true });
    expect(mockDestroy).toHaveBeenCalled();
  });

  it('gives one statement less time as its own parameter, never more (#847)', async () => {
    const session = await new SnowflakeDriver().openSession(params);
    for (const timeoutMs of [1_500, 0, 60_000]) await session.query('SELECT ID FROM T', 1, { timeoutMs });
    expect(executed.filter((e) => e.sqlText === 'SELECT ID FROM T').map((e: any) => e.parameters)).toEqual([
      { MULTI_STATEMENT_COUNT: 1, STATEMENT_TIMEOUT_IN_SECONDS: 2 },
      { MULTI_STATEMENT_COUNT: 1, STATEMENT_TIMEOUT_IN_SECONDS: 1 },
      { MULTI_STATEMENT_COUNT: 1 },
    ]);
  });

  it('never reads more than maxRows + 1 rows from the stream', async () => {
    table = rowsOf(10_000);
    const result = await new SnowflakeDriver().executeReadOnlyQuery(params, 'SELECT * FROM BIG', 500);
    expect(streamed).toHaveLength(1);
    expect(streamed[0]).toMatchObject({ start: 0, end: 500 });
    expect(streamed[0].emitted).toBeLessThanOrEqual(501);
    expect(result).toMatchObject({ rowCount: 500, truncated: true });
  });

  it('reports truncated false when everything fits, and handles an empty result', async () => {
    table = rowsOf(500);
    await expect(new SnowflakeDriver().executeReadOnlyQuery(params, 'SELECT * FROM T', 500)).resolves.toMatchObject({
      rowCount: 500,
      truncated: false,
    });
    table = [];
    await expect(new SnowflakeDriver().executeReadOnlyQuery(params, 'SELECT * FROM T', 500)).resolves.toMatchObject({
      rows: [],
      rowCount: 0,
      truncated: false,
    });
  });

  it('keeps the statement\'s own ORDER BY ... LIMIT unchanged', async () => {
    const sql = 'SELECT ID FROM T ORDER BY ID DESC LIMIT 3';
    table = [{ ID: 9 }, { ID: 8 }, { ID: 7 }];
    const result = await new SnowflakeDriver().executeReadOnlyQuery(params, sql, 500);
    expect(executed[1].sqlText).toBe(sql);
    expect(result.rows).toEqual([[9], [8], [7]]);
  });

  it('rejects a write before connecting', async () => {
    await expect(new SnowflakeDriver().executeReadOnlyQuery(params, 'DELETE FROM T')).rejects.toThrow('read-only');
    expect(mockCreateConnection).not.toHaveBeenCalled();
  });
});

describe('SnowflakeDriver.validateQuery (dry run)', () => {
  it('accepts a valid query with EXPLAIN USING TEXT and never runs it', async () => {
    await expect(new SnowflakeDriver().validateQuery(params, 'SELECT ID FROM T')).resolves.toEqual({ ok: true });
    expect(executed.map((e) => e.sqlText)).toContain('EXPLAIN USING TEXT\nSELECT ID FROM T\n');
    expect(executed.map((e) => e.sqlText)).not.toContain('SELECT ID FROM T');
    expect(executed.find((e) => e.sqlText.startsWith('EXPLAIN'))).toMatchObject({
      parameters: { MULTI_STATEMENT_COUNT: 1 },
    });
  });

  it('reports a bad column', async () => {
    failWith = (sql) => (sql.startsWith('EXPLAIN') ? new Error("SQL compilation error: invalid identifier 'NOPE'") : null);
    await expect(new SnowflakeDriver().validateQuery(params, 'SELECT NOPE FROM T')).resolves.toEqual({
      ok: false,
      error: "SQL compilation error: invalid identifier 'NOPE'",
    });
  });

  it('reports a syntax error', async () => {
    failWith = (sql) => (sql.startsWith('EXPLAIN') ? new Error("SQL compilation error: syntax error line 1 at position 22 unexpected '<EOF>'.") : null);
    const result = await new SnowflakeDriver().validateQuery(params, 'SELECT ID FROM T WHERE');
    expect(result.ok).toBe(false);
  });

  it('skips the dry run for SHOW', async () => {
    await expect(new SnowflakeDriver().validateQuery(params, 'SHOW TABLES')).resolves.toEqual({ ok: true, skipped: true });
  });
});

describe('SnowflakeSession', () => {
  it('is reused across statements and checks liveness with isValidAsync', async () => {
    const session = await new SnowflakeDriver().openSession(params);
    await session.query('SELECT 1', 10);
    await session.query('SELECT 2', 10);
    expect(mockCreateConnection).toHaveBeenCalledTimes(1);
    expect(executed.filter((e) => e.sqlText.startsWith('ALTER SESSION'))).toHaveLength(1);
    expect(await session.isAlive()).toBe(true);
    mockIsValidAsync.mockResolvedValueOnce(false);
    expect(await session.isAlive()).toBe(false);
    await session.close();
    expect(await session.isAlive()).toBe(false);
  });
});

describe('Snowflake statements that are given up (#828)', () => {
  const SLOW = 'SELECT never_ends FROM t';
  /** Lets the cancel and the close that follow the end of a budget run. */
  const settle = () => new Promise((resolve) => setImmediate(resolve));

  it('cancels the running statement and closes the connection when the budget of the request ends', async () => {
    const outcome = runWithRequestBudget(50, () => new SnowflakeDriver().executeReadOnlyQuery(params, SLOW, 10));

    await expect(outcome).rejects.toBeInstanceOf(RequestTimedOutException);
    await settle();
    expect(mockCancel).toHaveBeenCalledTimes(1);
    expect(mockDestroy).toHaveBeenCalled();
  });

  it('cancels when the session is cancelled, and the session takes no further statement', async () => {
    const session = await new SnowflakeDriver().openSession(params);
    const query = session.query(SLOW, 10).catch((error: Error) => error.message);

    await session.cancel!();

    expect(mockCancel).toHaveBeenCalledTimes(1);
    expect(mockDestroy).toHaveBeenCalledTimes(1);
    expect(await query).toBe('SQL execution canceled');
    const sent = executed.length;
    await expect(session.query('SELECT 1', 10)).rejects.toThrow('the session was closed');
    expect(executed).toHaveLength(sent);
  });

  it('cancels nothing for a request that ends in time', async () => {
    await runWithRequestBudget(1_000, () => new SnowflakeDriver().executeReadOnlyQuery(params, 'SELECT 1', 10));

    expect(mockCancel).not.toHaveBeenCalled();
  });
});

describe('a database other than the one saved on the connection (#892)', () => {
  it('is the one every reader opens and names, pooled or not', async () => {
    process.env.ENCRYPTION_KEY ??= randomBytes(32).toString('base64');
    const connection = {
      ...params,
      id: 'c1',
      dbType: 'snowflake',
      encryptedCredential: encrypt('p', getEncryptionKey()),
    };
    answer = (sql) => (sql.startsWith('SHOW PRIMARY KEYS') ? [{ column_name: 'ID' }] : sql.includes('INFORMATION_SCHEMA') ? [{ COLUMN_NAME: 'ID' }] : undefined);
    const pool = new WarehouseConnectionPool();
    try {
      for (const warehousePool of [undefined, pool]) {
        const discovery = new DiscoveryService({ dataConnection: { findUnique: async () => connection } } as never, warehousePool);
        executed.length = 0;
        mockCreateConnection.mockClear();
        const at = ['c1', 'OTHER', 'PUBLIC', 'ORDERS'] as const;
        await discovery.listSchemas('c1', 'OTHER');
        await discovery.listTables('c1', 'OTHER', 'PUBLIC');
        await discovery.listColumns(...at);
        await discovery.profileColumnStats(...at, [{ name: 'ID', kind: 'numeric' }], 100);
        await discovery.getDistinctColumnValues(...at, 'ID', undefined, 5, null);
        await discovery.runRelationshipProof('c1', 'OTHER', { kind: 'uniqueness', schema: 'PUBLIC', table: 'ORDERS', columns: ['ID'] });
        await discovery.validateQuery('c1', 'SELECT ID FROM ORDERS', 'OTHER');
        await discovery.executeQuery('c1', 'SELECT ID FROM ORDERS', 10, 'OTHER');
        const session = await discovery.openReadOnlySession('c1', 'OTHER', {});
        await session.close();

        // A pooled listing reuses a session of the whole account, opened on the saved database: its statements name the other one (#1342)
        const opened = mockCreateConnection.mock.calls.map(([config]: unknown[]) => (config as { database?: string }).database);
        expect(opened.length).toBeGreaterThan(0);
        expect(new Set(opened)).toEqual(new Set(warehousePool ? ['DB', 'OTHER'] : ['OTHER']));
        const named = executed.map((e) => e.sqlText).filter((sql) => sql.includes('"'));
        expect(named.length).toBeGreaterThan(4);
        expect(named.filter((sql) => /"DB"/.test(sql) || !sql.includes('"OTHER"'))).toEqual([]);
      }
    } finally {
      await pool.onModuleDestroy();
    }
  });
});

describe('SnowflakeDriver.listTables', () => {
  const showRows = (tables: Record<string, unknown>[], views: Record<string, unknown>[]) => {
    answer = (sql) => (sql.startsWith('SHOW TABLES') ? tables : sql.startsWith('SHOW VIEWS') ? views : undefined);
  };

  it('sends SHOW TABLES then SHOW VIEWS on the qualified schema, on one connection', async () => {
    showRows([], []);
    await expect(new SnowflakeDriver().listTables(params, 'DB', 'PUBLIC')).resolves.toEqual([]);
    expect(executed.map((e) => e.sqlText)).toEqual([
      'SHOW TABLES IN SCHEMA "DB"."PUBLIC"',
      'SHOW VIEWS IN SCHEMA "DB"."PUBLIC"',
    ]);
    expect(mockCreateConnection).toHaveBeenCalledTimes(1);
    expect(mockDestroy).toHaveBeenCalledTimes(1);
  });

  it('does not read INFORMATION_SCHEMA and sends no binds', async () => {
    showRows([], []);
    const execute = jest.spyOn(fakeConnection, 'execute');
    await new SnowflakeDriver().listTables(params, 'DB', 'PUBLIC');
    expect(execute).toHaveBeenCalledTimes(2);
    for (const [opts] of execute.mock.calls) {
      expect(opts.sqlText).not.toContain('INFORMATION_SCHEMA');
      expect((opts as { binds?: unknown[] }).binds).toBeUndefined();
    }
    execute.mockRestore();
  });

  it('maps tables and views, with a row count for tables only', async () => {
    showRows(
      [
        { name: 'A_ORDERS', schema_name: 'PUBLIC', rows: '42' },
        { name: 'B_EMPTY', schema_name: 'PUBLIC', rows: 0 },
        { name: 'C_EXTERNAL', schema_name: 'PUBLIC', rows: null },
        { name: 'D_UNKNOWN', schema_name: 'PUBLIC' },
      ],
      [{ name: 'E_VIEW', schema_name: 'PUBLIC', rows: 7 }],
    );
    const result = await new SnowflakeDriver().listTables(params, 'DB', 'PUBLIC');
    expect(result).toEqual([
      { name: 'A_ORDERS', schema: 'PUBLIC', database: 'DB', type: 'TABLE', rowCountEstimate: 42 },
      { name: 'B_EMPTY', schema: 'PUBLIC', database: 'DB', type: 'TABLE', rowCountEstimate: 0 },
      { name: 'C_EXTERNAL', schema: 'PUBLIC', database: 'DB', type: 'TABLE', rowCountEstimate: undefined },
      { name: 'D_UNKNOWN', schema: 'PUBLIC', database: 'DB', type: 'TABLE', rowCountEstimate: undefined },
      { name: 'E_VIEW', schema: 'PUBLIC', database: 'DB', type: 'VIEW', rowCountEstimate: undefined },
    ]);
  });

  it('gives the comment of a table or view, and none when it is empty (#640)', async () => {
    showRows(
      [
        { name: 'A', comment: 'Orders of the shop' },
        { name: 'B', comment: '' },
        { name: 'C', comment: '   ' },
        { name: 'D', comment: null },
      ],
      [{ name: 'E', comment: 'A view' }],
    );
    const result = await new SnowflakeDriver().listTables(params, 'DB', 'PUBLIC');
    expect(result.map((t) => [t.name, t.comment])).toEqual([
      ['A', 'Orders of the shop'],
      ['B', undefined],
      ['C', undefined],
      ['D', undefined],
      ['E', 'A view'],
    ]);
    expect(result.filter((t) => 'comment' in t).map((t) => t.name)).toEqual(['A', 'E']);
  });

  it('falls back to the requested schema when a row has no schema_name', async () => {
    showRows([{ name: 'T' }], [{ name: 'V', schema_name: null }]);
    const result = await new SnowflakeDriver().listTables(params, 'DB', 'Sales');
    expect(result.map((t) => t.schema)).toEqual(['Sales', 'Sales']);
  });

  it('sorts tables and views together by name, a table before a view of the same name', async () => {
    showRows(
      [{ name: 'delta' }, { name: 'BETA' }, { name: 'SAME' }],
      [{ name: 'SAME' }, { name: 'ALPHA' }, { name: 'CHARLIE' }],
    );
    const result = await new SnowflakeDriver().listTables(params, 'DB', 'PUBLIC');
    expect(result.map((t) => `${t.name}:${t.type}`)).toEqual([
      'ALPHA:VIEW',
      'BETA:TABLE',
      'CHARLIE:VIEW',
      'SAME:TABLE',
      'SAME:VIEW',
      'delta:TABLE',
    ]);
  });

  it.each([
    ['a double quote', 'My"DB', 'od"d', '"My""DB"."od""d"'],
    ['lower case', 'analytics', 'sales', '"analytics"."sales"'],
    ['a space', 'My DB', 'Raw Data', '"My DB"."Raw Data"'],
    ['a hyphen', 'my-db', 'raw-data', '"my-db"."raw-data"'],
  ])('quotes a name with %s as given', async (_label, database, schema, target) => {
    showRows([{ name: 'T' }], []);
    const result = await new SnowflakeDriver().listTables(params, database, schema);
    expect(executed.map((e) => e.sqlText)).toEqual([
      `SHOW TABLES IN SCHEMA ${target}`,
      `SHOW VIEWS IN SCHEMA ${target}`,
    ]);
    expect(result).toEqual([expect.objectContaining({ database, schema })]);
  });

  it.each(['SHOW TABLES', 'SHOW VIEWS'])('destroys the connection and propagates the error when %s fails', async (statement) => {
    const error = new Error('SQL compilation error: Schema does not exist or not authorized.');
    failWith = (sql) => (sql.startsWith(statement) ? error : null);
    await expect(new SnowflakeDriver().listTables(params, 'DB', 'PUBLIC')).rejects.toBe(error);
    expect(mockDestroy).toHaveBeenCalledTimes(1);
  });
});

describe('SnowflakeDriver.listSchemas', () => {
  it('quotes the database as given and leaves out INFORMATION_SCHEMA', async () => {
    answer = () => [{ name: 'INFORMATION_SCHEMA' }, { name: 'PUBLIC' }, { name: 'Raw Data' }];
    const result = await new SnowflakeDriver().listSchemas(params, 'my "odd" db');
    expect(executed.map((e) => e.sqlText)).toEqual(['SHOW SCHEMAS IN DATABASE "my ""odd"" db"']);
    expect(result).toEqual([
      { name: 'PUBLIC', database: 'my "odd" db' },
      { name: 'Raw Data', database: 'my "odd" db' },
    ]);
    expect(mockDestroy).toHaveBeenCalledTimes(1);
  });

  it('destroys the connection and propagates the error when the statement fails', async () => {
    const error = new Error('Database does not exist or not authorized.');
    failWith = () => error;
    await expect(new SnowflakeDriver().listSchemas(params, 'DB')).rejects.toBe(error);
    expect(mockDestroy).toHaveBeenCalledTimes(1);
  });
});

describe('SnowflakeDriver names in SQL (#740)', () => {
  const driver = new SnowflakeDriver();
  const sent = () => executed.map((e) => e.sqlText);
  const DB = 'My-Db';
  const AT = '"My-Db"."s.1"';

  beforeEach(() => {
    answer = (sql) => {
      if (sql.includes('INFORMATION_SCHEMA') || sql.startsWith('SHOW')) return [];
      if (sql.includes('SELECT DISTINCT') && !sql.includes('WITH')) return [{ value: 'v' }];
      return undefined;
    };
    table = [
      {
        distinctCount: '1', nullCount: '0', totalCount: '1', min: 'v', max: 'v',
        childDistinctCount: '1', childNullCount: '0', childSampleSize: '1', parentDistinctCount: '1', overlapCount: '1',
      },
    ];
  });

  it.each([
    ['a hyphen', 'sec-ret', '"sec-ret"'],
    ['a space', 'sec ret', '"sec ret"'],
    ['a dot', 'sec.ret', '"sec.ret"'],
    ['a quote', 'sec"ret', '"sec""ret"'],
    ['mixed case', 'SecRet', '"SecRet"'],
    ['a dollar sign', 'SEC$RET', '"SEC$RET"'],
  ])('keeps a name with %s in every statement', async (_title, name, quoted) => {
    await driver.getSampleData(params, DB, 's.1', name, 5);
    expect(sent()).toEqual([`SELECT * FROM ${AT}.${quoted} LIMIT 5`]);

    executed.length = 0;
    await driver.getColumnStats(params, DB, 's.1', name, name);
    expect(sent()).toHaveLength(2);
    expect(sent()[0]).toContain(`COUNT(DISTINCT ${quoted})`);
    expect(sent()[0]).toContain(`MIN(${quoted})::VARCHAR`);
    for (const sql of sent()) expect(sql).toContain(`FROM ${AT}.${quoted}`);
    expect(sent()[1]).toContain(`WHERE ${quoted} IS NOT NULL`);

    executed.length = 0;
    await driver.getColumnValueOverlap(params, DB, 's.1', name, 'c-1', 'p"s', 'p t', name);
    expect(sent()).toHaveLength(1);
    expect(sent()[0]).toMatch(/SELECT "c-1" AS val\s+FROM /);
    expect(sent()[0]).toContain(`FROM ${AT}.${quoted}\n`);
    expect(sent()[0]).toContain(`SELECT DISTINCT ${quoted}::VARCHAR AS val`);
    expect(sent()[0]).toContain('FROM "My-Db"."p""s"."p t"');

    executed.length = 0;
    await driver.listColumns(params, DB, 's.1', name);
    expect(sent()[1]).toBe(`SHOW PRIMARY KEYS IN TABLE ${AT}.${quoted}`);

    executed.length = 0;
    await driver.listForeignKeys(params, DB, name);
    expect(sent()).toEqual([`SHOW IMPORTED KEYS IN SCHEMA "My-Db".${quoted}`]);
  });

  it('refuses a name it cannot quote before it connects', async () => {
    for (const bad of ['', 'a\0b']) {
      const refused = /^Cannot read (table|schema|database) /;
      await expect(driver.listSchemas(params, bad)).rejects.toThrow(refused);
      await expect(driver.listTables(params, DB, bad)).rejects.toThrow(refused);
      await expect(driver.listColumns(params, DB, 's', bad)).rejects.toThrow(refused);
      await expect(driver.listForeignKeys(params, DB, bad)).rejects.toThrow(refused);
      await expect(driver.getSampleData(params, DB, 's', bad)).rejects.toThrow(refused);
      await expect(driver.getColumnStats(params, DB, 's', 't', bad)).rejects.toThrow('Cannot read table "My-Db"."s"."t"');
      await expect(driver.getColumnValueOverlap(params, DB, 's', 'c', 'id', 's', bad, 'id')).rejects.toThrow(refused);
    }
    expect(mockCreateConnection).not.toHaveBeenCalled();
  });
});

describe('SnowflakeDriver.listColumnsOfTables (#904)', () => {
  const driver = new SnowflakeDriver();
  const sentBinds = () => {
    const execute = jest.spyOn(fakeConnection, 'execute');
    return {
      binds: () => execute.mock.calls.map(([opts]) => (opts as { binds?: unknown[] }).binds),
      restore: () => execute.mockRestore(),
    };
  };

  it('sends one statement on one connection, with the schema and the names as binds', async () => {
    const spy = sentBinds();
    answer = () => [];
    const names = ['ORDERS', 'od"d; DROP TABLE X; --', 'Twin', 'twin'];
    await driver.listColumnsOfTables(params, 'DB', 'Raw Data', names);

    expect(executed).toHaveLength(1);
    expect(executed[0].sqlText.replace(/\s+/g, ' ').trim()).toBe(
      'SELECT c.TABLE_NAME, c.COLUMN_NAME, c.DATA_TYPE FROM "DB".INFORMATION_SCHEMA.COLUMNS c ' +
        'WHERE c.TABLE_SCHEMA = ? AND c.TABLE_NAME IN (?, ?, ?, ?) ORDER BY c.TABLE_NAME, c.ORDINAL_POSITION',
    );
    expect(spy.binds()).toEqual([['Raw Data', ...names]]);
    expect(mockCreateConnection).toHaveBeenCalledTimes(1);
    expect(mockCreateConnection.mock.calls[0]).toEqual([expect.objectContaining({ database: 'DB' })]);
    expect(mockDestroy).toHaveBeenCalledTimes(1);
    spy.restore();
  });

  it('gives the table, name and type of each row, in the order of the rows', async () => {
    answer = () => [
      { TABLE_NAME: 'A', COLUMN_NAME: 'ID', DATA_TYPE: 'NUMBER', COMMENT: 'left out' },
      { TABLE_NAME: 'A', COLUMN_NAME: 'Name', DATA_TYPE: 'TEXT' },
      { TABLE_NAME: 'b', COLUMN_NAME: 'ID', DATA_TYPE: 'NUMBER' },
    ];
    await expect(driver.listColumnsOfTables(params, 'DB', 'PUBLIC', ['A', 'b', 'GONE'])).resolves.toEqual([
      { table: 'A', name: 'ID', dataType: 'NUMBER' },
      { table: 'A', name: 'Name', dataType: 'TEXT' },
      { table: 'b', name: 'ID', dataType: 'NUMBER' },
    ]);
  });

  it('opens no connection for an empty list', async () => {
    await expect(driver.listColumnsOfTables(params, 'DB', 'PUBLIC', [])).resolves.toEqual([]);
    expect(mockCreateConnection).not.toHaveBeenCalled();
    expect(executed).toEqual([]);
  });

  it.each([
    ['', 'PUBLIC'],
    ['a\0b', 'PUBLIC'],
    ['DB', ''],
    ['DB', 'a\0b'],
  ])('refuses database %j with schema %j before it connects', async (database, schema) => {
    await expect(driver.listColumnsOfTables(params, database, schema, ['T'])).rejects.toThrow(/^Cannot read (schema|database) /);
    expect(mockCreateConnection).not.toHaveBeenCalled();
  });

  it('destroys the connection and propagates the error when the statement fails', async () => {
    const error = new Error('Information schema query returned too much data.');
    failWith = () => error;
    await expect(driver.listColumnsOfTables(params, 'DB', 'PUBLIC', ['T'])).rejects.toBe(error);
    expect(mockDestroy).toHaveBeenCalledTimes(1);
  });
});

describe('SnowflakeDriver.searchTables (#1342)', () => {
  const table = (name: string, extra: Record<string, unknown> = {}) => ({ database_name: 'DB', schema_name: 'PUBLIC', name, ...extra });
  const shows = () => executed.map((e) => e.sqlText).filter((sql) => sql.startsWith('SHOW'));
  /** Rows per kind of object a SHOW command asks for. */
  const holding = (rows: { tables?: object[]; views?: object[]; schemas?: object[]; databases?: object[] }) => {
    answer = (sql) =>
      (sql.startsWith('SHOW TABLES')
        ? rows.tables
        : sql.startsWith('SHOW TERSE VIEWS')
          ? rows.views
          : sql.startsWith('SHOW TERSE SCHEMAS')
            ? rows.schemas
            : sql.startsWith('SHOW TERSE DATABASES')
              ? rows.databases
              : undefined) as Record<string, unknown>[] | undefined ?? [];
  };

  it('asks the whole account in SHOW commands, sorts what matches and counts it, without paging with LIMIT FROM', async () => {
    holding({
      tables: [
        table('ORDERS', { rows: 5, comment: 'Pedidos' }),
        table('Orders_2', { database_name: 'ARCHIVE' }),
        table('ORDERS', { schema_name: 'INFORMATION_SCHEMA' }),
        table('ORDERS', { database_name: 'SNOWFLAKE' }),
      ],
      views: [table('ORDER_LINES')],
    });

    const found = await new SnowflakeDriver().searchTables(params, { q: 'order', limit: 500 });

    expect(found).toEqual({
      items: [
        { database: 'DB', schema: 'PUBLIC', name: 'ORDER_LINES', type: 'VIEW' },
        { database: 'DB', schema: 'PUBLIC', name: 'ORDERS', type: 'TABLE', rowCountEstimate: 5, comment: 'Pedidos' },
        { database: 'ARCHIVE', schema: 'PUBLIC', name: 'Orders_2', type: 'TABLE' },
      ],
      next: null,
      total: 3,
    });
    expect(shows()).toEqual(
      expect.arrayContaining([
        "SHOW TABLES LIKE '%order%' IN ACCOUNT LIMIT 10000",
        "SHOW TERSE VIEWS LIKE '%order%' IN ACCOUNT LIMIT 10000",
      ]),
    );
    expect(shows().filter((sql) => /LIMIT \d+ FROM/i.test(sql) || !sql.endsWith('LIMIT 10000'))).toEqual([]);
  });

  it('reads one database, and only the types asked for', async () => {
    holding({ views: [table('V_ORDERS')] });

    const found = await new SnowflakeDriver().searchTables(params, { q: 'ord', database: 'DB', types: ['VIEW'], limit: 10 });

    expect(found.items.map((t) => t.name)).toEqual(['V_ORDERS']);
    expect(shows().filter((sql) => sql.startsWith('SHOW TABLES') || sql.startsWith('SHOW TERSE DATABASES'))).toEqual([]);
    expect(shows()).toContain('SHOW TERSE VIEWS LIKE \'%ord%\' IN DATABASE "DB" LIMIT 10000');
  });

  it.each([
    ["x' OR '1", "'%x_ OR _1%'"],
    ['50%\\y', "'%50__y%'"],
    ['a_b', "'%a_b%'"],
    ['a\nb', "'%a_b%'"],
  ])('sends %j as a pattern that cannot end the literal, and compares the names again', async (q, pattern) => {
    holding({ tables: [table(`T_${q}`), table(`T_${pattern.slice(2, -2).replace(/_/g, 'z')}`)] });

    const found = await new SnowflakeDriver().searchTables(params, { q, types: ['TABLE'], limit: 500 });

    expect(shows()).toContain(`SHOW TABLES LIKE ${pattern} IN ACCOUNT LIMIT 10000`);
    expect(found.items.map((t) => t.name)).toEqual([`T_${q}`]);
  });

  it('is too_many_matches, without a total, when a SHOW command is cut at 10,000 rows', async () => {
    holding({ tables: Array.from({ length: 10_000 }, (_, i) => table(`T${i}`)) });

    const found = await new SnowflakeDriver().searchTables(params, { q: 't', limit: 500 });

    expect(found.truncated).toBe('too_many_matches');
    expect(found).not.toHaveProperty('total');
    expect(found.next).toBeNull();
    expect(found.items).toHaveLength(10_000);
  });
});

describe('SnowflakeDriver.searchTables with names (#1343)', () => {
  const row = (name: string, extra: Record<string, unknown> = {}) => ({ database_name: 'DB', schema_name: 'PUBLIC', name, ...extra });
  const shows = () => executed.map((e) => e.sqlText).filter((sql) => sql.startsWith('SHOW'));
  /** `listing` answers a SHOW without a pattern, `one` a SHOW with one. */
  const holding = (listing: (what: string) => object[], one: (what: string, pattern: string) => object[] = () => []) => {
    answer = (sql) => {
      const [, what, pattern] = /^SHOW TERSE (TABLES|VIEWS)(?: LIKE '(.*)')? IN /.exec(sql) ?? [];
      return (what ? (pattern === undefined ? listing(what) : one(what, pattern)) : []) as Record<string, unknown>[];
    };
  };
  const full = (prefix: string) => Array.from({ length: 10_000 }, (_, i) => row(`${prefix}${i}`));

  it('lists every table and view in the short form, two statements, and keeps the names asked for without case', async () => {
    holding((what) =>
      what === 'TABLES'
        ? [row('ORDERS'), row('Orders', { database_name: 'ARCHIVE' }), row('ORDERS_2'), row('ORDERS', { schema_name: 'INFORMATION_SCHEMA' }), row('ORDERS', { database_name: 'SNOWFLAKE' })]
        : [row('CLIENTS')],
    );

    const found = await new SnowflakeDriver().searchTables(params, { names: ['orders', 'clients', 'missing'], limit: 10_000 });

    expect(found).toEqual({
      items: [
        { database: 'DB', schema: 'PUBLIC', name: 'CLIENTS', type: 'VIEW' },
        { database: 'DB', schema: 'PUBLIC', name: 'ORDERS', type: 'TABLE' },
        { database: 'ARCHIVE', schema: 'PUBLIC', name: 'Orders', type: 'TABLE' },
      ],
      next: null,
      total: 3,
    });
    expect(shows()).toEqual(['SHOW TERSE TABLES IN ACCOUNT LIMIT 10000', 'SHOW TERSE VIEWS IN ACCOUNT LIMIT 10000']);
  });

  it('lists one database and only the types asked for', async () => {
    holding(() => [row('V_ORDERS')]);

    await new SnowflakeDriver().searchTables(params, { names: ['v_orders'], database: 'My"DB', types: ['VIEW'], limit: 10 });

    expect(shows()).toEqual(['SHOW TERSE VIEWS IN DATABASE "My""DB" LIMIT 10000']);
  });

  it('looks the first 50 names up one by one when a listing is cut, and says when others were not', async () => {
    const names = ["o'brien%", ...Array.from({ length: 59 }, (_, i) => `name${i}`)];
    holding(
      (what) => (what === 'TABLES' ? full('T') : []),
      (_what, pattern) => (pattern === 'name0' ? [row('NAME0'), row('NAMEX0')] : []),
    );

    const found = await new SnowflakeDriver().searchTables(params, { names, limit: 10_000 });

    const single = shows().filter((sql) => sql.includes(' LIKE '));
    expect(single).toHaveLength(50);
    expect(single).toContain("SHOW TERSE TABLES LIKE 'name48' IN ACCOUNT LIMIT 10000");
    expect(single.join(' ')).not.toContain('name49');
    // Nothing of a name can end the literal or act as `%`
    expect(single).toContain("SHOW TERSE TABLES LIKE 'o_brien_' IN ACCOUNT LIMIT 10000");
    // Only the kind that was cut; and at most 2 listings and 50 names per kind
    expect(single.filter((sql) => sql.includes('VIEWS'))).toEqual([]);
    expect(shows()).toHaveLength(52);
    expect(found.items.map((t) => t.name)).toEqual(['NAME0']);
    expect(found.truncated).toBe('too_many_matches');
    expect(found).not.toHaveProperty('total');
  });

  it('is complete after a cut listing when every name was looked up, and does not repeat a table', async () => {
    holding(
      (what) => (what === 'TABLES' ? [row('PEDIDOS'), ...full('T')].slice(0, 10_000) : []),
      (_what, pattern) => (pattern === 'pedidos' ? [row('PEDIDOS')] : []),
    );

    const found = await new SnowflakeDriver().searchTables(params, { names: ['pedidos', 'clientes'], limit: 10_000 });

    expect(found.items.map((t) => t.name)).toEqual(['PEDIDOS']);
    expect(found.total).toBe(1);
    expect(found).not.toHaveProperty('truncated');
    expect(shows()).toHaveLength(4);
  });

  it('is too_many_matches when the lookup of one name is cut too', async () => {
    holding(
      (what) => (what === 'TABLES' ? full('T') : []),
      () => full('X'),
    );

    const found = await new SnowflakeDriver().searchTables(params, { names: ['pedidos'], types: ['TABLE'], limit: 10_000 });

    expect(found.truncated).toBe('too_many_matches');
    expect(found.items).toEqual([]);
  });
});

describe('SnowflakeDriver.countTables (#1342)', () => {
  const inSchema = (schema_name: string) => ({ schema_name });

  it('counts tables and views per schema with SHOW, which needs no warehouse', async () => {
    answer = (sql) =>
      sql.startsWith('SHOW TERSE TABLES') ? [inSchema('PUBLIC'), inSchema('PUBLIC'), inSchema('INFORMATION_SCHEMA')] : [inSchema('PUBLIC'), inSchema('SALES')];

    await expect(new SnowflakeDriver().countTables(params, 'DB')).resolves.toEqual({
      schemas: [{ schema: 'PUBLIC', tables: 3 }, { schema: 'SALES', tables: 1 }],
    });
    expect(executed.filter((e) => /INFORMATION_SCHEMA\.TABLES/.test(e.sqlText))).toEqual([]);
  });

  const large = () => {
    answer = (sql) =>
      sql.startsWith('SHOW')
        ? Array.from({ length: 10_000 }, () => inSchema('PUBLIC'))
        : [{ schema: 'PUBLIC', tables: '25000' }];
  };

  it('counts a database that fills a SHOW command in INFORMATION_SCHEMA of that database', async () => {
    large();

    await expect(new SnowflakeDriver().countTables(params, 'OTHER')).resolves.toEqual({ schemas: [{ schema: 'PUBLIC', tables: 25000 }] });
    expect(executed.find((e) => e.sqlText.includes('GROUP BY'))!.sqlText).toContain('FROM "OTHER".INFORMATION_SCHEMA.TABLES');
  });

  it('is no_warehouse when that count has no warehouse to run on, and fails for any other reason', async () => {
    large();
    failWith = (sql) => (sql.includes('GROUP BY') ? Object.assign(new Error('No active warehouse selected'), { code: 606 }) : null);

    await expect(new SnowflakeDriver().countTables(params, 'DB')).resolves.toEqual({ schemas: null, reason: 'no_warehouse' });

    failWith = (sql) => (sql.includes('GROUP BY') ? new Error('boom') : null);
    await expect(new SnowflakeDriver().countTables(params, 'DB')).rejects.toThrow('boom');
  });
});

describe('SnowflakeDriver.listViewDefinitions (#1347)', () => {
  const driver = new SnowflakeDriver();
  const view = (schema: string, name: string) => ({ schema, name, definition: `CREATE VIEW ${name} AS SELECT 1` });
  const holding = (total: number, unreadable: number, rows: object[]) => {
    answer = (sql) => (sql.startsWith('SELECT COUNT(*)') ? [{ total: String(total), unreadable: String(unreadable) }] : (rows as Record<string, unknown>[]));
  };
  const sent = () => executed.filter((e) => e.sqlText.includes('INFORMATION_SCHEMA.VIEWS')).map((e) => e.sqlText);

  it('counts, then reads at most the limit, and says what was left out and what the role may not read', async () => {
    holding(7, 2, [view('PUBLIC', 'V_A'), view('PUBLIC', 'V_B')]);

    await expect(driver.listViewDefinitions(params, 'DB', ['PUBLIC', 'SALES'], 2)).resolves.toEqual({
      views: [view('PUBLIC', 'V_A'), view('PUBLIC', 'V_B')],
      unreadable: 2,
      leftOut: 3,
    });
    expect(sent()).toHaveLength(2);
    expect(sent().every((sql) => sql.startsWith('SELECT') && sql.includes('FROM "DB".INFORMATION_SCHEMA.VIEWS'))).toBe(true);
    expect(sent()[1]).toContain('LIMIT 2');
  });

  it('asks for no text when the role may read none, or the limit is used up', async () => {
    holding(3, 3, []);
    await expect(driver.listViewDefinitions(params, 'DB', ['PUBLIC'], 2000)).resolves.toEqual({ views: [], unreadable: 3, leftOut: 0 });
    expect(sent()).toHaveLength(1);

    executed.length = 0;
    holding(3, 0, []);
    await expect(driver.listViewDefinitions(params, 'DB', ['PUBLIC'], 0)).resolves.toEqual({ views: [], unreadable: 0, leftOut: 3 });
    expect(sent()).toHaveLength(1);
  });

  it('is no_warehouse when there is none to run on, and fails for any other reason', async () => {
    failWith = (sql) => (sql.includes('INFORMATION_SCHEMA.VIEWS') ? Object.assign(new Error('No active warehouse selected'), { code: 606 }) : null);
    await expect(driver.listViewDefinitions(params, 'DB', ['PUBLIC'], 10)).resolves.toEqual({ views: null, reason: 'no_warehouse' });

    failWith = (sql) => (sql.includes('INFORMATION_SCHEMA.VIEWS') ? new Error('boom') : null);
    await expect(driver.listViewDefinitions(params, 'DB', ['PUBLIC'], 10)).rejects.toThrow('boom');
  });

  it('keeps hostile names out of the text: the database is quoted and the schemas are bound', async () => {
    holding(0, 0, []);
    const database = 'x".INFORMATION_SCHEMA.VIEWS; DROP TABLE t; --';
    const schema = "s'); DROP SCHEMA public; --";

    await driver.listViewDefinitions(params, database, [schema], 10);

    expect(sent()).toEqual([expect.stringContaining('FROM "x"".INFORMATION_SCHEMA.VIEWS; DROP TABLE t; --".INFORMATION_SCHEMA.VIEWS v WHERE v.TABLE_SCHEMA IN (?)')]);
    expect(sent()[0]).not.toContain(schema);
  });

  it('reads nothing without a schema, and refuses a name it cannot quote before it connects', async () => {
    await expect(driver.listViewDefinitions(params, 'DB', [], 10)).resolves.toEqual({ views: [], unreadable: 0, leftOut: 0 });
    await expect(driver.listViewDefinitions(params, 'a\0b', ['S'], 10)).rejects.toThrow(/^Cannot read database /);
    expect(mockCreateConnection).not.toHaveBeenCalled();
  });
});
