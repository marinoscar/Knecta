/**
 * Batches for large Neo4j writes and deletions (epic #690, OB.3). Neo4j limits
 * the memory of all transactions together (70% of its heap), so a write that
 * grows with the ontology is split into transactions of a bounded size.
 */
import neo4j, { type ManagedTransaction } from 'neo4j-driver';
import { yieldToEventLoop } from '../common/utils/yield-to-event-loop';
import type { NeoGraphService } from './neo-graph.service';

/** Most rows, or nodes deleted, in one transaction. */
export const NEO_BATCH_ROWS = 1000;

/** Longest time a loop of synchronous work holds the main thread before it lets other work run. */
export const MAX_SLICE_MS = 50;

/**
 * A function to await between the items of a long synchronous loop: it lets
 * other requests run once the loop has held the main thread for `sliceMs`, and
 * returns at once (undefined) otherwise.
 */
export function breather(sliceMs = MAX_SLICE_MS): () => Promise<void> | undefined {
  let since = Date.now();
  return () => {
    if (Date.now() - since < sliceMs) return undefined;
    return yieldToEventLoop().then(() => {
      since = Date.now();
    });
  };
}

/**
 * Split rows into batches of at most `maxRows` rows and about `maxWeight` of
 * weight (one heavier row is a batch of its own). `rows` is read lazily: only
 * the rows of one batch exist at a time when it is a generator.
 */
export async function* batchesOf<T>(
  rows: Iterable<T>,
  options: { maxRows?: number; weigh?: (row: T) => number; maxWeight?: number } = {},
): AsyncGenerator<T[]> {
  const { maxRows = NEO_BATCH_ROWS, weigh = () => 0, maxWeight = Infinity } = options;
  const breathe = breather();
  let batch: T[] = [];
  let weight = 0;
  for (const row of rows) {
    const w = weigh(row);
    if (batch.length > 0 && (batch.length >= maxRows || weight + w > maxWeight)) {
      yield batch;
      batch = [];
      weight = 0;
    }
    batch.push(row);
    weight += w;
    const pause = breathe();
    if (pause) await pause;
  }
  if (batch.length > 0) yield batch;
}

/** What a caller does around the batches of a write or a deletion. */
export interface BatchHooks {
  /** Awaited before every batch; what it throws ends the work. */
  beforeBatch?: () => Promise<void>;
  /**
   * Awaited first in every write transaction, and again when the driver repeats
   * one. What it throws rolls the transaction back; a `WriteRefusedError` ends the work.
   */
  inWrite?: (tx: Pick<ManagedTransaction, 'run'>) => Promise<void>;
  /** The nodes the last batch deleted, after it committed. */
  onProgress?: (deleted: number) => void;
}

/** A write transaction that starts with the caller's `inWrite`. */
export function writeWith<T>(
  neoGraph: Pick<NeoGraphService, 'writeTransaction'>,
  inWrite: BatchHooks['inWrite'],
  work: (tx: ManagedTransaction) => Promise<T>,
): Promise<T> {
  return neoGraph.writeTransaction(async (tx) => {
    await inWrite?.(tx);
    return work(tx);
  });
}

/**
 * Run a deletion statement, one transaction per batch, until it deletes less
 * than a full batch. The statement takes `$ontologyId` and `$limit` and returns
 * the nodes it deleted as `deleted`. Returns how many were deleted.
 */
export async function deleteInBatches(
  neoGraph: Pick<NeoGraphService, 'writeTransaction'>,
  cypher: string,
  ontologyId: string,
  hooks: BatchHooks = {},
): Promise<number> {
  let total = 0;
  for (;;) {
    await hooks.beforeBatch?.();
    const deleted = await writeWith(neoGraph, hooks.inWrite, async (tx) => {
      const result = await tx.run(cypher, { ontologyId, limit: neo4j.int(NEO_BATCH_ROWS) });
      return toCount(result?.records?.[0]?.get('deleted'));
    });
    total += deleted || 0;
    if (deleted > 0) hooks.onProgress?.(deleted);
    // Only a full batch is a reason to go on: an answer without a count ends the loop
    if (!(deleted >= NEO_BATCH_ROWS)) return total;
  }
}

/** A Cypher count as a number (the driver returns its own integer type). */
export function toCount(value: unknown): number {
  return neo4j.isInt(value as object) ? (value as { toNumber(): number }).toNumber() : Number(value ?? 0);
}
