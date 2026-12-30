/**
 * The one map from a reason code to a plain sentence, shared by every review
 * screen of a semantic model: metrics (SMQ.11), datasets and fields (SMQ.12),
 * relationships (SMQ.13) and the run report (SMQ.14). Codes come from the API
 * (`semantic_model_elements.reason_code`, check results in evidence, failed
 * tables of a run report; docs/research/semantic-model-quality.md §5.6, §5.7).
 *
 * Add a code here, never a sentence in a screen. An unknown code is never
 * hidden: it reads "Reason: <code in words>".
 */
import { NO_WAREHOUSE_SENTENCE, UNITY_CATALOG_SENTENCE } from '../../../services/catalogFailure';
import { providerFaultText } from '../../../utils/providerFault';
import type { CheckStatus, ReviewStatus } from '../../../services/semanticModelElements';

/** Values a sentence can name (names and counts only, never a warehouse value). */
export interface ReasonParams {
  /** The metric this one duplicates. */
  other?: string;
  /** The `dataset.field` a check is about (`orders.tax_amount`). */
  field?: string;
  /** A plain aggregate's default aggregation: `sum`, `avg` or `count_distinct`. */
  aggregation?: string;
  /** Why a field counts as a key or a code (`primary_key`, `name`, ...). */
  basis?: string;
  /** Columns that name no field. */
  columns?: string[];
  /** Datasets no relationship joins to the others. */
  datasets?: string[];
  /** The dataset a metric measures, its rows, and those of the join (#1345). */
  dataset?: string;
  measuredRows?: number;
  joinedRows?: number;
  /** Columns that do not hold a value the metric filters on. */
  filterFields?: string[];
  /** A short parser reason. */
  detail?: string;
  /** The person can open the page of the AI providers (`useCanOpenLlmProviders`). */
  canOpenProviders?: boolean;
}

type Sentence = string | ((p: ReasonParams) => string);

/** "a, b and c". */
function list(items: string[]): string {
  if (items.length <= 1) return items.join('');
  return `${items.slice(0, -1).join(', ')} and ${items[items.length - 1]}`;
}

const KEY_BASIS: Record<string, string> = {
  primary_key: 'the primary key',
  unique_key: 'a unique key',
  foreign_key: 'a foreign key',
  referenced_key: 'the key a relationship points to',
  profiled_unique: 'unique in every profiled row',
};

const CODE_BASIS: Record<string, string> = {
  name: 'its name says it is a code',
  text_type: 'it holds text',
};

const AGGREGATION_WORD: Record<string, string> = {
  sum: 'sum',
  avg: 'average',
  count_distinct: 'distinct count',
};

/** The reason of a proof or a dry run that was not run because a dataset it needs reads a query. */
export const QUERY_DATASET_NOT_SUPPORTED_YET = 'QUERY_DATASET_NOT_SUPPORTED_YET';

