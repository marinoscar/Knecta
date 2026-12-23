/**
 * DA2.11 against a real PostgreSQL warehouse: pooled sessions, the row cap
 * pushed to the server (cursor fetch) and the EXPLAIN dry run.
 *
 * Opt-in: runs only when WAREHOUSE_IT_DATABASE names a throwaway database on
 * the server given by POSTGRES_HOST / POSTGRES_PORT / POSTGRES_USER /
 * POSTGRES_PASSWORD. The test creates and drops its own table there.
 *   WAREHOUSE_IT_DATABASE=da211_test POSTGRES_HOST=127.0.0.1 npx jest --config ./test/jest.config.js warehouse-pool.pg
 */
import { Client } from 'pg';
import { WarehouseConnectionPool, PoolTarget } from '../src/connections/pool/warehouse-connection-pool.service';
import type { ConnectionParams } from '../src/connections/drivers';

const database = process.env.WAREHOUSE_IT_DATABASE;
const describeIfDb = database ? describe : describe.skip;

const params: ConnectionParams = {
  host: process.env.POSTGRES_HOST || '127.0.0.1',
  port: parseInt(process.env.POSTGRES_PORT || '5432', 10),
  databaseName: database,
  username: process.env.POSTGRES_USER || 'postgres',
  password: process.env.POSTGRES_PASSWORD || undefined,
  useSsl: process.env.POSTGRES_SSL === 'true',
};
const TABLE = 'da211_it_rows';

async function admin<T>(fn: (c: Client) => Promise<T>): Promise<T> {
  const c = new Client({
    host: params.host,
    port: params.port,
    database,
    user: params.username,
    password: params.password,
  });
  await c.connect();
  try {
    return await fn(c);
  } finally {
    await c.end();
  }
}

describeIfDb('WarehouseConnectionPool on PostgreSQL (integration)', () => {
  const pool = new WarehouseConnectionPool();
  const target: PoolTarget = { connectionId: 'it-conn', dbType: 'postgresql', params };

  beforeAll(async () => {
    await admin(async (c) => {
      await c.query(`DROP TABLE IF EXISTS ${TABLE}`);
      await c.query(`CREATE TABLE ${TABLE} AS SELECT g AS id, 'n' || g AS name FROM generate_series(1, 100000) g`);
    });
  });

  afterAll(async () => {
    await pool.onModuleDestroy();
    await admin((c) => c.query(`DROP TABLE IF EXISTS ${TABLE}`));
  });

  it('reuses one backend across queries', async () => {
    const pid = 'SELECT pg_backend_pid() AS pid';
    const a = await pool.withSession(target, (s) => s.query(pid, 1));
    const b = await pool.withSession(target, (s) => s.query(pid, 1));
    expect(a.reused).toBe(false);
    expect(a.connectMs).toBeGreaterThanOrEqual(0);
    expect(b.reused).toBe(true);
    expect(b.connectMs).toBe(0);
    expect(b.value.rows[0][0]).toBe(a.value.rows[0][0]);
  });

  it('fetches at most maxRows + 1 rows and reports truncation', async () => {
    const { value } = await pool.withSession(target, (s) => s.query(`SELECT * FROM ${TABLE}`, 500));
    expect(value.rowCount).toBe(500);
    expect(value.truncated).toBe(true);
  });

  it('keeps a query\'s own ORDER BY ... LIMIT', async () => {
    const { value } = await pool.withSession(target, (s) =>
      s.query(`SELECT id FROM ${TABLE} ORDER BY id DESC LIMIT 3;`, 500),
    );
    expect(value.rows).toEqual([[100000], [99999], [99998]]);
    expect(value.truncated).toBe(false);
  });

  it('dry-runs a valid query, a bad column and a syntax error with EXPLAIN', async () => {
    await expect(pool.withSession(target, (s) => s.validate(`SELECT id FROM ${TABLE}`))).resolves.toMatchObject({
      value: { ok: true },
    });
    const bad = await pool.withSession(target, (s) => s.validate(`SELECT nope FROM ${TABLE}`));
    expect(bad.value).toEqual({ ok: false, error: 'column "nope" does not exist', code: '42703' });
    const syntax = await pool.withSession(target, (s) => s.validate(`SELECT id FROM ${TABLE} WHERE`));
    expect(syntax.value).toEqual({ ok: false, error: 'syntax error at end of input', code: '42601' });
  });

  it('runs every statement read-only', async () => {
    const { value } = await pool.withSession(target, (s) => s.query('SHOW default_transaction_read_only', 1));
    expect(value.rows).toEqual([['on']]);
    await expect(
      pool.withSession(target, (s) => s.query(`SELECT * FROM ${TABLE} FOR UPDATE`, 1)),
    ).rejects.toThrow('read-only');
  });

  it('replaces a backend killed on the server, and evicts on demand', async () => {
    const before = await pool.withSession(target, (s) => s.query('SELECT pg_backend_pid() AS pid', 1));
    const oldPid = before.value.rows[0][0];
    await admin((c) => c.query('SELECT pg_terminate_backend($1)', [oldPid]));
    await new Promise((r) => setTimeout(r, 100));

    pool.configure({ validateAfterMs: 1 });
    await new Promise((r) => setTimeout(r, 5));
    const after = await pool.withSession(target, (s) => s.query('SELECT pg_backend_pid() AS pid', 1));
    expect(after.reused).toBe(false);
    expect(after.value.rows[0][0]).not.toBe(oldPid);

    await pool.evict('it-conn');
    expect(pool.stats('it-conn')).toEqual({ idle: 0, inUse: 0, keys: 0 });
  });
});
