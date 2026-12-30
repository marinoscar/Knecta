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
import type { BenchmarkArmMode, BenchmarkScorecard, BenchmarkTrialVerdict } from './benchmark-scorecard';
import type { JobProgressView } from './jobProgress';

export type { BenchmarkArmMode, BenchmarkScorecard, BenchmarkTrialVerdict };

// ─── Suites (GET /api/benchmarks/suites, POST /api/benchmarks/suites/:key/install) ──
// Shapes copied from apps/api/src/benchmarks/suites/suite-install.service.ts.

/** The status of a suite's install row (`benchmark_suite_installs.status`). */
export type BenchmarkSuiteInstallStatus = 'installing' | 'ready' | 'failed' | 'restoring' | 'reloading' | 'uninstalling';

/**
 * A suite's state as the API reports it: not installed, an operation under
 * way, a failed install, or installed with factory or modified semantics.
 */
export type BenchmarkSuiteState = 'not_installed' | BenchmarkSuiteInstallStatus | 'factory' | 'modified';

/** Install, reload, restore and uninstall run in the background: poll while one of these. */
export const SUITE_BUSY_STATES: readonly BenchmarkSuiteState[] = ['installing', 'reloading', 'restoring', 'uninstalling'];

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
  /** The generated-semantics variant (BM.19); `status: 'none'` until generated. */
  generated?: BenchmarkSuiteGenerated;
}

/** State of a suite's generated-semantics variant (BM.19, spec §4.3). */
export type BenchmarkGeneratedStatus = 'none' | 'generating' | 'uninstalling' | 'ready' | 'failed';

/**
 * The `generated` block of a suite install (BM.19): the semantic model made by
 * Knecta's agent on the suite connection and its ontology (switched off for
 * the Data Agent). Details, cost and score: `GET /api/benchmarks/suites/:key/generated`.
 */
export interface BenchmarkSuiteGenerated {
  status: BenchmarkGeneratedStatus;
  semanticModelId: string | null;
  ontologyId: string | null;
  generatedAt: string | null;
  errorMessage: string | null;
}

/** Precision, recall and F1 of one element kind of the generated model against gold (BM.19). */
export interface BenchmarkGeneratedElementScore {
  gold: number;
  generated: number;
  matched: number;
  precision: number | null;
  recall: number | null;
  f1: number | null;
  missed: string[];
  extra: string[];
}

/** The score of the generated model against the gold one (`semantic-model-score.ts`). */
export interface BenchmarkGeneratedScore {
  relationships: BenchmarkGeneratedElementScore;
  primaryKeys: BenchmarkGeneratedElementScore;
  metrics: BenchmarkGeneratedElementScore & { status: 'scored' | 'inconclusive'; reason?: string };
}

/**
 * `GET /api/benchmarks/suites/:key/generated` (BM.19, spec §4.3): the variant's
 * status, model and ontology, the agent run with its tokens, the cost, whether
 * it is stale, and its score against gold. Shape copied from `status` in
 * apps/api/src/benchmarks/generated/generated-semantics.service.ts. Never a value.
 */
export interface BenchmarkGeneratedSemantics {
  key: string;
  status: BenchmarkGeneratedStatus;
  /** The steps of the latest generation or removal (#829); null when none was recorded. */
  progress: JobProgressView | null;
  semanticModelId: string | null;
  ontology: { id: string; status: string; dataAgentEnabled: boolean; builtAt: string } | null;
  run: {
    id: string;
    status: string;
    promptTokens: number | null;
    completionTokens: number | null;
    totalTokens: number | null;
    llmCalls: number | null;
    llmProvider: string | null;
    llmModel: string | null;
    startedAt: string | null;
    completedAt: string | null;
  } | null;
  generatedAt: string | null;
  /** Why the last generation failed (a previous ready variant may still be in place). */
  errorMessage: string | null;
  /** Generated with other settings, suite version or data: a benchmark refuses it until regenerated. */
  stale: boolean;
  cacheKey: string | null;
  currentCacheKey: string | null;
  /** The settings the variant was generated with. */
  settings: { suiteVersion: string; dataFingerprint: string | null; provider: string; model: string } | null;
  usage: { promptTokens: number; completionTokens: number; totalTokens: number; llmCalls: number } | null;
  /** What the generation cost; `known: false` makes it a lower bound. */
  cost: { usd: number; known: boolean; unpricedModels: string[] } | null;
  score: BenchmarkGeneratedScore | null;
}

