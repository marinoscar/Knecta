/**
 * Generation runs of a semantic model as the run screens use them (SMQ.14):
 * the run with its report (SMQ.2), its live progress, cancel, and the LLM
 * traces of its model calls (SMQ.3). The API is the authority; these are its
 * shapes as the web reads them.
 */
import { api } from './api';
import type { LlmTraceRecord, SemanticModelRun, TableReference } from '../types';
import type { CheckedRelationship } from './semanticModelRunProgress';
import type { DomainsReport } from './semanticModelDomains';
import type { RunEvidenceReport } from './semanticModelEvidence';
import type { ContextPartInput } from './semanticModelSuggestions';

/** `interrupted`: Knecta stopped while the run worked; `abandoned`: the run never started. */
export type RunReportOutcome = 'completed' | 'completed_with_warnings' | 'failed' | 'interrupted' | 'abandoned';
export type RunPhaseStatus = 'done' | 'partial' | 'skipped' | 'failed';

export interface RunPhaseReport {
  name: string;
  status: RunPhaseStatus;
  llmCalls: number;
  promptTokens: number;
  completionTokens: number;
  warehouseQueries: number;
  ms: number;
}

/** What a regeneration run covers (SMQ.16). */
export type RegenerationScope = 'datasets' | 'failed_tables' | 'new_tables';

/** `report.regeneration` of a regeneration run (SMQ.16): scope, merge counts and element ids per outcome. */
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

/** `report.relationships.crossSource`: names, codes, counts and ratios. */
export interface CrossSourceReport {
  /** Pairs whose keys were compared. */
  candidates: number;
  fromCode: number;
  fromContext: number;
  modelProposed: number;
  /** Pairs of the AI's answer that name nothing usable. */
  dropped: number;
  /** Candidates over the limit of a run: not compared. */
  overLimit: number;
  /** Candidates the generation context says are not the same key. */
  excluded: (Pick<CheckedRelationship, 'fromDataset' | 'fromColumns' | 'toDataset' | 'toColumns'> & { reasonCode: string })[];
  rejected: CheckedRelationship[];
  /** The AI call failed: the context was not read for links. */
  selectionFailed: boolean;
  checks: { passed: number; inconclusive: number; failed: number; notChecked: number };
  reasons: Record<string, number>;
}

/** `report.context` (#1339): what the run read of its context. Ids, codes and counts; never a title or a text. */
export interface RunContextReport {
  /** `whole`: every step read all of it. `selected`: each step read the notes, the general parts and the parts about its tables. */
  mode: 'whole' | 'selected';
  estimatedTokens: number;
  /** Null when the window of no model of the run is known. */
  windowTokens: number | null;
  /** The texts a person typed. */
  notes: { parts: number };
  /** A file read in part counts as read. */
  files: { total: number; read: number; notRead: { partId: string; code: string }[] };
  /** Pieces of the files; null in `whole` mode. */
  sections: { total: number; general: number; targeted: number } | null;
  /** Per step, the pieces about tables that were sent to a call, and those that fitted in none. Empty in `whole` mode. */
  steps: { step: string; calls: number; sent: number; heldBack: number }[];
  /** Pieces about tables that are not in the run, and the files they are of. */
  notInRun: { sections: number; partIds: string[] };
}

/** `semantic_model_runs.report`, version 1 (docs/research/semantic-model-quality.md §5.4). Counts, names and reason codes; never a value. */
export interface SemanticModelRunReport {
  version: 1;
  outcome: RunReportOutcome;
  datasets: { selected: number; generated: number; failed: { table: string; sourceKey?: string; database?: string; reasonCode: string; message: string; sourceKind?: 'query'; dataset?: string }[] };
  relationships: {
    kept: number;
    rejected: number;
    proofEnabled?: boolean;
    checks?: { passed: number; inconclusive: number; failed: number; notChecked: number };
    reasons?: Record<string, number>;
    /** #645: the step for relationships between connections. `checks` above leaves it out; `kept` and `rejected` count it. */
    crossSource?: CrossSourceReport;
  };
  metrics: {
    kept: number;
    rejected: number;
    proposed?: number;
    answer?: 'proposed' | 'empty' | 'failed' | 'skipped';
    answerReason?: string;
    inconclusive?: number;
    /** #644: kept metrics over several sources, which nothing can check. */
    notChecked?: number;
    rejectedByReason?: Record<string, number>;
    items?: { name: string; status: 'kept' | 'rejected'; checkStatus: string; reasonCode?: string }[];
  };
  validation: { fatal: string[]; warnings: string[]; autoFixes: string[] };
  review: { ran: boolean; skippedReason?: string; findings: { elementKey?: string; message: string }[] };
  phases: RunPhaseReport[];
  /** #644: the sources the run read; only on a model with several. */
  sources?: { sourceKey: string; tables: number; failedTables: number; durationMs: number }[];
  /** Only on a regeneration run (SMQ.16). */
  regeneration?: RegenerationReport;
  /** SMQ.6: the profile of each table; `sampleKind` (#1345) is absent on older runs, which read the first rows. */
  profile?: { sampleRows: number; tables: { sampledRows: number | null; sampleKind?: 'random' | 'first_rows' }[] };
  /** SMQ.19: how the domain suggestion of the run went; absent on runs before it. */
  domains?: DomainsReport;
  /** #1347: what the run learned from views and SQL files; absent when the step was skipped or had nothing to read. */
  evidence?: RunEvidenceReport | null;
  /** #1339: what was read of the context; absent without one and on older runs. */
  context?: RunContextReport | null;
}

