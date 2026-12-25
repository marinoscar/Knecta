import { setTimeout as delay } from 'node:timers/promises';
import { TokenBudgetExceededException } from '../ai-usage/token-budget.exception';
import { WriteRefusedError } from '../common/utils/write-refused-error';
import type { EmbeddingProvider } from './providers/embedding-provider.interface';

/** Batches embedded at the same time. Also the number of batches whose vectors are in memory. */
export const EMBEDDING_CONCURRENCY = 4;

/** Retries of one batch's provider call: 4 attempts in all. */
export const EMBEDDING_MAX_RETRIES = 3;

/**
 * Failed batches in a row, each already retried, after which the run stops: a
 * provider that is down must not cost a large model hundreds of retry cycles.
 */
export const EMBEDDING_MAX_FAILURES_IN_A_ROW = 5;

/** Longest wait before a retry, also when the provider asks for more. */
export const EMBEDDING_MAX_WAIT_MS = 60_000;

const BASE_WAIT_MS = 1_000;

/**
 * Retries of a store that failed for a passing reason. One only: the Neo4j
 * driver already retries inside `executeWrite` for up to 30 s.
 */
const STORE_MAX_RETRIES = 1;

/** Why a batch was not stored. Safe to log and to store: never the provider's message. */
export type EmbedErrorKind =
  | 'rate_limit'
  | 'timeout'
  | 'server_error'
  | 'connection'
  | 'refused_key'
  | 'quota_exhausted'
  /** The person who started the work reached their daily cap (#991); nothing was sent. */
  | 'budget_exceeded'
  | 'invalid_request'
  | 'vector_count'
  | 'store_failed'
  | 'unknown';

const RETRYABLE: ReadonlySet<EmbedErrorKind> = new Set(['rate_limit', 'timeout', 'server_error', 'connection']);
/** Every other batch would fail the same way, so nothing more is sent. */
const FATAL: ReadonlySet<EmbedErrorKind> = new Set(['refused_key', 'quota_exhausted', 'budget_exceeded', 'invalid_request']);

export interface EmbedInBatchesOptions<T> {
  provider: Pick<EmbeddingProvider, 'generateEmbeddings'>;
  items: readonly T[];
  /** Text of one item. Called when its batch starts, so the texts never all exist at once. */
  textOf: (item: T) => string;
  batchSize: number;
  /** Stores one batch; `vectors[i]` belongs to `items[i]`. A `WriteRefusedError` ends the run and is thrown. */
  storeBatch: (items: T[], vectors: number[][]) => Promise<unknown>;
  /** Awaited before every store; what it throws ends the run and is thrown (#772). */
  beforeStore?: () => Promise<void>;
  /** `done` counts the items stored so far. It only grows. */
  onProgress?: (done: number, total: number) => void;
  /**
   * Store one batch at a time while embedding in parallel (default true):
   * parallel writes to one graph can deadlock and add up in transaction memory.
   */
  serializeStore?: boolean;
  /** For tests. The signal aborts when the run stops early. */
  sleep?: (ms: number, signal: AbortSignal) => Promise<unknown>;
}

export interface EmbedInBatchesResult {
  total: number;
  stored: number;
  /** `total - stored`, with the items never sent because the run stopped. */
  failed: number;
  /** Batches not stored, with those never sent because the run stopped. */
  failedBatches: number;
  /**
   * True when the run stopped starting batches: a refused key, an exhausted
   * quota, a daily cap that is reached, an invalid request, or too many failed batches in a row.
   */
  stopped: boolean;
  /** The refusal that stopped the run, else the first one. Absent when every item was stored. */
  errorKind?: EmbedErrorKind;
}

class EmbedBatchError extends Error {
  constructor(readonly kind: EmbedErrorKind) {
    super(kind);
  }
}

/**
 * Embed items and store their vectors, batch by batch, a few batches at a
 * time. A batch is stored before its place is reused, so the vectors in
 * memory are those of the running batches only.
 *
 * This is the one place that retries a bulk embedding call: the provider is
 * asked for a single attempt (`retry: false`). A failed batch costs that batch
 * only. A refusal that every batch would get, or 5 failed batches in a row,
 * starts no new batch: calls under way finish, waits before a retry end.
 *
 * Throws only what `beforeStore` throws and a refused store, and logs nothing: the caller reports
 * the counts.
 */
