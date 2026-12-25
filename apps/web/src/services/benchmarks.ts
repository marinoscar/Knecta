// API functions of the Benchmarks endpoints (epic #237, docs/specs/BENCHMARKS.md §13).
// Every call goes through the shared `api` client (the web JWT, envelope unwrapped).
// Response shapes: `types/benchmarks.ts` and `types/benchmark-scorecard.ts`.
import { api, ApiError } from './api';
import { errorFromResponse, fetchWithSession, readBody } from './http';
import type { BenchmarkScorecard } from '../types/benchmark-scorecard';
import type { BenchmarkComparison } from '../types/benchmarks';
import type {
  BenchmarkCheckRun,
  BenchmarkDetail,
  BenchmarkEstimate,
  BenchmarkGenerateSemanticsResponse,
  BenchmarkGeneratedSemantics,
  BenchmarkGenerationEstimate,
  BenchmarkListResponse,
  BenchmarkOntologySuite,
  BenchmarkRemoveGeneratedResponse,
  BenchmarkSuite,
  BenchmarkSuiteChanges,
  BenchmarkSuiteDetail,
  BenchmarkSuiteOperationResponse,
  BenchmarkSuiteQuestions,
  BenchmarkTrialTrace,
  CreateBenchmarkBody,
  EstimateBenchmarkBody,
} from '../types/benchmarks';
import type { BenchmarkExportFormat, BenchmarkTrialDetail, BenchmarkTrialListResponse, BenchmarkTrialsQuery } from '../types/benchmarks';

const enc = encodeURIComponent;

// ─── Suites ──────────────────────────────────────────────────────────────────

/** Built-in suites with their install state (`benchmarks:read`). */
export function getBenchmarkSuites(): Promise<BenchmarkSuite[]> {
  return api.get<BenchmarkSuite[]>('/benchmarks/suites?kind=built_in');
}

/**
 * Ontologies as suites (BM.20): each ready ontology with its active verified
 * query count; available from `minVerifiedQueries` up. Empty without `ontologies:read`.
 */
export function getOntologyBenchmarkSuites(): Promise<BenchmarkOntologySuite[]> {
  return api.get<BenchmarkOntologySuite[]>('/benchmarks/suites?kind=ontology');
}

/** Install a suite in the background (202; `benchmarks:run` and `ontologies:write`). Poll the suites. */
export function installBenchmarkSuite(key: string): Promise<BenchmarkSuiteOperationResponse> {
  return api.post<BenchmarkSuiteOperationResponse>(`/benchmarks/suites/${enc(key)}/install`);
}

/** One suite: install state, layers, factory or modified (`benchmarks:read`; 404 for an unknown suite). */
export function getBenchmarkSuite(key: string): Promise<BenchmarkSuiteDetail> {
  return api.get<BenchmarkSuiteDetail>(`/benchmarks/suites/${enc(key)}`);
}

/** Differences from factory settings (`benchmarks:read`; 404 while not installed). */
export function getBenchmarkSuiteChanges(key: string): Promise<BenchmarkSuiteChanges> {
  return api.get<BenchmarkSuiteChanges>(`/benchmarks/suites/${enc(key)}/changes`);
}

/** Questions, categories and reference SQL (`benchmarks:read`). */
export function getBenchmarkSuiteQuestions(key: string): Promise<BenchmarkSuiteQuestions> {
  return api.get<BenchmarkSuiteQuestions>(`/benchmarks/suites/${enc(key)}/questions`);
}

/** Re-create the suite data from the pack (202; 409 `BENCHMARK_RUNNING` or `SUITE_BUSY`). */
export function reloadBenchmarkSuiteData(key: string): Promise<BenchmarkSuiteOperationResponse> {
  return api.post<BenchmarkSuiteOperationResponse>(`/benchmarks/suites/${enc(key)}/reload-data`);
}

/** Restore factory settings (202; 409 `BENCHMARK_RUNNING` or `SUITE_BUSY`). Past results are kept, and the generated semantics unless `removeGenerated`. */
export function restoreBenchmarkSuite(key: string, options?: { removeGenerated?: boolean }): Promise<BenchmarkSuiteOperationResponse> {
  return api.post<BenchmarkSuiteOperationResponse>(`/benchmarks/suites/${enc(key)}/restore`, options?.removeGenerated ? { removeGenerated: true } : undefined);
}

/** Uninstall in the background (202; `benchmarks:run`): database, connection, model and ontology. The suite is then `not_installed`. */
export function uninstallBenchmarkSuite(key: string): Promise<BenchmarkSuiteOperationResponse> {
  return api.delete<BenchmarkSuiteOperationResponse>(`/benchmarks/suites/${enc(key)}`);
}

