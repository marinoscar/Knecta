/**
 * Reads the evidence of a metric element (SMQ.8 writes it, SMQ.11 shows it).
 * Pure: no React, no API.
 *
 * Shape read (docs/research/semantic-model-quality.md §5.6; the API stores
 * counts and check outcomes, never a warehouse row):
 *
 *   evidence.checks   [{ check, status, reasonCode? }]  or  { <check>: status | { status, reasonCode? } }
 *   evidence.dryRun   { status, value?, reasonCode? }   (the single value the dry run returned)
 *   evidence.duplicateOf               the metric with the same expression
 *   evidence.defaultAggregationField   the column a plain aggregate was kept on
 *
 * Anything missing reads as "not checked"; nothing is ever shown as passed
 * that the evidence does not say passed.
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
  /** The value returned, as stored (a number or its text). */
  value: number | string | null;
  reasonCode: string | null;
}

/** The checks of a metric, in the order a reader goes through them. */
export const METRIC_CHECK_LABELS: Record<string, string> = {
  parses: 'SQL parses',
  columns_exist: 'Every column exists',
  join_path: 'The datasets are joined by proven relationships',
  not_key: 'Not a sum or average of a key',
  not_code: 'Not a sum or average of a code',
  not_plain_aggregate: 'Not a plain aggregate of one column',
  not_duplicate: 'Not a duplicate',
  dry_run: 'Dry run returns one value',
};
const ORDER = Object.keys(METRIC_CHECK_LABELS);

const STATUSES: CheckStatus[] = ['passed', 'failed', 'inconclusive', 'not_checked'];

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

/** The checks recorded on a metric, known ones first in their order. */
export function metricChecks(evidence: ModelElement['evidence']): MetricCheck[] {
  const raw = isObj(evidence) ? evidence.checks : undefined;
  const out: MetricCheck[] = [];
  if (Array.isArray(raw)) {
    for (const c of raw) {
      if (!isObj(c)) continue;
      const id = str(c.check) ?? str(c.name) ?? str(c.id);
      if (!id) continue;
      out.push({ id, label: label(id), status: asStatus(c.status), reasonCode: str(c.reasonCode) });
    }
  } else if (isObj(raw)) {
    for (const [id, v] of Object.entries(raw)) {
      const status = isObj(v) ? asStatus(v.status) : asStatus(v);
      out.push({ id, label: label(id), status, reasonCode: isObj(v) ? str(v.reasonCode) : null });
    }
  }
  const rank = (id: string) => (ORDER.includes(id) ? ORDER.indexOf(id) : ORDER.length);
  return out.sort((a, b) => rank(a.id) - rank(b.id));
}

/** The dry run of a metric, or null when none was recorded. */
export function metricDryRun(evidence: ModelElement['evidence']): DryRun | null {
  const d = isObj(evidence) ? evidence.dryRun : undefined;
  if (!isObj(d)) return null;
  const value = typeof d.value === 'number' || typeof d.value === 'string' ? d.value : null;
  return { status: asStatus(d.status), value, reasonCode: str(d.reasonCode) };
}

/** Values the reason sentence of a metric can name. */
export function metricReasonParams(element: Pick<ModelElement, 'evidence'>): ReasonParams {
  const e = isObj(element.evidence) ? element.evidence : {};
  return { other: str(e.duplicateOf) ?? undefined, field: str(e.defaultAggregationField) ?? undefined };
}

/** A dry-run value for reading: 4821330.5 → "4,821,330.5". */
export function formatValue(value: number | string | null): string {
  if (value === null) return 'No value';
  if (typeof value === 'number') return value.toLocaleString('en-US', { maximumFractionDigits: 4 });
  const n = Number(value);
  return value.trim() !== '' && Number.isFinite(n) ? n.toLocaleString('en-US', { maximumFractionDigits: 4 }) : value;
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

/** The Evidence cell of a metric row: "Passed 5 of 5 checks. Returned 86.42", or the reason. */
export function metricEvidenceText(element: Pick<ModelElement, 'reasonCode' | 'evidence' | 'checkStatus'>): string {
  const verdict = metricVerdictSentence(element);
  if (verdict) return verdict;
  const checks = metricChecks(element.evidence);
  const dry = metricDryRun(element.evidence);
  const returned = dry && dry.status === 'passed' ? ` Returned ${formatValue(dry.value)}` : '';
  if (checks.length > 0) {
    const passed = checks.filter((c) => c.status === 'passed').length;
    return `Passed ${passed} of ${checks.length} checks.${returned}`;
  }
  if (element.checkStatus === 'passed') return `Passed its checks.${returned}`;
  return 'Not checked yet.';
}
