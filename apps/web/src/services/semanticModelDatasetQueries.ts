/**
 * Datasets from a query (epic #666, `docs/research/datasets-from-a-query.md`
 * section 8): test a query read-only, ask AI for a draft of one, and store
 * the dataset.
 *
 * The test and the draft store nothing. The rows a test answers are shown to
 * the person only: callers keep them in the state of the open dialog and
 * nowhere else. Nothing here caches, logs or remembers an answer.
 */
import { api, ApiError } from './api';
import { catalogFailureMessage } from './catalogFailure';
import { accessSentence, isTooManyRequests } from './errorCodes';
import type { SourceChoice } from '../types';
import type { CreateElementResult, Fragment } from './semanticModelAuthoring';
import { contextSizeMessage, retryAfterSeconds } from './semanticModelSuggestions';

// ------------------------------------------------------------------ shapes

export type QueryTestStatus = 'passed' | 'failed' | 'blocked' | 'inconclusive';
export type QueryCheckName = 'read_only' | 'tables_exist' | 'runs' | 'column_names';
export type QueryCheckOutcome = 'passed' | 'failed' | 'not_run' | 'inconclusive';

export interface QueryTestCheck {
  name: QueryCheckName;
  outcome: QueryCheckOutcome;
  /** Why, when the outcome is neither `passed` nor `not_run`. */
  code?: string;
}

/** A problem of a query. `line` and `column` count from 1. */
export interface QueryProblem {
  code: string;
  line?: number;
  column?: number;
  /** The table as the query names it. */
  table?: string;
  columnName?: string;
  /** The nearest name of the catalog. */
  suggestion?: string;
  engineCode?: string;
  /** #676, `unknown_table` of a query over several connections: why the name is no table of the model. */
  reason?: 'source_missing' | 'source_not_chosen' | 'not_a_table' | 'table_as_column' | (string & {});
}

/** #676: one table a query over several connections read on its own connection. Counts and timings, never a value. */
export interface QueryTestInput {
  sourceKey: string;
  /** `schema.table`, with the database in front where the source covers several. */
  table: string;
  rows: number;
  durationMs: number;
}

export interface QueryColumn {
  name: string;
  dataType: string;
  /** `database.schema.table`, when the engine traces the column to one table. */
  fromTable?: string;
  /** Every value of the column is `"[hidden]"`. */
  hidden?: true;
}

export interface QueryRead {
  sourceKey: string;
  database: string;
  schema: string;
  table: string;
}

export type ReadOnlySession = 'in_place' | 'not_offered' | 'not_checked';
export type ReadOnlyLogin = true | false | 'unknown';

export interface QueryTestResult {
  status: QueryTestStatus;
  checks: QueryTestCheck[];
  problems: QueryProblem[];
  columns: QueryColumn[];
  reads: QueryRead[];
  /** Only when the test passed. Shown to the person, never stored. */
  rows: unknown[][];
  rowCount: number | null;
  rowCountReason: 'timeout' | 'unavailable' | null;
  truncated: boolean;
  durationMs: number;
  readOnlyLogin: ReadOnlyLogin;
  readOnlySession: ReadOnlySession;
  /** #676, only for a query over several connections: what was read of each table, and the time of the join in Knecta. */
  inputs?: QueryTestInput[];
  joinMs?: number;
  /** #676, only for a query over several connections: the most rows one table may have; over it nothing runs. */
  inputRowCap?: number;
}

/** Most characters of a request to the AI. */
export const MAX_QUERY_REQUEST = 2000;
/** Most turns of the conversation sent along. */
export const MAX_QUERY_HISTORY = 10;
/** Most characters of one turn. */
export const MAX_QUERY_TURN = 4000;

export interface QueryDraftTurn {
  role: 'user' | 'assistant';
  text: string;
}

