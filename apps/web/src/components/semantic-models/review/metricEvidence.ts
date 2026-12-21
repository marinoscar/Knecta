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
 *                                not_plain_aggregate | not_duplicate | dry_run: passed | failed | inconclusive | not_run }
 *   evidence.dryRun            { outcome, reason?, stage?, rows?, ms? }
 *   evidence.missingColumns    names a column_missing failure found
 *   evidence.disconnected      datasets no relationship joins (no_join_path)
 *   evidence.field, .basis     the field a key or code check failed on, and why
 *   evidence.duplicateOf       the kept metric with the same expression
 *   evidence.defaultAggregation { field, aggregation }  (plain_aggregate)
 *   evidence.parseReason       the parser's short reason
 *
 * Reading is tolerant: an older list form (`[{ check, status, reasonCode }]`)
 * and a dry run with `status`/`reasonCode` are read too. Anything missing,
 * `not_run` or unknown reads "Not checked"; nothing is shown as passed that
 * the evidence does not say passed.
 */
import type { CheckStatus, ModelElement } from '../../../services/semanticModelElements';
import { reasonSentence, type ReasonParams } from './reasonSentences';

export interface MetricCheck {
  id: string;
  label: string;
  status: CheckStatus;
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
  parses: 'SQL parses',
  columns_exist: 'Every column exists',
  join_path: 'The datasets are joined by relationships of the model',
  not_key: 'Not a sum or average of a key',
  not_code: 'Not a sum or average of a code',
  not_plain_aggregate: 'Not a plain aggregate of one column',
  not_duplicate: 'Not a duplicate',
  dry_run: 'Dry run returns one value',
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
};

/** `passed`, `failed` and `inconclusive` as written; `not_run`, missing or unknown is "not checked". */
function asStatus(v: unknown): CheckStatus {
  return typeof v === 'string' && (STATUSES as string[]).includes(v) ? (v as CheckStatus) : 'not_checked';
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

/** The checks recorded on a metric, known ones first in their order. */
export function metricChecks(evidence: ModelElement['evidence']): MetricCheck[] {
  const raw = isObj(evidence) ? evidence.checks : undefined;
  const out: MetricCheck[] = [];
  const reasonOf = (id: string, status: CheckStatus, given: string | null): string | null => {
    if (status !== 'failed' && status !== 'inconclusive') return null;
    if (given) return given;
    if (id === 'dry_run') return metricDryRun(evidence)?.reasonCode ?? (status === 'failed' ? 'dry_run_failed' : null);
    return status === 'failed' ? CHECK_REASON[id] ?? null : null;
  };
  if (Array.isArray(raw)) {
    for (const c of raw) {
      if (!isObj(c)) continue;
      const id = str(c.check) ?? str(c.name) ?? str(c.id);
      if (!id) continue;
      const status = asStatus(c.status ?? c.outcome);
      out.push({ id, label: label(id), status, reasonCode: reasonOf(id, status, str(c.reasonCode)) });
    }
  } else if (isObj(raw)) {
    for (const [id, v] of Object.entries(raw)) {
      const status = isObj(v) ? asStatus(v.status ?? v.outcome) : asStatus(v);
      out.push({ id, label: label(id), status, reasonCode: reasonOf(id, status, isObj(v) ? str(v.reasonCode) : null) });
    }
  }
  const rank = (id: string) => (ORDER.includes(id) ? ORDER.indexOf(id) : ORDER.length);
  return out.sort((a, b) => rank(a.id) - rank(b.id));
}

/** Values the reason sentence of a metric can name. */
export function metricReasonParams(element: Pick<ModelElement, 'evidence'>): ReasonParams {
  const e = isObj(element.evidence) ? element.evidence : {};
  const agg = isObj(e.defaultAggregation) ? e.defaultAggregation : {};
  const columns = strings(e.missingColumns);
  const datasets = strings(e.disconnected);
  return {
    other: str(e.duplicateOf) ?? undefined,
    field: str(agg.field) ?? str(e.field) ?? str(e.defaultAggregationField) ?? undefined,
    aggregation: str(agg.aggregation) ?? undefined,
    basis: str(e.basis) ?? undefined,
    columns: columns.length > 0 ? columns : undefined,
    datasets: datasets.length > 0 ? datasets : undefined,
    detail: str(e.parseReason) ?? undefined,
  };
}

/** A dry run for reading: "Returned one value in 42 ms". */
export function dryRunText(dry: DryRun): string {
  const what = dry.rows === null || dry.rows === 1 ? 'Returned one value' : `Returned ${dry.rows.toLocaleString('en-US')} rows`;
  return dry.ms === null ? what : `${what} in ${dry.ms.toLocaleString('en-US')} ms`;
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

/** The plain sentence of a metric's verdict, or null when it passed or was not checked. */
export function metricVerdictSentence(element: Pick<ModelElement, 'reasonCode' | 'evidence' | 'checkStatus'>): string | null {
  if (element.checkStatus !== 'failed' && element.checkStatus !== 'inconclusive') return null;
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
  if (checks.length > 0) {
    const passed = checks.filter((c) => c.status === 'passed').length;
    return `Passed ${passed} of ${checks.length} checks.${returned}`;
  }
  if (element.checkStatus === 'passed') return `Passed its checks.${returned}`;
  return 'Not checked yet.';
}
