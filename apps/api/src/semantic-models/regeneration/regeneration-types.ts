/**
 * SMQ.16 (#324): regenerating part of an existing semantic model.
 *
 * A regeneration run is a `semantic_model_runs` row bound to its model at
 * creation (`semantic_model_id` set) whose `plan` holds the scope
 * (`RegenerationPlan`). Its job runs the same generation graph,
 * limited to the tables in scope, and `persist_model` merges the result into
 * the stored model with `mergeRegeneration` instead of creating a new model.
 */

import type { Prisma } from '@prisma/client';
import { SourceRef, TableKeys, isQueryDataset } from '../sources/dataset-source';

/** `context_change` (#1341): the datasets that a changed context is about. It runs as `datasets`; run and history name it. */
export const REGENERATION_SCOPES = ['datasets', 'context_change', 'failed_tables', 'new_tables'] as const;
export type RegenerationScope = (typeof REGENERATION_SCOPES)[number];

/** Whether the scope names datasets of the model, not tables. */
export const namesDatasets = (scope: RegenerationScope): boolean => scope === 'datasets' || scope === 'context_change';

/** What `semantic_model_runs.plan` holds for a regeneration run. Names and table names only. */
export interface RegenerationPlan {
  kind: 'regeneration';
  scope: RegenerationScope;
  /** Existing dataset names regenerated (scopes `datasets` and `context_change`); empty for new or failed tables. */
  datasets: string[];
  /** `schema.table` of every table in scope (the run's `selectedTables`; its `selection` says where each is). */
  tables: string[];
  /**
   * Query datasets in scope, by name (#673): each is described again from the
   * profile of its query, and its query is kept as stored. They are in
   * `tables` as `(query).<name>` and never in the run's `selection`. Absent
   * on a run with none.
   */
  queryDatasets?: string[];
  /** Propose metrics again (default false). */
  includeMetrics: boolean;
  /** Model version the run was created against. */
  baseModelVersion: number;
  /** Set when the run was given a context in place of the saved one of the model (`RunContextService.partsOf`). */
  contextMode?: 'override';
  /** Where the instructions given for this run alone start in the text of the run, after the saved context (#1339). Absent without any. */
  instructionsFrom?: number;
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
  /** Set when what failed is a query dataset (#673): `table` is `(query).<dataset>`, and no table. */
  sourceKind?: 'query';
  /** The query dataset that failed. */
  dataset?: string;
}

/**
 * The runs whose failed tables count: completed ones, and those that failed
 * because no table gave a dataset (#1370).
 */
export const runsWithFailedTables = (semanticModelId: string): Prisma.SemanticModelRunWhereInput => ({
  semanticModelId,
  OR: [{ status: 'completed' }, { status: 'failed', report: { path: ['datasets', 'generated'], equals: 0 } }],
});

/**
 * Tables that failed in a run of the model (`runsWithFailedTables`) and are
 * still not in it (SMQ.16): the newest run's reason wins. A table retried with success is in
 * the model and so drops off the list. A failed table without a source is in
 * the first one: its run knew no other. Pure; `runs` newest first.
 *
 * A query dataset that could not be read (#673) stays in the model, so it is
 * outstanding while the model has it as a query dataset and no newer run
 * described it (`plan.queryDatasets` of a run that does not list it failed).
 */
export function outstandingFailedTables(
  doc: unknown,
  runs: { id: string; report: unknown; plan?: unknown }[],
  sources: readonly SourceRef[] = [],
): OutstandingFailedTable[] {
  const def = doc && typeof doc === 'object' && Array.isArray((doc as any).semantic_model) ? (doc as any).semantic_model[0] : null;
  const datasets: unknown[] = Array.isArray(def?.datasets) ? def.datasets : [];
  const keys = new TableKeys(datasets, sources);
  const present = new Set(datasets.map((d) => keys.ofDataset(d)).filter(Boolean));
  const out = new Map<string, OutstandingFailedTable>();
  const queryDatasets = new Set(datasets.filter((d) => isQueryDataset(d, sources)).map((d) => String((d as { name?: unknown }).name)));
  /** Query datasets a newer run settled: described, or failed there. */
  const settled = new Set<string>();
  for (const run of Array.isArray(runs) ? runs : []) {
    const failed = (run.report as any)?.datasets?.failed;
    // Stopped before its end: it settled no table
    if ((run.report as any)?.datasets?.generated === 0 && Array.isArray(failed) && failed.length === 0) continue;
    const planned: unknown = (run.plan as any)?.queryDatasets;
    const failedQueries = new Set<string>();
    for (const f of Array.isArray(failed) ? failed : []) {
      if (!f || f.sourceKind !== 'query' || typeof f.dataset !== 'string' || typeof f.table !== 'string') continue;
      failedQueries.add(f.dataset);
      if (settled.has(f.dataset) || !queryDatasets.has(f.dataset)) continue;
      settled.add(f.dataset);
      out.set(JSON.stringify(['query', f.dataset]), {
        table: f.table,
        ...(sources.length > 1 && typeof f.sourceKey === 'string' ? { sourceKey: f.sourceKey } : {}),
        reasonCode: String(f.reasonCode ?? 'unknown_error'),
        message: String(f.message ?? ''),
        runId: run.id,
        sourceKind: 'query',
        dataset: f.dataset,
      });
    }
    for (const name of Array.isArray(planned) ? planned : []) if (typeof name === 'string' && !failedQueries.has(name)) settled.add(name);
    if (!Array.isArray(failed)) continue;
    for (const f of failed) {
      if (!f || typeof f.table !== 'string' || f.sourceKind === 'query') continue;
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