/** `POST /api/benchmarks/suites/:key/generated` (202): the variant, and whether a current one was reused. */
export type BenchmarkGenerateSemanticsResponse = BenchmarkGeneratedSemantics & { reused: boolean };

/** `DELETE /api/benchmarks/suites/:key/generated`. */
export type BenchmarkRemoveGeneratedResponse = BenchmarkGeneratedSemantics;

/** One entry of `GET /api/benchmarks/suites`. */
export interface BenchmarkSuite {
  /** Stable forever, e.g. `knecta-fixture`. */
  key: string;
  version: number;
  title: string;
  description: string;
  /** `public` for an installed public pack (BM.21, #258). */
  kind: 'built_in' | 'public';
  counts: BenchmarkSuiteCounts;
  changelog: BenchmarkSuiteChangelogEntry[];
  /** Null until the suite was ever installed. */
  install: BenchmarkSuiteInstall | null;
  state: BenchmarkSuiteState;
  /** The steps of the latest install, reload, restore or uninstall (#829); null when none was recorded. */
  progress: JobProgressView | null;
}

// ─── Ontology suites (BM.20; GET /api/benchmarks/suites?kind=ontology) ──
// Shape copied from apps/api/src/benchmarks/own-ontology/own-ontology-suite.service.ts.
// Listed only for a caller who also has `ontologies:read`.

/** Why an ontology is or is not a runnable suite. */
export type BenchmarkOntologySuiteState = 'available' | 'too_few_verified_queries' | 'ontology_out_of_date';

/**
 * An ontology as a benchmark suite (`ontology:<id>`): its active verified
 * queries are the questions (category `verified`), each held out of its own
 * trial's prompt. Counts only: never a question or SQL.
 */
export interface BenchmarkOntologySuite {
  /** `ontology:<ontologyId>`. */
  key: string;
  kind: 'ontology';
  ontologyId: string;
  /** The ontology's name. */
  title: string;
  description: string;
  /** Hash of the active verified queries (`vq:…`); a run of a subset has its own. */
  version: string;
  category: 'verified';
  verifiedQueries: number;
  /** Active verified queries needed to benchmark the ontology (5). */
  minVerifiedQueries: number;
  available: boolean;
  state: BenchmarkOntologySuiteState;
  /** Available in the Data Agent; a switched-off ontology can still be benchmarked. */
  dataAgentEnabled: boolean;
}

/** The answer (202) of install, reload-data, restore and `DELETE /api/benchmarks/suites/:key`. */
export interface BenchmarkSuiteOperationResponse {
  key: string;
  status: BenchmarkSuiteInstallStatus;
  progress: JobProgressView | null;
  install: BenchmarkSuiteInstall;
}

// ─── One suite (GET /api/benchmarks/suites/:key, .../changes, .../questions) ──
// Shapes copied from `get`, `changes` and `questions` in
// apps/api/src/benchmarks/suites/suite-install.service.ts (BM.6, #243; spec §5).

/** Why the ontology is out of date: the model changed after the last build, or the build did not record its model. */
export type BenchmarkOntologyOutOfDateReason = 'model_changed' | 'build_not_recorded';

/** `GET /api/benchmarks/suites/:key`: the suite, its install and its four layers. */
/** What a registered public pack carries (BM.21, #258; `publicPack` of `GET /api/benchmarks/suites/:key`). */
export interface BenchmarkSuitePublicPack {
  /** The `rows` check's rule: `bird_ex`, `livesqlbench_soft_ex`. */
  gradingRule: string;
  /** The pack gives per-question hints, so the start may send `hints`. */
  hintsAvailable: boolean;
  publisher: string;
  homepage: string;
  licence: string;
  sourceQuestions: number;
  sampleSize: number | null;
}

/** One connection of a suite with several (#649). */
export interface BenchmarkSuiteSource {
  key: string;
  title: string;
  /** How many tables it holds. */
  tables: number;
  /** Null until the suite is installed. */
  databaseName: string | null;
}

