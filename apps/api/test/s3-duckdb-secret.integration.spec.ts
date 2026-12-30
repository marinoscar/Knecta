/**
 * #741: the credentials of an S3 connection are a DuckDB secret, against a real
 * S3-compatible store with the real `duckdb` module and its `httpfs` extension.
 *
 * Opt-in: runs only with S3_IT_ENDPOINT. It needs the `duckdb` native module
 * and extensions.duckdb.org (or an extension already installed for this DuckDB
 * version). A session with a time limit runs in a process of its own (#686),
 * which the last cases cover. It creates the bucket when missing, writes under its own folder
 * and deletes what it wrote. A throwaway store:
 *
 *   python3 -m venv /tmp/moto && /tmp/moto/bin/pip install 'moto[server]'
 *   /tmp/moto/bin/moto_server -p 5555 &
 *   S3_IT_ENDPOINT=http://127.0.0.1:5555 S3_IT_ACCESS_KEY_ID=knecta-it-id \
 *   S3_IT_SECRET_ACCESS_KEY=knecta-it-planted-key S3_IT_BUCKET=knecta-it \
 *     npx jest --config ./test/jest.config.js s3-duckdb-secret -w 1
 */
import { execFileSync } from 'child_process';
import { randomUUID } from 'crypto';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import { CreateBucketCommand, DeleteObjectCommand, HeadBucketCommand, PutObjectCommand, S3Client } from '@aws-sdk/client-s3';
import { ConnectionParams } from '../src/connections/drivers/driver.interface';
import { DuckDBProcess } from '../src/connections/drivers/duckdb-process';
import { DuckDBSession, S3Credentials, sqlString } from '../src/connections/drivers/duckdb.util';
import { S3Driver } from '../src/connections/drivers/s3.driver';
import { classifyWarehouseError } from '../src/connections/drivers/warehouse-error';

const endpoint = process.env.S3_IT_ENDPOINT;
const describeS3 = endpoint ? describe : describe.skip;

jest.setTimeout(120_000);

const onLinuxProc = existsSync('/proc/self/stat');

function exists(pid: number): boolean {
  try {
    process.kill(pid, 0);
    // A zombie has ended and only waits to be collected
    return !onLinuxProc || !/\) Z /.test(readFileSync(`/proc/${pid}/stat`, 'utf8'));
  } catch {
    return false;
  }
}