// ─── Generated semantics (BM.19, #256; spec §4.3) ───────────────────────────

/** The suite's generated-semantics variant: status, cost, stale, score (`benchmarks:read`; 404 while not installed). */
export function getGeneratedSemantics(key: string): Promise<BenchmarkGeneratedSemantics> {
  return api.get<BenchmarkGeneratedSemantics>(`/benchmarks/suites/${enc(key)}/generated`);
}

/**
 * Generate the suite's semantic model with Knecta's agent in the background
 * (202; `benchmarks:run` and `ontologies:write`; spends tokens). A current
 * variant is reused (`reused: true`) unless `regenerate`. Poll {@link getGeneratedSemantics}.
 */
export function generateSemantics(key: string, options?: { regenerate?: boolean }): Promise<BenchmarkGenerateSemanticsResponse> {
  return api.post<BenchmarkGenerateSemanticsResponse>(`/benchmarks/suites/${enc(key)}/generated`, options?.regenerate ? { regenerate: true } : {});
}

/** Remove the generated model and its ontology in the background (202; `benchmarks:run`; 409 `SUITE_BUSY` while generating). */
export function removeGeneratedSemantics(key: string): Promise<BenchmarkRemoveGeneratedResponse> {
  return api.delete<BenchmarkRemoveGeneratedResponse>(`/benchmarks/suites/${enc(key)}/generated`);
}

/**
 * What generating the suite's semantic model would cost (`benchmarks:read`).
 * The API has no route of its own for it: the benchmark estimate carries it as
 * its `generation` line when an arm uses generated semantics, whatever the arm's
 * provider, so this asks for a one-arm estimate and returns only that line.
 * Null when the API returned none.
 */
export async function estimateGeneratedSemantics(key: string): Promise<BenchmarkGenerationEstimate | null> {
  const estimate = await estimateBenchmark({
    suite: key,
    arms: [{ provider: 'generation', label: 'Generated semantics', mode: 'ontology', semantics: 'generated' }],
    trialsPerQuestion: 1,
  });
  return estimate.generation ?? null;
}

// ─── Component checks ────────────────────────────────────────────────────────

/** Start a component-check run for a suite (202, status `running`; 409 `CHECKS_RUNNING`; `benchmarks:run`). */
export function startBenchmarkChecks(suite: string): Promise<BenchmarkCheckRun> {
  return api.post<BenchmarkCheckRun>('/benchmarks/checks', { suite });
}

/** The last check run of a suite, or null when it never ran (the API answers 404). */
export async function getLatestBenchmarkChecks(suite: string): Promise<BenchmarkCheckRun | null> {
  try {
    const run = await api.get<BenchmarkCheckRun | null>(`/benchmarks/checks/latest?suite=${enc(suite)}`);
    return run ?? null;
  } catch (err) {
    if (err instanceof ApiError && err.status === 404) return null;
    throw err;
  }
}

export function getBenchmarkChecks(id: string): Promise<BenchmarkCheckRun> {
  return api.get<BenchmarkCheckRun>(`/benchmarks/checks/${enc(id)}`);
}

// ─── Answer benchmarks ───────────────────────────────────────────────────────

/**
 * Benchmarks, newest first (`benchmarks:read`). `suiteKey` asks for one suite's
 * (`?suite=`); an API that ignores it returns all, so callers filter too.
 */
export function getBenchmarks(params?: { page?: number; pageSize?: number; suiteKey?: string }): Promise<BenchmarkListResponse> {
  const search = new URLSearchParams();
  if (params?.suiteKey) search.set('suite', params.suiteKey);
  if (params?.page) search.set('page', String(params.page));
  if (params?.pageSize) search.set('pageSize', String(params.pageSize));
  const query = search.toString();
  return api.get<BenchmarkListResponse>(`/benchmarks${query ? `?${query}` : ''}`);
}

export function getBenchmark(id: string): Promise<BenchmarkDetail> {
  return api.get<BenchmarkDetail>(`/benchmarks/${enc(id)}`);
}

/** Live while the benchmark runs; cached once it ends. */
export function getBenchmarkScorecard(id: string): Promise<BenchmarkScorecard> {
  return api.get<BenchmarkScorecard>(`/benchmarks/${enc(id)}/scorecard`);
}

