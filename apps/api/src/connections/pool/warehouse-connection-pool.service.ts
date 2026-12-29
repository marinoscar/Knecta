import { createHash } from 'crypto';
import { Injectable, Logger, OnModuleDestroy } from '@nestjs/common';
import { getDiscoveryDriver } from '../drivers';
import { onBudgetEnd, outsideRequestBudget, requestBudgetSignal } from '../../common/request-budget';
import type { ConnectionParams, SessionOptions, WarehouseSession } from '../drivers';

/**
 * Pool settings. Read from the environment (infra/compose/.env.example):
 * - WAREHOUSE_POOL_MAX_PER_KEY: sessions per connection and parameters (default 4)
 * - WAREHOUSE_POOL_IDLE_MS: an idle session is closed after this long (default 5 minutes)
 * - WAREHOUSE_POOL_VALIDATE_AFTER_MS: a session idle longer than this is pinged before reuse (default 10 seconds)
 * - WAREHOUSE_POOL_ACQUIRE_TIMEOUT_MS: how long a query waits for a free session (default 60 seconds)
 */
export interface WarehousePoolOptions {
  maxPerKey: number;
  idleMs: number;
  validateAfterMs: number;
  acquireTimeoutMs: number;
}

export const DEFAULT_WAREHOUSE_POOL_OPTIONS: WarehousePoolOptions = {
  maxPerKey: 4,
  idleMs: 5 * 60_000,
  validateAfterMs: 10_000,
  acquireTimeoutMs: 60_000,
};

function positiveInt(value: string | undefined, fallback: number): number {
  const n = value === undefined ? NaN : parseInt(value, 10);
  return Number.isFinite(n) && n > 0 ? n : fallback;
}

export function resolveWarehousePoolOptions(env: NodeJS.ProcessEnv = process.env): WarehousePoolOptions {
  const d = DEFAULT_WAREHOUSE_POOL_OPTIONS;
  return {
    maxPerKey: positiveInt(env.WAREHOUSE_POOL_MAX_PER_KEY, d.maxPerKey),
    idleMs: positiveInt(env.WAREHOUSE_POOL_IDLE_MS, d.idleMs),
    validateAfterMs: positiveInt(env.WAREHOUSE_POOL_VALIDATE_AFTER_MS, d.validateAfterMs),
    acquireTimeoutMs: positiveInt(env.WAREHOUSE_POOL_ACQUIRE_TIMEOUT_MS, d.acquireTimeoutMs),
  };
}

/**
 * Sessions of their own for one kind of work on a connection (#756): what runs
 * in a lane never takes a session of the Data Agent, or of another lane, on the
 * same connection. A setting that is absent is that of the pool.
 */
export interface PoolLane {
  name: string;
  /** Most sessions of the lane, per connection and parameters. */
  maxSessions: number;
  /** An idle session is closed after this long, or after the pool's own limit when that is shorter. */
  idleMs?: number;
  /** How long a statement waits for a free session of the lane. */
  acquireTimeoutMs?: number;
  /** How its sessions are opened, such as their statement limit. */
  session?: SessionOptions;
  /**
   * Before every reuse, ask a session that can tell whether its login still
   * exists (`WarehouseSession.loginExists`), and replace it when it does not.
   */
  checkLogin?: boolean;
}

/** Identifies the warehouse a session belongs to. */
export interface PoolTarget {
  connectionId: string;
  dbType: string;
  /** Resolved parameters, including the database. Hashed into the key, never logged. */
  params: ConnectionParams;
  /** Absent: the sessions of agent SQL. */
  lane?: PoolLane;
}

/** How a session was obtained, for the per-query timings. */
export interface PoolLeaseInfo {
  /** True when an existing session was reused. */
  reused: boolean;
  /** Time spent opening a new session, 0 when one was reused. */
  connectMs: number;
}

interface IdleEntry {
  session: WarehouseSession;
  lastUsed: number;
  /** The last statement on this session failed: ping it before reuse whatever its age. */
  suspect: boolean;
}

