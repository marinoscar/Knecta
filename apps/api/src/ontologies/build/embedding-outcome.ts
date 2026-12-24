import type { EmbedInBatchesResult } from '../../embedding/embed-in-batches';
import type { BuildErrorCode } from './build-error-code';

/**
 * What an embedding pass did with its texts (OB.4, #694). Returned, never
 * thrown: a graph without some vectors still works. The build turns it into
 * the end of an embedding step: skipped without a provider, failed when a text
 * has no vector, done otherwise.
 */
export interface EmbeddingOutcome {
  /** Texts that needed a vector. */
  total: number;
  /** Vectors stored on their nodes. */
  stored: number;
  /** Texts left without a vector: `total - stored`, 0 without a provider. */
  failed: number;
  /** No embedding provider is configured, so nothing was tried. */
  noProvider: boolean;
  /** Why the first failure happened; null when nothing failed. */
  errorCode: BuildErrorCode | null;
}

/** Texts stored so far, and texts to embed. Called first with 0. */
export type EmbeddingProgress = (done: number, total: number) => void;

/**
 * The outcome of a run of `embedInBatches`. Any failure is `embedding_failed`:
 * the kind of error is for the log only.
 */
export function embeddingOutcome({ total, stored, failed }: EmbedInBatchesResult): EmbeddingOutcome {
  return { total, stored, failed, noProvider: false, errorCode: failed > 0 ? 'embedding_failed' : null };
}
