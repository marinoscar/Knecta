import { compareResultSets } from './compare';
import { BenchmarkQuestion, ResultSet, RunMetrics } from './types';

export interface GradeContext {
  /** result of the reference SQL (answer questions only) */
  reference?: ResultSet;
  /** result of running the agent's final SQL on the fixture, when it ran */
  actual?: ResultSet | null;
  /** error from running the agent's final SQL on the fixture */
  actualError?: string | null;
  /** `query_database` calls the agent started (`countQueryCalls`); information answers must have none (DA3.6). */
  queryCalls?: number;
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

  // DA4.17: the developer runner runs Standard answers only, which list no
  // unanswered parts, so a partial question cannot pass here (the product
  // grades it on the research report: `trial-grade.ts`, check `unanswered`).
  if (question.expect === 'partial') {
    return fail('expected a partial research report listing what it could not answer; the developer runner has none');
  }

  if (question.expect) {
    if (metrics.outcome !== question.expect) return fail(`expected ${question.expect}, got ${metrics.outcome}`);
    // DA3.6: an information answer is graded on its route and on the absence of SQL
    if (question.expect === 'information') {
      if (metrics.finalSql) return fail('expected no SQL for an information answer, but a query ran');
      if ((ctx.queryCalls ?? 0) > 0) return fail(`expected no SQL for an information answer, got ${ctx.queryCalls} query call(s)`);
    }
    return ok;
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
