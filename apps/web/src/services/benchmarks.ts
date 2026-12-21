// API functions of the Benchmarks endpoints (epic #237, docs/specs/BENCHMARKS.md §13).
// Every call goes through the shared `api` client (the web JWT, envelope unwrapped).
// Response shapes: `types/benchmarks.ts` and `types/benchmark-scorecard.ts`.
import { api, ApiError } from './api';
import type { BenchmarkScorecard } from '../types/benchmark-scorecard';
import type { BenchmarkComparison } from '../types/benchmarks';
import type {
  BenchmarkCheckRun,
  BenchmarkDetail,
  BenchmarkEstimate,
  BenchmarkListResponse,
  BenchmarkSuite,
  BenchmarkSuiteChanges,
  BenchmarkSuiteDetail,
  BenchmarkSuiteOperationResponse,
  BenchmarkSuiteQuestions,
  CreateBenchmarkBody,
} from '../types/benchmarks';

const enc = encodeURIComponent;

// ─── Suites ──────────────────────────────────────────────────────────────────

/** Built-in suites with their install state (`benchmarks:read`). */
export function getBenchmarkSuites(): Promise<BenchmarkSuite[]> {
  return api.get<BenchmarkSuite[]>('/benchmarks/suites');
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

/** Restore factory settings (202; 409 `BENCHMARK_RUNNING` or `SUITE_BUSY`). Past results are kept. */
export function restoreBenchmarkSuite(key: string): Promise<BenchmarkSuiteOperationResponse> {
  return api.post<BenchmarkSuiteOperationResponse>(`/benchmarks/suites/${enc(key)}/restore`);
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
export function estimateBenchmark(body: CreateBenchmarkBody): Promise<BenchmarkEstimate> {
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
