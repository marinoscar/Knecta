/**
 * The progress of a generation run (#646, #821) as every answer with a run
 * carries it: the shared view of a job, and what only a run has. Names,
 * counts and ratios, never a value.
 */
import type { JobProgressView } from '../types/jobProgress';

/** One checked relationship of `progress.relationships`. */
export interface CheckedRelationship {
  fromDataset: string;
  fromColumns: string[];
  toDataset: string;
  toColumns: string[];
  /** Between two sources of the run. */
  crossSource: boolean;
  outcome: 'passed' | 'failed' | 'inconclusive';
  reasonCode?: string;
  /** Where the values were compared. */
  engine: 'duckdb' | 'warehouse';
  /** Between two sources: the distinct keys compared, and those found. */
  sampledKeys?: number;
  matchedKeys?: number;
  matchRate?: number;
}

/** `kind` is `generate` or `regenerate`; the step keys and error codes have their words in `runs/runText.ts`. */
export interface RunProgress extends JobProgressView {
  /** Tables that could not be profiled or described. */
  failedTables?: string[];
  tokensUsed?: { prompt: number; completion: number; total: number };
  /** Only of a run over several connections, once one is checked. */
  relationships?: CheckedRelationship[];
}
