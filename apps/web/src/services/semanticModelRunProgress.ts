/**
 * The live progress of a generation run (#646) as the API gives it: the events
 * of `POST /semantic-models/runs/:runId/stream` and the `progress` of
 * `GET /semantic-models/runs/:runId`. Names, counts and ratios, never a value.
 */
import type { RunLiveProgress, RunWithReport } from './semanticModelRuns';

/** The steps of the agent's graph, in the order it runs them (`agent/graph.ts`). */
export const RUN_STEPS = [
  'profile_tables',
  'describe_datasets',
  'discover_relationships',
  'generate_relationships',
  'prove_relationships',
  'cross_source_relationships',
  'suggest_domains',
  'propose_metrics',
  'check_metrics',
  'assemble_model',
  'verify_model',
  'repair_model',
  'persist_model',
] as const;
export type RunStepName = (typeof RUN_STEPS)[number];

/** One checked relationship: a `relationship_checked` event, and an entry of `progress.relationships`. */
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

/** The progress of a run. `relationships` only in a run over several sources, once one is checked. */
export interface RunProgressState extends RunLiveProgress {
  relationships?: CheckedRelationship[];
}

/** What a run carries beyond `RunWithReport`. */
export type RunWithStarter = RunWithReport & { createdByUserId?: string | null };

/** The events that move the progress; the others are the log's and the outcome's. */
export type RunProgressEvent =
  | { type: 'run_progress'; progress: RunProgressState | null }
  | { type: 'step_start'; step: string; label: string }
  | { type: 'progress'; totalTables: number; percentComplete: number }
  | { type: 'table_profiled'; profiledTables: number; totalTables: number; percentComplete: number }
  | { type: 'table_complete'; totalTables: number }
  | { type: 'table_error'; tableName: string }
  | { type: 'token_update'; tokensUsed: { prompt: number; completion: number; total: number } }
  | { type: 'relationship_checked'; relationship: CheckedRelationship | null };

const orderOf = (step: string | null | undefined) => (RUN_STEPS as readonly string[]).indexOf(step ?? '');

/**
 * `next` over `prev`. The API replaces the whole progress at each step, so a
 * field can be missing from the next one, and it can announce a step after a
 * later one: what is known stays, and the step and the profiled tables never go back.
 */
export function mergeProgress(prev: RunProgressState | null, next: RunProgressState | null): RunProgressState {
  const merged: RunProgressState = { ...prev };
  for (const [key, value] of Object.entries(next ?? {})) if (value !== undefined && value !== null) Object.assign(merged, { [key]: value });
  if (prev && orderOf(merged.currentStep) < orderOf(prev.currentStep)) {
    merged.currentStep = prev.currentStep;
    merged.currentStepLabel = prev.currentStepLabel;
  }
  if (prev?.profiledTables !== undefined) merged.profiledTables = Math.max(prev.profiledTables, merged.profiledTables ?? 0);
  merged.percentComplete = Math.max(prev?.percentComplete ?? 0, next?.percentComplete ?? 0);
  return merged;
}

/** The progress after one event of the stream; `prev` itself when the event does not move it. */
export function applyRunEvent(prev: RunProgressState, event: { type: string }): RunProgressState {
  const e = event as RunProgressEvent;
  switch (e.type) {
    case 'run_progress':
      return mergeProgress(prev, e.progress);
    case 'step_start':
      return mergeProgress(prev, { currentStep: e.step, currentStepLabel: e.label });
    case 'progress':
      return mergeProgress(prev, { totalTables: e.totalTables, percentComplete: e.percentComplete });
    // A failed table counts here too; its name comes with `table_error`
    case 'table_profiled':
      return mergeProgress(prev, { profiledTables: e.profiledTables, totalTables: e.totalTables, percentComplete: e.percentComplete });
    case 'table_complete':
      return mergeProgress(prev, { totalTables: e.totalTables, completedTables: (prev.completedTables ?? 0) + 1 });
    case 'table_error':
      return mergeProgress(prev, { failedTables: [...(prev.failedTables ?? []), e.tableName] });
    case 'token_update':
      return mergeProgress(prev, { tokensUsed: e.tokensUsed });
    case 'relationship_checked':
      return e.relationship ? mergeProgress(prev, { relationships: [...(prev.relationships ?? []), e.relationship] }) : prev;
    default:
      return prev;
  }
}

/** How far the run is in `RUN_STEPS`; -1 before the first. Described tables and checked relationships say their step was reached. */
export function furthestStep(progress: RunProgressState): number {
  const found = progress.relationships ?? [];
  return Math.max(
    orderOf(progress.currentStep),
    (progress.completedTables ?? 0) > 0 ? orderOf('describe_datasets') : -1,
    found.length > 0 ? orderOf('prove_relationships') : -1,
    found.some((r) => r.crossSource) ? orderOf('cross_source_relationships') : -1,
  );
}
