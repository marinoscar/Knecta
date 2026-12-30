// Benchmark scorecard (issue #247, docs/specs/BENCHMARKS.md §9).
// Hand-written copy of `Scorecard`, inferred from `scorecardSchema` in
// apps/api/src/benchmarks/scorecard/scorecard.schema.ts. The web does not
// import from apps/api: change both together.

export const BENCHMARK_SCORECARD_FORMAT = 'benchmark-scorecard';
export const BENCHMARK_SCORECARD_VERSION = 2;

export type BenchmarkArmMode = 'ontology' | 'schema_only';
export type BenchmarkTrialVerdict = 'pass' | 'fail' | 'error' | 'skipped';
/** Per question and arm: all k trials passed, some, none, or nothing judged yet. */
export type BenchmarkMatrixState = 'all' | 'mixed' | 'none' | 'not_judged';

/** Wilson 95% interval, shares between 0 and 1. */
export interface BenchmarkInterval {
  low: number;
  high: number;
}

export interface BenchmarkAccuracy {
  passes: number;
  fails: number;
  /** passes + fails; `error` and `skipped` are never in a rate denominator. */
  judged: number;
  rate: number | null;
  interval: BenchmarkInterval | null;
}

export interface BenchmarkCountedReason {
  reason: string;
  count: number;
}

export interface BenchmarkGuardStats {
  name: string;
  recorded: number;
  fired: number;
  firedAndPassed: number;
}

export interface BenchmarkCost {
  /** Null: no trial had a known price, so the cost is unknown, never $0. The two figures below are null then too. */
  totalUsd: number | null;
  medianPerTrialUsd: number | null;
  perCorrectUsd: number | null;
  /** A price was unknown: show every figure as "at least". */
  atLeast: boolean;
}

export interface BenchmarkGroupMetrics {
  trials: number;
  questions: number;
  errors: number;
  skipped: number;
  accuracy: BenchmarkAccuracy;
  allTrialsPass: { questions: number; of: number; share: number | null };
  /** -1 to +1. */
  reliabilityScore: number | null;
  cost: BenchmarkCost;
  latency: {
    medianMs: number | null;
    p90Ms: number | null;
    medianTimeToFirstTextMs: number | null;
  };
  medianLlmCalls: number | null;
  /** Null for a schema_only arm ("Not applicable"). */
  meanRetrievalRecall: number | null;
  guards: BenchmarkGuardStats[];
  failureReasons: BenchmarkCountedReason[];
  errorReasons: BenchmarkCountedReason[];
  /** Deep research figures; absent when no judged trial carries a research report. */
  research?: {
    trials: number;
    medianSubQuestions: number | null;
    medianQueries: number | null;
    stoppedBy: BenchmarkCountedReason[];
  };
}

export interface BenchmarkRanking {
  rank: number;
  tied: boolean;
  /** Fewer than 30 judged trials. */
  provisional: boolean;
  leader: boolean;
  cheapestPerCorrect: boolean;
}

export interface BenchmarkCategoryMetrics extends BenchmarkGroupMetrics {
  category: string;
}

export interface BenchmarkArmScorecard extends BenchmarkGroupMetrics {
  ref: string;
  label: string;
  mode: BenchmarkArmMode;
  /** A schema_only arm, labelled "Control". */
  control: boolean;
  ranking: BenchmarkRanking;
  categories: BenchmarkCategoryMetrics[];
}

export interface BenchmarkHealth {
  executedTrials: number;
  errorTrials: number;
  errorRate: number | null;
  maxErrorRate: number;
  /** Show "Headline withheld" in place of an accuracy figure. */
  headlineWithheld: boolean;
  reason: string | null;
}

export interface BenchmarkProgress {
  total: number;
  byStatus: Record<string, number>;
  byVerdict: { pass: number; fail: number; error: number; skipped: number; none: number };
  judged: number;
}

export interface BenchmarkMatrixCell {
  armRef: string;
  state: BenchmarkMatrixState;
  passes: number;
  judged: number;
  trials: number;
}

export interface BenchmarkMatrixRow {
  questionId: string;
  category: string;
  cells: BenchmarkMatrixCell[];
}

export interface BenchmarkNotAlwaysPassed extends BenchmarkMatrixRow {
  mostCommonReason: string | null;
  sampleTrialId: string | null;
}

export interface BenchmarkOntologyLift {
  controlArmRef: string;
  ontologyArmRef: string;
  accuracyDeltaPoints: number | null;
  fixedQuestionIds: string[];
  brokenQuestionIds: string[];
}

export interface BenchmarkScorecard {
  format: typeof BENCHMARK_SCORECARD_FORMAT;
  version: typeof BENCHMARK_SCORECARD_VERSION;
  computedAt: string;
  trialsPerQuestion: number | null;
  progress: BenchmarkProgress;
  health: BenchmarkHealth;
  /** In ranking order. */
  arms: BenchmarkArmScorecard[];
  categories: string[];
  matrix: BenchmarkMatrixRow[];
  notAlwaysPassed: BenchmarkNotAlwaysPassed[];
  /** One entry per schema_only arm and ontology arm on the same provider and model; null ("Not measured") without such a pair. */
  ontologyLift: BenchmarkOntologyLift[] | null;
}