interface KeyPool {
  connectionId: string;
  lane?: PoolLane;
  idle: IdleEntry[];
  inUse: Set<WarehouseSession>;
  /** Sessions being opened right now (count toward the limit). */
  opening: number;
  waiters: Array<() => void>;
  /** Evicted: sessions still in use are closed when released. */
  closed: boolean;
}

/** Stable JSON: object keys sorted, so equal parameters give an equal hash. */
function stableStringify(value: unknown): string {
  if (value === null || typeof value !== 'object') return JSON.stringify(value) ?? 'null';
  if (Array.isArray(value)) return `[${value.map(stableStringify).join(',')}]`;
  const obj = value as Record<string, unknown>;
  return `{${Object.keys(obj)
    .sort()
    .filter((k) => obj[k] !== undefined)
    .map((k) => `${JSON.stringify(k)}:${stableStringify(obj[k])}`)
    .join(',')}}`;
}

/**
 * Keeps warehouse sessions open between agent queries (DA2.11).
 *
 * Sessions are keyed by connection id and a SHA-256 hash of the database type
 * and the resolved parameters (which include the database and the decrypted
 * credential, so a credential change never reuses an old session). Each key
 * holds at most `maxPerKey` sessions; a query waits for a free one beyond
 * that. A `lane` has sessions of its own, under its own limits, on the same
 * connection. Idle sessions are closed after `idleMs`. A session idle longer than
 * `validateAfterMs`, or whose last statement failed, is pinged before reuse
 * and replaced when dead; a lane may ask for a check of the login before each
 * reuse. Updating or deleting a connection evicts its
 * sessions; module shutdown closes everything.
 *
 * Sessions come from the driver's `openSession`, which sets them up
 * read-only where the engine allows it and with the statement timeout, and
 * every statement still goes through the shared read-only validator.
 * Decrypted credentials stay in memory inside the live session only, as for
 * an unpooled connection, and are never logged.
 */
@Injectable()
export class WarehouseConnectionPool implements OnModuleDestroy {
  private readonly logger = new Logger(WarehouseConnectionPool.name);
  private readonly pools = new Map<string, KeyPool>();
  private readonly options: WarehousePoolOptions;
  private sweeper: NodeJS.Timeout | null = null;

  constructor() {
    this.options = resolveWarehousePoolOptions();
  }

  /** Overrides the settings (tests). */
  configure(options: Partial<WarehousePoolOptions>): void {
    Object.assign(this.options, options);
  }

  get settings(): Readonly<WarehousePoolOptions> {
    return this.options;
  }

  /**
   * Runs `fn` with a pooled session for the target and returns its value
   * with how the session was obtained. The session goes back to the pool
   * afterwards, also when `fn` throws. When the budget of the request ends
   * first (#828), its statement is cancelled and the session is closed, never
   * reused: a statement nobody waits for may still run in it.
   */
  async withSession<T>(
    target: PoolTarget,
    fn: (session: WarehouseSession) => Promise<T>,
  ): Promise<{ value: T } & PoolLeaseInfo> {
    const key = this.keyOf(target);
    const lease = await this.acquire(key, target);
    const ended = requestBudgetSignal();
    if (ended?.aborted) {
      // It ended while the session was opened or checked: the session is as good as before
      this.release(key, lease.session, false);
      throw ended.reason;
    }
    let failed = false;
    let abandoned = false;
    const keep = onBudgetEnd(() => {
      abandoned = true;
      this.abandon(key, lease.session);
    });
    try {
      const value = await fn(lease.session);
      return { value, reused: lease.reused, connectMs: lease.connectMs };
    } catch (error) {
      failed = true;
      throw error;
    } finally {
      keep?.();
      if (!abandoned) this.release(key, lease.session, failed);
    }
  }

  /** Closes every session of a connection (on update, delete or credential change). */
  async evict(connectionId: string): Promise<void> {
    const closing: Promise<void>[] = [];
    for (const [key, pool] of this.pools) {
      if (pool.connectionId !== connectionId) continue;
      closing.push(...this.closeKey(key, pool));
    }
    await Promise.all(closing);
    if (closing.length > 0) {
      this.logger.log(`Evicted ${closing.length} pooled session(s) for connection ${connectionId}`);
    }
  }

