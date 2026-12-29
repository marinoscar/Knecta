import type { ConnectionParams, QueryResult, WarehouseSession } from '../../drivers';
import { getDiscoveryDriver } from '../../drivers';
import {
  PoolTarget,
  WarehouseConnectionPool,
  resolveWarehousePoolOptions,
  DEFAULT_WAREHOUSE_POOL_OPTIONS,
} from '../warehouse-connection-pool.service';

class FakeSession implements WarehouseSession {
  static opened = 0;
  readonly id = ++FakeSession.opened;
  alive = true;
  closed = false;
  queries: string[] = [];
  pings = 0;

  async query(sql: string): Promise<QueryResult> {
    if (!this.alive) throw new Error('connection terminated');
    this.queries.push(sql);
    return { columns: ['id'], rows: [[this.id]], rowCount: 1, truncated: false };
  }
  async validate(): Promise<{ ok: true }> {
    return { ok: true };
  }
  async isAlive(): Promise<boolean> {
    this.pings++;
    return this.alive && !this.closed;
  }
  async close(): Promise<void> {
    this.closed = true;
  }
}

class TestPool extends WarehouseConnectionPool {
  sessions: FakeSession[] = [];
  openFails: Error | null = null;
  protected async openSession(_target: PoolTarget): Promise<WarehouseSession> {
    if (this.openFails) throw this.openFails;
    const s = new FakeSession();
    this.sessions.push(s);
    return s;
  }
}

const params: ConnectionParams = {
  host: 'db.example',
  port: 5432,
  databaseName: 'sales',
  username: 'agent',
  password: 'secret',
  useSsl: false,
};
const target = (over: Partial<PoolTarget> = {}): PoolTarget => ({
  connectionId: 'conn-1',
  dbType: 'postgresql',
  params,
  ...over,
});

describe('WarehouseConnectionPool', () => {
  let pool: TestPool;

  beforeEach(() => {
    pool = new TestPool();
    pool.configure({ maxPerKey: 4, idleMs: 300_000, validateAfterMs: 10_000, acquireTimeoutMs: 1000 });
  });

  afterEach(async () => {
    await pool.onModuleDestroy();
  });

  it('reuses a connection across two queries', async () => {
    const first = await pool.withSession(target(), (s) => s.query('SELECT 1', 10));
    const second = await pool.withSession(target(), (s) => s.query('SELECT 2', 10));

    expect(pool.sessions).toHaveLength(1);
    expect(first.reused).toBe(false);
    expect(second.reused).toBe(true);
    expect(second.connectMs).toBe(0);
    expect(pool.sessions[0].queries).toEqual(['SELECT 1', 'SELECT 2']);
  });

  it('keys sessions by connection, parameters and database', async () => {
    await pool.withSession(target(), async () => undefined);
    await pool.withSession(target({ params: { ...params, databaseName: 'other' } }), async () => undefined);
    await pool.withSession(target({ params: { ...params, password: 'rotated' } }), async () => undefined);
    await pool.withSession(target({ connectionId: 'conn-2' }), async () => undefined);
    expect(pool.sessions).toHaveLength(4);
    expect(pool.stats().keys).toBe(4);
  });

  it('replaces a dead connection before reuse', async () => {
    await pool.withSession(target(), async () => undefined);
    pool.sessions[0].alive = false;
    // The session failed: it is pinged on next use, found dead, closed and replaced
    await expect(pool.withSession(target(), (s) => s.query('SELECT 1', 1))).rejects.toThrow('terminated');

    const next = await pool.withSession(target(), (s) => s.query('SELECT 2', 1));
    expect(pool.sessions[0].closed).toBe(true);
    expect(pool.sessions).toHaveLength(2);
    expect(next.reused).toBe(false);
    expect(next.value.rows).toEqual([[pool.sessions[1].id]]);
  });

  it('pings a session idle longer than validateAfterMs and skips the ping for a fresh one', async () => {
    await pool.withSession(target(), async () => undefined);
    await pool.withSession(target(), async () => undefined);
    expect(pool.sessions[0].pings).toBe(0);

    pool.configure({ validateAfterMs: 1 });
    await new Promise((r) => setTimeout(r, 5));
    await pool.withSession(target(), async () => undefined);
    expect(pool.sessions[0].pings).toBe(1);
  });

  it('evicts on connection update and delete (closes idle sessions, closes busy ones on release)', async () => {
    await pool.withSession(target(), async () => undefined);
    await pool.withSession(target({ connectionId: 'conn-2' }), async () => undefined);

    let releaseBusy!: () => void;
    const busy = pool.withSession(target(), () => new Promise<void>((r) => (releaseBusy = r)));
    await new Promise((r) => setImmediate(r));
    expect(pool.stats('conn-1').inUse).toBe(1);

    await pool.evict('conn-1');
    const conn1Sessions = pool.sessions.filter((_, i) => i !== 1);
    expect(pool.stats('conn-1')).toEqual({ idle: 0, inUse: 0, keys: 0 });
    expect(pool.sessions[1].closed).toBe(false); // conn-2 untouched

    releaseBusy();
    await busy;
    expect(conn1Sessions.every((s) => s.closed)).toBe(true);

    // The next query opens a new session
    const after = await pool.withSession(target(), async () => undefined);
    expect(after.reused).toBe(false);
  });

  it('bounds sessions per key and lets a query wait for a free one', async () => {
    pool.configure({ maxPerKey: 2 });
    const releases: Array<() => void> = [];
    const hold = () => pool.withSession(target(), () => new Promise<void>((r) => releases.push(r)));
    const a = hold();
    const b = hold();
    await new Promise((r) => setImmediate(r));
    const c = pool.withSession(target(), async (s) => (s as FakeSession).id);
    await new Promise((r) => setImmediate(r));
    expect(pool.sessions).toHaveLength(2);

    releases[0]();
    await a;
    const third = await c;
    expect(third.reused).toBe(true);
    expect(pool.sessions).toHaveLength(2);
    releases[1]();
    await b;
  });

  it('times out when no session frees up', async () => {
    pool.configure({ maxPerKey: 1, acquireTimeoutMs: 20 });
    let release!: () => void;
    const held = pool.withSession(target(), () => new Promise<void>((r) => (release = r)));
    await new Promise((r) => setImmediate(r));
    await expect(pool.withSession(target(), async () => undefined)).rejects.toThrow('Timed out');
    release();
    await held;
  });

  it('closes idle sessions after the idle expiry', async () => {
    await pool.withSession(target(), async () => undefined);
    await pool.sweepIdle(Date.now() + 300_000);
    expect(pool.sessions[0].closed).toBe(true);
    expect(pool.stats().keys).toBe(0);
  });

  it('closes everything on module shutdown', async () => {
    await pool.withSession(target(), async () => undefined);
    await pool.withSession(target({ connectionId: 'conn-2' }), async () => undefined);
    await pool.onModuleDestroy();
    expect(pool.sessions.every((s) => s.closed)).toBe(true);
    expect(pool.stats().keys).toBe(0);
  });

  it('propagates a connect failure without leaking a slot', async () => {
    pool.configure({ maxPerKey: 1 });
    pool.openFails = new Error('password authentication failed');
    await expect(pool.withSession(target(), async () => undefined)).rejects.toThrow('password authentication failed');
    pool.openFails = null;
    await expect(pool.withSession(target(), async () => 'ok')).resolves.toMatchObject({ value: 'ok' });
  });
});