/** Where a query runs. One of the two, or neither for the only source of a model; both together are refused (400). */
export interface QuerySourceBody {
  /** The sources of the model the query reads; needed when the model has several. Two or more: DuckDB SQL (#676). */
  sourceKeys?: string[];
  /** #1324: one source, also a connection the model does not read yet (needs `connections:read`). Only `from-query` adds it to the model. */
  datasetSource?: SourceChoice;
}

export interface QueryDraftBody extends QuerySourceBody {
  request: string;
  /** The text in the editor, when it holds a query to change. */
  currentSql?: string;
  history?: QueryDraftTurn[];
}

export interface QueryDraftResult {
  /** Null when the AI wrote no query that passes the rules. */
  sql: string | null;
  explanation: string;
  reads: QueryRead[];
  changed: { line: number }[];
  problems: QueryProblem[];
  traceId: string | null;
}

// ------------------------------------------------------------------ calls

const base = (modelId: string) => `/semantic-models/${modelId}`;

/**
 * Run a query read-only, where `at` says. `sourceKeys` names the sources of the model the
 * query reads: needed when the model has several (422 `SOURCE_REQUIRED`
 * without it), left out with one. With two or more keys (#676) the query is
 * DuckDB SQL over `<source>.<schema>.<table>` and the answer has `inputs` and
 * `joinMs`. `datasetSource` names a connection the model does not read yet;
 * a test never adds it.
 */
export function testDatasetQuery(modelId: string, sql: string, at: QuerySourceBody = {}): Promise<QueryTestResult> {
  return api.post<QueryTestResult>(`${base(modelId)}/dataset-queries/test`, { sql, ...at });
}

export function draftDatasetQuery(modelId: string, body: QueryDraftBody): Promise<QueryDraftResult> {
  return api.post<QueryDraftResult>(`${base(modelId)}/dataset-queries/draft`, body);
}

export interface QueryDatasetBody extends QuerySourceBody {
  sql: string;
  name: string;
  /** Result columns of the query. A query declares no key, so one is required. */
  primaryKey: string[];
}

/** What the check of the new dataset found; the dataset is stored whatever it is. */
export interface QueryDatasetCheck {
  status: 'passed' | 'failed' | 'inconclusive';
  reasonCode: string | null;
  evidence: Record<string, unknown>;
}

export interface CreateQueryDatasetResult extends CreateElementResult {
  /** The dataset as it was stored: one field per result column. */
  fragment: Fragment;
  /** The check that did not pass (`KEY_NOT_UNIQUE`, `KEY_HAS_NULLS`...): the dataset is stored all the same. */
  warnings: { code: string; message: string }[];
  check: QueryDatasetCheck;
}

/**
 * Store a new dataset whose `source` is a query: `POST elements/from-query`
 * (#670). The API runs the test itself (a result the web holds is never
 * taken), stores one field per result column, then checks the dataset and
 * its key. The one place that knows the route. A connection in
 * `datasetSource` that the model lacks joins it in the same write.
 */
export function createQueryDataset(modelId: string, body: QueryDatasetBody, modelVersion: number): Promise<CreateQueryDatasetResult> {
  return api.post<CreateQueryDatasetResult>(`${base(modelId)}/elements/from-query`, body, { headers: { 'If-Match': `"${modelVersion}"` } });
}

// ------------------------------------------------------------------ messages

const codeOf = (err: unknown): string | undefined => (err instanceof ApiError ? err.code : undefined);

/** An administrator switched datasets from a query off. */
export const isQueryDatasetsOff = (err: unknown): boolean => codeOf(err) === 'QUERY_DATASETS_DISABLED';
/** The AI draft is not offered: switched off, or no AI provider is set up. */
export const isQueryDraftOff = (err: unknown): boolean => ['QUERY_DRAFT_DISABLED', 'LLM_NOT_CONFIGURED'].includes(codeOf(err) ?? '');

function tooMany(err: ApiError, what: string): string {
  const s = retryAfterSeconds(err);
  return s ? `Too many ${what}. Try again in ${s} ${s === 1 ? 'second' : 'seconds'}.` : `Too many ${what}. Try again in a minute.`;
}