export const REASON_SENTENCES: Record<string, Sentence> = {
  // Metric checks (SMQ.8)
  parse_error: (p) => (p.detail ? `The expression does not parse (${p.detail}).` : 'The expression does not parse.'),
  column_missing: (p) =>
    p.columns && p.columns.length > 0
      ? `${p.columns.length === 1 ? 'A column it names does' : 'Columns it names do'} not exist: ${list(p.columns)}.`
      : 'A column it names does not exist.',
  no_join_path: (p) =>
    p.datasets && p.datasets.length > 0
      ? `No relationship of the model joins ${list(p.datasets)} to the other tables it uses.`
      : 'The tables it uses are not joined by relationships of the model.',
  aggregates_key: (p) => {
    if (!p.field) return 'It sums a key. The total has no meaning.';
    const why = p.basis && KEY_BASIS[p.basis] ? ` (${KEY_BASIS[p.basis]})` : '';
    return `It sums or averages ${p.field}, a key${why}. The result has no meaning.`;
  },
  aggregates_code: (p) => {
    if (!p.field) return 'It averages a code. The average has no meaning.';
    const why = p.basis && CODE_BASIS[p.basis] ? ` (${CODE_BASIS[p.basis]})` : '';
    return `It sums or averages ${p.field}, a code${why}. The result has no meaning.`;
  },
  plain_aggregate: (p) => {
    const word = p.aggregation ? AGGREGATION_WORD[p.aggregation] : undefined;
    if (p.field && word) return `A plain ${word} of one column. Kept as the default aggregation of ${p.field} instead of a metric.`;
    if (p.field) return `A plain aggregate of one column (${p.field}). Not kept as a metric.`;
    return 'A plain aggregate of one column. Kept as the column’s default aggregation instead of a metric.';
  },
  // The same finding on a metric a person wrote: it stays a metric, so it is only said (#625)
  plain_aggregate_warning: (p) => {
    const word = p.aggregation === 'sum' ? 'total' : (p.aggregation && AGGREGATION_WORD[p.aggregation]) || 'aggregate';
    return `This is a plain ${word} of one column${p.field ? ` (${p.field})` : ''}. Knecta can work it out without a metric.`;
  },
  duplicate: (p) => (p.other ? `Same expression as ${p.other}.` : 'Same expression as another metric.'),
  dry_run_failed: 'The dry run on the warehouse failed.',
  returns_null: 'The dry run returned no value.',
  // Checks that count rows after the dry run (#1345)
  fan_out: (p) =>
    p.dataset && p.measuredRows !== undefined && p.joinedRows !== undefined
      ? `Its joins repeat rows of ${p.dataset}: ${p.measuredRows.toLocaleString('en-US')} rows become ${p.joinedRows.toLocaleString('en-US')}, so the result is too high or skewed.`
      : 'Its joins repeat rows, so the result is too high or skewed.',
  filter_value_unknown: (p) =>
    p.filterFields && p.filterFields.length > 0
      ? `It filters on a value that is not in the data (${list(p.filterFields)}). Check the spelling before you accept it.`
      : 'It filters on a value that is not in the data. Check the spelling before you accept it.',
  fan_out_not_checked: 'It runs, but Knecta could not count whether its joins repeat rows.',
  filter_values_not_checked: 'It runs, but Knecta could not look up whether the values it filters on are in the data.',
  dry_run_disabled: 'The dry run is switched off, so the result was not checked.',
  dry_run_unavailable: 'No warehouse connection was available for the dry run, so the result was not checked.',
  dry_run_not_built: 'The dry-run query could not be built from the model, so the result was not checked.',
  dry_run_error: 'The warehouse did not answer the dry run (a timeout or a permission error), so the result was not checked.',
  // Relationship proof (SMQ.7)
  target_not_unique: 'The target columns are not unique, so the join can repeat rows.',
  dense_integer_keys: 'Both sides are small runs of whole numbers, so matching values prove nothing.',
  no_better_than_chance: 'It matches no better than an unrelated column of the same type.',
  no_containment: 'Few values of the source are found in the target.',
  join_probe_failed: 'Joining the two tables returned no rows.',
  // The codes prove_relationships records (SMQ.7, prove-relationship.ts; SMQ.13)
  join_empty: 'Joining the two tables returned no rows.',
  low_containment: 'Fewer than half of the source values are found in the target.',
  no_decoy_columns: 'The target has no other column of the same type to compare against, and neither a declared key nor the column names support the join.',
  unsupported_engine: 'The proof cannot run on this type of database.',
  // A relationship proof or a metric dry run that touches a dataset from a query (epic #666): not run, never a pass
  [QUERY_DATASET_NOT_SUPPORTED_YET]: 'Not checked yet: one of its tables comes from a query. Knecta cannot prove this yet.',
  // A draft relationship of a dataset that is not stored yet (#624)
  no_table: 'The source of the new table does not name a table of the database.',
  SOURCE_NOT_FOUND: 'The table of the database behind the new table was not found on the data source.',
  // Profiling and failed tables (SMQ.2, SMQ.6)
  no_rows: 'The table has no rows, so nothing could be checked.',
  query_failed: 'A query on the warehouse failed, so the check could not run.',
  permission_denied: 'Knecta may not read this table.',
  timeout: 'The warehouse did not answer in time.',
  unknown_error: 'Something went wrong; the run log has the details.',
  // Failed tables and the metrics answer of a run report (SMQ.2, SMQ.8; shown by SMQ.14)
  // Also the schema drift code for a schema or table the catalog did not list (SMQ.16)
  discovery_failed: 'Reading from the warehouse failed, so it could not be checked.',
  // The two failures of a catalog read with a remedy of their own (#1344)
  no_warehouse: NO_WAREHOUSE_SENTENCE,
  unity_catalog_required: UNITY_CATALOG_SENTENCE,
  llm_error: 'The model call failed (a provider error or a timeout).',
  llm_key_refused: ({ canOpenProviders }) => providerFaultText('llm_key_refused', canOpenProviders) ?? '',
  invalid_response: 'The model did not answer in the expected shape, even after one retry.',
  // Fields (SMQ.6, SMQ.12)
  all_empty: 'The column is empty in every profiled row.',
  not_described: 'The model gave no description for this column.',
  // Domain suggestion (SMQ.19): why the step did not run; `llm_error` and `invalid_response` above are its fallback reasons
  domains_disabled: 'Domain suggestions are switched off in the settings.',
  fewer_than_two_datasets: 'The model has fewer than two tables, so there is nothing to group.',
  nothing_to_assign: 'Every table of the run already had a domain.',
  model_has_no_domains: 'The model has no domains yet, so the new tables were left unassigned.',
  // A model over several connections (#645, #647)
  cross_source_metric: 'Uses tables of several connections, so it cannot be tested.',
  source_unknown: 'The model does not say which of its connections this table is in, so it could not be checked.',
  other_source: 'The table is on another connection, so it was not checked.',
  // A dataset whose source is a query, read by a proof, a dry run, a regeneration or the value index (#673)
  QUERY_NOT_READ_ONLY: 'Not checked: the stored query is not read-only. Edit the query.',
  query_not_read_only: 'The stored query is not read-only, so nothing was sent to the database. Edit the query.',
  query_table_missing: 'The query reads a table that no longer exists.',
  query_column_missing: 'The query names a column that no longer exists.',
  query_fails: 'The database refused the query.',
  query_table_not_in_model: 'The query reads a table outside the connections of the model, so nothing was sent to the database.',
  query_not_read: 'The query could not be read.',
  query_not_supported: 'This type of connection runs no table query.',
  multi_source_not_supported: 'The query reads tables of several connections, which Knecta cannot run yet.',
  source_unresolved: 'The connection of the query is not one of the connections of the model.',
  engine_not_supported: 'This type of connection runs no table query.',
  not_supported: 'The connection cannot run the query.',
  connection_unavailable: 'The connection did not answer.',
  connection_access_required: 'Not checked: you have no access to its connection.',
  // #676: a proof or a dry run over a dataset whose query reads several connections; nothing ran over a part of the rows or an inexact copy
  input_too_large: 'A table it uses has a query over several connections, and a table that query reads has more rows than Knecta reads. Nothing ran, so it was not checked.',
  input_type_not_supported:
    'A table it uses has a query over several connections, and a column of a table that query reads has a type or a value that Knecta cannot carry exactly into the join. Nothing was joined, so it was not checked. Leave the column out of the query, or create a view in that database that casts it.',
  // Review
  referenced: 'Other elements of the model use it.',
};

