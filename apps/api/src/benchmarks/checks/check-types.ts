/**
 * Shared shapes and the outcome rule of the component checks (BM.7, #244;
 * docs/specs/BENCHMARKS.md §7).
 */
import type { BenchmarkCheckRunResults } from '../benchmarks.schemas';

export type CheckResult = BenchmarkCheckRunResults['checks'][number];
export type CheckQuestionResult = CheckResult['perQuestion'][number];
export type CheckOutcome = CheckResult['outcome'];

export const CHECK_NAMES = {
  contextPackRecall: 'context_pack_recall',
  joinPaths: 'join_paths',
  valueIndexMatches: 'value_index_matches',
  /** BM.19: the generated semantic model against the gold one (relationships, metrics, primary keys). */
  semanticModelVsGold: 'semantic_model_vs_gold',
} as const;
export type CheckName = (typeof CHECK_NAMES)[keyof typeof CHECK_NAMES];

/**
 * Outcome of a whole check from its questions. Any failed question fails the
 * check. Otherwise, any inconclusive question (or no graded question at all)
 * makes it inconclusive: a check that could not run is never a pass.
 * Skipped questions do not count either way.
 */
export function checkOutcome(perQuestion: CheckQuestionResult[]): CheckOutcome {
  const graded = perQuestion.filter((q) => q.outcome !== 'skipped');
  if (graded.some((q) => q.outcome === 'failed')) return 'failed';
  if (graded.length === 0 || graded.some((q) => q.outcome === 'inconclusive')) return 'inconclusive';
  return 'passed';
}

/** A check that could not run at all: every question is left out, with the reason. */
export function inconclusiveCheck(name: CheckName, reason: string): CheckResult {
  return { name, outcome: 'inconclusive', total: 0, passed: 0, reason, perQuestion: [] };
}

/** Counts of graded (not skipped) questions. */
export function counts(perQuestion: CheckQuestionResult[]): { total: number; passed: number } {
  const graded = perQuestion.filter((q) => q.outcome !== 'skipped');
  return { total: graded.length, passed: graded.filter((q) => q.outcome === 'passed').length };
}

export function mean(values: number[]): number | null {
  if (values.length === 0) return null;
  return round(values.reduce((a, b) => a + b, 0) / values.length);
}

export function round(n: number, digits = 4): number {
  const f = 10 ** digits;
  return Math.round(n * f) / f;
}
