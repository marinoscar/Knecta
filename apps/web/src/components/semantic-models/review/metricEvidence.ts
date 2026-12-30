/**
 * Reads the evidence of a metric element (SMQ.8 writes it, SMQ.11 shows it).
 * Pure: no React, no API.
 *
 * Shape written by the API (`check_metrics`, apps/api/src/semantic-models/
 * agent/metrics/metric-checks.ts, `MetricEvidence`; stored on the element by
 * elements/metric-elements.ts). It holds check outcomes, `dataset.field`
 * names, counts and timings: never a warehouse value.
 *
 *   evidence.checks            { parses | columns_exist | join_path | not_key | not_code |
 *                                not_plain_aggregate | not_duplicate | dry_run | fan_out | filter_values: passed | failed | inconclusive | not_run | warning }
 *                              `warning` (#620): a plain aggregate a person wrote; it counts as passed and is said
 *   evidence.dryRun            { outcome, reason?, stage?, rows?, ms? }
 *   evidence.fanOut            { outcome, reason?, dataset?, measuredRows?, joinedRows?, ms? } (#1345)
 *   evidence.filterValues      { outcome, reason?, checked, unknown, fields?, notChecked?, ms? }: counts, never a value (#1345)
 *   evidence.missingColumns    names a column_missing failure found
 *   evidence.disconnected      datasets no relationship joins (no_join_path)
 *   evidence.field, .basis     the field a key or code check failed on, and why
 *   evidence.duplicateOf       the kept metric with the same expression
 *   evidence.defaultAggregation { field, aggregation }  (plain_aggregate)
 *   evidence.parseReason       the parser's short reason
 *   evidence.earlierDryRunFailed  true when a recheck could not run its dry run, so the earlier failure stands (#563)
 *   evidence.repaired          true when the formula was corrected for the data source (#563)
 *
 * Reading is tolerant: an older list form (`[{ check, status, reasonCode }]`)
 * and a dry run with `status`/`reasonCode` are read too. Anything missing,
 * `not_run` or unknown reads "Not checked"; nothing is shown as passed that
 * the evidence does not say passed.
 */
import type { CheckStatus, ModelElement } from '../../../services/semanticModelElements';
import { QUERY_DATASET_NOT_SUPPORTED_YET, reasonSentence, type CheckOutcomeStatus, type ReasonParams } from './reasonSentences';

export interface MetricCheck {
  id: string;
  label: string;
  status: CheckOutcomeStatus;
  reasonCode: string | null;
}

export interface DryRun {
  status: CheckStatus;
  /** Reason code of a failed or inconclusive dry run (a key of the reason sentences). */
  reasonCode: string | null;
  /** Rows the dry run returned (the metric query returns one). */
  rows: number | null;
  /** How long it took, in milliseconds. */
  ms: number | null;
}

/** The checks of a metric, in the order a reader goes through them. */
export const METRIC_CHECK_LABELS: Record<string, string> = {
  parses: 'Formula parses',
  columns_exist: 'Columns exist',
  join_path: 'Join path declared',
  not_key: 'Not a sum or average of a key',
  not_code: 'Not a sum or average of a code',
  not_plain_aggregate: 'Not a plain aggregate of one column',
  not_duplicate: 'Not a duplicate',
  dry_run: 'Dry run on the warehouse',
  fan_out: 'Joins repeat no rows',
  filter_values: 'Filter values exist in the data',
};
const ORDER = Object.keys(METRIC_CHECK_LABELS);

const STATUSES: CheckStatus[] = ['passed', 'failed', 'inconclusive', 'not_checked'];

/** The reason code of each check when it fails (the API's `CHECK_REASON`). */
export const CHECK_REASON: Record<string, string> = {
  parses: 'parse_error',
  columns_exist: 'column_missing',
  join_path: 'no_join_path',
  not_key: 'aggregates_key',
  not_code: 'aggregates_code',
  not_plain_aggregate: 'plain_aggregate',
  not_duplicate: 'duplicate',
  fan_out: 'fan_out',
};

