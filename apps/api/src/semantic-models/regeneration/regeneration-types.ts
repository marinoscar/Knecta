/**
 * SMQ.16 (#324): regenerating part of an existing semantic model.
 *
 * A regeneration run is a `semantic_model_runs` row bound to its model at
 * creation (`semantic_model_id` set) whose `plan` holds the scope
 * (`RegenerationPlan`). The stream route runs the same generation graph,
 * limited to the tables in scope, and `persist_model` merges the result into
 * the stored model with `mergeRegeneration` instead of creating a new model.
 */

export const REGENERATION_SCOPES = ['datasets', 'failed_tables', 'new_tables'] as const;
export type RegenerationScope = (typeof REGENERATION_SCOPES)[number];

/** What `semantic_model_runs.plan` holds for a regeneration run. Names and table names only. */
export interface RegenerationPlan {
  kind: 'regeneration';
  scope: RegenerationScope;
  /** Existing dataset names regenerated (scope `datasets`); empty for new or failed tables. */
  datasets: string[];
  /** `schema.table` of every table in scope (the run's `selectedTables`). */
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

/** `db.schema.table`, `schema.table` or quoted forms → `schema.table` in lower case. */
export function schemaTableOf(source: unknown): string {
  if (typeof source !== 'string') return '';
  const parts = source.trim().toLowerCase().replace(/["`[\]]/g, '').split('.');
  return parts.slice(-2).join('.');
}

/** `db.schema.table` → `{ schema, table }` in the stored letter case, or null. */
export function splitSource(source: unknown): { schema: string; table: string } | null {
  if (typeof source !== 'string') return null;
  const parts = source.trim().replace(/["`[\]]/g, '').split('.');
  if (parts.length < 2 || !parts[parts.length - 1] || !parts[parts.length - 2]) return null;
  return { schema: parts[parts.length - 2], table: parts[parts.length - 1] };
}

/** A failed table as the run report holds it. */
export interface OutstandingFailedTable {
  table: string;
  reasonCode: string;
  message: string;
  runId: string;
}

/**
 * Tables that failed in a completed run of the model and are still not in it
 * (SMQ.16): the newest run's reason wins. A table retried with success is in
 * the model and so drops off the list. Pure; `runs` newest first.
 */
export function outstandingFailedTables(
  doc: unknown,
  runs: { id: string; report: unknown }[],
): OutstandingFailedTable[] {
  const def = doc && typeof doc === 'object' && Array.isArray((doc as any).semantic_model) ? (doc as any).semantic_model[0] : null;
  const present = new Set<string>(
    (Array.isArray(def?.datasets) ? def.datasets : []).map((d: any) => schemaTableOf(d?.source)).filter(Boolean),
  );
  const out = new Map<string, OutstandingFailedTable>();
  for (const run of Array.isArray(runs) ? runs : []) {
    const failed = (run.report as any)?.datasets?.failed;
    if (!Array.isArray(failed)) continue;
    for (const f of failed) {
      if (!f || typeof f.table !== 'string') continue;
      const key = schemaTableOf(f.table);
      if (!key || present.has(key) || out.has(key)) continue;
      out.set(key, { table: f.table, reasonCode: String(f.reasonCode ?? 'unknown_error'), message: String(f.message ?? ''), runId: run.id });
    }
  }
  return [...out.values()];
}
