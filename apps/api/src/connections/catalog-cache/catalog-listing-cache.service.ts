import { Injectable, Logger } from '@nestjs/common';
import { outsideRequestBudget, requestBudgetSignal } from '../../common/request-budget';

export interface CatalogCacheOptions {
  /** How long a listing is served from memory. */
  ttlMs: number;
  /** Size bound: names held, plus `ENTRY_WEIGHT` per listing. */
  maxWeight: number;
  /** Reads running at a time on one connection, over all requests. */
  maxReadsPerConnection: number;
  /** A read that has not settled after this long gives its slot back; its result is ignored. */
  maxReadMs: number;
}

export const DEFAULT_CATALOG_CACHE_OPTIONS: CatalogCacheOptions = {
  ttlMs: 5 * 60_000,
  maxWeight: 200_000,
  maxReadsPerConnection: 4,
  // Above the longest a driver with its own time limits takes (PostgreSQL: two connects of 10 s and a query of 30 s)
  maxReadMs: 60_000,
};

/** What an empty listing counts for, so that many of them are bounded too. */
const ENTRY_WEIGHT = 10;

/** Names one listing. `path` parts stay separate: a name may hold any character. */
export interface CatalogListingRef {
  connectionId: string;
  /** Changes when the connection does: a listing read with other parameters is never served. */
  version: number;
  path: readonly string[];
}

export interface CatalogCacheReadOptions {
  /** Aborted: this caller no longer waits. A read nobody waits for is not started. */
  signal?: AbortSignal;
  /** Read again even when a listing is in memory. */
  refresh?: boolean;
  /** An instant (ms): a listing whose read began before it is not served, from memory or from a read in flight (#1430). */
  notBefore?: number;
  /** False: share a read in flight, but keep nothing. */
  store?: boolean;
  /** Names an answer holds, for the size bound; absent: one per item. */
  namesIn?: (items: readonly unknown[]) => number;
}

interface Entry {
  connectionId: string;
  items: readonly unknown[];
  weight: number;
  /** When its read began. */
  readAt: number;
  expiresAt: number;
}

interface Job {
  key: string;
  connectionId: string;
  load: () => Promise<readonly unknown[]>;
  store: boolean;
  namesIn: NonNullable<CatalogCacheReadOptions['namesIn']>;
  waiting: number;
  /** Set when it leaves the queue. */
  startedAt?: number;
  promise: Promise<readonly unknown[]>;
  resolve: (items: readonly unknown[]) => void;
  reject: (error: unknown) => void;
}

interface Lane {
  running: number;
  queue: Set<Job>;
}

/**
 * Catalog listings (names, types and estimates; never a data value) kept in
 * memory for five minutes, and the one gate through which `/api/catalog` reads
 * a data source (#640).
 *
 * A discovery call cannot be cancelled: it keeps its session until it ends, at
 * the latest on the driver's time limit. So a caller that
 * gives up leaves the call running, and this class keeps that from piling up:
 * the same listing is read once however many callers ask, one connection has at
 * most `maxReadsPerConnection` reads running, a queued read nobody waits for
 * any more is dropped, and a read that ends late still fills the cache for the
 * next caller. Failures are not kept.
 *
 * Callers must not change the arrays they get.
 */
@Injectable()
export class CatalogListingCache {
  private readonly logger = new Logger(CatalogListingCache.name);
  private readonly options: CatalogCacheOptions = { ...DEFAULT_CATALOG_CACHE_OPTIONS };
  /** Least recently used first. */
  private readonly entries = new Map<string, Entry>();
  private readonly inFlight = new Map<string, Job>();
  private readonly lanes = new Map<string, Lane>();
  private weight = 0;

  /** Overrides the settings (tests). */
  configure(options: Partial<CatalogCacheOptions>): void {
    Object.assign(this.options, options);
  }

  /** The listing from memory, from a read in flight, or from `load`. */
  async read<T>(ref: CatalogListingRef, load: () => Promise<T[]>, options: CatalogCacheReadOptions = {}): Promise<readonly T[]> {
    // A caller without a signal of its own waits no longer than its request may take (#828)
    const signal = options.signal ?? requestBudgetSignal();
    signal?.throwIfAborted();
    const key = keyOf(ref);
    const notBefore = options.notBefore ?? 0;
    const cached = options.refresh ? undefined : this.fresh(key);
    if (cached && cached.readAt >= notBefore) {
      this.entries.delete(key);
      this.entries.set(key, cached);
      return cached.items as readonly T[];
    }
    const running = this.inFlight.get(key);
    // One that began too early goes on for those who wait for it; the new read takes its place and is what is kept
    const job = running && (running.startedAt ?? Infinity) >= notBefore ? running : this.enqueue(key, ref.connectionId, load, options);
    return this.wait(job, signal) as Promise<readonly T[]>;
  }

  /** The listing if it is in memory; reads nothing. */
  peek<T>(ref: CatalogListingRef): readonly T[] | undefined {
    return this.fresh(keyOf(ref))?.items as readonly T[] | undefined;
  }

  /** Drops what is known of a connection (on update and delete), also what a read in flight will bring. */
  evict(connectionId: string): void {
    for (const [key, entry] of this.entries) if (entry.connectionId === connectionId) this.remove(key);
    for (const [key, job] of this.inFlight) if (job.connectionId === connectionId) this.inFlight.delete(key);
  }