/** Trials, spend range and time of a benchmark not yet started (`benchmarks:read`). */
export function estimateBenchmark(body: EstimateBenchmarkBody): Promise<BenchmarkEstimate> {
  return api.post<BenchmarkEstimate>('/benchmarks/estimate', body);
}

/** Start a benchmark (201, status `queued`; 409 `BENCHMARK_RUNNING` while one is live). */
export function createBenchmark(body: CreateBenchmarkBody): Promise<BenchmarkDetail> {
  return api.post<BenchmarkDetail>('/benchmarks', body);
}

export function cancelBenchmark(id: string): Promise<BenchmarkDetail> {
  return api.post<BenchmarkDetail>(`/benchmarks/${enc(id)}/cancel`);
}

/** Delete a benchmark (409 while live); `deleteChats` also removes its trial chats. */
export function deleteBenchmark(id: string, options?: { deleteChats?: boolean }): Promise<void> {
  return api.delete<void>(`/benchmarks/${enc(id)}${options?.deleteChats ? '?deleteChats=true' : ''}`);
}

// ─── Benchmark detail: trials and export (BM.16, #253) ──────────────────────

/** Trials in run order, filtered (`benchmarks:read`). */
export function getBenchmarkTrials(id: string, query: BenchmarkTrialsQuery = {}): Promise<BenchmarkTrialListResponse> {
  const search = new URLSearchParams();
  for (const [key, value] of Object.entries(query)) {
    if (value !== undefined && value !== null && value !== '') search.set(key, String(value));
  }
  const qs = search.toString();
  return api.get<BenchmarkTrialListResponse>(`/benchmarks/${enc(id)}/trials${qs ? `?${qs}` : ''}`);
}

/** One trial: checks, final SQL, row counts (never rows), metrics; `trace` only with `data_agent:read`. */
export function getBenchmarkTrial(id: string, trialId: string): Promise<BenchmarkTrialDetail> {
  return api.get<BenchmarkTrialDetail>(`/benchmarks/${enc(id)}/trials/${enc(trialId)}`);
}

export interface BenchmarkExportFile {
  blob: Blob;
  filename: string;
}

/** The filename of a `Content-Disposition: attachment; filename="…"` header. */
function filenameOf(disposition: string | null, fallback: string): string {
  const match = disposition?.match(/filename="?([^";]+)"?/i);
  return match?.[1] ?? fallback;
}

/**
 * The scorecard as a file (`benchmarks:read`; 20 per user per minute, then 429).
 * The API sends an attachment, not the `{ data }` envelope, so this reads the
 * raw body with the web token (refreshed once on a 401).
 */
export async function exportBenchmark(id: string, format: BenchmarkExportFormat): Promise<BenchmarkExportFile> {
  const response = await fetchWithSession(api, `/benchmarks/${enc(id)}/export?format=${format}`, { method: 'GET' });
  if (!response.ok) {
    const error = await errorFromResponse(response, 'Export failed');
    if (response.status === 429) error.message = 'Too many exports; try again in a minute';
    throw error;
  }
  return { blob: await readBody(() => response.blob()), filename: filenameOf(response.headers.get('Content-Disposition'), `benchmark-${id}.${format}`) };
}

// ─── Trial trace (BM.25, #281) ───────────────────────────────────────────────

/**
 * The full LLM trace of one trial (`benchmarks:read` and `data_agent:read`):
 * the same records as the Data Agent traces route, which is owner-only and so
 * cannot serve benchmark chats. 404 when the trial has no chat. Prompts can
 * hold value-index values: never log them.
 */
export function getBenchmarkTrialTraces(id: string, trialId: string): Promise<BenchmarkTrialTrace[]> {
  return api.get<BenchmarkTrialTrace[]>(`/benchmarks/${enc(id)}/trials/${enc(trialId)}/traces`);
}

// ─── Compare with a baseline (BM.12, #249) ──────────────────────────────────

/** Compare with a baseline; without `baselineId`, the benchmark's stored baseline (`benchmarks:read`). */
export function getBenchmarkComparison(id: string, baselineId?: string): Promise<BenchmarkComparison> {
  const query = baselineId ? `?baseline=${enc(baselineId)}` : '';
  return api.get<BenchmarkComparison>(`/benchmarks/${enc(id)}/compare${query}`);
}

/** Remember (or, with null, forget) a benchmark's baseline (`benchmarks:run`; same suite and version). */
export function setBenchmarkBaseline(id: string, baselineId: string | null): Promise<BenchmarkDetail> {
  return api.patch<BenchmarkDetail>(`/benchmarks/${enc(id)}`, { baselineId });
}