/** Reasons that read differently for a query than for a table: there is no one table to name. */
const QUERY_SENTENCES: Record<string, string> = {
  timeout: 'The database did not answer the query in time.',
  permission_denied: 'The login of a connection can no longer read a table of the query, or cannot tell whether it exists.',
  discovery_failed: 'Its tables could not be listed, so it is not known whether one is gone.',
  source_unknown: 'The model does not say which of its connections the query runs on.',
  // #676: a query over several connections; nothing is compared over a part of the rows
  input_too_large: 'A table the query reads has more rows than Knecta reads for a query over several connections.',
  // Nothing was joined. A cast in the query does not help: the table is read before the query runs
  input_type_not_supported:
    'A column of a table the query reads has a type or a value that Knecta cannot carry exactly into the join of a query over several connections. Leave the column out of the query, or create a view in that database that casts it.',
};

/** Reasons a person settles by changing the query, so "Edit query" is offered beside them. */
const QUERY_EDIT_REASONS = new Set([
  'QUERY_NOT_READ_ONLY',
  'query_not_read_only',
  'query_table_missing',
  'query_column_missing',
  'query_fails',
  'query_table_not_in_model',
  'multi_source_not_supported',
  'source_unresolved',
  // The column is left out of the query, or the query reads a view that casts it
  'input_type_not_supported',
]);