/** A run as `GET /semantic-models/runs/:runId` and `GET /semantic-models/:id/runs` return it. */
export interface RunWithReport extends Omit<SemanticModelRun, 'report'> {
  report?: SemanticModelRunReport | null;
  promptTokens?: number | null;
  completionTokens?: number | null;
  llmCalls?: number | null;
}

/** Statuses of a run that is still going. */
export const LIVE_RUN_STATUSES = ['pending', 'planning', 'executing'] as const;

export function isRunLive(status: string): boolean {
  return (LIVE_RUN_STATUSES as readonly string[]).includes(status);
}

/** Where a run with a model ends: the model's Run report tab (SMQ.14). */
export function runReportPathOf(semanticModelId: string): string {
  return `/semantic-models/${semanticModelId}/run-report`;
}

/** Every run of one model, newest first (a model has few runs; the API lists them in one answer). */
export function listModelRuns(modelId: string): Promise<RunWithReport[]> {
  return api.get<RunWithReport[]>(`/semantic-models/${modelId}/runs`);
}

export function getRun(runId: string): Promise<RunWithReport> {
  return api.get<RunWithReport>(`/semantic-models/runs/${runId}`);
}

/** `POST /semantic-models/runs/:runId/cancel`: the run becomes `cancelled` and nothing is saved; 409 `RUN_ENDED` once it has ended. */
export function cancelRun(runId: string): Promise<RunWithReport> {
  return api.post<RunWithReport>(`/semantic-models/runs/${runId}/cancel`);
}

/** The LLM traces of a run, in call order. Prompts can hold warehouse samples: shown, never logged. */
export async function getRunTraces(runId: string): Promise<LlmTraceRecord[]> {
  const res = await api.get<{ data: LlmTraceRecord[] }>(`/semantic-models/runs/${runId}/traces`);
  return res.data;
}

/** What the wizard needs to start a run again: the same tables, name, description and context. */
export interface RetryRun {
  /** Null on a run from before #638: its tables are then `selectedTables` of the one connection and database. */
  selection?: TableReference[] | null;
  connectionId: string;
  databaseName: string;
  selectedSchemas: string[];
  selectedTables: string[];
  name: string | null;
  description?: string | null;
  /** The context as one text. */
  instructions: string | null;
  /** The context as it was given, when the run answers it. */
  contextParts?: ContextPartInput[] | null;
}

/** Router state for `/semantic-models/new` that retries a run (read by NewSemanticModelPage). */
export function retryRunState(run: Pick<SemanticModelRun, 'selection' | 'connectionId' | 'databaseName' | 'selectedSchemas' | 'selectedTables' | 'name' | 'description' | 'instructions' | 'contextParts'>): { retryRun: RetryRun } {
  return {
    retryRun: {
      selection: run.selection ?? null,
      connectionId: run.connectionId,
      databaseName: run.databaseName,
      selectedSchemas: run.selectedSchemas,
      selectedTables: run.selectedTables,
      name: run.name ?? null,
      description: run.description ?? null,
      instructions: run.instructions ?? null,
      ...(run.contextParts?.length ? { contextParts: run.contextParts } : {}),
    },
  };
}

/** The tables of a retried run. An old one names them `schema.table`: the first dot ends the schema, a table name may hold more. */
export function selectionOfRetry(run: RetryRun): TableReference[] {
  if (run.selection?.length) return run.selection;
  if (!run.connectionId) return [];
  return (run.selectedTables ?? []).map((name) => {
    const dot = name.indexOf('.');
    return { connectionId: run.connectionId, database: run.databaseName, schema: name.slice(0, Math.max(dot, 0)), table: name.slice(dot + 1) };
  });
}
