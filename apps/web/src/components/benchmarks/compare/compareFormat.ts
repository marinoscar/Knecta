// Wording of the compare page (issue #254, docs/specs/BENCHMARKS.md §10):
// metric names, values and changes, and the change chip. Pure functions; the
// API computes every delta, direction and noise flag, the page only words them.
import type { BenchmarkCompareMetric, BenchmarkMetricDelta } from '../../../types/benchmarks';
import { UNKNOWN_COST, formatLatency, formatLift, formatShare, formatSigned, formatUsdSmall } from '../format';

/** The order and names of the metrics in the headline table. */
export const COMPARE_METRICS: ReadonlyArray<{ key: BenchmarkCompareMetric; label: string }> = [
  { key: 'accuracy', label: 'Accuracy' },
  { key: 'allTrialsPass', label: 'All trials pass' },
  { key: 'reliabilityScore', label: 'Reliability score' },
  { key: 'costPerCorrectUsd', label: 'Cost per correct answer' },
  { key: 'latencyMedianMs', label: 'Latency p50' },
  { key: 'medianLlmCalls', label: 'Model calls (median)' },
  { key: 'contextPackRecall', label: 'Context-pack recall' },
];

/** Metrics a withheld headline hides (docs/specs/BENCHMARKS.md §8.4: "Headline withheld" replaces accuracy figures). */
export const HEADLINE_METRICS: ReadonlySet<BenchmarkCompareMetric> = new Set(['accuracy', 'allTrialsPass', 'reliabilityScore']);

const SHARES: ReadonlySet<BenchmarkCompareMetric> = new Set(['accuracy', 'allTrialsPass', 'contextPackRecall']);

/** One side's value: "86.7%", "+0.71", "$0.048", "6.9 s", "2"; "—" when the side has none, "Unknown" for a cost without a known price. */
export function formatMetricValue(metric: BenchmarkCompareMetric, value: number | null, atLeast = false): string {
  if (value === null || !Number.isFinite(value)) return metric === 'costPerCorrectUsd' && atLeast ? UNKNOWN_COST : '—';
  if (SHARES.has(metric)) return formatShare(value) ?? '—';
  switch (metric) {
    case 'reliabilityScore':
      return formatSigned(value) ?? '—';
    case 'costPerCorrectUsd':
      return formatUsdSmall(value, atLeast) ?? '—';
    case 'latencyMedianMs':
      return formatLatency(value) ?? '—';
    default:
      return Number.isInteger(value) ? String(value) : value.toFixed(1);
  }
}

/** −0.57 → "−57%"; 0.034 → "+3.4%". */
function formatRelative(relative: number): string {
  const pct = relative * 100;
  const sign = pct > 0 ? '+' : pct < 0 ? '−' : '';
  const abs = Math.abs(pct);
  return `${sign}${abs >= 10 ? Math.round(abs) : abs.toFixed(1)}%`;
}

/** The change: points for a share, signed for a score or a count, relative for money and time; "—" when not comparable. */
export function formatChange(metric: BenchmarkCompareMetric, d: Pick<BenchmarkMetricDelta, 'delta' | 'relativeChange'>): string {
  if (d.delta === null || !Number.isFinite(d.delta)) return '—';
  if (SHARES.has(metric)) return formatLift(d.delta * 100);
  if (metric === 'reliabilityScore') return formatSigned(d.delta) ?? '—';
  if (metric === 'costPerCorrectUsd' || metric === 'latencyMedianMs') {
    if (d.relativeChange !== null && Number.isFinite(d.relativeChange)) return formatRelative(d.relativeChange);
    return metric === 'latencyMedianMs' ? `${d.delta > 0 ? '+' : '−'}${formatLatency(Math.abs(d.delta))}` : `${d.delta > 0 ? '+' : '−'}${formatUsdSmall(Math.abs(d.delta))}`;
  }
  const sign = d.delta > 0 ? '+' : d.delta < 0 ? '−' : '';
  const abs = Math.abs(d.delta);
  return `${sign}${Number.isInteger(abs) ? abs : abs.toFixed(1)}`;
}

/** How a change reads. Within noise is neutral, never a win or a loss. */
export type ChangeKind = 'better' | 'worse' | 'noise' | 'same' | 'not_comparable';

export function changeKind(d: Pick<BenchmarkMetricDelta, 'direction' | 'withinNoise'>): ChangeKind {
  if (d.direction === 'not_comparable') return 'not_comparable';
  if (d.direction === 'same') return 'same';
  if (d.withinNoise) return 'noise';
  return d.direction;
}

export const CHANGE_LABEL: Record<ChangeKind, string> = {
  better: 'Better',
  worse: 'Worse',
  noise: 'Within noise',
  same: 'No change',
  not_comparable: 'Not comparable',
};
