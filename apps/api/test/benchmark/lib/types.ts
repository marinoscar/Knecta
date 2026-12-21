/** Shared types for the Data Agent benchmark harness. */

// The question shape lives with the suite packs in the product (BM.3, #240).
export { CATEGORIES } from '../../../src/benchmarks/suites/questions';
export type { BenchmarkQuestion, Category, Expectation } from '../../../src/benchmarks/suites/questions';
import type { BenchmarkQuestion, Category, Expectation } from '../../../src/benchmarks/suites/questions';

// Grading types live in the product with the grading rules (BM.8, #245).
export type { OutcomeType, ResultSet, TimedEvent, TraceRow, RunMetrics } from '../../../src/benchmarks/grading/types';
import type { RunMetrics } from '../../../src/benchmarks/grading/types';
import type { Scorecard } from '../../../src/benchmarks/scorecard';

export interface RunResult {
  run: number;
  correct: boolean;
  /** why the run was graded incorrect; null when correct */
  failureReason: string | null;
  metrics: RunMetrics;
  /** BM.23: cost of the run's LLM calls with the price table; absent in older reports. */
  costUsd?: number | null;
  /** False when a model of the run had no price (costUsd is then a lower bound). */
  costKnown?: boolean | null;
}

export interface QuestionResult {
  id: string;
  category: Category;
  question: string;
  expect?: Expectation;
  accuracy: number;
  runs: RunResult[];
}

export interface Distribution {
  median: number | null;
  p90: number | null;
}

export interface CategoryStats {
  questions: number;
  runs: number;
  correctRuns: number;
  accuracy: number;
  durationMs: Distribution;
  timeToFirstTextMs: Distribution;
  llmCalls: Distribution;
  totalTokens: Distribution;
  meanRevisions: number;
  fallbackRate: number;
  verifierBypassRate: number;
  /** median wall-clock ms per phase */
  phaseMedianMs: Record<string, number>;
  /** Mean retrieval recall over runs that have one (DA2.6); null when none. */
  retrievalRecall?: number | null;
}

export interface ReportSettings {
  provider: string;
  model: string;
  temperature: number | null;
  runsPerQuestion: number;
  questionCount: number;
  filter: string | null;
  fixtureFingerprint: string;
  gitSha: string | null;
  /** DA2.15: verified queries loaded into the benchmark ontology for this run (0 or absent: none). */
  verifiedQueries?: number;
}

export interface BenchmarkReport {
  schemaVersion: 1;
  generatedAt: string;
  settings: ReportSettings;
  overall: CategoryStats;
  categories: Partial<Record<Category, CategoryStats>>;
  questions: QuestionResult[];
  /**
   * BM.23: the product scorecard (`src/benchmarks/scorecard`, docs/specs/BENCHMARKS.md §9)
   * computed from the runs, one arm. Absent in reports written before it.
   */
  scorecard?: Scorecard;
}