  /** Sessions held for a connection: idle and in use (tests and diagnostics). */
  stats(connectionId?: string): { idle: number; inUse: number; keys: number } {
    let idle = 0;
    let inUse = 0;
    let keys = 0;
    for (const pool of this.pools.values()) {
      if (connectionId && pool.connectionId !== connectionId) continue;
      keys++;
      idle += pool.idle.length;
      inUse += pool.inUse.size;
    }
    return { idle, inUse, keys };
  }

  /** Closes idle sessions that passed the idle expiry. */
  async sweepIdle(now = Date.now()): Promise<void> {
    const closing: Promise<void>[] = [];
    for (const [key, pool] of this.pools) {
      const keep: IdleEntry[] = [];
      for (const entry of pool.idle) {
        if (now - entry.lastUsed >= this.idleMsOf(pool.lane)) closing.push(entry.session.close());
        else keep.push(entry);
      }
      pool.idle = keep;
      this.dropIfEmpty(key, pool);
    }
    await Promise.all(closing);
  }

  async onModuleDestroy(): Promise<void> {
    if (this.sweeper) {
      clearInterval(this.sweeper);
      this.sweeper = null;
    }
    const closing: Promise<void>[] = [];
    for (const [key, pool] of this.pools) closing.push(...this.closeKey(key, pool));
    await Promise.all(closing);
  }

  /** Opens a new session for the target. Overridden in tests. */
  protected openSession(target: PoolTarget): Promise<WarehouseSession> {
    const driver = getDiscoveryDriver(target.dbType);
    return target.lane?.session ? driver.openSession(target.params, target.lane.session) : driver.openSession(target.params);
  }

  // ----------------------------------------
  // Internals
  // ----------------------------------------

  private keyOf(target: PoolTarget): string {
    const hash = createHash('sha256')
      .update(
        stableStringify({
          dbType: target.dbType,
          params: target.params,
          lane: target.lane && { name: target.lane.name, session: target.lane.session },
        }),
      )
      .digest('hex');
    return `${target.connectionId}:${hash}`;
  }

  private idleMsOf(lane: PoolLane | undefined): number {
    return Math.min(lane?.idleMs ?? Infinity, this.options.idleMs);
  }

  private poolFor(key: string, { connectionId, lane }: PoolTarget): KeyPool {
    let pool = this.pools.get(key);
    if (!pool || pool.closed) {
      pool = { connectionId, lane, idle: [], inUse: new Set(), opening: 0, waiters: [], closed: false };
      this.pools.set(key, pool);
    }
    this.ensureSweeper();
    return pool;
  }

