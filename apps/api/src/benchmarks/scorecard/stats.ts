/**
 * Small statistics helpers for the benchmark scorecard (docs/specs/BENCHMARKS.md §9).
 * Pure functions: no Nest, no Prisma.
 */

/** z for a two-sided 95% interval. */
export const Z_95 = 1.959963984540054;

export interface Interval {
  low: number;
  high: number;
}

/**
 * Wilson score interval for `successes` out of `n` trials.
 * Returns null when `n` is 0 (no judged trials, no interval).
 */
export function wilsonInterval(successes: number, n: number, z: number = Z_95): Interval | null {
  if (!Number.isFinite(n) || n <= 0) return null;
  if (successes < 0 || successes > n) {
    throw new RangeError(`successes (${successes}) must be between 0 and n (${n})`);
  }
  const p = successes / n;
  const z2 = z * z;
  const denom = 1 + z2 / n;
  const center = (p + z2 / (2 * n)) / denom;
  const half = (z / denom) * Math.sqrt((p * (1 - p)) / n + z2 / (4 * n * n));
  // Exact bounds at the edges, so 0 of n starts at 0 and n of n ends at 1.
  const low = successes === 0 ? 0 : Math.max(0, center - half);
  const high = successes === n ? 1 : Math.min(1, center + half);
  return { low, high };
}

/**
 * True when two intervals overlap (touching counts as overlap).
 * A missing interval overlaps nothing. Used for ranking ties and for
 * `withinNoise` in compare (§10).
 */
export function intervalsOverlap(a: Interval | null | undefined, b: Interval | null | undefined): boolean {
  if (!a || !b) return false;
  return a.low <= b.high && b.low <= a.high;
}

/** Median of the values; null for an empty list. */
export function median(values: readonly number[]): number | null {
  return percentile(values, 0.5);
}

/**
 * Percentile with linear interpolation between closest ranks
 * (the "type 7" definition used by numpy and spreadsheets).
 * `q` is between 0 and 1. Null for an empty list.
 */
export function percentile(values: readonly number[], q: number): number | null {
  if (values.length === 0) return null;
  const sorted = [...values].sort((x, y) => x - y);
  const pos = (sorted.length - 1) * q;
  const lower = Math.floor(pos);
  const upper = Math.ceil(pos);
  if (lower === upper) return sorted[lower];
  return sorted[lower] + (sorted[upper] - sorted[lower]) * (pos - lower);
}

/** Arithmetic mean; null for an empty list. */
export function mean(values: readonly number[]): number | null {
  if (values.length === 0) return null;
  return values.reduce((s, v) => s + v, 0) / values.length;
}
