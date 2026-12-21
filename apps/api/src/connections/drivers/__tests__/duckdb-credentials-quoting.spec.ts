/**
 * Finding D2 of epic #333 (#345): every value interpolated into a DuckDB
 * statement goes through `sqlString`, which doubles single quotes. A stub
 * connection records the statements; each literal is then read back by a
 * real DuckDB to prove it is the original value, unchanged and closed.
 */

const mockExecCalls: string[] = [];
function mockDuckdbInstalled(): boolean {
  try {
    require.resolve('duckdb');
    return true;
  } catch {
    return false;
  }
}

jest.mock(
  'duckdb',
  () => ({
    Database: jest.fn().mockImplementation(() => ({
      connect: () => ({
        exec: jest.fn((sql: string, cb: (err: Error | null) => void) => {
          mockExecCalls.push(sql);
          cb(null);
        }),
        all: jest.fn(),
      }),
      close: jest.fn(),
    })),
  }),
  // Virtual only where the native module is not installed: a virtual mock of an
  // installed module is ignored once another suite in the worker has loaded it
  { virtual: !mockDuckdbInstalled() },
);

import { DuckDBSession, sqlString } from '../duckdb.util';

// The real native module, for reading literals back
const realDuckdb = jest.requireActual('duckdb') as typeof import('duckdb');

function readLiteral(literal: string): Promise<string> {
  const db = new realDuckdb.Database(':memory:');
  return new Promise((resolve, reject) => {
    db.all(`SELECT ${literal} AS v`, (err: Error | null, rows: Array<Record<string, unknown>>) => {
      db.close();
      if (err) reject(err);
      else resolve(String(rows[0].v));
    });
  });
}

/** The single-quoted literals of a statement (a doubled quote stays inside its literal). */
function literalsOf(sql: string): string[] {
  return sql.match(/'(?:[^']|'')*'/g) ?? [];
}

describe('sqlString', () => {
  it('doubles single quotes and wraps the value', () => {
    expect(sqlString("O'Brien")).toBe("'O''Brien'");
    expect(sqlString('')).toBe("''");
    expect(sqlString("'; DROP TABLE x; --")).toBe("'''; DROP TABLE x; --'");
  });

  it('reads back as the original value in DuckDB', async () => {
    for (const value of ["O'Brien", "it''s", "'", "a'b'c'", "x' OR '1'='1"]) {
      await expect(readLiteral(sqlString(value))).resolves.toBe(value);
    }
  });
});

describe('DuckDB credentials with a single quote (D2)', () => {
  beforeEach(() => {
    mockExecCalls.length = 0;
  });

  it('configures an S3 session: region, keys and endpoint are quoted', async () => {
    const creds = {
      region: "us-east-1'x",
      accessKeyId: "AKIA'KEY",
      secretAccessKey: "se'cr'et",
      endpointUrl: 'https://minio.example.com:9000',
    };
    const session = await DuckDBSession.create({ storageType: 's3', credentials: creds });
    await session.close();

    const sets = mockExecCalls.filter((s) => s.startsWith('SET s3_'));
    expect(sets).toEqual(
      expect.arrayContaining([
        "SET s3_region='us-east-1''x';",
        "SET s3_access_key_id='AKIA''KEY';",
        "SET s3_secret_access_key='se''cr''et';",
        "SET s3_endpoint='minio.example.com:9000';",
      ]),
    );
    for (const sql of sets) {
      for (const lit of literalsOf(sql)) {
        const value = await readLiteral(lit);
        expect([creds.region, creds.accessKeyId, creds.secretAccessKey, 'minio.example.com:9000', 'path']).toContain(value);
      }
    }
  });

  it('configures an Azure session with a SAS token: account name and token are quoted', async () => {
    const creds = { accountName: "acc'ount", sasToken: "sv=2024&sig=a'b", accountUrl: 'https://acc.blob.core.windows.net' };
    const session = await DuckDBSession.create({ storageType: 'azure_blob', credentials: creds });
    await session.close();

    const secret = mockExecCalls.find((s) => s.startsWith('CREATE SECRET'))!;
    expect(secret).toContain("ACCOUNT_NAME 'acc''ount'");
    expect(secret).toContain("SAS_TOKEN 'sv=2024&sig=a''b'");
    const values = await Promise.all(literalsOf(secret).map(readLiteral));
    expect(values).toEqual([creds.accountName, creds.sasToken]);
  });

  it('configures an Azure session with an account key: the connection string is quoted', async () => {
    const creds = { accountName: "acc'ount", accountKey: "k'e'y==", accountUrl: 'https://acc.blob.core.windows.net' };
    const session = await DuckDBSession.create({ storageType: 'azure_blob', credentials: creds });
    await session.close();

    const secret = mockExecCalls.find((s) => s.startsWith('CREATE SECRET'))!;
    const values = await Promise.all(literalsOf(secret).map(readLiteral));
    expect(values).toEqual([
      "DefaultEndpointsProtocol=https;AccountName=acc'ount;AccountKey=k'e'y==;EndpointSuffix=core.windows.net",
    ]);
  });

  it('quotes a Parquet URI with a single quote when registering a view', async () => {
    const session = await DuckDBSession.create({
      storageType: 's3',
      credentials: { region: 'us-east-1', accessKeyId: 'a', secretAccessKey: 'b' },
    });
    mockExecCalls.length = 0;
    await session.registerView('orders', "s3://bucket/it's/orders.parquet");
    expect(mockExecCalls[0]).toContain("read_parquet('s3://bucket/it''s/orders.parquet')");
  });
});
