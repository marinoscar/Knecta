import { ConnectionParams } from '../driver.interface';

// ==========================================
// Mock the DuckDB session (no native module needed)
// ==========================================

const calls: string[] = [];
const mockSession = {
  lockDown: jest.fn(async () => {
    calls.push('lockDown');
  }),
  registerView: jest.fn(async (name: string) => {
    calls.push(`registerView:${name}`);
  }),
  registerPartitionedView: jest.fn(async (name: string) => {
    calls.push(`registerPartitionedView:${name}`);
  }),
  query: jest.fn(async (sql: string) => {
    calls.push(`query:${sql}`);
    return { columns: ['id'], rows: [[1]] };
  }),
  close: jest.fn(async () => {
    calls.push('close');
  }),
};
const mockCreate = jest.fn(async () => mockSession);

jest.mock('../duckdb.util', () => {
  const actual = jest.requireActual('../duckdb.util');
  return {
    ...actual,
    DuckDBSession: { create: (...args: unknown[]) => mockCreate(...(args as [])) },
  };
});

jest.mock('@aws-sdk/client-s3');
jest.mock('@azure/storage-blob');

import { S3Driver } from '../s3.driver';
import { AzureBlobDriver } from '../azure-blob.driver';

const s3Params: ConnectionParams = {
  host: 'us-east-1',
  port: 0,
  username: 'AKIAEXAMPLE',
  password: 'secret',
  useSsl: true,
  options: {
    bucket: 'my-bucket',
    tableManifest: { orders: { uri: 's3://my-bucket/orders.parquet', partitioned: false } },
  },
};

const azureParams: ConnectionParams = {
  host: 'https://acct.blob.core.windows.net',
  port: 0,
  username: 'acct',
  password: 'key',
  useSsl: true,
  options: {
    authMethod: 'key',
    containerName: 'c',
    tableManifest: { orders: { uri: 'az://c/orders.parquet', partitioned: false } },
  },
};

describe.each([
  ['S3Driver', () => new S3Driver(), s3Params],
  ['AzureBlobDriver', () => new AzureBlobDriver(), azureParams],
])('%s.executeReadOnlyQuery (DuckDB)', (_name, makeDriver, params) => {
  beforeEach(() => {
    jest.clearAllMocks();
    calls.length = 0;
  });

  it('locks the session down before registering views and running the statement', async () => {
    const result = await makeDriver().executeReadOnlyQuery(params, 'SELECT id FROM orders', 10);

    expect(calls[0]).toBe('lockDown');
    expect(calls).toContain('registerView:orders');
    expect(calls.indexOf('lockDown')).toBeLessThan(calls.findIndex((c) => c.startsWith('query:')));
    expect(calls[calls.length - 1]).toBe('close');
    expect(mockSession.query).toHaveBeenCalledWith(
      'SELECT * FROM (SELECT id FROM orders) __result LIMIT 10',
    );
    expect(result.rowCount).toBe(1);
  });

  it.each([
    'MERGE INTO orders USING s ON orders.id = s.id WHEN MATCHED THEN DELETE',
    'CALL my_proc()',
    "COPY orders TO '/tmp/orders.csv'",
    "ATTACH 'x.db' AS x",
    'INSTALL httpfs',
    'SELECT 1; DROP TABLE orders',
    'WITH x AS (SELECT 1) INSERT INTO orders SELECT * FROM x',
  ])('rejects %s before opening a session', async (sql) => {
    await expect(makeDriver().executeReadOnlyQuery(params, sql)).rejects.toThrow(
      'read-only: statement type not allowed',
    );
    expect(mockCreate).not.toHaveBeenCalled();
  });

  it('allows a write keyword inside a literal or as part of a column name', async () => {
    await expect(
      makeDriver().executeReadOnlyQuery(params, "SELECT updated_at FROM orders WHERE note = 'DROP'"),
    ).resolves.toHaveProperty('columns', ['id']);
  });
});
