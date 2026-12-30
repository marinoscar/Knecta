import { ConnectionParams } from '../driver.interface';

// ==========================================
// Mock pg
// ==========================================

const mockQuery = jest.fn();
const mockConnect = jest.fn();
const mockEnd = jest.fn();
const mockOn = jest.fn();
const MockClient = jest.fn().mockImplementation(() => ({
  connect: mockConnect,
  query: mockQuery,
  end: mockEnd,
  on: mockOn,
}));

// Resolve MockClient lazily: SWC hoists the import below above the const declarations.
jest.mock('pg', () => ({ Client: jest.fn((...args: unknown[]) => (MockClient as any)(...args)) }));

// Import after the mock is registered
import { PostgreSQLDriver, PG_STATEMENT_TIMEOUT_MS, buildSearchTablesQuery } from '../postgresql.driver';

const params: ConnectionParams = {
  host: 'localhost',
  port: 5432,
  databaseName: 'db',
  username: 'u',
  password: 'p',
  useSsl: false,
};

const agentResult = {
  fields: [{ name: 'id' }, { name: 'name' }],
  rows: [
    { id: 1, name: 'a' },
    { id: 2, name: 'b' },
    { id: 3, name: 'c' },
  ],
  rowCount: 3,
};

const CURSOR = '__knecta_capped';
const declareOf = (sql: string) => ({
  text: `DECLARE ${CURSOR} NO SCROLL CURSOR FOR\n${sql}\n`,
  queryMode: 'extended',
});

/** A fake server-side cursor: FETCH FORWARD n returns at most n of `table`. */
function fakeCursor(table: typeof agentResult) {
  const fetched: number[] = [];
  mockQuery.mockImplementation((q: unknown) => {
    if (typeof q === 'string') {
      const m = /^FETCH FORWARD (\d+) FROM/.exec(q);
      if (m) {
        const n = Number(m[1]);
        fetched.push(n);
        return Promise.resolve({ ...table, rows: table.rows.slice(0, n), rowCount: Math.min(n, table.rows.length) });
      }
      return Promise.resolve({ fields: [], rows: [], rowCount: 0 });
    }
    return Promise.resolve({ fields: [], rows: [], rowCount: 0 });
  });
  return fetched;
}

