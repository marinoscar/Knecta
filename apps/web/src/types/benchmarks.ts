// Benchmarks: the web's contract with `/api/benchmarks/*` (epic #237,
// docs/specs/BENCHMARKS.md §7, §8, §12, §13).
//
// The web does not import from apps/api. This file is the agreed shape of
// every response the Benchmarks pages read; the API's controllers return
// exactly these fields (extra fields are ignored). Change both together.
//
// Conventions used throughout:
// - Every share or rate is a fraction between 0 and 1 (0.867, not 86.7).
// - Every interval is a Wilson 95% interval of a share, `[low, high]`, also 0..1.
// - Every time is an ISO 8601 string; a missing one is `null`.
// - Money is US dollars as a number (`41.2`); `costKnown: false` means a model
//   price was unknown, so the figure is a lower bound ("at least").
//
// The scorecard (§9) has its own file: `benchmark-scorecard.ts`.
import type { BenchmarkArmMode, BenchmarkScorecard } from './benchmark-scorecard';

export type { BenchmarkArmMode, BenchmarkScorecard };

// ─── Suites (GET /api/benchmarks/suites, POST /api/benchmarks/suites/:key/install) ──
// Shapes copied from apps/api/src/benchmarks/suites/suite-install.service.ts.

/** The status of a suite's install row (`benchmark_suite_installs.status`). */
export type BenchmarkSuiteInstallStatus = 'installing' | 'ready' | 'failed' | 'restoring' | 'reloading';

/**
 * A suite's state as the API reports it: not installed, an operation under
 * way, a failed install, or installed with factory or modified semantics.
 */
export type BenchmarkSuiteState = 'not_installed' | BenchmarkSuiteInstallStatus | 'factory' | 'modified';

/** Install, reload and restore run in the background: poll while one of these. */
export const SUITE_BUSY_STATES: readonly BenchmarkSuiteState[] = ['installing', 'reloading', 'restoring'];

export interface BenchmarkSuiteCounts {
  questions: number;
  categories: number;
  verifiedQueries: number;
  valuePhrases: number;
  tables: number;
  rows: number;
  datasets: number;
  relationships: number;
  metrics: number;
}

export interface BenchmarkSuiteChangelogEntry {
  version: number;
  /** YYYY-MM-DD */
  date: string;
  changes: string;
}

export interface BenchmarkSuiteInstall {
  id: string;
  status: BenchmarkSuiteInstallStatus;
  suiteVersion: string;
  connectionId: string | null;
  semanticModelId: string | null;
  ontologyId: string | null;
  databaseName: string | null;
  dataFingerprint: string | null;
  factoryModelHash: string | null;
  factoryExamplesHash: string | null;
  /** Why the last operation failed (failed installs only). */
  errorMessage: string | null;
  /** SQL a PostgreSQL administrator runs before Retry, when a privilege is missing. */
  adminSql: string | null;
  retryable: boolean;
  installedAt: string | null;
  restoredAt: string | null;
  updatedAt: string;
}

/** One entry of `GET /api/benchmarks/suites`. */
export interface BenchmarkSuite {
  /** Stable forever, e.g. `knecta-fixture`. */
  key: string;
  version: number;
  title: string;
  description: string;
  kind: 'built_in';
  counts: BenchmarkSuiteCounts;
  changelog: BenchmarkSuiteChangelogEntry[];
  /** Null until the suite was ever installed. */
  install: BenchmarkSuiteInstall | null;
  state: BenchmarkSuiteState;
}

/** `POST /api/benchmarks/suites/:key/install` (202). */
export interface BenchmarkSuiteOperationResponse {
  key: string;
  status: BenchmarkSuiteInstallStatus;
  install: BenchmarkSuiteInstall;
}

// ─── Component checks (§7: POST /api/benchmarks/checks, GET .../checks/latest, GET .../checks/:id) ──

/** A check run's lifecycle. `queued` and `running` are live: poll. */
export type BenchmarkCheckRunStatus = 'queued' | 'running' | 'completed' | 'failed';

/**
 * One check's outcome. `inconclusive` means the check could not run (for
 * example, no embedding provider for the value index) and carries `reason`;
 * it is never shown as a pass.
 */
export type BenchmarkCheckStatus = 'ok' | 'inconclusive';

/** Context-pack recall: are all tables of the reference SQL in the pack? */
export interface ContextPackCheckResult {
  status: BenchmarkCheckStatus;
  reason?: string | null;
  /** Mean per-question recall of the reference tables. */
  recall: number | null;
  /** Share of questions whose pack held every reference table. */
  strictRecall: number | null;
  /** Mean pack size. */
  meanDatasets: number | null;
  meanTokens: number | null;
  /** Questions checked (those with reference SQL). */
  questions: number;
  /** Questions whose pack held every reference table (`strictRecall × questions`). */
  fullyCovered?: number;
}

/** Join paths: does the resolver return the reference joins, with the right fan-out? */
export interface JoinPathsCheckResult {
  status: BenchmarkCheckStatus;
  reason?: string | null;
  /** Share of multi-table questions whose resolved edge set matches exactly. */
  exactMatch: number | null;
  /** Questions that matched. */
  matched: number;
  /** Multi-table questions checked. */
  total: number;
}

/** Value index matches of the suite's labelled phrases (`ValueIndexService.matchQuestion`). */
export interface ValueIndexCheckResult {
  status: BenchmarkCheckStatus;
  reason?: string | null;
  precision: number | null;
  recall: number | null;
  /** Phrases mapped to the right field and value. */
  matched: number;
  /** Labelled phrases checked. */
  phrases: number;
}

