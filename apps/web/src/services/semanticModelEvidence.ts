/**
 * What a run learned from SQL that people wrote (#1347): the definitions of
 * views, the SQL files of its context and the query history (#1349). Counts and codes only: never a
 * statement, an expression or the name of a view.
 */
import { api } from './api';

export type EvidenceClaimKind = 'table_use' | 'join' | 'filter' | 'grouping' | 'expression';
export type EvidenceClaimCounts = Partial<Record<EvidenceClaimKind, number>>;
/** Why a statement gave nothing. */
export type EvidenceFailure = 'parse_failed' | 'not_a_query' | 'too_long' | 'no_known_table';
export type EvidenceReadStatus = 'read' | 'partial' | 'failed' | 'skipped';

/** One source of a run: the views or the query history of a connection, or one SQL file. */
export interface EvidenceSourceReport {
  sourceKind: 'view' | 'sql_file' | 'query_history';
  /** Of views and query history: the source of the run. */
  sourceKey: string | null;
  /** Of a SQL file: the part of the context. */
  partId: string | null;
  /** #1350: of a SQL file that was read, the sources whose tables it names. */
  sourceKeys?: string[];
  status: EvidenceReadStatus;
  /** Why the source was not read, or not all of it; the sentences are in `runs/evidenceText.ts`. */
  code: string | null;
  /** Statements; of views, one each. */
  read: number;
  parsed: number;
  failed: Partial<Record<EvidenceFailure, number>>;
  claims: EvidenceClaimCounts;
  /** Findings over the limit of one read. */
  claimsLeftOut: number;
  /** Views the login may not read. */
  unreadable: number;
  /** Views or past queries over the limit of a run. */
  leftOut: number;
  databasesFailed: number;
  durationMs: number;
  /** Of query history: how many people ran what was read, and the time it covers (ISO). */
  people?: number | null;
  since?: string | null;
  until?: string | null;
}

/** `report.evidence`; absent when the step was skipped or found nothing to read. */
export interface RunEvidenceReport {
  statementsRead: number;
  statementsParsed: number;
  claims: EvidenceClaimCounts;
  sources: EvidenceSourceReport[];
}

/** One source of the summary; `title` is the name of a SQL file still in the context. */
export interface EvidenceSummarySource {
  sourceKind: string;
  sourceKey: string | null;
  connectionId: string | null;
  partId: string | null;
  title: string | null;
  status: EvidenceReadStatus;
  code: string | null;
  statementsRead: number;
  statementsParsed: number;
  failed: EvidenceSourceReport['failed'];
  claims: EvidenceClaimCounts;
  runId: string | null;
  durationMs: number;
  readAt: string;
}

export interface EvidenceSummary {
  semanticModelId: string;
  claims: EvidenceClaimCounts;
  sources: EvidenceSummarySource[];
}

/** `GET /semantic-models/:id/evidence/summary`: the last read of each source of a model. */
export function getEvidenceSummary(modelId: string): Promise<EvidenceSummary> {
  return api.get<EvidenceSummary>(`/semantic-models/${modelId}/evidence/summary`);
}