  private async acquire(
    key: string,
    target: PoolTarget,
  ): Promise<{ session: WarehouseSession } & PoolLeaseInfo> {
    const { lane } = target;
    const maxSessions = lane?.maxSessions ?? this.options.maxPerKey;
    const idleMs = this.idleMsOf(lane);
    const deadline = Date.now() + (lane?.acquireTimeoutMs ?? this.options.acquireTimeoutMs);
    for (;;) {
      const pool = this.poolFor(key, target);
      const ended = requestBudgetSignal();
      if (ended?.aborted) {
        this.wakeOne(pool); // the free session this caller was woken for goes to the next one
        this.dropIfEmpty(key, pool);
        throw ended.reason;
      }

      // 1. Reuse the most recently used idle session, checking it first.
      while (pool.idle.length > 0) {
        const entry = pool.idle.pop()!;
        const now = Date.now();
        if (now - entry.lastUsed >= idleMs) {
          void entry.session.close();
          continue;
        }
        const mustPing = entry.suspect || now - entry.lastUsed >= this.options.validateAfterMs;
        const checkLogin = lane?.checkLogin === true && entry.session.loginExists !== undefined;
        if (mustPing || checkLogin) {
          pool.inUse.add(entry.session); // hold the slot while pinging
          const alive = await (checkLogin ? entry.session.loginExists!() : entry.session.isAlive()).catch(() => false);
          pool.inUse.delete(entry.session);
          if (!alive || pool.closed) {
            void entry.session.close();
            if (pool.closed) break;
            this.logger.debug(`Replaced a dead pooled session for connection ${target.connectionId}`);
            continue;
          }
        }
        pool.inUse.add(entry.session);
        return { session: entry.session, reused: true, connectMs: 0 };
      }
      if (pool.closed) continue; // evicted while pinging: start over on a fresh key pool

      // 2. Open a new session when the key is under its limit.
      if (pool.inUse.size + pool.opening < maxSessions) {
        pool.opening++;
        const start = Date.now();
        let session: WarehouseSession;
        try {
          // The session outlives the request that needs it first
          session = await outsideRequestBudget(() => this.openSession(target));
        } catch (error) {
          pool.opening--;
          this.wakeOne(pool);
          this.dropIfEmpty(key, pool);
          throw error;
        }
        pool.opening--;
        const connectMs = Date.now() - start;
        if (pool.closed) {
          // Evicted while connecting (the connection changed): do not use it.
          void session.close();
          continue;
        }
        pool.inUse.add(session);
        return { session, reused: false, connectMs };
      }

      // 3. Wait for a session to come back.
      const remaining = deadline - Date.now();
      if (remaining <= 0) {
        throw new Error(
          `Timed out waiting for a warehouse session (limit ${maxSessions} per connection)`,
        );
      }
      await new Promise<void>((resolve) => {
        const timer = setTimeout(() => {
          pool.waiters = pool.waiters.filter((w) => w !== wake);
          resolve();
        }, remaining);
        let keep: (() => void) | undefined;
        const wake = () => {
          clearTimeout(timer);
          keep?.();
          resolve();
        };
        pool.waiters.push(wake);
        keep = onBudgetEnd(() => {
          pool.waiters = pool.waiters.filter((w) => w !== wake);
          wake();
        });
      });
    }
  }

  private release(key: string, session: WarehouseSession, failed: boolean): void {
    const pool = this.pools.get(key);
    const owner = pool && pool.inUse.has(session) ? pool : this.findOwner(session);
    if (!owner) {
      void session.close();
      return;
    }
    owner.inUse.delete(session);
    if (owner.closed) {
      void session.close();
    } else {
      owner.idle.push({ session, lastUsed: Date.now(), suspect: failed });
    }
    this.wakeOne(owner);
  }

  /** Stops the statement of a leased session and closes it; its place in the pool is free at once. */
  private abandon(key: string, session: WarehouseSession): void {
    const owner = this.findOwner(session);
    void (session.cancel ? session.cancel() : session.close()).catch(() => undefined);
    if (!owner) return; // evicted while in use
    owner.inUse.delete(session);
    this.wakeOne(owner);
    this.dropIfEmpty(key, owner);
  }

  private findOwner(session: WarehouseSession): KeyPool | undefined {
    for (const pool of this.pools.values()) if (pool.inUse.has(session)) return pool;
    return undefined;
  }

  private closeKey(key: string, pool: KeyPool): Promise<void>[] {
    pool.closed = true;
    const closing = pool.idle.map((e) => e.session.close());
    pool.idle = [];
    // Sessions in use are closed when released; waiters retry on a fresh key pool.
    const waiters = pool.waiters;
    pool.waiters = [];
    waiters.forEach((w) => w());
    if (this.pools.get(key) === pool) this.pools.delete(key);
    return closing;
  }

  private wakeOne(pool: KeyPool): void {
    const next = pool.waiters.shift();
    if (next) next();
  }

  private dropIfEmpty(key: string, pool: KeyPool): void {
    if (
      pool.idle.length === 0 &&
      pool.inUse.size === 0 &&
      pool.opening === 0 &&
      pool.waiters.length === 0 &&
      this.pools.get(key) === pool
    ) {
      this.pools.delete(key);
    }
  }

  private ensureSweeper(): void {
    if (this.sweeper) return;
    const every = Math.max(1000, Math.min(60_000, Math.floor(this.options.idleMs / 2)));
    this.sweeper = setInterval(() => {
      void this.sweepIdle().catch(() => undefined);
    }, every);
    this.sweeper.unref?.();
  }
}