describe('PostgreSQLDriver.executeReadOnlyQuery', () => {
  let driver: PostgreSQLDriver;

  beforeEach(() => {
    jest.clearAllMocks();
    driver = new PostgreSQLDriver();
    mockConnect.mockResolvedValue(undefined);
    mockEnd.mockResolvedValue(undefined);
    fakeCursor(agentResult);
  });

  it('runs the statement in a read-only transaction with a statement timeout, through a capped cursor', async () => {
    const result = await driver.executeReadOnlyQuery(params, 'SELECT id, name FROM t', 2);

    expect(mockQuery.mock.calls.map((c) => c[0])).toEqual([
      `SET statement_timeout = ${PG_STATEMENT_TIMEOUT_MS}`,
      'SET default_transaction_read_only = on',
      'BEGIN TRANSACTION READ ONLY',
      declareOf('SELECT id, name FROM t'),
      `FETCH FORWARD 3 FROM ${CURSOR}`,
      'COMMIT',
    ]);
    expect(PG_STATEMENT_TIMEOUT_MS).toBe(30000);
    expect(result).toEqual({ columns: ['id', 'name'], rows: [[1, 'a'], [2, 'b']], rowCount: 2, truncated: true });
    expect(mockEnd).toHaveBeenCalled();
  });

  it('takes a time limit from the caller (#759)', async () => {
    await driver.executeReadOnlyQuery(params, 'SELECT 1', 1, { statementTimeoutMs: 60_000 });
    expect(mockQuery.mock.calls[0][0]).toBe('SET statement_timeout = 60000');
  });

  it('gives one statement less time inside its transaction, never more (#847)', async () => {
    const session = await driver.openSession(params);
    await session.query('SELECT 1', 1, { timeoutMs: 1_500.2 });
    await session.query('SELECT 1', 1, { timeoutMs: PG_STATEMENT_TIMEOUT_MS + 1 });
    await session.query('SELECT 1', 1);
    const sent = mockQuery.mock.calls.map((c) => c[0]);
    expect(sent.filter((q) => /^SET LOCAL/.test(q))).toEqual(['SET LOCAL statement_timeout = 1501']);
    expect(sent.indexOf('SET LOCAL statement_timeout = 1501')).toBe(sent.indexOf('BEGIN TRANSACTION READ ONLY') + 1);
  });

  it('never fetches more than maxRows + 1 rows and reports truncated correctly', async () => {
    const big = {
      fields: [{ name: 'id' }],
      rows: Array.from({ length: 10_000 }, (_, i) => ({ id: i })),
      rowCount: 10_000,
    } as unknown as typeof agentResult;
    const fetched = fakeCursor(big);

    const capped = await driver.executeReadOnlyQuery(params, 'SELECT id FROM big', 500);
    expect(fetched).toEqual([501]);
    expect(capped.rowCount).toBe(500);
    expect(capped.truncated).toBe(true);

    const exact = await driver.executeReadOnlyQuery(params, 'SELECT id FROM big', 10_000);
    expect(exact.rowCount).toBe(10_000);
    expect(exact.truncated).toBe(false);
  });

  it('keeps the statement\'s own ORDER BY ... LIMIT unchanged (no rewrite)', async () => {
    const sql = 'SELECT id, name FROM t ORDER BY id DESC LIMIT 3';
    const result = await driver.executeReadOnlyQuery(params, sql, 500);
    expect(mockQuery).toHaveBeenCalledWith(declareOf(sql));
    // Same rows, in the same order, as the statement returns on its own
    expect(result.rows).toEqual([[1, 'a'], [2, 'b'], [3, 'c']]);
    expect(result.truncated).toBe(false);
  });

  it('sends the agent statement over the extended protocol (one statement only)', async () => {
    await driver.executeReadOnlyQuery(params, 'SELECT 1');
    const agentCall = mockQuery.mock.calls.find((c) => typeof c[0] !== 'string');
    expect(agentCall?.[0]).toMatchObject({ queryMode: 'extended' });
  });

  it('runs SHOW directly (it cannot be a cursor) and still caps the rows', async () => {
    mockQuery.mockImplementation((q: unknown) =>
      Promise.resolve(typeof q === 'string' ? { fields: [], rows: [], rowCount: 0 } : agentResult),
    );
    const result = await driver.executeReadOnlyQuery(params, 'SHOW search_path', 2);
    expect(mockQuery).toHaveBeenCalledWith({ text: 'SHOW search_path', queryMode: 'extended' });
    expect(result).toMatchObject({ rowCount: 2, truncated: true });
  });

  it('rolls back and closes the client when the statement fails', async () => {
    mockQuery.mockImplementation((q: unknown) =>
      typeof q === 'string'
        ? Promise.resolve({ fields: [], rows: [], rowCount: 0 })
        : Promise.reject(new Error('cannot execute INSERT in a read-only transaction')),
    );

    await expect(driver.executeReadOnlyQuery(params, 'SELECT f()')).rejects.toThrow('read-only transaction');
    expect(mockQuery).toHaveBeenCalledWith('ROLLBACK');
    expect(mockEnd).toHaveBeenCalled();
  });

  it.each([
    'MERGE INTO t USING s ON t.id = s.id WHEN MATCHED THEN DELETE',
    'CALL my_proc()',
    "COPY t TO '/tmp/out.csv'",
    'WITH d AS (DELETE FROM t RETURNING *) SELECT * FROM d',
    'SELECT 1; DROP TABLE t',
    'SELECT * INTO new_t FROM t',
  ])('rejects %s before connecting', async (sql) => {
    await expect(driver.executeReadOnlyQuery(params, sql)).rejects.toThrow(
      'read-only: statement type not allowed',
    );
    expect(MockClient).not.toHaveBeenCalled();
    expect(mockQuery).not.toHaveBeenCalled();
  });

  it('allows a write keyword inside a literal or as part of a column name', async () => {
    await expect(
      driver.executeReadOnlyQuery(params, "SELECT updated_at FROM audit WHERE action = 'DELETE'"),
    ).resolves.toHaveProperty('columns', ['id', 'name']);
  });
});

