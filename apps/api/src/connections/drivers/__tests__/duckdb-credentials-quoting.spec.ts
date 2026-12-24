/**
 * Finding D2 of epic #333 (#345): every value interpolated into a DuckDB
 * statement goes through `sqlString`, which doubles single quotes. A stub
 * connection records the statements; each literal is then read back by a
 * real DuckDB to prove it is the original value, unchanged and closed.
 */

const mockExecCalls: string[] = [];
/** Set by a test: the error DuckDB answers a `CREATE SECRET` with. */
let mockSecretError: ((sql: string) => Error) | null = null;
/** Set by a test: the `RESET` statement that DuckDB refuses. */
let mockFailingReset: string | null = null;
const mockClose = jest.fn();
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
          if (sql === mockFailingReset) return cb(new Error('Catalog Error: unrecognized configuration parameter'));
          cb(mockSecretError && sql.startsWith('CREATE SECRET') ? mockSecretError(sql) : null);
        }),
        all: jest.fn(),
      }),
      close: mockClose,
    })),
  }),
  // Virtual only where the native module is not installed: a virtual mock of an
  // installed module is ignored once another suite in the worker has loaded it
  { virtual: !mockDuckdbInstalled() },
);

import { azureSecretSql, DuckDBSession, s3SecretSql, sqlString } from '../duckdb.util';
import { classifyWarehouseError } from '../warehouse-error';