export interface BenchmarkSuiteDetail extends BenchmarkSuite {
  /** Question count by category. */
  categories: Record<string, number>;
  /** Set for a downloaded public pack; null (or absent on older APIs) for a built-in suite. */
  publicPack?: BenchmarkSuitePublicPack | null;
  /** The connections of a suite whose data is in several databases (#649); null (or absent on older APIs) for the others. */
  sources?: BenchmarkSuiteSource[] | null;
  /** The installed version differs from the pack's. */
  versionMismatch: boolean;
  /** Null until the semantic model exists. */
  semantics: {
    state: 'factory' | 'modified';
    factoryModelHash: string | null;
    currentModelHash: string;
    factoryExamplesHash: string | null;
    currentExamplesHash: string;
    /** Entries of `GET .../changes`. */
    changeCount: number;
  } | null;
  /** Null until the ontology exists. */
  ontology: {
    id: string;
    name: string;
    status: string;
    dataAgentEnabled: boolean;
    /** Null when up to date (or unknown). */
    outOfDate: BenchmarkOntologyOutOfDateReason | null;
    builtAt: string;
  } | null;
  /** Counts only, never a value. */
  valueIndex: {
    enabled: boolean;
    state: string;
    lastRefreshedAt: string | null;
    fieldsIndexed: number;
    fieldsSkipped: number;
    valuesStored: number;
  } | null;
  layers: {
    data: { editable: false; databaseName: string | null; dataFingerprint: string | null };
    semanticModel: { editable: true; id: string | null };
    ontology: { editable: true; id: string | null };
    questions: { editable: false; count: number };
  };
}

export type BenchmarkSuiteChangeKind = 'model' | 'dataset' | 'field' | 'relationship' | 'metric' | 'verified_example';

/** One difference from factory: an element added, removed or changed. */
export interface BenchmarkSuiteChange {
  kind: BenchmarkSuiteChangeKind;
  /** `dataset`, `dataset.field`, a relationship or metric name, or a verified example's question. */
  name: string;
  change: 'added' | 'removed' | 'changed';
  /** Null when the element is not in the factory semantics. */
  factory: unknown;
  /** Null when the element was removed. */
  current: unknown;
}

/** `GET /api/benchmarks/suites/:key/changes` (404 when not installed). */
export interface BenchmarkSuiteChanges {
  key: string;
  state: 'factory' | 'modified';
  ontologyOutOfDate: boolean;
  ontologyOutOfDateReason: BenchmarkOntologyOutOfDateReason | null;
  changes: BenchmarkSuiteChange[];
}

export interface BenchmarkSuiteQuestion {
  id: string;
  question: string;
  category: string;
  /** Null for a question graded by its expected outcome instead. */
  referenceSql: string | null;
  /** The expected outcome (`cannot_answer`, `clarification`, …) when there is no reference SQL. */
  expect: unknown;
  followUpOf: string | null;
  orderMatters: boolean;
  tolerance: unknown;
}

/** `GET /api/benchmarks/suites/:key/questions`. */
export interface BenchmarkSuiteQuestions {
  key: string;
  version: number;
  categories: Record<string, number>;
  total: number;
  questions: BenchmarkSuiteQuestion[];
}

// ─── Component checks (§7: POST /api/benchmarks/checks, GET .../checks/latest, GET .../checks/:id) ──
// Shapes copied from the API (BM.7, #244): `view()` in
// apps/api/src/benchmarks/checks/component-checks.service.ts and
// `benchmarkCheckRunResultsSchema` in apps/api/src/benchmarks/benchmarks.schemas.ts.
// `GET .../checks/latest?suite=` answers 404 when the suite never ran its checks.

/** A check run's lifecycle. A run starts as `running` (there is no queue): poll while running. */
export type BenchmarkCheckRunStatus = 'running' | 'completed' | 'failed';

/**
 * A check's (or a question's) outcome. `inconclusive` means it could not run
 * (suite not installed, ontology not ready, no embeddings, value index off or
 * empty) and carries `reason`: it is never shown as a pass. `skipped`
 * questions (a single-table question in the join check, a join that cannot be
 * derived from the reference SQL) count neither way.
 */