/**
 * #1324: words for a connection the person chose that is not (yet) one of the
 * model; null for an error that is not about it.
 */
export function chosenConnectionMessage(err: unknown): string | null {
  if (!(err instanceof ApiError)) return null;
  const failure = catalogFailureMessage(err);
  if (failure) return failure;
  switch (err.code) {
    case 'QUERY_DATASETS_DISABLED':
    case 'QUERY_DRAFT_DISABLED':
      return null;
    case 'SOURCE_NOT_DISCOVERABLE':
      return (err.details as { reason?: string } | undefined)?.reason === 'not_tested'
        ? 'The connection you chose has not passed a test, so its tables cannot be read. Test it on the Connections page, then try again.'
        : 'Knecta cannot list the tables of the connection you chose, so a query on it cannot be checked. Choose another connection.';
    case 'SOURCE_REQUIRED':
    case 'SOURCE_NOT_FOUND':
    case 'MODEL_SOURCE_MISSING':
      return 'The connection you chose was not found, so the query cannot be run. Choose another connection.';
  }
  if (err.status === 403) return accessSentence(err.code) ?? 'You do not have the permission to read the connection you chose. Choose one the model already uses.';
  if (err.status !== 404) return null;
  return /connection/i.test(err.message)
    ? 'The connection you chose was not found. It may have been deleted. Choose another connection.'
    : 'The connection you chose or the semantic model was not found. One of them may have been deleted.';
}

function sharedMessage(err: ApiError, chosen: boolean): string | null {
  const failure = catalogFailureMessage(err);
  if (failure) return failure;
  const own = chosen ? chosenConnectionMessage(err) : null;
  if (own) return own;
  switch (err.code) {
    case 'QUERY_DATASETS_DISABLED':
      return 'Datasets from a query are switched off. An administrator can switch them on under Administration, Semantic models.';
    case 'QUERY_TOO_LONG':
      return 'The query is too long. An administrator sets the longest query under Administration, Semantic models.';
    case 'MULTI_SOURCE_NOT_SUPPORTED':
      return 'A query over several connections is not possible here. Read one connection, or ask an administrator.';
    case 'SOURCE_REQUIRED': {
      const keys = (err.details as { sourceKeys?: unknown } | undefined)?.sourceKeys;
      // Several sources and none named: the model has its connections, the request did not say which
      if (Array.isArray(keys) && keys.length > 1) return 'This model has several connections. Choose the one the query reads, then try again.';
      return 'The connection of this model was not found, so the query cannot be run.';
    }
    case 'SOURCE_NOT_FOUND':
    case 'MODEL_SOURCE_MISSING':
      return 'The connection of this model was not found, so the query cannot be run.';
    case 'SOURCE_NOT_DISCOVERABLE':
      return 'The connection of this model cannot list its tables, so a query on it cannot be checked.';
    default:
      return err.status === 404 ? 'The semantic model was not found. It may have been deleted.' : null;
  }
}

/**
 * Words for a test that got no answer. A query that fails or is refused is an
 * answer, not an error. `chosen`: the query is on a connection the person
 * chose that the model does not have (#1324), here and below.
 */
export function queryTestErrorMessage(err: unknown, chosen = false): string {
  if (!(err instanceof ApiError)) return err instanceof Error && err.message ? err.message : 'The query could not be tested';
  if (err.status === 429) return tooMany(err, 'query tests');
  return sharedMessage(err, chosen) ?? (err.message || 'The query could not be tested');
}

