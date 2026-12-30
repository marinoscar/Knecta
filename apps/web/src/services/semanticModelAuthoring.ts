/**
 * Semantic model authoring (epic #618): add, replace, check and draft one
 * element (dataset, field, relationship or metric) of a semantic model.
 * Routes, shapes and codes are those of section 5 of
 * `docs/research/semantic-model-authoring.md`.
 *
 * A write sends `If-Match` with the model version the screen loaded (409
 * `MODEL_VERSION_STALE`, 428 without it). The check, the table reads and the
 * AI draft store nothing.
 */
import { api, ApiError } from './api';
import { accessSentence, isTooManyRequests } from './errorCodes';
import type { SourceChoice } from '../types';
import { sourceErrorMessage, writeErrorMessage, type ElementKind, type ModelElement } from './semanticModelElements';
import { contextSizeMessage, retryAfterSeconds } from './semanticModelSuggestions';

/** The Ossie object of one element. A dataset's fragment holds its fields. */
export type Fragment = Record<string, unknown>;

/** Most relationships saved together with a new dataset. */
export const MAX_DATASET_RELATIONSHIPS = 20;
/** Most characters of the sentence an AI draft starts from. */
export const MAX_DRAFT_REQUEST = 1000;
/** Page size of the table picker (the API takes at most 100). */
export const AVAILABLE_TABLES_PAGE_SIZE = 50;

/**
 * A schema or rule problem. `pointer` is a JSON pointer inside the fragment;
 * `/relationships/<i>/...` for a relationship sent with a dataset; a document
 * pointer in `documentProblems`.
 */
export interface FragmentProblem {
  pointer: string;
  message: string;
  code?: string;
}

/** `details` of 422 `MODEL_INVALID` and `OSSIE_SCHEMA_INVALID`. */
export interface InvalidFragmentDetails {
  problems?: FragmentProblem[];
  documentProblems?: FragmentProblem[];
  fatalIssues?: string[];
}

// ------------------------------------------------------------------ create and replace

export interface CreateElementBody {
  kind: ElementKind;
  fragment: Fragment;
  /** Required for a field; refused for a metric (400 `METRIC_SCOPE_NOT_SUPPORTED`). */
  dataset?: string;
  /** With `kind: dataset`: at most 20, each with the new dataset as `from` or `to`. */
  relationships?: Fragment[];
  /** With `kind: dataset`: where its table is. A connection the model does not have becomes a source of it. */
  datasetSource?: SourceChoice;
}

export interface CreateElementResult {
  modelVersion: number;
  element: ModelElement;
  /** Datasets only: the field elements created with it. */
  fields?: ModelElement[];
  /** Datasets only: the relationship elements created with it. */
  relationships?: ModelElement[];
}

export interface ElementDependent {
  kind: ElementKind;
  key: string;
  /** `rewritten`: its reference follows, its check stays. `check_reset`: its check is `not_checked` again. `none`: unchanged. */
  change: 'rewritten' | 'check_reset' | 'none';
  /** A person has to edit it: Knecta was not sure how to rewrite it. */
  needsEdit: boolean;
}

export interface ReplaceElementBody {
  fragment: Fragment;
  /** Lists the dependents and writes nothing. */
  dryRun?: boolean;
}

export interface ReplaceElementResult {
  modelVersion: number;
  element: ModelElement;
  dependents: ElementDependent[];
}

function ifMatch(version: number) {
  return { headers: { 'If-Match': `"${version}"` } };
}

/** `POST /elements`: 409 `ELEMENT_EXISTS`, 404 `DATASET_NOT_FOUND`, 422 with `InvalidFragmentDetails`. */
export function createElement(modelId: string, body: CreateElementBody, modelVersion: number): Promise<CreateElementResult> {
  return api.post<CreateElementResult>(`/semantic-models/${modelId}/elements`, body, ifMatch(modelVersion));
}

