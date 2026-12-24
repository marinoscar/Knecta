import type { KeyColumnKind } from '../../../discovery/key-read-sql';

/**
 * The combine step of an answer over several connections (#649): names, step
 * ids and counts, never a value. Code builds it; no model writes or reads it.
 */

/** One side of a relationship between two connections, as a part returns it. */
export interface CombineLinkSide {
  /** The step whose result holds the side. */
  stepId: number;
  dataset: string;
  /** Key columns of the dataset, in the order of the relationship. */
  columns: string[];
  /** The result columns that hold them. */
  aliases: string[];
  /** How each is compared, from its declared type; null when the model declares none. */
  kinds: Array<KeyColumnKind | null>;
}

/** A declared, usable relationship between two connections. `from` is the many side. */
export interface CombineLink {
  /** Name of the key column both tables get, and the only column they may be joined on. */
  name: string;
  relationship: string;
  from: CombineLinkSide;
  to: CombineLinkSide;
}

export interface CombineInput {
  stepId: number;
  sourceKey: string;
  datasets: string[];
}

export interface StepCombine {
  inputs: CombineInput[];
  links: CombineLink[];
}

/** How the keys of one relationship matched, counted over the complete results. */
export interface CombineLinkCounts {
  relationship: string;
  from: string;
  to: string;
  /** Distinct keys per side, and those on both. */
  fromKeys: number;
  toKeys: number;
  matchedKeys: number;
  /** Rows of the many side whose key is empty or on no row of the other. */
  unmatchedRows: number;
  /** The query of the other side has a filter, so rows without a match are expected. */
  toFiltered?: boolean;
}

export interface CombineOutcome {
  inputs: Array<CombineInput & { rowCount: number }>;
  links: CombineLinkCounts[];
}

/** The table a part's result becomes in the combine statement. */
export const partTable = (stepId: number): string => `step_${stepId}`;