export async function embedInBatches<T>(options: EmbedInBatchesOptions<T>): Promise<EmbedInBatchesResult> {
  const { provider, items, textOf, storeBatch, onProgress } = options;
  const batchSize = Math.max(1, Math.floor(options.batchSize) || 1);
  const sleep = options.sleep ?? ((ms: number, signal: AbortSignal) => delay(ms, undefined, { signal }));

  const total = items.length;
  const batches = Math.ceil(total / batchSize);
  const stop = new AbortController();
  let next = 0;
  let stored = 0;
  let storedBatches = 0;
  let failuresInARow = 0;
  let fatalKind: EmbedErrorKind | undefined;
  let firstKind: EmbedErrorKind | undefined;
  let refusal: { error: unknown } | undefined;

  const storeUnlessRefused = async (batch: T[], vectors: number[][]): Promise<unknown> => {
    const refuse = (error: unknown) => {
      refusal ??= { error };
      stop.abort();
      return error;
    };
    try {
      await options.beforeStore?.();
    } catch (error) {
      throw refuse(error);
    }
    try {
      return await storeBatch(batch, vectors);
    } catch (error) {
      throw error instanceof WriteRefusedError ? refuse(error) : error;
    }
  };
  const store = options.serializeStore === false ? storeUnlessRefused : oneAtATime(storeUnlessRefused);

  const embed = async (texts: string[]): Promise<number[][]> => {
    for (let attempt = 0; ; attempt++) {
      try {
        const vectors = await provider.generateEmbeddings(texts, { retry: false });
        if (!Array.isArray(vectors) || vectors.length !== texts.length) throw new EmbedBatchError('vector_count');
        return vectors;
      } catch (error) {
        const kind = classifyEmbeddingError(error);
        if (!RETRYABLE.has(kind) || attempt >= EMBEDDING_MAX_RETRIES || stop.signal.aborted) {
          throw new EmbedBatchError(kind);
        }
        try {
          await sleep(retryWaitMs(attempt, error), stop.signal);
        } catch {
          // The wait was cut short: the run is stopping.
        }
        if (stop.signal.aborted) throw new EmbedBatchError(kind);
      }
    }
  };

  /** A failed write is tried again with the vectors at hand: they are not paid for twice. */
  const save = async (batch: T[], vectors: number[][]): Promise<void> => {
    for (let attempt = 0; ; attempt++) {
      try {
        await store(batch, vectors);
        return;
      } catch (error) {
        if (attempt >= STORE_MAX_RETRIES || !isTransientStoreError(error)) throw new EmbedBatchError('store_failed');
      }
    }
  };

  const worker = async (): Promise<void> => {
    while (next < total && !stop.signal.aborted) {
      const batch = items.slice(next, next + batchSize);
      next += batchSize;
      try {
        await save(batch, await embed(batch.map(textOf)));
      } catch (error) {
        const kind = classifyEmbeddingError(error);
        firstKind ??= kind;
        failuresInARow += 1;
        if (FATAL.has(kind)) fatalKind ??= kind;
        if (fatalKind || failuresInARow >= EMBEDDING_MAX_FAILURES_IN_A_ROW) stop.abort();
        continue;
      }
      stored += batch.length;
      storedBatches += 1;
      failuresInARow = 0;
      try {
        onProgress?.(stored, total);
      } catch {
        // Progress is a courtesy: it never fails a stored batch.
      }
    }
  };

  await Promise.all(Array.from({ length: Math.min(EMBEDDING_CONCURRENCY, batches) }, worker));
  if (refusal) throw (refusal as { error: unknown }).error;

  const errorKind = fatalKind ?? firstKind;
  return {
    total,
    stored,
    failed: total - stored,
    failedBatches: batches - storedBatches,
    stopped: stop.signal.aborted,
    ...(errorKind ? { errorKind } : {}),
  };
}