/** `PUT /elements/:elementId`: the name comes from the fragment, so this also renames. 422 `FIELDS_REMOVED` for a stored field left out. */
export function replaceElement(modelId: string, elementId: string, body: ReplaceElementBody, modelVersion: number): Promise<ReplaceElementResult> {
  return api.put<ReplaceElementResult>(`/semantic-models/${modelId}/elements/${elementId}`, body, ifMatch(modelVersion));
}

// ------------------------------------------------------------------ check

export interface CheckElementBody {
  kind: ElementKind;
  fragment: Fragment;
  /** Set when the draft replaces a stored element. */
  elementId?: string;
  /** The dataset of a field. */
  dataset?: string;
  /** With `kind: relationship`: a dataset that is not stored yet, used as one side. */
  datasetFragment?: Fragment;
  /** Where the table of a dataset that is not stored yet is: the fragment, or `datasetFragment`. */
  datasetSource?: SourceChoice;
  /** Default true. False: schema and rules only, no warehouse statement, `check` is null. */
  run?: boolean;
}

export interface CheckWarning {
  /** `plain_aggregate` (metric) or `rows_without_match` (relationship, with `count`). */
  code: string;
  message: string;
  count?: number;
}

export interface ElementCheck {
  status: 'passed' | 'failed' | 'inconclusive';
  reasonCode: string | null;
  /** Counts, names, types and codes; never a data value. */
  evidence: Record<string, unknown>;
}

/** Schema and rule problems are a 200 with `valid: false`; no statement ran then and `check` is null. */
export interface CheckElementResult {
  valid: boolean;
  problems: FragmentProblem[];
  documentProblems: FragmentProblem[];
  warnings: CheckWarning[];
  check: ElementCheck | null;
}

/** `POST /elements/check`: writes nothing. 30 per user per minute. A stale version is 409, as on a write. */
export function checkElement(modelId: string, body: CheckElementBody, modelVersion?: number): Promise<CheckElementResult> {
  return api.post<CheckElementResult>(`/semantic-models/${modelId}/elements/check`, body, modelVersion === undefined ? undefined : ifMatch(modelVersion));
}

// ------------------------------------------------------------------ tables

export interface AvailableTable {
  schema: string;
  table: string;
  type: string;
  rowCountEstimate?: number | null;
}

export interface AvailableTables {
  schemas: { name: string; inModel: boolean }[];
  /** The schema the items are from; null when the database lists none. */
  schema: string | null;
  items: AvailableTable[];
  total: number;
  totalPages: number;
  /** #676: the database that was read; empty when the connection has none to name. Absent from an older API. */
  database?: string;
  /** #676: whether the source fixes its database. False: a query over several connections writes the database in front of the schema. */
  databaseFixed?: boolean;
}

export interface AvailableTablesQuery {
  /** Default: the first schema the model uses. */
  schema?: string;
  q?: string;
  page?: number;
  pageSize?: number;
  /** A source of the model, or a connection and database; default: the first source. */
  sourceKey?: string;
  connectionId?: string;
  database?: string;
}

/** `GET /tables/available`: the tables of the connection that are not in the model. */
export function listAvailableTables(modelId: string, query: AvailableTablesQuery = {}): Promise<AvailableTables> {
  const params = new URLSearchParams();
  for (const [k, v] of Object.entries({ pageSize: AVAILABLE_TABLES_PAGE_SIZE, ...query })) {
    if (v !== undefined && v !== '') params.set(k, String(v));
  }
  return api.get<AvailableTables>(`/semantic-models/${modelId}/tables/available?${params.toString()}`);
}

export interface FromTableWarning {
  code: string;
  message: string;
}

export interface DatasetFromTable {
  fragment: Fragment;
  warnings: FromTableWarning[];
  /** Declared foreign keys to and from datasets of the model. */
  relationships: { fragment: Fragment; source: 'foreign_key' }[];
}