describe('lanes (#756)', () => {
  const lane = { name: 'profile', maxSessions: 2, idleMs: 60_000, acquireTimeoutMs: 5000, session: { statementTimeoutMs: 60_000 } };
  const inLane = target({ lane });
  let pool: TestPool;
  let free: Array<() => void>;

  /** A statement that holds its session until `free` lets it go. */
  const busy = (t: PoolTarget) => pool.withSession(t, () => new Promise<void>((resolve) => free.push(resolve)));
  const settle = () => new Promise((resolve) => setImmediate(resolve));

  beforeEach(() => {
    free = [];
    pool = new TestPool();
    pool.configure({ maxPerKey: 1, idleMs: 300_000, validateAfterMs: 10_000, acquireTimeoutMs: 30 });
  });
  afterEach(async () => {
    free.forEach((f) => f());
    await pool.onModuleDestroy();
  });

  it('a full lane takes no session of agent SQL, and the reverse', async () => {
    const held = [busy(inLane), busy(inLane)];
    await settle();
    await expect(pool.withSession(target(), async () => 'agent')).resolves.toMatchObject({ value: 'agent', reused: false });

    held.push(busy(target()));
    await settle();
    free.shift()!();
    await settle();
    await expect(pool.withSession(inLane, async () => 'profile')).resolves.toMatchObject({ value: 'profile', reused: true });
    // Two of the lane and one of agent SQL, whatever ran
    expect(pool.sessions).toHaveLength(3);
    free.forEach((f) => f());
    await Promise.all(held);
  });

  it('two runs share the sessions of the lane: the second waits, past the limit of the pool, and does not fail', async () => {
    const run = () => Promise.all(Array.from({ length: 4 }, () => pool.withSession(inLane, () => new Promise<string>((r) => setTimeout(() => r('ok'), 25)))));
    const done = await Promise.all([run(), run()]);
    expect(done.flat().map((d) => d.value)).toEqual(Array(8).fill('ok'));
    expect(pool.sessions).toHaveLength(2);
  });

  it('a wait past the limit of the lane names its number of sessions', async () => {
    const short = target({ lane: { ...lane, acquireTimeoutMs: 20 } });
    const held = [busy(short), busy(short)];
    await settle();
    await expect(pool.withSession(short, async () => undefined)).rejects.toThrow('(limit 2 per connection)');
    free.forEach((f) => f());
    await Promise.all(held);
  });

  it('a change of the connection closes the sessions of the lane, busy ones when they are released', async () => {
    await pool.withSession(target(), async () => undefined);
    await pool.withSession(inLane, async () => undefined);
    const held = busy(inLane);
    await settle();
    await pool.evict('conn-1');
    expect(pool.sessions[0].closed).toBe(true);
    free.forEach((f) => f());
    await held;
    await settle();
    expect(pool.sessions.every((s) => s.closed)).toBe(true);
  });

  it('expires idle sessions by the limit of the lane, never later than the pool', async () => {
    const now = Date.now();
    await pool.withSession(target(), async () => undefined);
    await pool.withSession(inLane, async () => undefined);
    await pool.sweepIdle(now + 70_000);
    expect(pool.sessions.map((s) => s.closed)).toEqual([false, true]);
    await pool.sweepIdle(now + 310_000);
    expect(pool.sessions.map((s) => s.closed)).toEqual([true, true]);
  });

  it('opens a session with the options of its lane, and one of agent SQL without any', async () => {
    const driver = Object.getPrototypeOf(getDiscoveryDriver('postgresql'));
    const openSession = jest.spyOn(driver, 'openSession').mockImplementation(async () => new FakeSession());
    const real = new WarehouseConnectionPool();
    await real.withSession(target(), async () => undefined);
    await real.withSession(inLane, async () => undefined);
    expect(openSession.mock.calls).toEqual([[params], [params, { statementTimeoutMs: 60_000 }]]);
    await real.onModuleDestroy();
    openSession.mockRestore();
  });
});