/** The kind of a provider error, from its status, name and codes; never from its message. */
export function classifyEmbeddingError(error: unknown): EmbedErrorKind {
  if (error instanceof EmbedBatchError) return error.kind;
  // A 429 too, but another try is refused as well
  if (error instanceof TokenBudgetExceededException) return 'budget_exceeded';
  if (typeof error !== 'object' || error === null) return 'unknown';
  const e = error as Record<string, any>;
  if (e.name === 'InsufficientQuotaError' || e.code === 'insufficient_quota' || e.error?.code === 'insufficient_quota') {
    return 'quota_exhausted';
  }
  const status = [e.status, e.statusCode, e.response?.status].find((s) => typeof s === 'number') as number | undefined;
  if (status !== undefined) {
    if (status === 401 || status === 403) return 'refused_key';
    if (status === 429) return 'rate_limit';
    if (status === 408) return 'timeout';
    if (status === 409 || status >= 500) return 'server_error'; // 409: a lock on the provider's side
    if (status >= 400) return 'invalid_request';
  }
  const names = [e.name, e.constructor?.name];
  if (names.includes('TimeoutError') || names.includes('APIConnectionTimeoutError')) return 'timeout';
  const code = [e.code, e.cause?.code, e.cause?.cause?.code].find((c) => typeof c === 'string') as string | undefined;
  if (code === 'ETIMEDOUT' || code === 'ECONNABORTED' || /^UND_ERR_\w+_TIMEOUT$/.test(code ?? '')) return 'timeout';
  if (names.includes('APIConnectionError')) return 'connection';
  if (/^(ECONNRESET|ECONNREFUSED|EPIPE|ENOTFOUND|EAI_AGAIN|ENETUNREACH|EHOSTUNREACH|UND_ERR_SOCKET)$/.test(code ?? '')) {
    return 'connection';
  }
  return 'unknown';
}

/** Wait before retry `attempt + 1`: 1, 2, 4 s or the provider's retry-after, plus up to a quarter, at most 60 s. */
function retryWaitMs(attempt: number, error: unknown): number {
  const base = Math.max(BASE_WAIT_MS * 2 ** attempt, retryAfterMs(error) ?? 0);
  return Math.min(EMBEDDING_MAX_WAIT_MS, Math.round(base * (1 + Math.random() / 4)));
}

/** The time in a `retry-after-ms` or `retry-after` header (seconds or a date), when the error carries one. */
function retryAfterMs(error: unknown): number | undefined {
  const e = error as { headers?: unknown; response?: { headers?: unknown } } | null | undefined;
  const headers = e?.headers ?? e?.response?.headers;
  if (typeof headers !== 'object' || headers === null) return undefined;
  const get = (name: string): string | undefined => {
    const h = headers as { get?: (n: string) => unknown } & Record<string, unknown>;
    const value = typeof h.get === 'function' ? h.get(name) : h[name];
    return value === undefined || value === null || value === '' ? undefined : String(value);
  };
  const ms = Number(get('retry-after-ms') ?? NaN);
  if (Number.isFinite(ms)) return ms;
  const after = get('retry-after');
  if (after === undefined) return undefined;
  const seconds = Number(after);
  const wait = Number.isFinite(seconds) ? seconds * 1000 : Date.parse(after) - Date.now();
  return Number.isFinite(wait) ? wait : undefined;
}

/** A Neo4j deadlock, a full transaction memory pool or a lost connection. */
function isTransientStoreError(error: unknown): boolean {
  if (typeof error !== 'object' || error === null) return false;
  const e = error as { code?: unknown; retriable?: unknown };
  return (
    e.retriable === true ||
    e.code === 'ServiceUnavailable' ||
    e.code === 'SessionExpired' ||
    (typeof e.code === 'string' && e.code.startsWith('Neo.TransientError.'))
  );
}

function oneAtATime<A extends unknown[]>(fn: (...args: A) => Promise<unknown>): (...args: A) => Promise<unknown> {
  let last: Promise<unknown> = Promise.resolve();
  return (...args) => {
    const run = last.then(() => fn(...args));
    last = run.catch(() => undefined);
    return run;
  };
}