/** `POST /elements/from-table`: a dataset built from the catalog, with no AI call. `table` is `schema.table`. */
export function datasetFromTable(modelId: string, table: string, source?: SourceChoice): Promise<DatasetFromTable> {
  return api.post<DatasetFromTable>(`/semantic-models/${modelId}/elements/from-table`, { table, ...source });
}

// ------------------------------------------------------------------ AI draft

export interface DraftElementBody {
  kind: Exclude<ElementKind, 'field'>;
  /** The current form state; may be partial. */
  fragment?: Fragment;
  elementId?: string;
  /** The person's sentence. Required for a new metric. */
  request?: string;
  /** Relationship: both give one draft. */
  from?: string;
  to?: string;
  /** Relationship: up to 5 candidates that touch it. Metric: narrows the draft. */
  dataset?: string;
  /** Relationship: candidates between this unsaved dataset and the model. */
  datasetFragment?: Fragment;
  /** Relationship fragments already in the editor. */
  exclude?: Fragment[];
  mode?: 'grounded' | 'creative';
  /** Replaces the saved generation context for this request only. */
  context?: string;
}

export interface ElementDraft {
  fragment: Fragment;
  reason: string;
}

export interface DraftElementResult {
  drafts: ElementDraft[];
  /** What code refused: a draft that names a dataset or column the model lacks. */
  dropped: { what: string; reason: string }[];
  contextUsed: 'model' | 'override' | 'none';
  traceId: string | null;
}

/** `POST /elements/draft`: fills a form, stores nothing. 20 per user per minute. */
export function draftElement(modelId: string, body: DraftElementBody): Promise<DraftElementResult> {
  return api.post<DraftElementResult>(`/semantic-models/${modelId}/elements/draft`, body);
}

// ------------------------------------------------------------------ words

function rateLimitMessage(err: unknown, what: string): string {
  const s = retryAfterSeconds(err);
  return `Too many ${what}. Try again in ${s ? `${s} ${s === 1 ? 'second' : 'seconds'}` : 'a minute'}.`;
}

/** Words for a check that could not run. */
export function checkErrorMessage(err: unknown): string {
  if (err instanceof ApiError && err.status === 429) return rateLimitMessage(err, 'checks');
  return writeErrorMessage(err);
}

/** Words for a failed AI draft. */
export function draftErrorMessage(err: unknown): string {
  if (err instanceof ApiError) {
    if (isTooManyRequests(err)) return rateLimitMessage(err, 'AI drafts');
    const size = contextSizeMessage(err);
    if (size) return size;
    if (err.code === 'LLM_NOT_CONFIGURED') return 'No AI provider is set up, so nothing can be drafted. An administrator can add one.';
    if (err.code === 'DRAFT_INVALID_RESPONSE') return 'The AI answered in a form Knecta could not read. Try again.';
    if ((err.status === 502 && err.kind !== 'unavailable') || err.code === 'DRAFT_FAILED') return 'The AI could not be reached for a draft. Try again.';
  }
  return err instanceof Error && err.message ? err.message : 'The draft could not be made';
}

/** Words for tables that could not be read. */
export function tablesErrorMessage(err: unknown): string {
  const source = sourceErrorMessage(err);
  if (source) return source;
  if (err instanceof ApiError) {
    if (err.status === 429) return rateLimitMessage(err, 'requests');
    if (err.status === 403) return accessSentence(err.code) ?? 'You do not have permission to read these tables.';
    if (err.code === 'CATALOG_UNAVAILABLE') return 'The tables could not be read from the data source. Check the connection, then try again.';
    if (err.code === 'SCHEMA_NOT_FOUND') return 'The data source has no such schema any more, or the connection may not read it. Choose another one.';
    if (err.code === 'TABLE_NOT_FOUND') return 'The data source has no such table any more, or the connection may not read it.';
    if (err.code === 'TABLE_IN_MODEL') return 'This table of the database is already a table of the semantic model.';
  }
  return err instanceof Error && err.message ? err.message : 'The tables could not be read';
}
