/**
 * #563: what "Check again" needs from a stored metric. Pure: no database, no
 * logging.
 *
 * A stored metric becomes a `ProposedMetric` again, so the checks of
 * generation (`checkMetric`: portable form, static checks, dry run) run on it
 * with the same reason codes. The formula checked is the one the Data Agent
 * uses on this warehouse: its dialect, then ANSI SQL, then the first one.
 */
import type { MetricCheckContext, MetricOutcome, ProposedMetric } from '../agent/metrics/metric-checks';
import { checkMetricStatic } from '../agent/metrics/metric-checks';
import { portableMetricExpression } from '../agent/metrics/portable-expression';
import { osiDialectForDatabaseType } from '../../ontologies/utils/graph-v2.util';
import type { OSIRelationship } from '../agent/osi/types';
import { definitionOf, extractElements } from './element-document';
import { documentDatasets } from './relationship-recheck';
import { sourceColumnsOf, withSourceColumns } from './source-columns';

type Obj = Record<string, any>;

const isObj = (v: unknown): v is Obj => typeof v === 'object' && v !== null && !Array.isArray(v);

/** The dialect entry of a metric fragment that this warehouse uses; null when it has no formula. */
function dialectIndex(fragment: Obj, databaseType: string | null): number | null {
  const list: unknown[] = isObj(fragment.expression) && Array.isArray(fragment.expression.dialects) ? fragment.expression.dialects : [];
  const usable = (d: unknown) => isObj(d) && typeof d.expression === 'string' && d.expression.trim() !== '';
  for (const dialect of [osiDialectForDatabaseType(databaseType), 'ANSI_SQL']) {
    const i = list.findIndex((d) => usable(d) && (d as Obj).dialect === dialect);
    if (i >= 0) return i;
  }
  const first = list.findIndex(usable);
  return first >= 0 ? first : null;
}

/** The formula of a stored metric that this warehouse uses; empty when it has none. */
export function storedFormula(fragment: Obj, databaseType: string | null): string {
  const i = dialectIndex(fragment, databaseType);
  return i === null ? '' : (fragment.expression.dialects[i].expression as string);
}

export function metricProposalFromFragment(name: string, fragment: Obj, databaseType: string | null): ProposedMetric {
  return { name, expression: storedFormula(fragment, databaseType), description: '', question: '', datasets: [], synonyms: [] };
}

/**
 * The document as generation sees it: datasets and relationships, no profiles
 * (types and keys come from the document). A formula runs as it is written, so
 * its names are source columns: fields, keys and join columns are given by
 * their column (#584).
 */
export function metricCheckContext(doc: unknown, dataset?: string): MetricCheckContext {
  const datasets = documentDatasets(doc);
  const stored = definitionOf(doc)?.relationships;
  const relationships: OSIRelationship[] = Array.isArray(stored)
    ? stored.filter((r: unknown) => isObj(r) && Array.isArray(r.from_columns) && Array.isArray(r.to_columns))
    : [];
  const datasetOf = (name: string) => datasets.find((d) => d.name === name);
  return {
    datasets: datasets.map(withSourceColumns),
    relationships: relationships.map((r) => ({
      ...r,
      from_columns: sourceColumnsOf(datasetOf(r.from), r.from_columns),
      to_columns: sourceColumnsOf(datasetOf(r.to), r.to_columns),
    })),
    profiles: [],
    ...(dataset ? { defaultDataset: dataset } : {}),
  };
}

/** Normalised formulas of the other metrics in the document (never the metric itself), for the duplicate check. */
export function otherFormulas(doc: unknown, key: string, databaseType: string | null): Map<string, string> {
  const out = new Map<string, string>();
  for (const e of extractElements(doc)) {
    if (e.kind !== 'metric' || e.key === key) continue;
    const p = metricProposalFromFragment(e.name, e.fragment, databaseType);
    const { normalised } = checkMetricStatic({ ...p, expression: portableMetricExpression(p.expression) }, metricCheckContext(doc, e.dataset));
    if (normalised && !out.has(normalised)) out.set(normalised, e.key);
  }
  return out;
}

/** What the review and other steps wrote in the evidence; the checks never write these. */
const KEPT_EVIDENCE = ['review', 'repair', 'regeneration', 'renamedFrom', 'repaired'] as const;

/**
 * The row after the checks. A recorded `dry_run_failed` is lifted only by a
 * dry run that ran: when it could not run (switched off, a timeout) or an
 * earlier check failed, the warehouse has not accepted the formula, so the
 * metric still counts as one that does not run.
 */
export function rowAfterMetricCheck(
  before: { checkStatus: string; reasonCode: string | null; evidence: unknown },
  outcome: MetricOutcome,
  checkedAt: Date,
): { checkStatus: MetricOutcome['checkStatus']; reasonCode: string | null; evidence: Obj } {
  const old = isObj(before.evidence) ? before.evidence : {};
  const kept = Object.fromEntries(KEPT_EVIDENCE.filter((k) => old[k] !== undefined).map((k) => [k, old[k]]));
  // Recorded on the field during generation only
  const { defaultAggregation: _d, ...own } = outcome.evidence;
  const ran = own.checks.dry_run === 'passed' || own.checks.dry_run === 'failed';
  const stillFailing = before.checkStatus === 'failed' && before.reasonCode === 'dry_run_failed' && !ran;
  return {
    checkStatus: stillFailing ? 'failed' : outcome.checkStatus,
    reasonCode: stillFailing ? 'dry_run_failed' : (outcome.reasonCode ?? null),
    evidence: {
      ...kept,
      ...JSON.parse(JSON.stringify(own)),
      ...(stillFailing ? { earlierDryRunFailed: true } : {}),
      recheckedAt: checkedAt.toISOString(),
    },
  };
}

/** The fragment with the portable formula when that is what passed (a copy); null when nothing changes. */
export function fragmentAfterMetricCheck(fragment: Obj, outcome: MetricOutcome, databaseType: string | null): Obj | null {
  const i = dialectIndex(fragment, databaseType);
  if (outcome.checkStatus !== 'passed' || i === null) return null;
  const passed = outcome.metric.expression.dialects[0].expression;
  if (passed === fragment.expression.dialects[i].expression) return null;
  const copy = JSON.parse(JSON.stringify(fragment)) as Obj;
  copy.expression.dialects[i].expression = passed;
  return copy;
}