export const queryReasonNeedsEdit = (code: string | null | undefined): boolean => !!code && QUERY_EDIT_REASONS.has(code);

/**
 * Why a query dataset was not checked (schema changes, #673): what was not
 * done, then why. Never empty: a dataset that was not compared never reads
 * as unchanged.
 */
export function queryNotCheckedSentence(code: string | null | undefined): string {
  if (!code) return 'Not checked: the query could not be read.';
  const known = QUERY_SENTENCES[code] ?? REASON_SENTENCES[code];
  if (typeof known !== 'string') return `Not checked. Reason: ${words(code).toLowerCase()}.`;
  if (known.startsWith('Not checked')) return known;
  // A name keeps its capital
  return `Not checked: ${known.startsWith('Knecta') ? known : `${known.charAt(0).toLowerCase()}${known.slice(1)}`}`;
}

/** Why a query dataset could not be generated again, or read: the same reasons without "Not checked". */
export function queryReasonSentence(code: string | null | undefined, params: ReasonParams = {}): string | null {
  if (!code) return null;
  return QUERY_SENTENCES[code] ?? reasonSentence(code, params);
}

/** "aggregates_key" → "Aggregates key". */
function words(code: string): string {
  const w = code.replace(/[_-]+/g, ' ').trim();
  return w ? w.charAt(0).toUpperCase() + w.slice(1) : code;
}

/** The sentence for a reason code. Null for no code. */
export function reasonSentence(code: string | null | undefined, params: ReasonParams = {}): string | null {
  if (!code) return null;
  const s = REASON_SENTENCES[code];
  if (s === undefined) return `Reason: ${words(code)}.`;
  return typeof s === 'function' ? s(params) : s;
}

/** The outcome of one check inside a metric's evidence. `warning` counts as passed and is said (#620). */
export type CheckOutcomeStatus = CheckStatus | 'warning';

/** Words of a check outcome. */
export const CHECK_STATUS_LABEL: Record<CheckOutcomeStatus, string> = {
  passed: 'Passed',
  warning: 'Warning',
  failed: 'Failed',
  inconclusive: 'Inconclusive',
  not_checked: 'Not checked',
};

/** Theme colour of a check outcome (always shown with its words, never alone). */
export const CHECK_STATUS_COLOR: Record<CheckOutcomeStatus, 'success' | 'error' | 'warning' | 'default'> = {
  passed: 'success',
  warning: 'warning',
  failed: 'error',
  inconclusive: 'warning',
  not_checked: 'default',
};

export type ReviewChip = { label: string; color: 'success' | 'error' | 'warning' | 'default' };

/**
 * The status of an element as a reviewer reads it: "Accepted", "Needs
 * review", "Rejected by checks" (rejected with a failed check) or "Rejected"
 * (a person rejected it).
 */
export function reviewChip(reviewStatus: ReviewStatus, checkStatus: CheckStatus): ReviewChip {
  if (reviewStatus === 'accepted') return { label: 'Accepted', color: 'success' };
  if (reviewStatus === 'rejected') return checkStatus === 'failed' ? { label: 'Rejected by checks', color: 'error' } : { label: 'Rejected', color: 'default' };
  return { label: 'Needs review', color: 'warning' };
}
