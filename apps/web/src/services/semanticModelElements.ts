/**
 * SMQ.5 element review API, as the review screens use it (SMQ.11 onwards):
 * the paged element list, the summary counts, one decision and bulk
 * decisions. Every write sends `If-Match` with the model version the screen
 * loaded; the API answers 409 `MODEL_VERSION_STALE` when it is no longer
 * current and 428 without it.
 */
import type { NumberFormat } from '../types';
import { api, ApiError } from './api';
import { catalogFailureMessage } from './catalogFailure';

export type ElementKind = 'dataset' | 'field' | 'relationship' | 'metric';
export type ReviewStatus = 'needs_review' | 'accepted' | 'rejected';
export type CheckStatus = 'passed' | 'failed' | 'inconclusive' | 'not_checked';

/** The short summary the list carries (never the whole fragment). */
export interface ElementSummary {
  /** Fields and metrics: the number format stored on the element (NF.4). */
  numberFormat?: NumberFormat;
  expression?: string;
  label?: string;
  description?: string;
  /** Metrics: the business question it answers (`ai_context.examples[0]`). */
  question?: string;
  /** Metrics: `ai_context.synonyms`. */
  synonyms?: string[];
  from?: string;
  to?: string;
  fromColumns?: string[];
  toColumns?: string[];
  source?: string;
  fieldCount?: number;
  primaryKey?: string[];
  dataType?: string;
  isTime?: boolean;
  /** Relationships: `one_to_one` or `many_to_one`, from the proof or a person's edit (SMQ.13). */
  cardinality?: string;
  /** Relationships: the note for AI (`ai_context`). */
  note?: string;
}

export type ProvenanceKind = 'note' | 'document' | 'view' | 'sql_file' | 'query_history' | 'catalog' | 'profile';

/** One source of an element's meaning (#1348): ids, names and counts, never a text. */
export interface ProvenanceEntry {
  kind: ProvenanceKind;
  /** The context part of a note, a document or a SQL file; it may be deleted by now. */
  partId?: string;
  /** The section of the part; absent when the whole part was given. */
  sectionId?: string;
  pageFrom?: number;
  pageTo?: number;
  viewName?: string;
  /** Statements of a SQL file or of past queries that show it, and distinct ones. */
  statements?: number;
  fingerprints?: number;
  lastSeen?: string;
}

export interface ModelElement {
  id: string;
  kind: ElementKind;
  /** `metric_name`, or `dataset::metric_name` for a dataset metric. */
  key: string;
  name: string;
  /** The dataset of a field or dataset metric; null for a model metric. */
  dataset: string | null;
  summary: ElementSummary;
  origin: string;
  reviewStatus: ReviewStatus;
  checkStatus: CheckStatus;
  reasonCode: string | null;
  /** Counts, ratios and check outcomes; never a warehouse row. */
  evidence: Record<string, unknown> | null;
  /** #1348: where it comes from; null when nothing is known. An older API leaves it out. */
  provenance?: ProvenanceEntry[] | null;
  /** #1350: how much a review matters; absent from an older API and from the answer of a write. */
  review?: ElementReview;
  inModel: boolean;
  editedByUser: boolean;
  decidedByUserId: string | null;
  decidedAt: string | null;
  runId: string | null;
  updatedAt: string;
  /** Datasets only (SMQ.12): review states of the dataset and its fields together. */
  reviewCounts?: { total: number; needs_review: number; accepted: number; rejected: number };
  /** SMQ.16: a regenerated version waits for this accepted or edited element. */
  regeneratedProposal?: { runId: string | null; summary: ElementSummary } | null;
}

export interface ElementPage {
  items: ModelElement[];
  total: number;
  page: number;
  pageSize: number;
  totalPages: number;
  modelVersion: number;
}

export interface ElementCounts {
  total: number;
  needs_review: number;
  accepted: number;
  rejected: number;
  checks: Record<CheckStatus, number>;
}

export interface ElementSummaryCounts extends ElementCounts {
  modelVersion: number;
  byKind: Record<ElementKind, ElementCounts>;
}

/** How an element was found. */
export type ElementOrigin = 'declared' | 'inferred' | 'model_suggested' | 'generated' | 'imported' | 'user';

/** #1350: how much a review of an element matters, worked out when it is read. */
export interface ElementReview {
  rank: 'high' | 'medium' | 'low';
  /** Reason codes, the most important first; the sentences are in `review/reviewReasons.ts`. */
  reasons: string[];
  /** How often queries and answers used it; null when that is not known. */
  uses: number | null;
}

/** #1350: `review` puts what needs a review first, by risk and use. */
export type ElementSort = 'review' | 'name';

