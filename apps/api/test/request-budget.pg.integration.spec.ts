/**
 * The request budget against a real PostgreSQL (#828): the statement of a
 * request that timed out is cancelled on the server, not only left behind, and
 * a write that takes too long is rolled back.
 *
 * Opt-in: runs only when REQUEST_BUDGET_IT_DATABASE names a throwaway database
 * on the server given by POSTGRES_HOST / POSTGRES_PORT / POSTGRES_USER /
 * POSTGRES_PASSWORD. The test creates and drops its own table there.
 *   REQUEST_BUDGET_IT_DATABASE=rb_it POSTGRES_HOST=127.0.0.1 npx jest --config ./test/jest.config.js request-budget.pg
 */
import { PrismaClient } from '@prisma/client';
import { Client } from 'pg';
import { RequestTimedOutException, runWithRequestBudget } from '../src/common/request-budget';
import type { ConnectionParams } from '../src/connections/drivers';
import { PostgreSQLDriver } from '../src/connections/drivers/postgresql.driver';
import { PoolTarget, WarehouseConnectionPool } from '../src/connections/pool/warehouse-connection-pool.service';
import { runBulkTransaction } from '../src/semantic-models/elements/element-batch';

const database = process.env.REQUEST_BUDGET_IT_DATABASE;
const describeIfDb = database ? describe : describe.skip;

const params: ConnectionParams = {
  host: process.env.POSTGRES_HOST || '127.0.0.1',
  port: parseInt(process.env.POSTGRES_PORT || '5432', 10),
  databaseName: database,
  username: process.env.POSTGRES_USER || 'postgres',
  password: process.env.POSTGRES_PASSWORD || undefined,
  useSsl: process.env.POSTGRES_SSL === 'true',
};
const TABLE = 'request_budget_it_rows';
const BUDGET_MS = 800;
/** Ten thousand million rows to count: it outlives the session's 30 s statement timeout by far. */
const SLOW = 'SELECT count(*) FROM generate_series(1, 100000) a, generate_series(1, 100000) b';
/** What the server shows while a capped query of a session runs. */
const RUNNING = `SELECT pid FROM pg_stat_activity
  WHERE datname = current_database() AND state = 'active' AND query LIKE 'FETCH FORWARD%__knecta_capped'`;

jest.setTimeout(60_000);

describeIfDb('Request budget on PostgreSQL (#828)', () => {
  const pool = new WarehouseConnectionPool();
  const target: PoolTarget = { connectionId: 'it-budget', dbType: 'postgresql', params };
  let admin: Client;
  let prisma: PrismaClient;

  const running = async () => (await admin.query(RUNNING)).rows.map((r) => r.pid as number);

  /** Polls well within the statement timeout, so only a cancel can empty the list. */
  async function until(done: () => Promise<boolean>, ms = 5_000): Promise<boolean> {
    for (const end = Date.now() + ms; Date.now() < end; ) {
      if (await done()) return true;
      await new Promise((resolve) => setTimeout(resolve, 50));
    }
    return false;
  }

  /** Starts the work under a budget and gives the backends seen running it before the budget ended. */
  async function timedOut(work: () => Promise<unknown>): Promise<number[]> {
    const outcome = runWithRequestBudget(BUDGET_MS, work).then(
      () => 'answered',
      (error) => error,
    );
    let seen: number[] = [];
    await until(async () => (seen = await running()).length > 0, BUDGET_MS);
    expect(await outcome).toBeInstanceOf(RequestTimedOutException);
    return seen;
  }

  beforeAll(async () => {
    admin = new Client({ host: params.host, port: params.port, database, user: params.username, password: params.password });
    await admin.connect();
    await admin.query(`DROP TABLE IF EXISTS ${TABLE}`);
    await admin.query(`CREATE TABLE ${TABLE} (id int)`);
    const auth = `${encodeURIComponent(params.username!)}:${encodeURIComponent(params.password ?? '')}`;
    prisma = new PrismaClient({ datasourceUrl: `postgresql://${auth}@${params.host}:${params.port}/${database}` });
  });

  afterAll(async () => {
    await pool.onModuleDestroy();
    await prisma?.$disconnect();
    await admin?.query(`DROP TABLE IF EXISTS ${TABLE}`);
    await admin?.end();
  });

  it('cancels the statement of a pooled session on the server and drops the session', async () => {
    const pid = 'SELECT pg_backend_pid() AS pid';
    const before = (await pool.withSession(target, (s) => s.query(pid, 1))).value.rows[0][0] as number;

    const seen = await timedOut(() => pool.withSession(target, (s) => s.query(SLOW, 1)));

    expect(seen).toEqual([before]);
    expect(await until(async () => (await running()).length === 0)).toBe(true);
    // The backend itself ends: the session was closed, not put back
    expect(await until(async () => (await admin.query('SELECT 1 FROM pg_stat_activity WHERE pid = $1', [before])).rowCount === 0)).toBe(true);
    const next = await pool.withSession(target, (s) => s.query(pid, 1));
    expect(next.reused).toBe(false);
    expect(next.value.rows[0][0]).not.toBe(before);
  });

  it('cancels a statement the driver runs on a client of its own', async () => {
    const seen = await timedOut(() => new PostgreSQLDriver().executeReadOnlyQuery(params, SLOW, 1));

    expect(seen).toHaveLength(1);
    expect(await until(async () => (await running()).length === 0)).toBe(true);
  });

  it('rolls back a write that takes too long, and says so before the proxy would', async () => {
    const realNow = Date.now.bind(Date);
    let clock: jest.SpyInstance | undefined;
    const outcome = await runWithRequestBudget(120_000, async () => {
      // 59 s into the request: the transaction has about 3 s left
      clock = jest.spyOn(Date, 'now').mockImplementation(() => realNow() + 59_000);
      return runBulkTransaction(prisma, async (tx) => {
        await tx.$executeRawUnsafe(`INSERT INTO ${TABLE} VALUES (1)`);
        await tx.$executeRawUnsafe('SELECT pg_sleep(5)');
        await tx.$executeRawUnsafe(`INSERT INTO ${TABLE} VALUES (2)`);
      });
    }).then(
      () => 'saved',
      (error) => error,
    );
    clock?.mockRestore();

    expect(outcome.getResponse?.()).toMatchObject({ code: 'BULK_TIMEOUT' });
    expect((await admin.query(`SELECT count(*)::int AS n FROM ${TABLE}`)).rows[0].n).toBe(0);
  });
});