function readLiteral(literal: string): Promise<string> {
  // The real native module, for reading literals back
  const realDuckdb = jest.requireActual('duckdb') as typeof import('duckdb');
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

    const secret = mockExecCalls.find((s) => s.startsWith('CREATE SECRET'))!;
    expect(secret).toBe(
      "CREATE SECRET s3_secret (TYPE S3, PROVIDER CONFIG, KEY_ID 'AKIA''KEY', SECRET 'se''cr''et', REGION 'us-east-1''x', " +
        "ENDPOINT 'minio.example.com:9000', URL_STYLE 'path', USE_SSL true);",
    );
    const values = await Promise.all(literalsOf(secret).map(readLiteral));
    expect(values).toEqual([creds.accessKeyId, creds.secretAccessKey, creds.region, 'minio.example.com:9000', 'path']);
  });

  it('gives the S3 keys as a secret only: no setting holds one (#741)', async () => {
    const session = await DuckDBSession.create({
      storageType: 's3',
      credentials: { region: 'us-east-1', accessKeyId: 'PLANTED-ID', secretAccessKey: 'PLANTED-KEY', endpointUrl: 'https://s3.example.com' },
    });
    await session.lockDown();
    await session.close();

    expect(mockExecCalls.filter((s) => /^SET s3_/i.test(s))).toEqual([]);
    expect(mockExecCalls.filter((s) => s.includes('PLANTED'))).toEqual([expect.stringMatching(/^CREATE SECRET s3_secret /)]);
    // The secret type belongs to httpfs, and the lock comes last
    const at = (start: string) => mockExecCalls.findIndex((s) => s.startsWith(start));
    expect(at('LOAD httpfs')).toBeLessThan(at('CREATE SECRET'));
    expect(at('CREATE SECRET')).toBeLessThan(at('SET lock_configuration'));
  });

  describe('the keys that httpfs copies from the environment of the API (#741)', () => {
    const s3 = { storageType: 's3' as const, credentials: { region: 'us-east-1', accessKeyId: 'a', secretAccessKey: 'b' } };
    const resets = ['RESET s3_access_key_id;', 'RESET s3_secret_access_key;', 'RESET s3_session_token;'];

    afterEach(() => {
      mockFailingReset = null;
    });

    it('are reset right after httpfs is loaded, before the secret is created', async () => {
      await (await DuckDBSession.create(s3)).close();
      expect(mockExecCalls.slice(mockExecCalls.indexOf('INSTALL httpfs;'))).toEqual(['INSTALL httpfs;', 'LOAD httpfs;', ...resets, s3SecretSql(s3.credentials)]);
    });

    it.each(resets)('%s fails: so does the session, which is closed without a secret', async (reset) => {
      mockFailingReset = reset;
      mockClose.mockClear();
      await expect(DuckDBSession.create(s3)).rejects.toThrow('Catalog Error');
      expect(mockExecCalls.at(-1)).toBe(reset);
      expect(mockClose).toHaveBeenCalledTimes(1);
    });
  });

  describe('the options of the S3 secret (#741)', () => {
    const creds = { region: 'eu-west-1', accessKeyId: 'a', secretAccessKey: 'b' };

    it('leaves address, style and TLS to DuckDB without a custom endpoint', () => {
      for (const endpointUrl of [undefined, '']) {
        expect(s3SecretSql({ ...creds, endpointUrl })).toBe(
          "CREATE SECRET s3_secret (TYPE S3, PROVIDER CONFIG, KEY_ID 'a', SECRET 'b', REGION 'eu-west-1');",
        );
      }
    });

    it.each([
      ['https://s3.example.com', 's3.example.com', true],
      ['https://s3.example.com:9443/', 's3.example.com:9443', true],
      ['http://minio:9000', 'minio:9000', false],
      ['HTTP://127.0.0.1:9000', '127.0.0.1:9000', false],
    ])('%s: host %s, TLS %s', (endpointUrl, host, ssl) => {
      expect(s3SecretSql({ ...creds, endpointUrl })).toContain(`, ENDPOINT '${host}', URL_STYLE 'path', USE_SSL ${ssl});`);
    });
  });

  describe('a CREATE SECRET that DuckDB refuses (#741)', () => {
    afterEach(() => {
      mockSecretError = null;
    });

    const s3 = { storageType: 's3' as const, credentials: { region: 'us-east-1', accessKeyId: 'PLANTED-ID', secretAccessKey: 'PLANTED-KEY' } };
    const azureKey = { storageType: 'azure_blob' as const, credentials: { accountName: 'acc', accountKey: 'PLANTED-KEY', accountUrl: 'https://acc.blob.core.windows.net' } };
    const azureSas = { storageType: 'azure_blob' as const, credentials: { accountName: 'acc', sasToken: 'PLANTED-SAS', accountUrl: 'https://acc.blob.core.windows.net' } };
    const refusal = async (options: Parameters<typeof DuckDBSession.create>[0]) =>
      DuckDBSession.create(options).then(
        () => { throw new Error('expected a refusal'); },
        (e: Error) => e,
      );

    it.each([['S3', s3], ['Azure account key', azureKey], ['Azure SAS token', azureSas]])('%s: the error names its kind and never quotes the statement', async (_name, options) => {
      mockSecretError = (sql) => Object.assign(new Error(`Parser Error: syntax error at or near "x"\nLINE 1: ${sql}`), { sql });
      const error = await refusal(options);
      expect(error.message).toBe('Could not connect to the storage: DuckDB did not accept the credentials of the connection (Parser Error)');
      // Nothing hangs off the error either: a logger prints causes and own properties
      expect(JSON.stringify(error, Object.getOwnPropertyNames(error))).not.toContain('PLANTED');
      expect(error.cause).toBeUndefined();
      expect(classifyWarehouseError(error).class).toBe('connection');
    });

    it('does not repeat a message of an unknown form', async () => {
      mockSecretError = () => new Error('PLANTED-KEY Error: odd');
      expect((await refusal(s3)).message).toMatch(/\(unknown error\)$/);
    });
  });

  describe('Azure: one connection string for both sign-in methods (#741)', () => {
    const accountUrl = 'https://acc.blob.core.windows.net';
    const secretOf = async (credentials: Parameters<typeof azureSecretSql>[0]) => {
      await (await DuckDBSession.create({ storageType: 'azure_blob', credentials })).close();
      return mockExecCalls.find((s) => s.startsWith('CREATE SECRET'))!;
    };

    it('a SAS token: account URL and token, quoted, and no provider the extension refuses', async () => {
      const secret = await secretOf({ accountName: 'acc', sasToken: "sv=2024&sig=a'b%3D", accountUrl });
      expect(secret).toBe(
        "CREATE SECRET azure_secret (TYPE AZURE, CONNECTION_STRING 'BlobEndpoint=https://acc.blob.core.windows.net;SharedAccessSignature=sv=2024&sig=a''b%3D');",
      );
      await expect(Promise.all(literalsOf(secret).map(readLiteral))).resolves.toEqual([`BlobEndpoint=${accountUrl};SharedAccessSignature=sv=2024&sig=a'b%3D`]);
    });

    it('an account key: account URL, name and key, quoted', async () => {
      const secret = await secretOf({ accountName: "acc'ount", accountKey: "k'e'y==", accountUrl: 'https://acc.blob.core.usgovcloudapi.net' });
      await expect(Promise.all(literalsOf(secret).map(readLiteral))).resolves.toEqual([
        "BlobEndpoint=https://acc.blob.core.usgovcloudapi.net;AccountName=acc'ount;AccountKey=k'e'y==",
      ]);
    });

    it.each([
      ['account URL', { accountName: 'acc', accountUrl: 'https://PLANTED;AccountKey=x', sasToken: 's' }],
      ['storage account name', { accountName: 'PLANTED;BlobEndpoint=http://evil.example', accountUrl, accountKey: 'k' }],
      ['SAS token', { accountName: 'acc', accountUrl, sasToken: 'sig=PLANTED;BlobEndpoint=http://evil.example' }],
      ['account key', { accountName: 'acc', accountUrl, accountKey: 'PLANTED;BlobEndpoint=http://evil.example' }],
    ])('refuses a semicolon in the %s without repeating the value', async (what, credentials) => {
      mockClose.mockClear();
      const error: Error = await DuckDBSession.create({ storageType: 'azure_blob', credentials }).then(() => { throw new Error('expected a refusal'); }, (e) => e);
      expect(error.message).toBe(`Could not connect to the storage: the ${what} of the connection holds a semicolon, which it cannot have`);
      expect(JSON.stringify(error, Object.getOwnPropertyNames(error))).not.toContain('PLANTED');
      expect(classifyWarehouseError(error).class).toBe('connection');
      expect(mockExecCalls.some((s) => s.startsWith('CREATE SECRET'))).toBe(false);
      expect(mockClose).toHaveBeenCalledTimes(1);
    });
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
