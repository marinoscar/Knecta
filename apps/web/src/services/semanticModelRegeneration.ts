/**
 * SMQ.16 (#324): regenerate part of a semantic model, read its schema drift,
 * and apply or dismiss the regenerated version of one element.
 *
 * - `POST /semantic-models/:id/runs` creates a pending regeneration run; the
 *   existing `POST /semantic-models/runs/:runId/stream` executes it (AgentLog).
 * - `GET /semantic-models/:id/drift` compares the model with the live catalog
 *   (read-only, no model call).
 * - `GET /semantic-models/:id/elements/:elementId` gives the element's
 *   fragment and its regenerated proposal; `POST .../proposal` applies or
 *   dismisses it with `If-Match`.
 */
import { api, ApiError } from './api';
import type { SemanticModelRun } from '../types';
import type { ModelElement } from './semanticModelElements';

export type RegenerationScope = 'datasets' | 'failed_tables' | 'new_tables';

export interface RegenerationRequest {
  scope: RegenerationScope;
  /** Dataset names of the model (scope `datasets`). */
  datasets?: string[];
  /** `schema.table` (scope `new_tables`, optional for `failed_tables`). */
  tables?: string[];
  instructions?: string;
  includeMetrics?: boolean;
}

/** At most this many characters of instructions (the API refuses more). */
export const MAX_INSTRUCTIONS = 2000;

/** A failed table that no later run recovered (`GET /semantic-models/:id`). */
export interface OutstandingFailedTable {
  table: string;
  reasonCode: string;
  message: string;
  runId: string;
}

export function createRegenerationRun(modelId: string, body: RegenerationRequest, modelVersion?: number): Promise<SemanticModelRun> {
  return api.post<SemanticModelRun>(
    `/semantic-models/${modelId}/runs`,
    body,
    modelVersion !== undefined ? { headers: { 'If-Match': `"${modelVersion}"` } } : undefined,
  );
}

// ---------------------------------------------------------------- drift

export type DriftStatus = 'checked' | 'partial' | 'inconclusive';

export interface SchemaDrift {
  semanticModelId: string;
  modelVersion: number;
  checkedAt: string;
  status: DriftStatus;
  schemas: { schema: string; status: 'checked' | 'inconclusive'; reasonCode?: string }[];
  newTables: { table: string; type: string; previouslyFailed: boolean }[];
  removedTables: { dataset: string; table: string }[];
  newColumns: { dataset: string; table: string; column: string; dataType: string }[];
  removedColumns: { dataset: string; table: string; field: string; column: string }[];
  changedTypes: { dataset: string; table: string; field: string; column: string; modelType: string; liveType: string }[];
  inconclusiveTables: { dataset: string; table: string; reasonCode: string }[];
  uncheckedFields: number;
  counts: { newTables: number; removedTables: number; newColumns: number; removedColumns: number; changedTypes: number };
  failedTables?: OutstandingFailedTable[];
}

export function getSchemaDrift(modelId: string): Promise<SchemaDrift> {
  return api.get<SchemaDrift>(`/semantic-models/${modelId}/drift`);
}

/** Total number of changes the drift found. */
export function driftChangeCount(d: SchemaDrift): number {
  const c = d.counts;
  return c.newTables + c.removedTables + c.newColumns + c.removedColumns + c.changedTypes;
}

// ---------------------------------------------------------------- proposals

export interface ElementDetail extends Omit<ModelElement, 'name' | 'dataset' | 'summary' | 'regeneratedProposal' | 'reviewCounts'> {
  fragment: Record<string, unknown> | null;
  regeneratedProposal: { runId: string | null; fragment: Record<string, unknown> } | null;
  modelVersion: number;
}

export function getElementDetail(modelId: string, elementId: string): Promise<ElementDetail> {
  return api.get<ElementDetail>(`/semantic-models/${modelId}/elements/${elementId}`);
}

export type ProposalAction = 'apply' | 'dismiss';

export interface ProposalResult {
  action: ProposalAction;
  modelVersion: number;
  element: unknown;
}

export function resolveProposal(modelId: string, elementId: string, action: ProposalAction, modelVersion: number): Promise<ProposalResult> {
  return api.post<ProposalResult>(`/semantic-models/${modelId}/elements/${elementId}/proposal`, { action }, { headers: { 'If-Match': `"${modelVersion}"` } });
}

// ---------------------------------------------------------------- run report

/** `report.regeneration` of a regeneration run (SMQ.16). */
export interface RegenerationReport {
  semanticModelId: string;
  scope: RegenerationScope;
  datasets: string[];
  tables: string[];
  includeMetrics: boolean;
  baseModelVersion: number;
  modelVersion: number;
  merge: {
    replaced: number;
    unchanged: number;
    added: number;
    keptProtected: number;
    proposals: number;
    keptRejected: number;
    noLongerGenerated: number;
    columnMissing: number;
    notRegenerated: number;
    renamed: number;
  };
  /** Element ids `kind:key` per outcome; a capped list ends with "+N more elements not listed". */
  items: Partial<Record<'added' | 'replaced' | 'unchanged' | 'proposals' | 'keptRejected' | 'noLongerGenerated' | 'columnMissing' | 'notRegenerated', string[]>>;
  renamed: { from: string; to: string }[];
  outOfDateOntologies: { id: string; name: string }[];
}

/** The regeneration block of a run's report, when the run is a regeneration. */
export function regenerationOf(run: { report?: unknown } | null | undefined): RegenerationReport | null {
  const r = (run?.report as { regeneration?: RegenerationReport } | null | undefined)?.regeneration;
  return r && typeof r === 'object' && r.merge ? r : null;
}

// ---------------------------------------------------------------- errors

/** Words for a refused regeneration request, by the API's code. */
export function regenerationErrorMessage(err: unknown): string {
  if (!(err instanceof ApiError)) return err instanceof Error ? err.message : 'The run could not be started';
  const keys = ((err.details as { keys?: string[] } | undefined)?.keys ?? []).join(', ');
  switch (err.code) {
    case 'MODEL_VERSION_STALE':
      return 'Someone changed this model since you opened it. Reload to see the latest version, then try again.';
    case 'MODEL_EMPTY':
      return 'This model has no document yet, so there is nothing to regenerate.';
    case 'RUN_IN_PROGRESS':
      return 'Another run of this model is still working. Wait for it to finish, then try again.';
    case 'NO_FAILED_TABLES':
      return 'No failed tables are left to retry.';
    case 'TABLES_IN_MODEL':
      return `These tables are already in the model: ${keys || 'see the model'}.`;
    case 'UNKNOWN_DATASETS':
      return `These datasets are not in the model: ${keys || 'unknown'}.`;
    case 'DATASET_WITHOUT_TABLE':
      return `These datasets do not name a schema.table source, so they cannot be regenerated: ${keys || 'unknown'}.`;
    case 'NOT_FAILED_TABLES':
      return `These tables are not on the failed list: ${keys || 'unknown'}.`;
    default:
      return err.message;
  }
}
