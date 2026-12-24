/**
 * Warehouse reads of one step of a run (#644): at most
 * `SEMANTIC_MODEL_CONCURRENCY` at a time on each connection, connections in
 * parallel, and how long each source kept the step busy.
 */
import { createConcurrencyLimiter } from './concurrency';

export const DEFAULT_TABLE_CONCURRENCY = 5;

/** Concurrency from `SEMANTIC_MODEL_CONCURRENCY` (default 5, clamped to 1-20). */
export function tableConcurrency(): number {
  const raw = parseInt(process.env.SEMANTIC_MODEL_CONCURRENCY || String(DEFAULT_TABLE_CONCURRENCY), 10);
  return Math.max(1, Math.min(20, isNaN(raw) ? DEFAULT_TABLE_CONCURRENCY : raw));
}

export class SourceReads {
  private readonly limits = new Map<string, ReturnType<typeof createConcurrencyLimiter>>();
  private readonly spans = new Map<string, { from: number; to: number }>();

  constructor(private readonly concurrency = tableConcurrency()) {}

  /** Runs `read` when the connection has a free place. Two databases of one connection share its places. */
  run<T>(source: { key: string; connectionId: string }, read: () => Promise<T>): Promise<T> {
    let limit = this.limits.get(source.connectionId);
    if (!limit) this.limits.set(source.connectionId, (limit = createConcurrencyLimiter(this.concurrency)));
    return limit(() => this.timed(source.key, read));
  }

  private async timed<T>(key: string, read: () => Promise<T>): Promise<T> {
    const span = this.spans.get(key) ?? { from: Date.now(), to: 0 };
    this.spans.set(key, span);
    try {
      return await read();
    } finally {
      span.to = Math.max(span.to, Date.now());
    }
  }

  /** Milliseconds from the first read of each source to the end of its last one. */
  durations(): Record<string, number> {
    return Object.fromEntries([...this.spans].map(([key, { from, to }]) => [key, Math.max(0, to - from)]));
  }
}
