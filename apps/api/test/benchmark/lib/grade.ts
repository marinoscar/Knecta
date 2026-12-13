import { compareResultSets } from './compare';
import { BenchmarkQuestion, ResultSet, RunMetrics } from './types';

export interface GradeContext {
  /** result of the reference SQL (answer questions only) */
  reference?: ResultSet;
  /** result of running the agent's final SQL on the fixture, when it ran */
  actual?: ResultSet | null;
  /** error from running the agent's final SQL on the fixture */
  actualError?: string | null;
}

export interface Grade {
  correct: boolean;
  failureReason: string | null;
}

const ok: Grade = { correct: true, failureReason: null };
const fail = (reason: string): Grade => ({ correct: false, failureReason: reason });

/** Decide whether one run answered the question correctly. */
export function gradeRun(question: BenchmarkQuestion, metrics: RunMetrics, ctx: GradeContext): Grade {
  if (metrics.outcome === 'error') {
    return fail(`agent error: ${metrics.errorMessage ?? 'unknown'}`);
  }

  if (question.expect) {
    return metrics.outcome === question.expect ? ok : fail(`expected ${question.expect}, got ${metrics.outcome}`);
  }

  if (metrics.outcome !== 'answer') return fail(`expected an answer, got ${metrics.outcome}`);
  if (!metrics.finalSql) return fail('no SQL query ran');
  if (ctx.actualError) return fail(`agent SQL failed on the fixture: ${ctx.actualError}`);
  if (!ctx.actual) return fail('agent result not available');
  if (!ctx.reference) return fail('reference result not available');

  const cmp = compareResultSets(ctx.reference, ctx.actual, {
    orderMatters: question.orderMatters,
    tolerance: question.tolerance,
  });
  return cmp.equal ? ok : fail(`result mismatch: ${cmp.reason}`);
}