/** Milliseconds until the process is gone. */
async function goneAfter(pid: number, from = Date.now()): Promise<number> {
  while (exists(pid)) {
    if (Date.now() - from > 5_000) throw new Error(`process ${pid} still runs`);
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
  return Date.now() - from;
}

/**
 * An in-process session of an API whose own environment holds cloud keys. It
 * runs in a node process started with them: DuckDB reads the environment of the
 * process, and Jest's `process.env` is a copy that never reaches it.
 * `raw` is the control: the same settings after a bare `LOAD httpfs`.
 */
const SESSION_IN_AN_API_WITH_KEYS = `
  const { DuckDBSession } = require('./src/connections/drivers/duckdb.util.ts');
  const { options, table } = JSON.parse(require('fs').readFileSync(0, 'utf8'));
  const SETTINGS = 'SELECT name, value FROM duckdb_settings()';
  (async () => {
    const bare = await DuckDBSession.createInMemory();
    await bare.exec('INSTALL httpfs;');
    await bare.exec('LOAD httpfs;');
    const raw = (await bare.query(SETTINGS)).rows;
    await bare.close();
    const session = await DuckDBSession.create(options);
    await session.registerView('orders', table);
    await session.lockDown();
    const rows = (await session.query('SELECT id, region FROM orders ORDER BY id')).rows;
    const settings = (await session.query(SETTINGS)).rows;
    await session.close();
    process.stdout.write(JSON.stringify({ raw, settings, rows }));
  })().catch((error) => { console.error(error); process.exit(1); });
`;

describeS3('S3 credentials as a DuckDB secret (#741)', () => {
  const credentials: S3Credentials = {
    accessKeyId: process.env.S3_IT_ACCESS_KEY_ID || 'knecta-it-id',
    secretAccessKey: process.env.S3_IT_SECRET_ACCESS_KEY || 'knecta-it-planted-key',
    region: process.env.S3_IT_REGION || 'us-east-1',
    endpointUrl: endpoint,
  };
  const bucket = process.env.S3_IT_BUCKET || 'knecta-it';
  const folder = `it_${randomUUID().slice(0, 8)}`;
  const key = `${folder}/orders.parquet`;
  const params = {
    username: credentials.accessKeyId,
    password: credentials.secretAccessKey,
    options: { region: credentials.region, endpointUrl: endpoint, bucket },
  } as unknown as ConnectionParams;
  const driver = new S3Driver();
  let client: S3Client;

  beforeAll(async () => {
    client = new S3Client({ region: credentials.region, endpoint, forcePathStyle: true, credentials });
    await client.send(new HeadBucketCommand({ Bucket: bucket })).catch(() => client.send(new CreateBucketCommand({ Bucket: bucket })));
    const dir = mkdtempSync(join(tmpdir(), 'knecta-s3-it-'));
    const session = await DuckDBSession.createInMemory();
    try {
      const file = join(dir, 'orders.parquet');
      await session.exec(`COPY (SELECT * FROM (VALUES (1, 'north', 10.5), (2, 'south', 20.0), (3, 'north', 4.5)) t(id, region, total)) TO ${sqlString(file)} (FORMAT PARQUET);`);
      await client.send(new PutObjectCommand({ Bucket: bucket, Key: key, Body: readFileSync(file) }));
    } finally {
      await session.close();
      rmSync(dir, { recursive: true, force: true });
    }
  });

  afterAll(async () => {
    await client?.send(new DeleteObjectCommand({ Bucket: bucket, Key: key })).catch(() => undefined);
    client?.destroy();
  });

  it('lists and reads the table through the driver, over the scheme of the endpoint', async () => {
    expect((await driver.listTables(params, bucket, folder)).map((t) => t.name)).toEqual(['orders']);
    expect((await driver.listColumns(params, bucket, folder, 'orders')).map((c) => c.name)).toEqual(['id', 'region', 'total']);
    // The path of agent and dataset SQL: validated, and in a locked session
    const result = await driver.executeReadOnlyQuery(params, `SELECT region, count(*)::int AS n FROM "${folder}"."orders" GROUP BY region ORDER BY region`, 10);
    expect(result.rows).toEqual([['north', 2], ['south', 1]]);
  });

  it('shows no key in the settings of a raw session, and a redacted one in its secrets', async () => {
    // A raw session: no validator in front of it, so this is what a statement that got past it would see
    const session = await DuckDBSession.create({ storageType: 's3', credentials });
    try {
      await session.lockDown();
      const settings = await session.query('SELECT name, value FROM duckdb_settings()');
      expect(settings.rows.length).toBeGreaterThan(50);
      expect(JSON.stringify(settings.rows)).not.toContain(credentials.secretAccessKey);
      expect(JSON.stringify(settings.rows)).not.toContain(credentials.accessKeyId);
      const s3 = new Map(settings.rows.map(([name, value]) => [name, value]));
      expect(s3.has('s3_secret_access_key')).toBe(true);
      expect(s3.get('s3_secret_access_key') || null).toBeNull();
      expect(s3.get('s3_access_key_id') || null).toBeNull();

      const secrets = await session.query('SELECT name, type, secret_string FROM duckdb_secrets()');
      expect(secrets.rows).toHaveLength(1);
      expect(secrets.rows[0].slice(0, 2)).toEqual(['s3_secret', 's3']);
      expect(String(secrets.rows[0][2])).toContain('secret=redacted');
      expect(String(secrets.rows[0][2])).not.toContain(credentials.secretAccessKey);

      // Redaction cannot be switched off, nor the secret replaced by settings, in a locked session
      await expect(session.query('SELECT * FROM duckdb_secrets(redact = false)')).rejects.toThrow(/unredacted/i);
      await expect(session.exec('SET allow_unredacted_secrets = true;')).rejects.toThrow();
    } finally {
      await session.close();
    }
  });

  it("holds none of the API's own cloud keys, which httpfs copies from the environment into settings", () => {
    const planted = {
      AWS_ACCESS_KEY_ID: 'PLANTED-API-ID',
      AWS_SECRET_ACCESS_KEY: 'PLANTED-API-KEY',
      AWS_SESSION_TOKEN: 'PLANTED-API-TOKEN',
    };
    const out = execFileSync(process.execPath, ['-r', 'ts-node/register/transpile-only', '-e', SESSION_IN_AN_API_WITH_KEYS], {
      cwd: join(__dirname, '..'),
      env: { ...process.env, ...planted },
      input: JSON.stringify({ options: { storageType: 's3', credentials }, table: `s3://${bucket}/${key}` }),
      encoding: 'utf8',
    });
    const { raw, settings, rows } = JSON.parse(out) as Record<'raw' | 'settings' | 'rows', unknown[][]>;

    // The keys do reach DuckDB, so their absence below is the work of the session
    for (const value of Object.values(planted)) expect(raw.map((r) => r[1])).toContain(value);

    expect(settings.length).toBeGreaterThan(50);
    expect(settings.filter((r) => String(r[1]).includes('PLANTED-API'))).toEqual([]);
    // The connection's own credentials still read the table
    expect(rows).toEqual([[1, 'north'], [2, 'south'], [3, 'north']]);
  });

  it('a connection with a pathPrefix reads nothing beside its folder (#1378)', async () => {
    const mine = { ...params, options: { ...params.options, pathPrefix: folder } } as ConnectionParams;
    const beside = { ...params, options: { ...params.options, pathPrefix: `${folder}/other` } } as ConnectionParams;
    expect((await driver.executeReadOnlyQuery(mine, 'SELECT count(*)::int AS n FROM orders', 10)).rows).toEqual([[3]]);

    const file = `s3://${bucket}/${key}`;
    // Without a folder the statement reads the file
    expect((await driver.executeReadOnlyQuery(params, `SELECT count(*)::int AS n FROM read_parquet('${file}')`, 10)).rows).toEqual([[3]]);
    for (const sql of [`SELECT * FROM read_parquet('${file}')`, `SELECT * FROM '${file}'`, `FROM "${file}"`, `SELECT * FROM glob('s3://${bucket}/**')`]) {
      await expect(driver.executeReadOnlyQuery(beside, sql, 10)).rejects.toThrow(/does not read that/);
    }
    await expect(driver.getSampleData(beside, bucket, '..', 'orders')).rejects.toThrow(/does not read that/);
    await expect(driver.getSampleData(beside, `${bucket}/${key}?b=c`, '_root', 'x')).rejects.toThrow(/does not read that/);

    // Behind those checks: the key of the session is good for the folder only
    const scoped = await DuckDBSession.create({ storageType: 's3', credentials, scope: `s3://${bucket}/${folder}/other/` });
    try {
      const secrets = await scoped.query('SELECT scope FROM duckdb_secrets()');
      expect(JSON.stringify(secrets.rows)).toContain(`${folder}/other/`);
      await expect(scoped.query(`SELECT * FROM read_parquet('${file}')`)).rejects.toThrow();
    } finally {
      await scoped.close();
    }
  });

  it('refuses a statement that reads settings or secrets before it reaches the session', async () => {
    for (const sql of ["SELECT current_setting('s3_secret_access_key')", 'SELECT * FROM duckdb_settings()', 'SELECT * FROM duckdb_secrets()']) {
      await expect(driver.executeReadOnlyQuery(params, sql, 10)).rejects.toThrow(/^read-only: /);
    }
  });

  // The secret is created over the IPC channel, in the process that then reads the store
  describe('in a session with a time limit, which has a process of its own (#686)', () => {
    let started: DuckDBProcess[];

    beforeEach(() => {
      started = [];
      const start = DuckDBProcess.start.bind(DuckDBProcess);
      jest.spyOn(DuckDBProcess, 'start').mockImplementation(async () => {
        const one = await start();
        started.push(one);
        return one;
      });
    });

    afterEach(async () => {
      await Promise.all(started.map((one) => one.close()));
      jest.restoreAllMocks();
    });

    it('reads the table through the child process', async () => {
      const session = await driver.openSession(params, { statementTimeoutMs: 60_000 });
      try {
        expect(started).toHaveLength(1);
        const pid = started[0].pid!;
        expect(pid).not.toBe(process.pid);
        const inChild = jest.spyOn(started[0], 'queryCapped');

        const result = await session.query(`SELECT region, count(*)::int AS n FROM "${folder}"."orders" GROUP BY region ORDER BY region`, 10);

        expect(result.rows).toEqual([['north', 2], ['south', 1]]);
        expect(inChild).toHaveBeenCalledTimes(1);
        expect(exists(pid)).toBe(true);
      } finally {
        await session.close();
      }
      expect(exists(started[0].pid!)).toBe(false);
    });

    it('stops a statement over the table at the limit, and the child is gone', async () => {
      const limit = 3_000;
      const session = await driver.openSession(params, { statementTimeoutMs: limit });
      try {
        const pid = started[0].pid!;
        // Hours of work, if nothing stops it
        const long = `SELECT sum(o.id + a.range * b.range) AS s FROM "${folder}"."orders" o, range(10000000) a, range(10000000) b`;
        const from = Date.now();

        const error = await session.query(long, 10).catch((e) => e);
        const failedAt = Date.now();

        expect(error.message).toBe('statement timeout');
        expect(classifyWarehouseError(error).class).toBe('timeout');
        expect(failedAt - from).toBeGreaterThanOrEqual(limit - 5);
        expect(await goneAfter(pid, failedAt)).toBeLessThan(1_000);
        expect(await session.isAlive()).toBe(false);
      } finally {
        await session.close();
      }
    });

    it('does not put the secret access key in an error of the store', async () => {
      // A manifest is used as it is, so DuckDB in the child is the one that finds no file
      const manifest = { missing: { uri: `s3://${bucket}/${folder}/missing.parquet`, partitioned: false } };
      const withManifest = { ...params, options: { ...params.options, tableManifest: manifest } } as ConnectionParams;
      const session = await driver.openSession(withManifest, { statementTimeoutMs: 60_000 });
      try {
        expect(started).toHaveLength(1);

        const error = await session.query('SELECT * FROM missing', 10).then(() => null, (e) => e);

        // The store's answer, not a lost process or the time limit
        expect(error?.message).toContain('missing.parquet');
        const everything = [error.message, error.stack, String(error.cause ?? ''), JSON.stringify(error)].join('\n');
        expect(everything).not.toContain(credentials.secretAccessKey);
        // The error leaves the session usable
        expect((await session.query('SELECT 1 AS a', 1)).rows).toEqual([[1]]);
      } finally {
        await session.close();
      }
    });
  });
});
