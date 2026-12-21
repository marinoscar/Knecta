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
import type { CheckStatus, ReviewStatus } from '../../../services/semanticModelElements';

/** Values a sentence can name: another metric, a column. */
export interface ReasonParams {
  /** The metric this one duplicates. */
  other?: string;
  /** The column a plain aggregate was kept on (`orders.tax_amount`). */
  field?: string;
}

type Sentence = string | ((p: ReasonParams) => string);

export const REASON_SENTENCES: Record<string, Sentence> = {
  // Metric checks (SMQ.8)
  parse_error: 'The expression does not parse.',
  column_missing: 'A column it names does not exist.',
  no_join_path: 'The datasets it uses are not joined by proven relationships.',
  aggregates_key: 'It sums a key. The total has no meaning.',
  aggregates_code: 'It averages a code. The average has no meaning.',
  plain_aggregate: (p) =>
    p.field
      ? `A plain sum of one column. Kept as the default aggregation of ${p.field} instead of a metric.`
      : 'A plain aggregate of one column. Kept as the column’s default aggregation instead of a metric.',
  duplicate: (p) => (p.other ? `Same expression as ${p.other}.` : 'Same expression as another metric.'),
  dry_run_failed: 'The dry run on the warehouse failed.',
  returns_null: 'The dry run returned no value.',
  dry_run_disabled: 'The dry run is switched off, so the result was not checked.',
  // Relationship proof (SMQ.7)
  target_not_unique: 'The target columns are not unique, so the join can repeat rows.',
  dense_integer_keys: 'Both sides are small runs of whole numbers, so matching values prove nothing.',
  no_better_than_chance: 'It matches no better than an unrelated column of the same type.',
  no_containment: 'Few values of the source are found in the target.',
  join_probe_failed: 'Joining the two tables returned no rows.',
  // Profiling and failed tables (SMQ.2, SMQ.6)
  no_rows: 'The table has no rows, so nothing could be checked.',
  query_failed: 'A query on the warehouse failed, so the check could not run.',
  permission_denied: 'Knecta may not read this table.',
  timeout: 'The warehouse did not answer in time.',
  unknown_error: 'Something went wrong; the run log has the details.',
  // Review
  referenced: 'Other elements of the model use it.',
};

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

/** Words of a check outcome. */
export const CHECK_STATUS_LABEL: Record<CheckStatus, string> = {
  passed: 'Passed',
  failed: 'Failed',
  inconclusive: 'Inconclusive',
  not_checked: 'Not checked',
};

/** Theme colour of a check outcome (always shown with its words, never alone). */
export const CHECK_STATUS_COLOR: Record<CheckStatus, 'success' | 'error' | 'warning' | 'default'> = {
  passed: 'success',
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