export interface ElementQuery {
  kind?: ElementKind;
  status?: ReviewStatus;
  /** One check status, or several (sent as a comma list). */
  check?: CheckStatus | CheckStatus[];
  /** SMQ.13: one or several origins (sent as a comma list). */
  origin?: ElementOrigin[];
  q?: string;
  dataset?: string;
  /** By name when absent. */
  sort?: ElementSort;
  /** Only elements with no source beyond the names and the data. */
  source?: 'names_only';
  page?: number;
  /** 50 by default, at most 100: no screen loads more than one page. */
  pageSize?: number;
}

export interface ElementFilter {
  status?: ReviewStatus;
  check?: CheckStatus;
  q?: string;
  dataset?: string;
}

export type BulkAction = 'accept' | 'reject' | 'delete_rejected';

export interface BulkBody {
  action: BulkAction;
  kind?: ElementKind;
  ids?: string[];
  filter?: ElementFilter;
}

export interface WriteResult {
  changed?: number;
  deleted?: number;
  modelVersion: number;
  keys: string[];
}

/** Page size of the review lists. */
export const ELEMENT_PAGE_SIZE = 50;

function ifMatch(version: number) {
  return { headers: { 'If-Match': `"${version}"` } };
}

export function listElements(modelId: string, query: ElementQuery = {}): Promise<ElementPage> {
  const params = new URLSearchParams();
  for (const [k, v] of Object.entries({ pageSize: ELEMENT_PAGE_SIZE, ...query })) {
    if (v !== undefined && v !== '') params.set(k, String(v));
  }
  return api.get<ElementPage>(`/semantic-models/${modelId}/elements?${params.toString()}`);
}

export function getElementSummary(modelId: string): Promise<ElementSummaryCounts> {
  return api.get<ElementSummaryCounts>(`/semantic-models/${modelId}/elements/summary`);
}

export function reviewElement(modelId: string, elementId: string, reviewStatus: ReviewStatus, modelVersion: number): Promise<WriteResult> {
  return api.patch<WriteResult>(`/semantic-models/${modelId}/elements/${elementId}`, { reviewStatus }, ifMatch(modelVersion));
}

export function bulkElements(modelId: string, body: BulkBody, modelVersion: number): Promise<WriteResult> {
  return api.post<WriteResult>(`/semantic-models/${modelId}/elements/bulk`, body, ifMatch(modelVersion));
}

export interface RecheckResult {
  element: ModelElement;
  modelVersion: number;
}

/**
 * Runs the checks of one element on the data source again: the proof of a
 * relationship (SMQ.13), or the checks and dry run of a metric (#563). It
 * updates the check status, reason and evidence (and a metric's formula when
 * a corrected one passed), never the review decision.
 */
export function recheckElement(modelId: string, elementId: string, modelVersion: number): Promise<RecheckResult> {
  return api.post<RecheckResult>(`/semantic-models/${modelId}/elements/${elementId}/recheck`, {}, ifMatch(modelVersion));
}

/** #466: the scope of "Accept all" on the Datasets tab (datasets and fields only). */
export interface AcceptAllScope {
  /** One dataset and its fields; all datasets when absent. */
  dataset?: string;
  /** Also accept elements whose checks failed (off by default). */
  includeFailedChecks?: boolean;
}

/** #466: what "Accept all" takes (dry run) or took (applied). */
export interface AcceptAllCounts {
  dryRun?: boolean;
  counts: { dataset: number; field: number; relationship?: number; metric?: number; total: number };
  /** Waiting elements left out because a check failed, and rejected elements, which stay rejected. */
  excluded?: { failedChecks: number; rejected: number };
  modelVersion?: number;
}

function acceptAllBody(scope: AcceptAllScope, dryRun: boolean) {
  return {
    action: 'accept' as const,
    filter: { kind: ['dataset', 'field'] as ElementKind[], reviewStatus: ['needs_review'] as ReviewStatus[], ...(scope.dataset ? { dataset: scope.dataset } : {}) },
    includeFailedChecks: scope.includeFailedChecks ?? false,
    ...(dryRun ? { dryRun: true } : {}),
  };
}

/** #466: the counts "Accept all" would take, without changing anything. */
export function previewAcceptAll(modelId: string, scope: AcceptAllScope, modelVersion: number): Promise<AcceptAllCounts> {
  return api.post<AcceptAllCounts>(`/semantic-models/${modelId}/elements/bulk`, acceptAllBody(scope, true), ifMatch(modelVersion));
}

/** #466: accept every dataset and field still waiting for review (of one dataset when given). */
export function acceptAll(modelId: string, scope: AcceptAllScope, modelVersion: number): Promise<AcceptAllCounts & Partial<WriteResult>> {
  return api.post<AcceptAllCounts & Partial<WriteResult>>(`/semantic-models/${modelId}/elements/bulk`, acceptAllBody(scope, false), ifMatch(modelVersion));
}