describe('PostgreSQLDriver.validateQuery (dry run)', () => {
  let driver: PostgreSQLDriver;

  /** Answers EXPLAIN the way PostgreSQL does for the given statement. */
  function explainAnswers(error?: string) {
    mockQuery.mockImplementation((q: unknown) => {
      if (typeof q !== 'string' && error) return Promise.reject(new Error(error));
      return Promise.resolve({ fields: [{ name: 'QUERY PLAN' }], rows: [], rowCount: 0 });
    });
  }

  beforeEach(() => {
    jest.clearAllMocks();
    driver = new PostgreSQLDriver();
    mockConnect.mockResolvedValue(undefined);
    mockEnd.mockResolvedValue(undefined);
  });

  it('accepts a valid query with EXPLAIN and never runs it', async () => {
    explainAnswers();
    const result = await driver.validateQuery(params, 'SELECT id FROM t');
    expect(result).toEqual({ ok: true });
    expect(mockQuery).toHaveBeenCalledWith({ text: 'EXPLAIN\nSELECT id FROM t\n', queryMode: 'extended' });
    expect(mockQuery.mock.calls.some((c) => typeof c[0] === 'object' && /DECLARE/.test(c[0].text))).toBe(false);
    expect(mockEnd).toHaveBeenCalled();
  });

  it('reports a bad column', async () => {
    explainAnswers('column "nope" does not exist');
    await expect(driver.validateQuery(params, 'SELECT nope FROM t')).resolves.toEqual({
      ok: false,
      error: 'column "nope" does not exist',
    });
  });

  it('reports a syntax error', async () => {
    explainAnswers('syntax error at end of input');
    await expect(driver.validateQuery(params, 'SELECT id FROM t WHERE')).resolves.toEqual({
      ok: false,
      error: 'syntax error at end of input',
    });
  });

  it('skips the dry run for SHOW (EXPLAIN SHOW is not valid)', async () => {
    explainAnswers();
    await expect(driver.validateQuery(params, 'SHOW search_path')).resolves.toEqual({ ok: true, skipped: true });
  });

  it('runs the read-only validator first and never connects for a write', async () => {
    await expect(driver.validateQuery(params, 'DELETE FROM t')).rejects.toThrow('read-only');
    expect(MockClient).not.toHaveBeenCalled();
  });
});

describe('PostgreSQLSession', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    mockConnect.mockResolvedValue(undefined);
    mockEnd.mockResolvedValue(undefined);
    mockQuery.mockResolvedValue({ fields: [], rows: [], rowCount: 0 });
  });

  it('is set up once and reused for several statements', async () => {
    const session = await new PostgreSQLDriver().openSession(params);
    fakeCursor(agentResult);
    await session.query('SELECT 1', 10);
    await session.query('SELECT 2', 10);
    const setups = mockQuery.mock.calls.filter((c) => c[0] === `SET statement_timeout = ${PG_STATEMENT_TIMEOUT_MS}`);
    expect(setups).toHaveLength(1);
    expect(MockClient).toHaveBeenCalledTimes(1);
    expect(mockEnd).not.toHaveBeenCalled();
    await session.close();
    expect(mockEnd).toHaveBeenCalledTimes(1);
  });

  it('reports dead after a connection error event, and after close', async () => {
    const session = await new PostgreSQLDriver().openSession(params);
    expect(await session.isAlive()).toBe(true);
    const errorHandler = mockOn.mock.calls.find((c) => c[0] === 'error')?.[1];
    errorHandler(new Error('Connection terminated unexpectedly'));
    expect(await session.isAlive()).toBe(false);
    await session.close();
    expect(await session.isAlive()).toBe(false);
  });

  it('reports dead when the ping fails', async () => {
    const session = await new PostgreSQLDriver().openSession(params);
    mockQuery.mockRejectedValueOnce(new Error('ECONNRESET'));
    expect(await session.isAlive()).toBe(false);
  });
});

describe('PostgreSQLDriver when the login fails', () => {
  const refused = new Error('client password must be a string');

  beforeEach(() => {
    jest.clearAllMocks();
    mockConnect.mockRejectedValue(refused);
  });

  it.each<[string, (driver: PostgreSQLDriver) => Promise<unknown>]>([
    ['a listing', (driver) => driver.listDatabases(params)],
    ['a session', (driver) => driver.openSession(params)],
  ])('ends the client of %s, so no half-open login stays on the server', async (_label, call) => {
    mockEnd.mockResolvedValue(undefined);

    await expect(call(new PostgreSQLDriver())).rejects.toBe(refused);

    expect(mockEnd).toHaveBeenCalledTimes(1);
    expect(mockQuery).not.toHaveBeenCalled();
  });

  it.each<[string, () => Promise<void>]>([
    ['does not finish', () => new Promise<void>(() => undefined)],
    ['fails', () => Promise.reject(new Error('socket closed'))],
  ])('still reports the login error when ending the client %s', async (_label, end) => {
    mockEnd.mockImplementation(end);

    await expect(new PostgreSQLDriver().listDatabases(params)).rejects.toBe(refused);
  });
});