/** The reason code of a check that ended `inconclusive` (#1345). */
const INCONCLUSIVE_REASON: Record<string, string> = { fan_out: 'fan_out_not_checked', filter_values: 'filter_values_not_checked' };

/** `passed`, `failed` and `inconclusive` as written; `not_run`, missing or unknown is "not checked". */
function asStatus(v: unknown): CheckStatus {
  return typeof v === 'string' && (STATUSES as string[]).includes(v) ? (v as CheckStatus) : 'not_checked';
}

/** The outcome of one check: as `asStatus`, plus `warning`. */
function asOutcome(v: unknown): CheckOutcomeStatus {
  return v === 'warning' ? 'warning' : asStatus(v);
}

function isObj(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

function label(id: string): string {
  if (METRIC_CHECK_LABELS[id]) return METRIC_CHECK_LABELS[id];
  const w = id.replace(/[_-]+/g, ' ').trim();
  return w ? w.charAt(0).toUpperCase() + w.slice(1) : id;
}

function str(v: unknown): string | null {
  return typeof v === 'string' && v !== '' ? v : null;
}

/** "a, b and c". */
function joinNames(names: string[]): string {
  return names.length <= 1 ? names.join('') : `${names.slice(0, -1).join(', ')} and ${names[names.length - 1]}`;
}

function num(v: unknown): number | null {
  return typeof v === 'number' && Number.isFinite(v) ? v : null;
}

function strings(v: unknown): string[] {
  return Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string' && x !== '') : [];
}

/** A dry-run reason as a reason code: an empty result reads as "returned no value", a failed query as "the dry run failed". */
function dryRunReasonCode(reason: string | null, status: CheckStatus): string | null {
  if (reason === 'no_rows' || reason === 'returns_null') return 'returns_null';
  if (reason === 'query_failed') return 'dry_run_failed';
  if (reason) return reason;
  return status === 'failed' ? 'dry_run_failed' : null;
}

/** The dry run of a metric, or null when none was recorded. */
export function metricDryRun(evidence: ModelElement['evidence']): DryRun | null {
  const d = isObj(evidence) ? evidence.dryRun : undefined;
  if (!isObj(d)) return null;
  const status = asStatus(d.outcome ?? d.status);
  return {
    status,
    reasonCode: status === 'failed' || status === 'inconclusive' ? dryRunReasonCode(str(d.reason) ?? str(d.reasonCode), status) : null,
    rows: num(d.rows),
    ms: num(d.ms),
  };
}

/** The dry run did not run because a dataset the metric uses comes from a query (epic #666): not checked, never a pass. */
export function dryRunWaitsForQuery(evidence: ModelElement['evidence'], reasonCode?: string | null): boolean {
  if (reasonCode === QUERY_DATASET_NOT_SUPPORTED_YET) return true;
  const d = isObj(evidence) ? evidence.dryRun : undefined;
  return isObj(d) && (d.reason === QUERY_DATASET_NOT_SUPPORTED_YET || d.reasonCode === QUERY_DATASET_NOT_SUPPORTED_YET);
}

/** The checks recorded on a metric, known ones first in their order. */
export function metricChecks(evidence: ModelElement['evidence']): MetricCheck[] {
  const raw = isObj(evidence) ? evidence.checks : undefined;
  const out: MetricCheck[] = [];
  const reasonOf = (id: string, status: CheckOutcomeStatus, given: string | null): string | null => {
    if (status === 'warning') return `${given ?? CHECK_REASON[id] ?? id}_warning`;
    if (status !== 'failed' && status !== 'inconclusive') return null;
    if (given) return given;
    if (id === 'dry_run') return metricDryRun(evidence)?.reasonCode ?? (status === 'failed' ? 'dry_run_failed' : null);
    if (id === 'filter_values' && metricFilterFields(evidence).length > 0) return 'filter_value_unknown';
    return (status === 'failed' ? CHECK_REASON : INCONCLUSIVE_REASON)[id] ?? null;
  };
  if (Array.isArray(raw)) {
    for (const c of raw) {
      if (!isObj(c)) continue;
      const id = str(c.check) ?? str(c.name) ?? str(c.id);
      if (!id) continue;
      const status = asOutcome(c.status ?? c.outcome);
      out.push({ id, label: label(id), status, reasonCode: reasonOf(id, status, str(c.reasonCode)) });
    }
  } else if (isObj(raw)) {
    for (const [id, v] of Object.entries(raw)) {
      const status = isObj(v) ? asOutcome(v.status ?? v.outcome) : asOutcome(v);
      out.push({ id, label: label(id), status, reasonCode: reasonOf(id, status, isObj(v) ? str(v.reasonCode) : null) });
    }
  }
  const rank = (id: string) => (ORDER.includes(id) ? ORDER.indexOf(id) : ORDER.length);
  return out.sort((a, b) => rank(a.id) - rank(b.id));
}

/** Every check by name, in order: one the evidence does not hold is "not checked" (#625). */
export function allMetricChecks(evidence: ModelElement['evidence']): MetricCheck[] {
  const recorded = metricChecks(evidence);
  const known = ORDER.map((id): MetricCheck => recorded.find((c) => c.id === id) ?? { id, label: label(id), status: 'not_checked', reasonCode: null });
  return [...known, ...recorded.filter((c) => !ORDER.includes(c.id))];
}

/** How many checks passed; a warning does not fail a metric, so it counts. */
export function passedChecks(checks: MetricCheck[]): number {
  return checks.filter((c) => c.status === 'passed' || c.status === 'warning').length;
}

/** What a check of the list found, in a sentence: names, counts and timings, never a value. Null when nothing ran. */
export function metricCheckDetail(check: MetricCheck, evidence: ModelElement['evidence'], elementReason?: string | null): string | null {
  // The dry run was left out because a dataset reads a query: said whether the API put the reason on the check or on the element
  if (check.id === 'dry_run' && check.status !== 'passed' && dryRunWaitsForQuery(evidence, check.reasonCode ?? elementReason)) {
    return reasonSentence(QUERY_DATASET_NOT_SUPPORTED_YET);
  }
  if (check.status === 'not_checked') return null;
  if (check.status !== 'passed') return reasonSentence(check.reasonCode, metricReasonParams({ evidence }));
  const used = strings(isObj(evidence) ? evidence.datasetsUsed : undefined);
  switch (check.id) {
    case 'parses':
      return 'Read as ANSI SQL.';
    case 'columns_exist':
      return used.length > 0 ? `Every column is a field of ${joinNames(used)}.` : 'Every column is a field of the model.';
    case 'join_path':
      if (used.length === 0) return null;
      return used.length > 1 ? `Relationships of the model join ${joinNames(used)}.` : 'One dataset, so no join is needed.';
    case 'not_key':
      return 'No key is summed or averaged.';
    case 'not_code':
      return 'No code is summed or averaged.';
    case 'not_plain_aggregate':
      return 'More than an aggregate of one column.';
    case 'not_duplicate':
      return 'No other metric has this formula.';
    case 'dry_run': {
      const ms = metricDryRun(evidence)?.ms ?? null;
      const time = ms === null ? '' : ms < 1000 ? ` in ${ms.toLocaleString('en-US')} ms` : ` in ${(ms / 1000).toLocaleString('en-US', { maximumFractionDigits: 1 })} s`;
      return `Ran read-only${time}. The result is not shown.`;
    }
    case 'fan_out':
      if (used.length === 1) return 'One dataset, so no row is repeated.';
      return used.length > 1 ? `The joins repeat no row of ${str(isObj(evidence) && isObj(evidence.fanOut) ? evidence.fanOut.dataset : null) ?? 'the data it measures'}.` : null;
    case 'filter_values': {
      const found = isObj(evidence) && isObj(evidence.filterValues) ? evidence.filterValues : null;
      if (!found) return 'It filters on no text value.';
      const left = num(found.notChecked) ?? 0;
      return `Every value it filters on is in the data${left > 0 ? `, except ${left} not looked up` : ''}.`;
    }
    default:
      return null;
  }
}

/** Values the reason sentence of a metric can name. */
export function metricReasonParams(element: Pick<ModelElement, 'evidence'>): ReasonParams {
  const e = isObj(element.evidence) ? element.evidence : {};
  const agg = isObj(e.defaultAggregation) ? e.defaultAggregation : {};
  const columns = strings(e.missingColumns);
  const datasets = strings(e.disconnected);
  const fanOut = isObj(e.fanOut) ? e.fanOut : {};
  const filterFields = metricFilterFields(e);
  return {
    other: str(e.duplicateOf) ?? undefined,
    field: str(agg.field) ?? str(e.field) ?? str(e.defaultAggregationField) ?? undefined,
    aggregation: str(agg.aggregation) ?? undefined,
    basis: str(e.basis) ?? undefined,
    columns: columns.length > 0 ? columns : undefined,
    datasets: datasets.length > 0 ? datasets : undefined,
    detail: str(e.parseReason) ?? undefined,
    dataset: str(fanOut.dataset) ?? undefined,
    measuredRows: num(fanOut.measuredRows) ?? undefined,
    joinedRows: num(fanOut.joinedRows) ?? undefined,
    filterFields: filterFields.length > 0 ? filterFields : undefined,
  };
}

/** A dry run for reading: "Returned one value in 42 ms". */
export function dryRunText(dry: DryRun): string {
  const what = dry.rows === null || dry.rows === 1 ? 'Returned one value' : `Returned ${dry.rows.toLocaleString('en-US')} rows`;
  return dry.ms === null ? what : `${what} in ${dry.ms.toLocaleString('en-US')} ms`;
}

/** The columns that do not hold a value the formula filters on (`dataset.field`). */
export function metricFilterFields(evidence: unknown): string[] {
  const found = isObj(evidence) && isObj(evidence.filterValues) ? evidence.filterValues : {};
  return strings(found.fields);
}

/** The reason code that explains the metric's check status: the row's own, else the first check that did not pass. */
export function metricReasonCode(element: Pick<ModelElement, 'reasonCode' | 'evidence' | 'checkStatus'>): string | null {
  if (element.reasonCode) return element.reasonCode;
  const want: CheckStatus = element.checkStatus === 'inconclusive' ? 'inconclusive' : 'failed';
  const check = metricChecks(element.evidence).find((c) => c.status === want && c.reasonCode);
  if (check) return check.reasonCode;
  const dry = metricDryRun(element.evidence);
  return dry && dry.status === want ? dry.reasonCode : null;
}

/**
 * #563: the formula failed its dry run on the data source. The API refuses to
 * accept or restore such a metric (409 `METRIC_DOES_NOT_RUN`).
 */
export function metricDoesNotRun(element: Pick<ModelElement, 'reasonCode' | 'evidence' | 'checkStatus'>): boolean {
  return element.checkStatus === 'failed' && metricReasonCode(element) === 'dry_run_failed';
}

/** A recheck did not reach a dry run: the metric stays failed because of the earlier one. */
function earlierDryRunFailed(element: Pick<ModelElement, 'reasonCode' | 'evidence' | 'checkStatus'>): boolean {
  return metricDoesNotRun(element) && isObj(element.evidence) && element.evidence.earlierDryRunFailed === true;
}

/** The formula was corrected so that it runs on the data source. */
export function metricRepaired(evidence: ModelElement['evidence']): boolean {
  return isObj(evidence) && evidence.repaired === true;
}

export const REPAIRED_TEXT = 'Formula corrected for the data source';

/** What "Check again" found, for the toast. `before` is the metric as it was. */
export function recheckMessage(before: ModelElement, after: ModelElement): { text: string; severity: 'success' | 'warning' | 'info' } {
  const { name } = after;
  if (after.checkStatus === 'passed') {
    const corrected = after.summary.expression !== before.summary.expression ? ` ${REPAIRED_TEXT}.` : '';
    return { text: `${name} passed its checks and runs on the data source.${corrected}`, severity: 'success' };
  }
  if (earlierDryRunFailed(after)) {
    const stands = 'Its earlier dry run failed, so it still cannot be used.';
    const failed = metricChecks(after.evidence).find((c) => c.id !== 'dry_run' && c.status === 'failed');
    if (failed) {
      const why = reasonSentence(failed.reasonCode, metricReasonParams(after)) ?? `This check failed: ${failed.label}.`;
      return { text: `${name} did not pass. ${why} ${stands}`, severity: 'warning' };
    }
    const why = reasonSentence(metricDryRun(after.evidence)?.reasonCode ?? metricChecks(after.evidence).find((c) => c.status === 'inconclusive')?.reasonCode);
    return { text: `The check of ${name} could not run now.${why ? ` ${why}` : ''} ${stands}`, severity: 'warning' };
  }
  if (metricDoesNotRun(after)) return { text: `${name} still does not run on the data source.`, severity: 'warning' };
  if (after.checkStatus === 'failed') return { text: `${name} did not pass. ${metricVerdictSentence(after)}`, severity: 'warning' };
  const why = reasonSentence(metricReasonCode(after), metricReasonParams(after));
  return { text: `The check of ${name} could not run.${why ? ` ${why}` : ''}`, severity: 'info' };
}

/** The plain sentence of a metric's verdict, or null when it passed or was not checked. One over several connections says why it cannot be. */
export function metricVerdictSentence(element: Pick<ModelElement, 'reasonCode' | 'evidence' | 'checkStatus'>): string | null {
  if (element.checkStatus === 'not_checked' && element.reasonCode === 'cross_source_metric') return reasonSentence(element.reasonCode);
  if (element.checkStatus !== 'failed' && element.checkStatus !== 'inconclusive') return null;
  if (earlierDryRunFailed(element)) return 'An earlier dry run on the warehouse failed, and no dry run has passed since.';
  if (element.checkStatus === 'inconclusive' && dryRunWaitsForQuery(element.evidence, element.reasonCode)) return reasonSentence(QUERY_DATASET_NOT_SUPPORTED_YET);
  const sentence = reasonSentence(metricReasonCode(element), metricReasonParams(element));
  if (element.checkStatus === 'inconclusive') return sentence ? `A check could not run. ${sentence}` : 'A check could not run.';
  return sentence ?? 'A check failed.';
}

/** The Evidence cell of a metric row: "Passed 8 of 8 checks. Dry run returned one value", or the reason. */
export function metricEvidenceText(element: Pick<ModelElement, 'reasonCode' | 'evidence' | 'checkStatus'>): string {
  const verdict = metricVerdictSentence(element);
  if (verdict) return verdict;
  const checks = metricChecks(element.evidence);
  const dry = metricDryRun(element.evidence);
  const returned = dry && dry.status === 'passed' ? ' Dry run returned one value.' : '';
  const repaired = element.checkStatus === 'passed' && metricRepaired(element.evidence) ? ` ${REPAIRED_TEXT}.` : '';
  if (checks.length > 0) {
    const warnings = checks.filter((c) => c.status === 'warning').map((c) => ` ${reasonSentence(c.reasonCode, metricReasonParams(element))}`);
    return `Passed ${passedChecks(checks)} of ${checks.length} checks.${returned}${repaired}${warnings.join('')}`;
  }
  if (element.checkStatus === 'passed') return `Passed its checks.${returned}${repaired}`;
  return 'Not checked yet.';
}
