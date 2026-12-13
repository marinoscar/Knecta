import type { ConnectionParams, QueryResult, WarehouseSession } from '../../drivers';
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