export type BenchmarkCheckOutcome = 'passed' | 'failed' | 'inconclusive' | 'skipped';

/** The names of the checks the API runs today. A check of another name (a later phase) is shown generically. */
export const BENCHMARK_CHECK_NAMES = {
  contextPackRecall: 'context_pack_recall',
  joinPaths: 'join_paths',
  valueIndexMatches: 'value_index_matches',
} as const;

/**
 * Check-level figures, by check (null when nothing was graded):
 * - `context_pack_recall`: `questions`, `meanRecall`, `strictRecall` (share of
 *   questions whose pack held every reference table), `meanPackDatasets`,
 *   `meanPackTokens`, `inconclusive`.
 * - `join_paths`: `questions`, `exactMatchRate`, `wrongDirection` (questions
 *   with a reversed fan-out), `notDerivable` (skipped), `inconclusive`.
 * - `value_index_matches`: `phrases`, `recall`, `precision`, `matches`,
 *   `correctMatches`, `inconclusive`.
 * - `semantic_model_vs_gold` (BM.19): `relationshipsPrecision`,
 *   `relationshipsRecall`, `relationshipsF1`, and the same three for
 *   `metrics…` and `primaryKeys…` (apps/api/src/benchmarks/checks/component-checks.service.ts).
 *   SMQ.10 adds `uniqueKeysPrecision|Recall|F1`, `timeDimensionsPrecision|Recall|F1`,
 *   `datatypeAccuracy`, `metricsMatchedViaDefaultAggregation`, `rejectedProposals`,
 *   `rejectedRelationships` and `rejectedMetrics`.
 */
export type BenchmarkCheckMetrics = Record<string, number | null>;

export interface BenchmarkCheckQuestionResult {
  questionId: string;
  outcome: BenchmarkCheckOutcome;
  detail?: string;
  /** Structured detail: table names, edge keys, counts, timings (never a warehouse value). */
  data?: Record<string, unknown>;
}

export interface BenchmarkCheck {
  name: string;
  outcome: BenchmarkCheckOutcome;
  /** Graded (not skipped) questions or phrases. */
  total: number;
  passed: number;
  /** Why the check is inconclusive. */
  reason?: string;
  metrics?: BenchmarkCheckMetrics;
  durationMs?: number;
  perQuestion: BenchmarkCheckQuestionResult[];
}

export interface BenchmarkCheckRunResults {
  /** Ontology the checks ran on (null when the suite is not installed). */
  ontologyId?: string | null;
  /** Why the whole run failed (an unexpected error or an API restart). */
  error?: string;
  durationMs?: number;
  checks: BenchmarkCheck[];
}

/** A component check run (`benchmark_check_runs`). */
export interface BenchmarkCheckRun {
  id: string;
  suiteKey: string;
  suiteVersion: string;
  semanticsFingerprint: string | null;
  status: BenchmarkCheckRunStatus;
  /** The commit the API ran (KNECTA_GIT_SHA), or null when not recorded. */
  commit: string | null;
  startedAt: string;
  completedAt: string | null;
  /** One step per check (#829); null for a run recorded before steps were. */
  progress: JobProgressView | null;
  /** Null while running (or when the stored results do not parse). */
  results: BenchmarkCheckRunResults | null;
}

/** `POST /api/benchmarks/checks` body (202, the new run; 409 `CHECKS_RUNNING` while one is going). */
export interface StartBenchmarkChecksBody {
  suite: string;
}

// ─── Answer benchmarks (§8: GET /api/benchmarks, GET /api/benchmarks/:id, ...) ──

/** A benchmark's lifecycle. `queued` and `running` are live: poll. */
export type BenchmarkStatus = 'queued' | 'running' | 'completed' | 'cancelled' | 'failed';

/**
 * The suite's semantics when the benchmark started (§5): factory settings or
 * modified, or `generated` when every ontology arm used the generated variant (BM.19).
 */
export type BenchmarkSemanticsState = 'factory' | 'modified' | 'generated';

/** Semantics of an ontology arm (BM.19): the installed (gold) model or the generated variant. */
export type BenchmarkArmSemantics = 'gold' | 'generated';

/** Data Agent mode of an arm (DA4.15): `standard` unless set; ontology arms only. */
export type BenchmarkArmAgentMode = 'standard' | 'deep_research';

