import { ConnectionParams } from '../driver.interface';

// ==========================================
// Mock pg
// ==========================================

const mockQuery = jest.fn();
const mockConnect = jest.fn();
const mockEnd = jest.fn();
const MockClient = jest.fn().mockImplementation(() => ({
  connect: mockConnect,
  query: mockQuery,
  end: mockEnd,
}));

jest.mock('pg', () => ({ Client: MockClient }));

// Import after the mock is registered
import { PostgreSQLDriver, PG_STATEMENT_TIMEOUT_MS } from '../postgresql.driver';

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

describe('PostgreSQLDriver.executeReadOnlyQuery', () => {
  let driver: PostgreSQLDriver;

  beforeEach(() => {
    jest.clearAllMocks();
    driver = new PostgreSQLDriver();
    mockConnect.mockResolvedValue(undefined);
    mockEnd.mockResolvedValue(undefined);
    mockQuery.mockImplementation((q: unknown) =>
      Promise.resolve(typeof q === 'string' ? { fields: [], rows: [], rowCount: 0 } : agentResult),
    );
  });

  it('runs the statement in a read-only transaction with a statement timeout', async () => {
    const result = await driver.executeReadOnlyQuery(params, 'SELECT id, name FROM t', 2);

    expect(mockQuery.mock.calls.map((c) => c[0])).toEqual([
      `SET statement_timeout = ${PG_STATEMENT_TIMEOUT_MS}`,
      'BEGIN TRANSACTION READ ONLY',
      { text: 'SELECT id, name FROM t', queryMode: 'extended' },
      'COMMIT',
    ]);
    expect(PG_STATEMENT_TIMEOUT_MS).toBe(30000);
    expect(result).toEqual({ columns: ['id', 'name'], rows: [[1, 'a'], [2, 'b']], rowCount: 3 });
    expect(mockEnd).toHaveBeenCalled();
  });

  it('sends the agent statement over the extended protocol (one statement only)', async () => {
    await driver.executeReadOnlyQuery(params, 'SELECT 1');
    const agentCall = mockQuery.mock.calls.find((c) => typeof c[0] !== 'string');
    expect(agentCall?.[0]).toMatchObject({ queryMode: 'extended' });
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
