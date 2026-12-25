/**
 * #686: a DuckDB session with a time limit runs in a process of its own, which
 * is killed when the limit fires. On the real engine; nothing is mocked but
 * the credentials of the file connection (their extension is a download).
 */
import { spawn } from 'child_process';
import { existsSync, mkdirSync, readFileSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import { relationFailureCode } from '../../../semantic-models/sources/dataset-relation-session';
import { withCrossSourceTables } from '../../../semantic-models/sources/cross-source-relation';
import { DuckDBProcess, childEnvironment } from '../duckdb-process';
import { StatementTimeoutError, createTypedTable, withLockedTables } from '../duckdb-tables';
import { WarehouseConnectionPool } from '../../pool/warehouse-connection-pool.service';
import { DuckDBSession, type DuckDBSessionPlace } from '../duckdb.util';
import { S3Driver } from '../s3.driver';
import { classifyWarehouseError } from '../warehouse-error';

/** Hours of work, if nothing stops it. */
const LONG = 'SELECT sum(a.range * b.range) AS s FROM range(10000000) a, range(10000000) b';
const LIMIT_MS = 1_000;
const onLinuxProc = existsSync('/proc/self/stat');

function exists(pid: number): boolean {
  try {
    process.kill(pid, 0);
    // An orphan that ended stays listed as a zombie until the first process of the machine collects it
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

/** Processor time the process has used, in seconds (user and system, in ticks of 10 ms). */
function cpuSeconds(pid: number): number {
  const fields = readFileSync(`/proc/${pid}/stat`, 'utf8').split(') ')[1].split(' ');
  return (Number(fields[11]) + Number(fields[12])) / 100;
}

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

let started: DuckDBProcess[];

beforeEach(() => {
  started = [];
  const start = DuckDBProcess.start.bind(DuckDBProcess);
  jest.spyOn(DuckDBProcess, 'start').mockImplementation(async () => {
    const one = await start();
    started.push(one);
    return one;
  });
  jest.spyOn(DuckDBSession.prototype as any, 'configureCredentials').mockResolvedValue(undefined);
});

afterEach(async () => {
  await Promise.all(started.map((one) => one.close()));
  jest.restoreAllMocks();
});

describe('the time limit stops the statement', () => {
  const params = { host: '', port: 0, options: { bucket: 'lake', region: 'us-east-1' } } as any;

  it('of a file connection: the process is gone right after the limit', async () => {
    const session = await new S3Driver().openSession(params, { statementTimeoutMs: LIMIT_MS });
    const pid = started[0].pid!;
    const from = Date.now();
    const pending = session.query(LONG, 10).catch((e) => e);
    if (onLinuxProc) {
      await sleep(LIMIT_MS / 2);
      expect(cpuSeconds(pid)).toBeGreaterThan(0.2);
    }

    const error = await pending;
    const failedAt = Date.now();
    expect(error.message).toBe('statement timeout');
    expect(classifyWarehouseError(error).class).toBe('timeout');
    expect(failedAt - from).toBeGreaterThanOrEqual(LIMIT_MS - 5);
    expect(await goneAfter(pid, failedAt)).toBeLessThan(1_000);

    // As a pool sees it: dead, and it takes no further statement
    expect(await session.isAlive()).toBe(false);
    await expect(session.query('SELECT 1 AS a', 1)).rejects.toThrow('connection closed');
    await session.close();
  });

  it('of a file connection, when one statement gets less time than its session (#847)', async () => {
    const session = await new S3Driver().openSession(params, { statementTimeoutMs: 60_000 });
    const from = Date.now();
    await expect(session.query(LONG, 10, { timeoutMs: LIMIT_MS })).rejects.toThrow('statement timeout');
    expect(Date.now() - from).toBeLessThan(20_000);
    await session.close();
  });

  it('of a query over several connections', async () => {
    let pid = 0;
    let failedAt = 0;
    const failure = await withCrossSourceTables({} as any, [], { statementTimeoutMs: LIMIT_MS, rowCap: 10 }, async (session) => {
      pid = started[0].pid!;
      return session.query(LONG, 1).finally(() => (failedAt = Date.now()));
    }).catch((e) => e);
    expect(relationFailureCode(failure)).toBe('timeout');
    expect(await goneAfter(pid, failedAt)).toBeLessThan(1_000);
  });

  it('and so does the caller that gives up', async () => {
    const controller = new AbortController();
    const pending = withCrossSourceTables({} as any, [], { statementTimeoutMs: 60_000, rowCap: 10, signal: controller.signal }, (session) => session.query(LONG, 1)).catch((e) => e);
    while (!started[0]) await sleep(10);
    await sleep(300);
    controller.abort();
    await pending;
    expect(await goneAfter(started[0].pid!)).toBeLessThan(1_000);
  });

  it('close() does too, and waits until the process is gone', async () => {
    const session = await DuckDBSession.createInMemory({ killable: true });
    const pending = session.query(LONG).catch((e) => e);
    await sleep(100);
    await session.close();
    expect(exists(started[0].pid!)).toBe(false);
    expect((await pending).message).toMatch(/^connection closed/);
    await session.close();
  });

  it('of a dry run, which is thrown as a timeout and not returned as an error of the statement', async () => {
    const session = await new S3Driver().openSession(params, { statementTimeoutMs: LIMIT_MS });
    // DuckDB plans in milliseconds: the statement that runs long stands in for a slow store
    const run = DuckDBSession.prototype.query;
    jest.spyOn(DuckDBSession.prototype, 'query').mockImplementation(function (this: DuckDBSession, sql) {
      return run.call(this, sql.startsWith('EXPLAIN') ? LONG : sql);
    });
    await expect(session.validate('SELECT a FROM (SELECT 1 AS a) t')).rejects.toThrow(/^statement timeout$/);
    expect(await goneAfter(started[0].pid!)).toBeLessThan(1_000);
    expect(await session.isAlive()).toBe(false);
  });

  it('of tables in memory, and says so by its type', async () => {
    const failure = await withLockedTables([], (session) => session.query(LONG), undefined, LIMIT_MS).catch((e) => e);
    expect(failure).toBeInstanceOf(StatementTimeoutError);
    expect(failure.message).toBe('statement timeout');
    expect(started).toHaveLength(1);
    expect(exists(started[0].pid!)).toBe(false);
  });

  const lakeRead: Array<[string, (driver: S3Driver) => Promise<unknown>]> = [
    ['listColumns', (d) => d.listColumns(params, 'lake', 'sales', 'orders')],
    ['getSampleData', (d) => d.getSampleData(params, 'lake', 'sales', 'orders')],
    ['getColumnStats', (d) => d.getColumnStats(params, 'lake', 'sales', 'orders', 's')],
    ['getColumnValueOverlap', (d) => d.getColumnValueOverlap(params, 'lake', 'sales', 'orders', 's', 'sales', 'items', 's')],
  ];

  it.each(lakeRead)('of %s, which fails and gives no result', async (_name, read) => {
    const driver = new S3Driver();
    (driver as any).readTimeoutMs = 300;
    jest.spyOn(driver as any, 'isPartitionedDataset').mockResolvedValue(false);
    // No store here: each view is the statement that runs for hours
    jest.spyOn(DuckDBSession.prototype, 'registerView').mockImplementation(function (this: DuckDBSession, name) {
      return this.exec(`CREATE TEMP VIEW "${name}" AS ${LONG};`);
    });
    // DESCRIBE only binds a view, so its run stands in for a slow store
    const run = DuckDBSession.prototype.query;
    jest.spyOn(DuckDBSession.prototype, 'query').mockImplementation(function (this: DuckDBSession, sql) {
      return run.call(this, sql.replace(/^DESCRIBE/, 'FROM'));
    });

    const error = await read(driver).then(() => null, (e) => e);
    expect(error).toBeInstanceOf(StatementTimeoutError);
    expect(started).toHaveLength(1);
    expect(exists(started[0].pid!)).toBe(false);
  });

  it.each(lakeRead)('of %s while it registers a view, which reads file footers', async (_name, read) => {
    const driver = new S3Driver();
    (driver as any).readTimeoutMs = 300;
    jest.spyOn(driver as any, 'isPartitionedDataset').mockResolvedValue(true);
    jest.spyOn(DuckDBSession.prototype, 'registerPartitionedView').mockImplementation(function (this: DuckDBSession) {
      return this.exec(`${LONG};`);
    });
    await expect(read(driver)).rejects.toThrow(/^statement timeout$/);
    expect(exists(started[0].pid!)).toBe(false);
  });

  it('of a pooled session, which is replaced and never used again', async () => {
    class LakePool extends WarehouseConnectionPool {
      protected openSession() {
        return new S3Driver().openSession(params, { statementTimeoutMs: LIMIT_MS });
      }
    }
    const pool = new LakePool();
    const target = { connectionId: 'conn-lake', dbType: 's3', params };
    const run = (sql: string) => pool.withSession(target, (session) => session.query(sql, 5));

    expect((await run('SELECT 1 AS a')).reused).toBe(false);
    await expect(run(LONG)).rejects.toThrow('statement timeout');
    expect(started).toHaveLength(1);
    expect(await goneAfter(started[0].pid!)).toBeLessThan(1_000);

    expect(await run('SELECT 2 AS a')).toMatchObject({ reused: false, value: { rows: [[2]] } });
    expect(started).toHaveLength(2);
    expect((await run('SELECT 3 AS a')).reused).toBe(true);
    await pool.onModuleDestroy();
    expect(started.map((one) => exists(one.pid!))).toEqual([false, false]);
  });

  it('a file connection has a process of its own also when no limit is asked for', async () => {
    const session = await new S3Driver().openSession(params);
    expect(await session.query('SELECT 1 AS a', 5)).toMatchObject({ rows: [[1]] });
    expect(started).toHaveLength(1);
    await session.close();
  });
});

describe('the same session in both places', () => {
  async function both<T>(use: (session: DuckDBSession) => Promise<T>): Promise<[T, T]> {
    const run = async (place?: DuckDBSessionPlace) => {
      const session = await DuckDBSession.createInMemory(place);
      try {
        return await use(session);
      } finally {
        await session.close();
      }
    };
    return [await run(), await run({ killable: true })];
  }

  const VALUES = `SELECT * FROM (VALUES (1), (2)) v(n), (SELECT
    true AS bool, 7::TINYINT AS tiny, -5::INTEGER AS int, 9007199254740993::BIGINT AS big, -1::BIGINT AS small_big,
    170141183460469231731687303715884105727::HUGEINT AS huge, 18446744073709551615::UBIGINT AS ubig,
    12345678901234567.89::DECIMAL(38, 2) AS dec, 0.1::DOUBLE AS dbl, 'NaN'::DOUBLE AS nan, 'Infinity'::DOUBLE AS inf, '-Infinity'::FLOAT AS ninf, '-0.0'::DOUBLE AS neg_zero,
    'é漢😀''"' AS txt, '' AS empty, NULL AS nothing, '\\x00\\xFF\\x10'::BLOB AS bytes, ''::BLOB AS no_bytes,
    DATE '2026-12-24' AS d, TIMESTAMP '1969-12-31 23:59:59.123' AS ts, TIMESTAMP '2026-12-24 01:02:03.456789' AS us, TIMESTAMP '0001-01-01 00:00:00' AS year_one,
    TIME '12:34:56.789' AS t, INTERVAL '1 month 2 days 3 seconds' AS iv, uuid '5bb1b3a4-7ba2-4b2a-9d3c-0123456789ab' AS id,
    [1::BIGINT, NULL, 3] AS list, []::INTEGER[] AS no_items, {'a': 1, 'b': {'c': [DATE '2026-01-01', NULL]}} AS nested, MAP {'k': 1.5::DOUBLE, 'l': 2} AS m, 'x'::ENUM ('x', 'y') AS e)`;

  it('returns the same values', async () => {
    for (const read of [(s: DuckDBSession) => s.query(VALUES), (s: DuckDBSession) => s.queryCapped(VALUES, 10)]) {
      const [here, there] = await both(read);
      expect(there).toEqual(here);
      const value = (name: string) => there.rows[0][there.columns.indexOf(name)];
      expect(value('big')).toBe(9007199254740993n);
      expect(Buffer.isBuffer(value('bytes'))).toBe(true);
      expect([...(value('bytes') as Buffer)]).toEqual([0, 255, 16]);
      expect((value('ts') as Date).getTime()).toBe(-877);
      expect(value('nan')).toBeNaN();
      expect(value('neg_zero')).toBe(-0);
      expect(value('nothing')).toBeNull();
      expect((value('list') as unknown[])[0]).toBe(1n);
    }
  });

  it('stops at the row cap, also for an endless result, and gives no columns for no rows', async () => {
    const [here, there] = await both(async (s) => [
      await s.queryCapped('SELECT range AS n FROM range(100000000000)', 501),
      await s.queryCapped('SELECT 1 AS a', 0),
      await s.query('SELECT 1 AS a WHERE false'),
    ]);
    expect(there).toEqual(here);
    expect(there[0].rows).toHaveLength(501);
  });

  it('fails with the same errors', async () => {
    const statements = ['SELECT 1 +', 'SELECT\n nope FROM range(3)', 'SELECT * FROM missing', "SELECT 'x'::INTEGER", 'SELECT no_function(1)', "SELECT * FROM read_text('/etc/hostname')"];
    const [here, there] = await both(async (s) => {
      await s.lockDown();
      const errors = [];
      for (const sql of statements) {
        for (const run of [() => s.query(sql), () => s.queryCapped(sql, 5), () => s.exec(sql)]) {
          const error = await run().then(() => null, (e) => e);
          errors.push({ message: error?.message, fields: { ...error }, class: classifyWarehouseError(error) });
        }
      }
      // An error leaves the session usable
      expect((await s.query('SELECT 1 AS a')).rows).toEqual([[1]]);
      return errors;
    });
    expect(there).toEqual(here);
    expect(there.filter((e) => e.message)).toHaveLength(there.length);
  });

  it('loads tables, is locked down, keeps its limits and reads a parse tree', async () => {
    const [here, there] = await both(async (s) => {
      const rows = Array.from({ length: 1_200 }, (_, i) => [i, `it's ${i}`, i % 7 ? new Date(i) : null]);
      await createTypedTable(s, { name: 'a "t"', columns: [{ name: 'id', type: 'BIGINT' }, { name: 'x', type: 'VARCHAR' }, { name: 'seen', type: 'TIMESTAMP' }], rows });
      await s.lockDown();
      const locked = await s.exec('SET threads = 8;').catch((e) => e.message);
      return [
        locked,
        await s.query('SELECT count(*), sum(id), max(x), max(seen) FROM "a ""t"""'),
        await s.query("SELECT current_setting('memory_limit') AS m, current_setting('threads') AS t"),
        await s.parseTree('SELECT 1'),
      ];
    });
    expect(there).toEqual(here);
  });
});

describe('the life of the process', () => {
  it('reports a crash as a lost connection to every waiting call', async () => {
    const session = await new S3Driver().openSession({ options: { bucket: 'lake' } } as any, { statementTimeoutMs: 60_000 });
    const pending = [session.query(LONG, 1), session.query('SELECT 1 AS a', 1)].map((p) => p.catch((e) => e));
    await sleep(200);
    process.kill(started[0].pid!, 'SIGSEGV');
    for (const error of await Promise.all(pending)) {
      expect(error.message).toMatch(/^connection closed: the DuckDB process ended \(SIG/);
      expect(classifyWarehouseError(error).class).toBe('connection');
    }
    expect(await session.isAlive()).toBe(false);
    await session.close();
  });

  it('leaves no file behind when it is killed while DuckDB has rows on disk', async () => {
    const session = await DuckDBSession.createInMemory({ killable: true });
    await session.exec("SET memory_limit = '100MB';");
    const { rows } = await session.query("SELECT current_setting('temp_directory') AS t");
    const pending = session.query('SELECT count(DISTINCT md5(range::VARCHAR)) AS c FROM range(50000000)').catch((e) => e);
    while (!existsSync(String(rows[0][0]))) await sleep(5);
    await session.close();
    expect(existsSync(String(rows[0][0]))).toBe(false);
    await pending;
  });

  it('says when the native module is missing, as a session in the API process does', async () => {
    jest.spyOn(DuckDBProcess, 'start').mockRejectedValue(Object.assign(new Error("Cannot find module 'duckdb'"), { unavailable: true }));
    await expect(DuckDBSession.createInMemory({ killable: true })).rejects.toThrow('The duckdb native module is not available');
  });

  it('ends with the API process, also when that is killed while a statement runs', async () => {
    const temporary = join(tmpdir(), `knecta-duckdb-spec-${process.pid}`);
    mkdirSync(temporary);
    const api = spawn(process.execPath, [
      '-e',
      `const child = require('child_process').fork(process.argv[1], [], { serialization: 'advanced', stdio: ['ignore', 'ignore', 'ignore', 'ipc'] });
       child.send({ id: 1, op: 'open', tempDirectory: process.argv[3] });
       child.send({ id: 2, op: 'query', sql: process.argv[2] });
       child.on('message', () => console.log(child.pid));`,
      join(__dirname, '..', 'duckdb-child.js'),
      LONG,
      temporary,
    ]);
    const pid = Number(await new Promise((resolve) => api.stdout.once('data', (text) => resolve(String(text).trim()))));
    await sleep(300);
    expect(exists(pid)).toBe(true);
    api.kill('SIGKILL');
    expect(await goneAfter(pid)).toBeLessThan(2_000);
    expect(existsSync(temporary)).toBe(false);
  });

  (onLinuxProc ? it : it.skip)('holds no secret of the API, and no credential in its arguments', async () => {
    const secrets = { JWT_SECRET: 'jwt-sekret', ENCRYPTION_KEY: 'enc-sekret', POSTGRES_PASSWORD: 'pg-sekret', AWS_SECRET_ACCESS_KEY: 'aws-sekret', NODE_OPTIONS: '--no-deprecation' };
    const before = { ...process.env };
    Object.assign(process.env, secrets);
    let session: DuckDBSession;
    try {
      session = await DuckDBSession.createInMemory({ killable: true });
    } finally {
      for (const name of Object.keys(secrets)) {
        if (before[name] === undefined) delete process.env[name];
        else process.env[name] = before[name];
      }
    }
    await session.exec("CREATE TABLE credentials AS SELECT 'lake-sekret' AS k");
    const read = (file: string) => readFileSync(`/proc/${started[0].pid}/${file}`, 'utf8').split('\0').filter(Boolean);
    const names = read('environ').map((entry) => entry.split('=')[0]);
    // NODE_CHANNEL_*: Node's own, the IPC channel
    expect(names.filter((name) => !name.startsWith('NODE_CHANNEL_')).sort()).toEqual(Object.keys(childEnvironment()).sort());
    expect([...read('environ'), ...read('cmdline')].join('\n')).not.toContain('sekret');
    await session.close();
  });
});