/** One arm: a provider, a model and a mode (with or without the ontology). */
export interface BenchmarkArmSummary {
  /** Stable within the benchmark, e.g. `a1`. */
  ref: string;
  label: string;
  /** The registered model the arm ran on (MDL.9, #1395); null for one by provider and model name. Absent from older responses. */
  modelId?: string | null;
  /** Its display name when the benchmark started. */
  modelName?: string | null;
  provider: string;
  /** The arm's model, else the provider model of the settings snapshot; null when neither is known. */
  model: string | null;
  mode: BenchmarkArmMode;
  /** Gold unless set; null for a schema-only arm (BM.19). Absent from older responses. */
  semantics?: BenchmarkArmSemantics | null;
  /** Standard unless set (DA4.15). Absent from older responses. */
  agentMode?: BenchmarkArmAgentMode;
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
  /** Null: no call had a known price, so the spend is unknown, never $0. */
  spentUsd: number | null;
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
  // The fields below are returned by the API (`BenchmarkDetailView`); optional so older fixtures still type.
  /** Seconds before one trial is stopped. */
  trialTimeoutSeconds?: number | null;
  orderSeed?: number | null;
  /** BM.21: a public pack's hints given to every arm (true) or none (false); null when the config does not record it. */
  hints?: boolean | null;
  /** The commit the API ran (KNECTA_GIT_SHA); null when not recorded. */
  commit?: string | null;
  semanticsFingerprint?: string | null;
  baselineId?: string | null;
  updatedAt?: string;
}

// ─── New benchmark form (BM.15, #252): start body and estimate ──
// Shapes copied from apps/api/src/benchmarks/api/dto/benchmarks.dto.ts and
// apps/api/src/benchmarks/api/estimate.ts (docs/API.md, "Answer benchmarks").

/**
 * One arm of the start body: a registered model, or a provider (type, name or
 * `llm_providers` id) with a model name; never both (400). And a mode.
 */
export interface CreateBenchmarkArm {
  /** A registered model (MDL.9, #1395), in place of `provider`, `providerId` and `model`. */
  modelId?: string;
  /** Provider type or name (`openai`, `anthropic`, ...). Without `modelId`, one of `provider` or `providerId` is required. */
  provider?: string;
  /** An `llm_providers` id, resolved to its type by the API. */
  providerId?: string;
  /** Omitted: the provider's saved Data Agent model. */
  model?: string;
  mode: BenchmarkArmMode;
  /** Default the display name of the registered model, else "<provider> · <model>" (plus " (control)" for schema_only). Unique within the benchmark. */
  label?: string;
  /** Ontology arms only; default `gold` (BM.19). `generated` needs a current generated variant (409 otherwise). */
  semantics?: BenchmarkArmSemantics;
  /** Ontology arms only; default `standard` (DA4.15). */
  agentMode?: BenchmarkArmAgentMode;
}

/**
 * `POST /api/benchmarks` body (201, status `queued`). Errors: 409
 * `BENCHMARK_RUNNING`, `SUITE_NOT_READY`, `SUITE_VERSION_MISMATCH`,
 * `ONTOLOGY_OUT_OF_DATE`, `GENERATED_SEMANTICS_NOT_READY`, `GENERATED_SEMANTICS_STALE`; 400 `INVALID_BENCHMARK`, `PROVIDER_NOT_CONFIGURED`, `MODEL_NOT_FOUND`;
 * 403 `BENCHMARKS_DISABLED`. Omitted values take the `benchmarks` settings.
 */
export interface CreateBenchmarkBody {
  name: string;
  suite: string;
  arms: CreateBenchmarkArm[];
  /** Omitted: the whole suite. */
  categories?: string[];
  questionIds?: string[];
  /** 1 to 10. */
  trialsPerQuestion?: number;
  /** 0 to 100000. */
  budgetUsd?: number;
  /** 10 to 3600. */
  trialTimeoutSeconds?: number;
  /**
   * BM.21 (#258): give a public pack's per-question hints to every arm (true)
   * or to none (false, the default). Sent only for a suite with hints.
   */
  hints?: boolean;
}

