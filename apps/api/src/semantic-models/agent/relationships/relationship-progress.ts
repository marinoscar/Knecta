/**
 * The relationships a run over several connections has checked, as its stream
 * and its `progress` show them (#645). Names, counts and ratios only.
 */
import type { RelationshipProofEvidence } from './prove-relationship';
import type { RelationshipOutcome } from './relationship-outcome';

export interface CheckedRelationship {
  fromDataset: string;
  fromColumns: string[];
  toDataset: string;
  toColumns: string[];
  crossSource: boolean;
  outcome: 'passed' | 'failed' | 'inconclusive';
  reasonCode?: string;
  /** Where the values were compared. */
  engine: 'duckdb' | 'warehouse';
  /** Between two sources only: the distinct keys compared, and those found. */
  sampledKeys?: number;
  matchedKeys?: number;
  /** The share of the distinct keys that were found; absent when they were not compared. */
  matchRate?: number;
}

export const RELATIONSHIP_CHECKED = 'relationship_checked';

/** The entry of a checked relationship; null when it was not checked. */
export function checkedRelationship({ fragment, checkStatus, reasonCode, evidence }: RelationshipOutcome): CheckedRelationship | null {
  if (checkStatus === 'not_checked') return null;
  const crossSource = evidence.kind === 'cross_source';
  const { sampledKeys, matchedKeys, matchRate } = crossSource
    ? evidence
    : { matchRate: (evidence.containment as RelationshipProofEvidence['containment'] | undefined)?.ratio };
  return {
    fromDataset: fragment.from,
    fromColumns: fragment.from_columns,
    toDataset: fragment.to,
    toColumns: fragment.to_columns,
    crossSource,
    outcome: checkStatus,
    ...(reasonCode ? { reasonCode } : {}),
    engine: crossSource ? 'duckdb' : 'warehouse',
    ...(typeof sampledKeys === 'number' ? { sampledKeys } : {}),
    ...(typeof matchedKeys === 'number' ? { matchedKeys } : {}),
    ...(typeof matchRate === 'number' ? { matchRate } : {}),
  };
}