/** True for the API's answer to a write based on an older model version. */
export function isStaleVersion(err: unknown): boolean {
  return err instanceof ApiError && err.status === 409 && err.code === 'MODEL_VERSION_STALE';
}

/** The message every review screen shows for a stale model version. */
export const STALE_VERSION_MESSAGE = 'Someone changed this model since you opened it. Reload to see the latest version, then try again.';

/** Words for a connection a request names, or should name (#647), or whose tables cannot be read as it is now (#1344); null for any other error. */
export function sourceErrorMessage(err: unknown): string | null {
  if (!(err instanceof ApiError)) return null;
  if (err.status === 403 && err.message.includes('connections:read')) {
    return 'You need the permission to read connections to use another connection. Choose one the model already uses.';
  }
  const failure = catalogFailureMessage(err);
  if (failure) return failure;
  const details = (err.details ?? {}) as { reason?: string; dataset?: string };
  switch (err.code) {
    case 'UNKNOWN_SOURCE':
      return 'The model no longer has this connection. Reload to see its connections, then choose again.';
    case 'SOURCE_NOT_DISCOVERABLE':
      return details.reason === 'not_tested'
        ? 'This connection has not passed a test, so its tables cannot be read. Test it on the Connections page, then try again.'
        : 'Knecta cannot list the tables of this type of connection yet. Choose another connection.';
    case 'SOURCE_REQUIRED':
      return `The model does not tell which of its connections ${details.dataset ? `the table ${details.dataset}` : 'this table'} is on. Close this and add the table again, starting with its connection.`;
    default:
      return null;
  }
}

/**
 * Words for a failed write: the stale-version sentence, the keys that use an
 * element (409 `ELEMENT_REFERENCED`), the metrics whose formula does not run
 * on the data source (409 `METRIC_DOES_NOT_RUN`), the relationships whose
 * proof failed (409 `RELATIONSHIP_NOT_PROVEN`), a name or table already in the
 * model (409 `ELEMENT_EXISTS`), stored fields an edit left out (422
 * `FIELDS_REMOVED`), or the API's message.
 */
export function writeErrorMessage(err: unknown): string {
  if (isStaleVersion(err)) return STALE_VERSION_MESSAGE;
  const source = sourceErrorMessage(err);
  if (source) return source;
  if (err instanceof ApiError && err.status === 409 && (err.code === 'ELEMENT_REFERENCED' || err.code === 'ELEMENT_CONFLICT')) {
    const conflicts = (err.details as { conflicts?: { key: string; reason?: string; keys: string[] }[] } | undefined)?.conflicts ?? [];
    const named = conflicts
      .map((c) => `${c.key} (${c.reason === 'parent_missing' ? 'needs' : c.reason === 'exists' ? 'already in the model as' : 'used by'} ${c.keys.join(', ')})`)
      .join('; ');
    return named ? `${err.message}: ${named}` : err.message;
  }
  if (err instanceof ApiError && err.status === 409 && err.code === 'METRIC_DOES_NOT_RUN') {
    const keys = (err.details as { keys?: string[] } | undefined)?.keys ?? [];
    if (keys.length > 1) return `The formulas of ${keys.join(', ')} do not run on the data source, so they cannot be used. Check them again, or regenerate their tables.`;
    return `The formula of ${keys[0] ?? 'this metric'} does not run on the data source, so it cannot be used. Check it again, or regenerate its table.`;
  }
  if (err instanceof ApiError && err.code === 'RELATIONSHIP_NOT_PROVEN') {
    const keys = (err.details as { keys?: string[] } | undefined)?.keys ?? [];
    if (keys.length > 1) return `The data does not support ${keys.join(', ')}, so they cannot be accepted. Change their columns and check them again.`;
    return `The data does not support ${keys[0] ?? 'this relationship'}, so it cannot be accepted. Change its columns and check it again.`;
  }
  if (err instanceof ApiError && err.code === 'ELEMENT_EXISTS') {
    return 'The model already has an element with this name, or a table for this table of the database. Choose another name or table.';
  }
  if (err instanceof ApiError && err.code === 'FIELDS_REMOVED') {
    const fields = (err.details as { fields?: string[] } | undefined)?.fields ?? [];
    return `${fields.length > 0 ? `The stored ${fields.length === 1 ? 'field' : 'fields'} ${fields.join(', ')}` : 'A stored field'} cannot be removed or renamed here. Reject a field in the review list, or rename it in its own editor.`;
  }
  return err instanceof Error ? err.message : 'The change failed';
}