describe('a lane that checks the login', () => {
  const checking = target({ lane: { name: 'catalog', maxSessions: 4, checkLogin: true } });
  const settle = () => new Promise((resolve) => setImmediate(resolve));
  let pool: TestPool;

  /** Leaves `n` idle sessions behind, each of which can tell whether its login exists. */
  async function idle(n: number, of: PoolTarget) {
    const free: Array<() => void> = [];
    const held = Array.from({ length: n }, () => pool.withSession(of, () => new Promise<void>((resolve) => free.push(resolve))));
    await settle();
    free.forEach((f) => f());
    await Promise.all(held);
    return pool.sessions.map((s) => Object.assign(s, { loginExists: jest.fn(async () => true) }));
  }

  beforeEach(() => {
    pool = new TestPool();
  });
  afterEach(() => pool.onModuleDestroy());

  it('asks before every reuse, however short the session was idle, and keeps it', async () => {
    const [session] = await idle(1, checking);
    await pool.withSession(checking, async () => undefined);
    await pool.withSession(checking, async () => undefined);
    expect(session.loginExists).toHaveBeenCalledTimes(2);
    expect(session.pings).toBe(0);
    expect(pool.sessions).toHaveLength(1);
  });

  it('replaces every session of a login that is gone, before any of them is used', async () => {
    const stale = await idle(3, checking);
    stale.forEach((s) => s.loginExists.mockResolvedValue(false));
    const run = await pool.withSession(checking, (s) => s.query('SELECT 1', 1));
    expect(run.reused).toBe(false);
    expect(stale.map((s) => [s.closed, s.queries])).toEqual(Array(3).fill([true, []]));
    expect(pool.sessions).toHaveLength(4);
  });

  it('does not ask for agent SQL, nor a session that cannot tell', async () => {
    const [agent] = await idle(1, target());
    await pool.withSession(target(), async () => undefined);
    expect(agent.loginExists).not.toHaveBeenCalled();

    await pool.withSession(checking, async () => undefined);
    await expect(pool.withSession(checking, async () => undefined)).resolves.toMatchObject({ reused: true });
    expect(pool.sessions[1].pings).toBe(0);
  });
});

describe('resolveWarehousePoolOptions', () => {
  it('defaults to 4 sessions per key and 5 minutes idle', () => {
    expect(resolveWarehousePoolOptions({})).toEqual(DEFAULT_WAREHOUSE_POOL_OPTIONS);
    expect(DEFAULT_WAREHOUSE_POOL_OPTIONS.maxPerKey).toBe(4);
    expect(DEFAULT_WAREHOUSE_POOL_OPTIONS.idleMs).toBe(300_000);
  });

  it('reads the environment and ignores invalid values', () => {
    expect(
      resolveWarehousePoolOptions({ WAREHOUSE_POOL_MAX_PER_KEY: '8', WAREHOUSE_POOL_IDLE_MS: 'x' }),
    ).toMatchObject({ maxPerKey: 8, idleMs: 300_000 });
  });
});