  /** What is held and what runs (tests and diagnostics). */
  stats(connectionId?: string): { listings: number; weight: number; running: number; queued: number } {
    const lanes = connectionId ? [this.lanes.get(connectionId)] : [...this.lanes.values()];
    return {
      listings: connectionId ? [...this.entries.values()].filter((e) => e.connectionId === connectionId).length : this.entries.size,
      weight: this.weight,
      running: lanes.reduce((n, l) => n + (l?.running ?? 0), 0),
      queued: lanes.reduce((n, l) => n + (l?.queue.size ?? 0), 0),
    };
  }

  // ----------------------------------------
  // Internals
  // ----------------------------------------

  private fresh(key: string): Entry | undefined {
    const entry = this.entries.get(key);
    if (entry && entry.expiresAt <= Date.now()) {
      this.remove(key);
      return undefined;
    }
    return entry;
  }

  private enqueue(key: string, connectionId: string, load: Job['load'], { store = true, namesIn = (items) => items.length }: CatalogCacheReadOptions): Job {
    let resolve!: Job['resolve'];
    let reject!: Job['reject'];
    const promise = new Promise<readonly unknown[]>((res, rej) => {
      resolve = res;
      reject = rej;
    });
    // Everyone may have left by the time it fails
    promise.catch(() => undefined);
    const job: Job = { key, connectionId, load, store, namesIn, waiting: 0, promise, resolve, reject };
    this.inFlight.set(key, job);
    let lane = this.lanes.get(connectionId);
    if (!lane) {
      lane = { running: 0, queue: new Set() };
      this.lanes.set(connectionId, lane);
    }
    lane.queue.add(job);
    this.startNext(connectionId, lane);
    return job;
  }

  private wait(job: Job, signal?: AbortSignal): Promise<readonly unknown[]> {
    job.waiting++;
    if (!signal) return job.promise;
    return new Promise((resolve, reject) => {
      const onAbort = () => {
        reject(signal.reason);
        if (--job.waiting === 0) this.dropIfQueued(job);
      };
      signal.addEventListener('abort', onAbort, { once: true });
      job.promise.then(resolve, reject).finally(() => signal.removeEventListener('abort', onAbort));
    });
  }

  private dropIfQueued(job: Job): void {
    const lane = this.lanes.get(job.connectionId);
    if (!lane?.queue.delete(job)) return; // already running: it ends on its own
    if (this.inFlight.get(job.key) === job) this.inFlight.delete(job.key);
    this.dropLaneIfIdle(job.connectionId, lane);
    job.reject(new Error('Catalog read dropped: nobody waits for it'));
  }

  private startNext(connectionId: string, lane: Lane): void {
    while (lane.running < this.options.maxReadsPerConnection) {
      const [job] = lane.queue;
      if (!job) break;
      lane.queue.delete(job);
      lane.running++;
      this.run(job, lane);
    }
    this.dropLaneIfIdle(connectionId, lane);
  }

  private run(job: Job, lane: Lane): void {
    const startedAt = Date.now();
    job.startedAt = startedAt;
    let ended = false;
    const end = (settle: () => void) => {
      if (ended) return;
      ended = true;
      clearTimeout(timer);
      lane.running--;
      settle();
      if (this.inFlight.get(job.key) === job) this.inFlight.delete(job.key);
      this.startNext(job.connectionId, lane);
    };
    const timer = setTimeout(() => {
      this.logger.warn(`A catalog read of connection ${job.connectionId} did not end in ${this.options.maxReadMs} ms`);
      end(() => job.reject(new Error('Catalog read timed out')));
    }, this.options.maxReadMs);
    timer.unref?.();
    // The async wrapper turns a synchronous throw into a rejection. The read is everybody's: the end of one request does not cancel it
    outsideRequestBudget(async () => job.load()).then(
      (items) =>
        end(() => {
          // No longer in flight under its key: the connection changed while it was read, or a later read took its place
          if (job.store && this.inFlight.get(job.key) === job) this.store(job, items, startedAt);
          job.resolve(items);
        }),
      (error) => end(() => job.reject(error)),
    );
  }

  private store(job: Job, items: readonly unknown[], readAt: number): void {
    this.remove(job.key);
    const weight = ENTRY_WEIGHT + job.namesIn(items);
    if (weight > this.options.maxWeight) return;
    this.entries.set(job.key, { connectionId: job.connectionId, items, weight, readAt, expiresAt: Date.now() + this.options.ttlMs });
    this.weight += weight;
    for (const key of this.entries.keys()) {
      if (this.weight <= this.options.maxWeight) break;
      this.remove(key);
    }
  }

  private remove(key: string): void {
    const entry = this.entries.get(key);
    if (!entry) return;
    this.entries.delete(key);
    this.weight -= entry.weight;
  }

  private dropLaneIfIdle(connectionId: string, lane: Lane): void {
    if (lane.running === 0 && lane.queue.size === 0 && this.lanes.get(connectionId) === lane) this.lanes.delete(connectionId);
  }
}

/** JSON keeps the parts apart: `["a.b","c"]` is not `["a","b.c"]`. */
function keyOf(ref: CatalogListingRef): string {
  return JSON.stringify([ref.connectionId, ref.version, ...ref.path]);
}
