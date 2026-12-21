// Addresses of the Benchmarks pages (docs/specs/BENCHMARKS.md §11).
const BASE = '/admin/settings/benchmarks';
const enc = encodeURIComponent;

/** `/admin/settings/benchmarks/:id` (issue #253). */
export function benchmarkPath(id: string): string {
  return `${BASE}/${enc(id)}`;
}

/** `/admin/settings/benchmarks/:id/trials/:trialId` (the trial page, #254). */
export function benchmarkTrialPath(id: string, trialId: string): string {
  return `${BASE}/${enc(id)}/trials/${enc(trialId)}`;
}

/** `/admin/settings/benchmarks/:id/compare/:baseline` (the compare page, #254). */
export function benchmarkComparePath(id: string, baselineId: string): string {
  return `${BASE}/${enc(id)}/compare/${enc(baselineId)}`;
}

/** The new benchmark form prefilled from this one ("Run again"; `NewBenchmarkPage` reads `?from=`, #254). */
export function runAgainPath(id: string): string {
  return `${BASE}/new?from=${enc(id)}`;
}
