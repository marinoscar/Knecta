/**
 * SMQ.16 (#324): regenerating part of an existing semantic model.
 *
 * A regeneration run is a `semantic_model_runs` row bound to its model at
 * creation (`semantic_model_id` set) whose `plan` holds the scope
 * (`RegenerationPlan`). The stream route runs the same generation graph,
 * limited to the tables in scope, and `persist_model` merges the result into
 * the stored model with `mergeRegeneration` instead of creating a new model.
 */

import { SourceRef, TableKeys } from '../sources/dataset-source';

export const REGENERATION_SCOPES = ['datasets', 'failed_tables', 'new_tables'] as const;
export type RegenerationScope = (typeof REGENERATION_SCOPES)[number];

/** What `semantic_model_runs.plan` holds for a regeneration run. Names and table names only. */
export interface RegenerationPlan {
  kind: 'regeneration';
  scope: RegenerationScope;
  /** Existing dataset names regenerated (scope `datasets`); empty for new or failed tables. */
  datasets: string[];
  /** `schema.table` of every table in scope (the run's `selectedTables`; its `selection` says where each is). */
  tables: string[];
  /** Propose metrics again (default false). */
  includeMetrics: boolean;
  /** Model version the run was created against. */
  baseModelVersion: number;
}

/** The review state of one element row the merge needs. */
export interface MergeRow {
  id: string;
  kind: 'dataset' | 'field' | 'relationship' | 'metric';
  key: string;
  origin: string;
  reviewStatus: 'needs_review' | 'accepted' | 'rejected';
  editedByUser: boolean;
  inModel: boolean;
}

/** In-graph context of a regeneration run (`AgentState.regeneration`). */
export interface RegenerationContext extends RegenerationPlan {
  semanticModelId: string;
  /**
   * The stored document when the run started, Knecta values inline
   * (`inlineKnectaDocument`), the domains (SMQ.19) kept in their extension.
   */
  base: Record<string, unknown>;
  /** Element rows when the run started. */
  baseRows: MergeRow[];
}

export function isRegenerationPlan(plan: unknown): plan is RegenerationPlan {
  return (
    !!plan &&
    typeof plan === 'object' &&
    (plan as any).kind === 'regeneration' &&
    (REGENERATION_SCOPES as readonly string[]).includes((plan as any).scope) &&
    Array.isArray((plan as any).tables)
  );
}

/** Key of a `schema.table` name of a run (a plain name, not a dataset source). */
export const tableNameKey = (table: string): string => table.trim().toLowerCase();

/** A failed table as the run report holds it. */
export interface OutstandingFailedTable {
  table: string;
  /** Its source, when the model has several (#644). */
  sourceKey?: string;
  /** Its database, when the source covers every database of its connection. */
  database?: string;
  reasonCode: string;
  message: string;
  runId: string;
}

/**
 * Tables that failed in a completed run of the model and are still not in it
 * (SMQ.16): the newest run's reason wins. A table retried with success is in
 * the model and so drops off the list. A failed table without a source is in
 * the first one: its run knew no other. Pure; `runs` newest first.
 */
export function outstandingFailedTables(
  doc: unknown,
  runs: { id: string; report: unknown }[],
  sources: readonly SourceRef[] = [],
): OutstandingFailedTable[] {
  const def = doc && typeof doc === 'object' && Array.isArray((doc as any).semantic_model) ? (doc as any).semantic_model[0] : null;
  const datasets: unknown[] = Array.isArray(def?.datasets) ? def.datasets : [];
  const keys = new TableKeys(datasets, sources);
  const present = new Set(datasets.map((d) => keys.ofDataset(d)).filter(Boolean));
  const out = new Map<string, OutstandingFailedTable>();
  for (const run of Array.isArray(runs) ? runs : []) {
    const failed = (run.report as any)?.datasets?.failed;
    if (!Array.isArray(failed)) continue;
    for (const f of failed) {
      if (!f || typeof f.table !== 'string') continue;
      // The model no longer reads that connection
      if (typeof f.sourceKey === 'string' && !sources.some((s) => s.key === f.sourceKey)) continue;
      const sourceKey: string | undefined = typeof f.sourceKey === 'string' ? f.sourceKey : sources[0]?.key;
      const database: string | undefined = typeof f.database === 'string' ? f.database : undefined;
      const inModel = keys.ofName(f.table, { sourceKey, database: database ?? sources.find((s) => s.key === sourceKey)?.databaseName });
      const key = JSON.stringify([sourceKey, database, tableNameKey(f.table)]);
      if (!tableNameKey(f.table) || (inModel && present.has(inModel)) || out.has(key)) continue;
      out.set(key, {
        table: f.table,
        ...(sources.length > 1 && sourceKey ? { sourceKey } : {}),
        ...(database ? { database } : {}),
        reasonCode: String(f.reasonCode ?? 'unknown_error'),
        message: String(f.message ?? ''),
        runId: run.id,
      });
    }
  }
  return [...out.values()];
}
