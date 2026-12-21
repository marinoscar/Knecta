// Addresses of the Benchmarks pages (docs/specs/BENCHMARKS.md §11). The trial
// and compare pages are #254; their links are ready here.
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

/** The new benchmark form prefilled from this one ("Run again", #252 reads `?from=`). */
export function runAgainPath(id: string): string {
  return `${BASE}/new?from=${enc(id)}`;
}