/** `POST /api/benchmarks/estimate` body: the start body; the name is optional. */
export type EstimateBenchmarkBody = Omit<CreateBenchmarkBody, 'name'> & { name?: string };

/** Per-trial tokens, model calls and duration the estimate is priced from. */
export interface BenchmarkTrialProfile {
  promptTokens: number;
  completionTokens: number;
  llmCalls: number;
  durationMs: number;
}

export interface BenchmarkProfileRange {
  /** Median per trial: the low end. */
  median: BenchmarkTrialProfile;
  /** 90th percentile per trial: the high end. */
  p90: BenchmarkTrialProfile;
  /** Trials the profile came from (0 for pack defaults). */
  sampleTrials: number;
}

/** What the estimate rests on: the last completed benchmark on the suite, or the pack defaults. */
export interface BenchmarkEstimateBasis {
  source: 'last_benchmark' | 'pack_defaults';
  benchmarkId: string | null;
  benchmarkName: string | null;
  completedAt: string | null;
  /** In words, for the side panel. */
  description: string;
  profile: BenchmarkProfileRange;
  schemaOnlyProfile: BenchmarkProfileRange | null;
}

export interface BenchmarkEstimateArm {
  ref: string;
  label: string;
  /** The registered model of the arm (MDL.9, #1395); null for one by provider and model name. */
  modelId?: string | null;
  modelName?: string | null;
  provider: string;
  model: string | null;
  mode: BenchmarkArmMode;
  /** Null for a schema-only arm (BM.19). Absent from older responses. */
  semantics?: BenchmarkArmSemantics | null;
  /** Standard unless set (DA4.15). Absent from older responses. */
  agentMode?: BenchmarkArmAgentMode;
  trials: number;
  /** Null when the arm's model has no price. */
  spendUsd: { low: number; high: number } | null;
  /** False when the arm's model has no price (it adds nothing to the spend). */
  priced: boolean;
}

/** `POST /api/benchmarks/estimate` response: trials, spend range and time. */
export interface BenchmarkEstimate {
  /** questions × arms × trials per question. */
  trials: number;
  /** Questions selected (follow-up parents included). */
  questions: number;
  trialsPerQuestion: number;
  /** Null when no arm has a price: the spend is unknown, never $0. */
  spendUsd: { low: number; high: number } | null;
  /** False when a model price is unknown: the range is a lower bound. */
  costKnown: boolean;
  durationSeconds: { low: number; high: number };
  /** The budget the estimate was compared with (the body's, else the setting). */
  budgetUsd: number;
  /** The high end of the spend is above the budget: the run may stop early. Null: it cannot be told, because a price is unknown. */
  mayExceedBudget: boolean | null;
  perArm: BenchmarkEstimateArm[];
  basis: BenchmarkEstimateBasis;
  /** Null unless an arm uses the generated semantics (BM.19). Absent from older responses. */
  generation?: BenchmarkGenerationEstimate | null;
}

// ─── Trials (GET /api/benchmarks/:id/trials, GET /api/benchmarks/:id/trials/:trialId) ──
// Shapes copied from `trialSummary` and `getTrial` in
// apps/api/src/benchmarks/api/benchmarks-api.service.ts (BM.11, #248).

/** A trial's lifecycle: `skipped` covers a cancelled benchmark and a follow-up whose parent failed. */
export type BenchmarkTrialStatus = 'pending' | 'running' | 'completed' | 'skipped';

/** One row of `GET /api/benchmarks/:id/trials` (in run order). Never a result row. */
export interface BenchmarkTrialSummary {
  id: string;
  benchmarkId: string;
  questionId: string;
  category: string;
  armRef: string;
  armLabel: string;
  armMode: BenchmarkArmMode;
  /** 0-based attempt of this question on this arm. */
  trialIndex: number;
  /** Position in the run order. */
  slot: number;
  status: BenchmarkTrialStatus;
  /** Null until judged. */
  verdict: BenchmarkTrialVerdict | null;
  failureReason: string | null;
  expectedOutcome: string | null;
  outcome: string | null;
  durationMs: number | null;
  llmCalls: number | null;
  costUsd: number | null;
  costKnown: boolean;
  startedAt: string | null;
  completedAt: string | null;
}