describe('PostgreSQL table search (#1342)', () => {
  const found = (name: string, total: number) => ({ name, schema: 'public', type: 'TABLE', estimate: null, columnCount: 1, comment: null, total });

  it.each([
    ['50%_off', '%50\\%\\_off%'],
    ['a\\b', '%a\\\\b%'],
    ["x' OR '1'='1", "%x' OR '1'='1%"],
  ])('binds %j as text, never as part of the statement', (q, pattern) => {
    const query = buildSearchTablesQuery({ q, limit: 10 });

    expect(query.values[1]).toBe(pattern);
    expect(query.text).not.toContain(q);
  });

  it('binds the types, schema, cursor and one row more than the limit', () => {
    const query = buildSearchTablesQuery({ schema: 'public', types: ['VIEW'], limit: 10, after: JSON.stringify(['orders', 'public']) });

    expect(query.values).toEqual([['v'], null, 'public', 'orders', 'public', 11]);
  });

  describe('names (#1343)', () => {
    it('binds them as one list after the other values and compares without letter case', () => {
      const names = ['pedidos', "o'brien", 'a_b%', 'x"; DROP TABLE y; --'];
      const query = buildSearchTablesQuery({ names, limit: 10 });

      expect(query.values.slice(1)).toEqual([null, null, null, null, 11, names]);
      expect(query.text).toContain('AND lower(c.relname::text COLLATE "default") = ANY(SELECT lower(asked COLLATE "default") FROM unnest($7::text[]) AS asked)');
      for (const name of names) expect(query.text).not.toContain(name);
    });

    it('leaves the statement as it was without names', () => {
      const query = buildSearchTablesQuery({ q: 'a', limit: 10 });

      expect(query.text).not.toContain('$7');
      expect(query.values).toHaveLength(6);
    });

    it('still asks for nothing when the list is empty', () => {
      const query = buildSearchTablesQuery({ names: [], limit: 10 });

      expect(query.text).toContain('unnest($7::text[])');
      expect(query.values[6]).toEqual([]);
    });
  });

  describe('searchTables', () => {
    beforeEach(() => {
      jest.clearAllMocks();
      mockConnect.mockResolvedValue(undefined);
      mockEnd.mockResolvedValue(undefined);
    });

    const search = async (rows: object[], input: Parameters<PostgreSQLDriver['searchTables']>[1]) => {
      mockQuery.mockResolvedValue({ rows });
      return new PostgreSQLDriver().searchTables(params, { database: 'db', ...input });
    };

    it('reads a page and the number of matches in one statement, with a cursor while there are more', async () => {
      const result = await search([found('a', 7), found('b', 7), found('c', 7)], { limit: 2 });

      expect(mockQuery.mock.calls.filter(([q]) => typeof q !== 'string')).toHaveLength(1);
      expect(result.items.map((t) => t.name)).toEqual(['a', 'b']);
      expect(result).toMatchObject({ next: JSON.stringify(['b', 'public']), total: 7 });
    });

    it('has no cursor on the last page', async () => {
      await expect(search([found('a', 1)], { limit: 2 })).resolves.toMatchObject({ next: null, total: 1 });
    });

    it('knows that nothing matches from an empty first page, but not from an empty later one', async () => {
      await expect(search([], { limit: 2 })).resolves.toEqual({ items: [], next: null, total: 0 });
      await expect(search([], { limit: 2, after: JSON.stringify(['z', 'public']) })).resolves.toEqual({ items: [], next: null });
    });
  });
});

describe('PostgreSQLDriver.listViewDefinitions (#1347)', () => {
  const views = [{ schema: 'public', name: 'v_a', definition: ' SELECT 1;' }];
  const sent = () => mockQuery.mock.calls.map((c) => String(c[0]).trim());

  beforeEach(() => jest.clearAllMocks());

  const answer = (readable: number, unreadable: number, fail = false) =>
    mockQuery.mockImplementation(async (sql: string) => {
      if (sql.includes('count(*) FILTER')) return { rows: [{ readable, unreadable }] };
      if (sql.includes('pg_get_viewdef')) {
        if (fail) throw new Error('boom');
        return { rows: views };
      }
      return { rows: [] };
    });

  it('reads in a read-only transaction with an empty search path, the limit and schemas bound', async () => {
    answer(3, 2);

    await expect(new PostgreSQLDriver().listViewDefinitions(params, 'db', ['public', "s'; DROP TABLE t; --"], 1)).resolves.toEqual({ views, unreadable: 2, leftOut: 2 });

    expect(sent()[0]).toBe('BEGIN READ ONLY');
    expect(sent()[1]).toBe('SET LOCAL search_path = pg_catalog');
    expect(sent().at(-1)).toBe('ROLLBACK');
    expect(sent().join(' ')).not.toContain('DROP TABLE');
    const read = mockQuery.mock.calls.find((c) => String(c[0]).includes('pg_get_viewdef'))!;
    expect(read[1]).toEqual([['public', "s'; DROP TABLE t; --"], 1]);
  });

  it('ends the transaction after a read that failed', async () => {
    answer(1, 0, true);

    await expect(new PostgreSQLDriver().listViewDefinitions(params, 'db', ['public'], 10)).rejects.toThrow('boom');

    expect(sent().at(-1)).toBe('ROLLBACK');
  });
});