/** Semantic model against gold (calls the model; a later phase). Absent until built. */
export interface SemanticModelCheckResult {
  status: BenchmarkCheckStatus;
  reason?: string | null;
  relationshipF1: number | null;
  /** Gold relationships found. */
  found: number;
  /** Gold relationships. */
  expected: number;
  /** Relationships generated that the gold model does not have. */
  extra: number;
}

export interface BenchmarkCheckResults {
  contextPack: ContextPackCheckResult | null;
  joinPaths: JoinPathsCheckResult | null;
  valueIndex: ValueIndexCheckResult | null;
  /** Null or absent: not part of this run (the check calls the model). */
  semanticModel?: SemanticModelCheckResult | null;
}

/** A component check run (`benchmark_check_runs`). */
export interface BenchmarkCheckRun {
  id: string;
  suiteKey: string;
  status: BenchmarkCheckRunStatus;
  /** Null while queued or running. */
  results: BenchmarkCheckResults | null;
  /** Why the run failed (status `failed`). */
  errorMessage?: string | null;
  /** The commit the API ran (KNECTA_GIT_SHA), when recorded. */
  gitSha?: string | null;
  startedAt: string | null;
  completedAt: string | null;
  createdAt?: string;
}

/** `POST /api/benchmarks/checks` body. The response (202) is the new `BenchmarkCheckRun`. */
export interface StartBenchmarkChecksBody {
  suite: string;
}

// ─── Answer benchmarks (§8: GET /api/benchmarks, GET /api/benchmarks/:id, ...) ──

/** A benchmark's lifecycle. `queued` and `running` are live: poll. */
export type BenchmarkStatus = 'queued' | 'running' | 'completed' | 'cancelled' | 'failed';

/** The suite's semantics when the benchmark started (§5): factory settings or modified. */
export type BenchmarkSemanticsState = 'factory' | 'modified';

/** One arm: a provider, a model and a mode (with or without the ontology). */
export interface BenchmarkArmSummary {
  /** Stable within the benchmark, e.g. `a1`. */
  ref: string;
  label: string;
  provider: string;
  model: string;
  mode: BenchmarkArmMode;
}

export interface BenchmarkListProgress {
  /** Trials planned (questions × trials × arms). */
  total: number;
  /** Trials finished, whatever their verdict. */
  done: number;
  byVerdict: { pass: number; fail: number; error: number; skipped: number };
}

/** The leading arm: ranked by accuracy, then cost per correct answer (§9). */
export interface BenchmarkTopArm {
  ref?: string;
  label: string;
  /** passes / judged; null before anything is judged. */
  accuracy: number | null;
  /** Wilson 95% interval, `[low, high]`. */
  interval: [number, number] | null;
  /** Fewer than 30 judged trials. */
  provisional?: boolean;
}

/** One row of `GET /api/benchmarks`. */
export interface BenchmarkListItem {
  id: string;
  name: string;
  status: BenchmarkStatus;
  suiteKey: string;
  suiteVersion: string;
  semanticsState: BenchmarkSemanticsState | null;
  arms: BenchmarkArmSummary[];
  progress: BenchmarkListProgress;
  /** Null: no budget was set. */
  budgetUsd: number | null;
  spentUsd: number;
  /** False when a model price was unknown: show the spend as "at least". */
  costKnown: boolean;
  /** Null until a trial is judged. Live while running ("so far"). */
  topArm: BenchmarkTopArm | null;
  /** The run is unhealthy (error rate above `benchmarks.healthMaxErrorRate`): no headline figure. */
  headlineWithheld: boolean;
  /** Why, in words ("13% of calls got no output"). */
  headlineWithheldReason: string | null;
  /** Ontology arm minus its schema-only twin, in accuracy points; null when not measured. */
  ontologyLift: { points: number } | null;
  startedAt: string | null;
  completedAt: string | null;
  createdAt: string;
}

/** `GET /api/benchmarks?page=&pageSize=` (newest first). */
export interface BenchmarkListResponse {
  items: BenchmarkListItem[];
  total: number;
  page: number;
  pageSize: number;
  totalPages: number;
}

/** `GET /api/benchmarks/:id`: the list row plus its settings. */
export interface BenchmarkDetail extends BenchmarkListItem {
  /** Trials per question (k). */
  trialsPerQuestion: number;
  /** Categories or question ids the run was narrowed to; null for the whole suite. */
  questionFilter: { categories?: string[]; questionIds?: string[] } | null;
  errorMessage: string | null;
  cancelledAt: string | null;
}

/** `POST /api/benchmarks` body (201, status `queued`; 409 `BENCHMARK_RUNNING` while one is live). */
export interface CreateBenchmarkBody {
  name: string;
  suite: string;
  arms: Array<Omit<BenchmarkArmSummary, 'ref' | 'label'> & { label?: string; providerId?: string }>;
  trialsPerQuestion?: number;
  budgetUsd?: number;
  categories?: string[];
  questionIds?: string[];
}

/** `POST /api/benchmarks/estimate` response: trials, spend range and time. */
export interface BenchmarkEstimate {
  trials: number;
  spendUsd: { low: number; high: number };
  /** False when a model price is unknown: the range is a lower bound. */
  costKnown: boolean;
  durationSeconds: { low: number; high: number };
}

/** Live: the page polls every 5 seconds while one of these is true. */
export function isBenchmarkLive(status: BenchmarkStatus): boolean {
  return status === 'queued' || status === 'running';
}

export function isCheckRunLive(status: BenchmarkCheckRunStatus): boolean {
  return status === 'queued' || status === 'running';
}