/** Filters and paging of `GET /api/benchmarks/:id/trials` (`arm` is an arm ref; pageSize 1 to 200, default 50). */
export interface BenchmarkTrialsQuery {
  page?: number;
  pageSize?: number;
  status?: BenchmarkTrialStatus;
  verdict?: BenchmarkTrialVerdict;
  arm?: string;
  category?: string;
  question?: string;
}

export interface BenchmarkTrialListResponse {
  items: BenchmarkTrialSummary[];
  total: number;
  page: number;
  pageSize: number;
  totalPages: number;
}

/** One join the resolver returned: `from` is the many side, `to` the one side. */
export interface BenchmarkTrialGroundingJoin {
  from: string;
  to: string;
  /** Declared relationship name. */
  relationship: string;
}

/** A trial's grounding (BM.27, #293): `apps/api/src/benchmarks/api/trial-grounding.ts`. */
export interface BenchmarkTrialGrounding {
  /** Datasets of the context pack, in pack order; `needed` = read by the reference SQL. */
  datasets: Array<{ name: string; needed: boolean }>;
  /** False when the question has no reference SQL: no dataset is marked needed. */
  neededKnown: boolean;
  /** `[]` when every step reads one dataset; null when no join plan was recorded. */
  joinPath: BenchmarkTrialGroundingJoin[] | null;
}

/** `GET /api/benchmarks/:id/trials/:trialId` (the trial page, #254). */
export interface BenchmarkTrialDetail extends BenchmarkTrialSummary {
  /**
   * The named checks of the grading (§8.2): `outcome`, `rows`, `no_sql`,
   * `declared_joins`. The API sends `pass` (`benchmarkCheckSchema`); `outcome`
   * is kept for older fixtures. `detail` never holds a result value.
   */
  checks: Array<{ name: string; pass?: boolean; outcome?: string; detail?: string | null; [key: string]: unknown }>;
  /** Can hold warehouse literals (`benchmarks:read`). */
  finalSql: string | null;
  /** Row counts and the kind of mismatch: never a row. */
  resultSummary: Record<string, unknown> | null;
  metrics: {
    durationMs: number | null;
    timeToFirstTextMs: number | null;
    llmCalls: number | null;
    promptTokens: number | null;
    completionTokens: number | null;
    costUsd: number | null;
    costKnown: boolean;
    phaseDurationsMs: Record<string, number> | null;
    revisionsUsed: number | null;
    retrievalRecall: number | null;
    guards: unknown;
    caveatCount: number | null;
    fallbackOccurred: boolean | null;
    models: unknown;
  };
  /** Null when the suite no longer has the question. */
  question: {
    text: string;
    referenceSql: string | null;
    expect: unknown;
    followUpOf: string | null;
    orderMatters: boolean;
  } | null;
  /** The same question across arms and attempts (ids and outcomes only). */
  siblings: Array<{
    id: string;
    armRef: string;
    armLabel: string;
    trialIndex: number;
    status: BenchmarkTrialStatus;
    verdict: BenchmarkTrialVerdict | null;
    failureReason: string | null;
  }>;
  traceAvailable: boolean;
  /**
   * The context pack and the join path (BM.27, #293; spec §11.5). Dataset and
   * relationship names only, never a value. Null when nothing was recorded
   * (schema-only arm, no assistant message).
   */
  grounding: BenchmarkTrialGrounding | null;
  /** Only for a caller who also has `data_agent:read`. */
  trace: { chatId: string; messageId: string } | null;
}

/** `GET /api/benchmarks/:id/export?format=`. */
export type BenchmarkExportFormat = 'json' | 'csv';

/** Live: the page polls every 5 seconds while one of these is true. */
export function isBenchmarkLive(status: BenchmarkStatus): boolean {
  return status === 'queued' || status === 'running';
}

export function isCheckRunLive(status: BenchmarkCheckRunStatus): boolean {
  return status === 'running';
}

/**
 * The generation line of an estimate (BM.19): what generating the suite's
 * semantic model costs. Kept out of `spendUsd` and the budget: the variant is
 * generated before the benchmark starts.
 */