/** Words for a draft request that got no answer. */
export function queryDraftErrorMessage(err: unknown, chosen = false): string {
  if (!(err instanceof ApiError)) return err instanceof Error && err.message ? err.message : 'The AI could not be asked';
  const size = contextSizeMessage(err);
  if (size) return size;
  if (isTooManyRequests(err)) return tooMany(err, 'requests to the AI');
  if (err.code === 'QUERY_DRAFT_DISABLED') return 'Ask AI is switched off for queries.';
  if (err.code === 'LLM_NOT_CONFIGURED') return 'No AI provider is set up, so a query cannot be drafted.';
  if (err.code === 'DRAFT_INVALID_RESPONSE') return 'The AI answered in a form Knecta could not read. Ask again to retry.';
  if (err.code === 'CATALOG_UNAVAILABLE') return catalogFailureMessage(err) ?? 'The tables of the connection could not be read, so the AI has nothing to write a query from. Try again.';
  if ((err.status === 502 && err.kind !== 'unavailable') || err.code === 'DRAFT_FAILED') return 'The AI could not be reached. Ask again to retry.';
  return sharedMessage(err, chosen) ?? (err.message || 'The AI could not be asked');
}

/** A sentence for a reason the check of a query dataset gives, or null for a code that is not one of them. */
export function queryReasonSentence(code: string | null | undefined): string | null {
  switch (code) {
    case 'KEY_NOT_UNIQUE':
      return 'Two rows of the result have the same primary key. Choose fields that identify one row.';
    case 'KEY_HAS_NULLS':
      return 'A row of the result has no value in the primary key. Choose fields that are never empty.';
    case 'QUERY_NOT_READ_ONLY':
      return 'The query is not one SELECT that only reads.';
    case 'QUERY_TABLE_NOT_FOUND':
      return 'A table the query names was not found on the connection.';
    case 'QUERY_FAILS':
      return 'The database could not run the query.';
    case 'QUERY_COLUMN_MISSING':
      return 'A field reads a column that the result of the query does not have.';
    case 'QUERY_TYPE_MISMATCH':
      return 'The data type of a field does not fit its column in the result of the query.';
    case 'PRIMARY_KEY_REQUIRED':
      return 'A dataset from a query needs a primary key.';
    default:
      return null;
  }
}

/**
 * Words for a create that was refused. Null for an error the editors already
 * have words for (a stale model version, a schema problem with pointers).
 */
export function queryCreateErrorMessage(err: unknown, chosen = false): string | null {
  if (!(err instanceof ApiError)) return null;
  if (err.status === 429) return `${tooMany(err, 'query tests')} Nothing was saved.`;
  switch (err.code) {
    case 'ELEMENT_EXISTS':
      return 'The model already has an element with this name, or a dataset with the same query. Nothing was saved. Choose another name, or open that dataset.';
    case 'PRIMARY_KEY_REQUIRED': {
      const unknown = (err.details as { unknownColumns?: unknown } | undefined)?.unknownColumns;
      const names = Array.isArray(unknown) ? unknown.filter((n): n is string => typeof n === 'string') : [];
      return names.length > 0
        ? `The primary key names ${names.join(', ')}, which the result of the query does not have. Nothing was saved. Choose fields that are columns of the query.`
        : 'A dataset from a query needs a primary key. Nothing was saved.';
    }
    case 'QUERY_NOT_READ_ONLY':
    case 'QUERY_TABLE_NOT_FOUND':
    case 'QUERY_FAILS':
      return `${queryReasonSentence(err.code)} It did not pass its test when it ran again, so nothing was saved. Edit the query and test it.`;
    case 'CONNECTION_UNAVAILABLE':
      return 'The connection could not be reached, so the query could not be tested and nothing was saved. Try again.';
    case 'QUERY_DROPS_FIELDS': {
      const fields = (err.details as { fields?: unknown } | undefined)?.fields;
      const names = Array.isArray(fields) ? fields.filter((n): n is string => typeof n === 'string') : [];
      return `The new query no longer returns the ${names.length === 1 ? 'column' : 'columns'} of ${names.length > 0 ? names.join(', ') : 'some stored fields'}. Nothing was saved. Remove ${names.length === 1 ? 'that field' : 'those fields'} from the dataset, or keep the columns in the query.`;
    }
    default:
      return sharedMessage(err, chosen);
  }
}
