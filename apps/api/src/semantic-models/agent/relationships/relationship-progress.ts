/**
 * The relationships a run over several connections has checked, as its stream
 * and its `progress` show them (#645). Names, counts and ratios only.
 */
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
  sampledKeys?: number;
  matchRate?: number;
}

export const RELATIONSHIP_CHECKED = 'relationship_checked';

/** The entry of a checked relationship; null when it was not checked. */
export function checkedRelationship({ fragment, checkStatus, reasonCode, evidence }: RelationshipOutcome): CheckedRelationship | null {
  if (checkStatus === 'not_checked') return null;
  const crossSource = evidence.kind === 'cross_source';
  const [sampledKeys, matchRate] = crossSource ? [evidence.sampledKeys, evidence.matchRate] : [undefined, evidence.containment];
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
    ...(typeof matchRate === 'number' ? { matchRate } : {}),
  };
}

type ProgressWriter = { updateRunProgress(runId: string, progress: Record<string, unknown>): Promise<unknown> };

/**
 * A run replaces its whole `progress` at each step. This keeps the
 * relationships in it: `collect` takes the events of the run, and the returned
 * service adds what was collected to each write. Nothing is added while there
 * is none, as in a run over one connection.
 */
export function keepCheckedRelationships<T extends ProgressWriter>(service: T): { service: T; collect: (event: object) => void } {
  const relationships: CheckedRelationship[] = [];
  return {
    collect: (event) => {
      const { type, relationship } = event as { type?: string; relationship?: CheckedRelationship };
      if (type === RELATIONSHIP_CHECKED && relationship) relationships.push(relationship);
    },
    service: Object.create(service, {
      updateRunProgress: {
        value: (runId: string, progress: Record<string, unknown>) =>
          service.updateRunProgress(runId, relationships.length > 0 ? { ...progress, relationships: [...relationships] } : progress),
      },
    }) as T,
  };
}