export interface BenchmarkGenerationEstimate {
  /** A current variant exists: nothing to generate, costs 0. */
  cached: boolean;
  needsGeneration: boolean;
  /** Expected US dollars; null when there is no basis (never generated) or no price for the model of the last generation. */
  usd: number | null;
  /** False when a model price is unknown or there is no basis. */
  known: boolean;
  basis: 'cached' | 'last_generation' | 'none';
  /** Cost of the last generation, when one was recorded. */
  lastCost: { usd: number; known: boolean } | null;
  /** Refs of the arms that use the generated semantics. */
  arms: string[];
}

// ─── Trial trace (BM.25, #281) ───────────────────────────────────────────────

/** One LLM call of a trial: the same record as the Data Agent traces route. */
export type BenchmarkTrialTrace = import('./index').LlmTraceRecord;

// ─── Compare with a baseline (BM.12, #249; docs/specs/BENCHMARKS.md §10) ────
// Hand-written copy of `apps/api/src/benchmarks/compare/compare-benchmarks.ts`
// (`BenchmarkComparison`); change both together.

/** `not_comparable` when a side has no value. A delta within noise is shown neutral. */
export type BenchmarkDeltaDirection = 'better' | 'worse' | 'same' | 'not_comparable';

export type BenchmarkCompareMetric =
  | 'accuracy'
  | 'allTrialsPass'
  | 'reliabilityScore'
  | 'costPerCorrectUsd'
  | 'latencyMedianMs'
  | 'medianLlmCalls'
  | 'contextPackRecall';

export interface BenchmarkMetricDelta {
  /** `rate`: noise from the Wilson 95% intervals (overlap); `value`: relative change under 5%. */
  kind: 'rate' | 'value';
  higherIsBetter: boolean;
  baseline: number | null;
  current: number | null;
  /** current − baseline. */
  delta: number | null;
  /** delta / |baseline|; null when the baseline is 0 or a side is missing. */
  relativeChange: number | null;
  direction: BenchmarkDeltaDirection;
  withinNoise: boolean;
  baselineInterval?: { low: number; high: number } | null;
  currentInterval?: { low: number; high: number } | null;
  /** Cost only: a figure is a lower bound (a price was unknown). */
  atLeast?: { baseline: boolean; current: boolean };
}

export type BenchmarkGroupDeltas = Record<BenchmarkCompareMetric, BenchmarkMetricDelta>;

export interface BenchmarkCompareArm {
  ref: string;
  label: string;
  mode: BenchmarkArmMode;
}

export interface BenchmarkFlippedQuestion {
  questionId: string;
  category: string;
  /** A trial of this benchmark (passing for `fixed`, not passing for `broken`). */
  currentTrialId: string | null;
  /** A trial of the baseline (not passing for `fixed`, passing for `broken`). */
  baselineTrialId: string | null;
}

export interface BenchmarkArmComparison {
  current: BenchmarkCompareArm;
  baseline: BenchmarkCompareArm;
  matchedBy: 'ref' | 'label';
  deltas: BenchmarkGroupDeltas;
  categories: Array<{ category: string; inCurrent: boolean; inBaseline: boolean; deltas: BenchmarkGroupDeltas }>;
  comparedQuestions: number;
  flipped: { fixed: BenchmarkFlippedQuestion[]; broken: BenchmarkFlippedQuestion[] };
}

export interface BenchmarkCompareSide {
  id: string;
  name: string;
  status: string;
  suiteKey: string;
  suiteVersion: string;
  commit: string | null;
  semanticsState: string | null;
  semanticsFingerprint: string | null;
  startedAt: string | null;
  completedAt: string | null;
  headlineWithheld: boolean;
  headlineWithheldReason: string | null;
}

/** `GET /api/benchmarks/:id/compare?baseline=` (409 `BENCHMARK_SUITE_MISMATCH` across suites or versions). */
export interface BenchmarkComparison {
  format: 'benchmark-compare';
  version: 1;
  current: BenchmarkCompareSide;
  baseline: BenchmarkCompareSide;
  sameCommit: boolean | null;
  sameSemantics: boolean | null;
  /** Dotted settings-snapshot keys whose values differ (keys only). */
  settingsDifferences: string[];
  arms: BenchmarkArmComparison[];
  unmatchedArms: { current: BenchmarkCompareArm[]; baseline: BenchmarkCompareArm[] };
}
