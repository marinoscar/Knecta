/**
 * Grading of one benchmark trial (BM.8, #245; docs/specs/BENCHMARKS.md §8.2).
 *
 * The rules of the command-line runner (`gradeRun`, `compareResultSets`)
 * become named checks: `outcome`, `rows` and `no_sql` (information). New in
 * the product: `no_sql` for `cannot_answer`, `declared_joins`, and the
 * separate `error` verdict for infrastructure failures (the command-line
 * runner grades an agent error as a fail and has no `error` verdict).
 *
 * Pure: no Nest, no Prisma, no I/O. Check details never carry a result value:
 * a mismatch is described by its kind and by row and column counts only.
 */
import { compareWithRule, type GradingRuleName } from './pack-rules';
import type { BenchmarkQuestion, OutcomeType, ResultSet } from './types';

/** `reference` (BM.20): an ontology suite's reference SQL ran on the owner's warehouse. */
export const TRIAL_CHECK_NAMES = ['outcome', 'rows', 'no_sql', 'declared_joins', 'reference'] as const;
export type TrialCheckName = (typeof TRIAL_CHECK_NAMES)[number];

/** One named check of a trial. */
export interface TrialCheck {
  name: TrialCheckName;
  pass: boolean;
  detail: string | null;
}

export const FAIL_REASONS = ['wrong_result', 'wrong_outcome', 'agent_error'] as const;
export type TrialFailReason = (typeof FAIL_REASONS)[number];

export const ERROR_REASONS = [
  'no_model_output',
  'provider_error',
  'timeout',
  'warehouse_unreachable',
  'grader_error',
  /** BM.20: an ontology suite's reference SQL (a verified query) failed; the agent was not called. */
  'reference_error',
] as const;
export type TrialErrorReason = (typeof ERROR_REASONS)[number];

export type TrialGradeVerdict = 'pass' | 'fail' | 'error';

/** Kind of a `rows` mismatch; stored in `result_summary` (never the values). */
export type MismatchKind =
  | 'row_count'
  | 'column_count'
  | 'columns_not_matched'
  | 'row_order'
  | 'row_values'
  | 'no_sql'
  | 'sql_failed';

export interface TrialResultSummary {
  expectedRowCount: number | null;
  actualRowCount: number | null;
  mismatchKind: MismatchKind | null;
}

export interface TrialGrade {
  verdict: TrialGradeVerdict;
  /** `fail`: a TrialFailReason; `error`: a TrialErrorReason; `pass`: null. */
  failureReason: TrialFailReason | TrialErrorReason | null;
  checks: TrialCheck[];
  resultSummary: TrialResultSummary;
  /** One line for logs and the trial page (no values). */
  detail: string | null;
}

/** An infrastructure failure found before grading (timeout, provider, warehouse). */
export interface TrialInfraError {
  reason: TrialErrorReason;
  message: string;
  /** Record the message as this failed check (BM.20: `reference`), so the trial lists the error. */
  check?: TrialCheckName;
}

export interface TrialGradeInput {
  question: Pick<BenchmarkQuestion, 'id' | 'expect' | 'orderMatters' | 'tolerance' | 'referenceSql'>;
  /** `schema_only` arms have no ontology: `declared_joins` does not apply. */
  armMode: 'ontology' | 'schema_only';
  outcome: OutcomeType;
  /** Agent error message, when the outcome is `error`. */
  errorMessage?: string | null;
  finalSql: string | null;
  /** `query_database` calls the agent started (dry runs included). */
  queryCalls: number;
  /** Result of the reference SQL; absent for questions with `expect`. */
  reference?: ResultSet | null;
  referenceError?: string | null;
  /** The agent's final SQL re-run on the suite database. */
  actual?: ResultSet | null;
  actualError?: string | null;
  /**
   * Violations of `checkAllQueryJoins` for the final queries; empty when every
   * join is declared; null when the join declarations were not recorded.
   */
  joinViolations: string[] | null;
  /** Set by the executor for a timeout, provider failure or warehouse outage. */
  infraError?: TrialInfraError | null;
  /** BM.21: the rule of the `rows` check (a public pack's own); absent is Knecta's. */
  rule?: GradingRuleName;
}

const MAX_DETAIL = 500;

function clip(text: string): string {
  const oneLine = text.replace(/\s+/g, ' ').trim();
  return oneLine.length > MAX_DETAIL ? `${oneLine.slice(0, MAX_DETAIL - 1)}…` : oneLine;
}

/**
 * Connection-level warehouse failures (as opposed to an SQL error): the
 * suite database could not be reached, so the trial is an `error`, not a fail.
 */
const WAREHOUSE_UNREACHABLE =
  /ECONNREFUSED|ECONNRESET|ENOTFOUND|EHOSTUNREACH|ETIMEDOUT|EAI_AGAIN|connection terminated|connection refused|could not connect|timeout acquiring|acquire timeout|too many clients|the database system is (starting up|shutting down)|terminating connection|server closed the connection|password authentication failed|no pg_hba\.conf entry|connection not found|database .* does not exist/i;

export function isWarehouseUnreachable(message: string | null | undefined): boolean {
  return !!message && WAREHOUSE_UNREACHABLE.test(message);
}

/** Kind of mismatch for a `compareResultSets` reason. */
export function mismatchKindOf(reason: string | null): MismatchKind | null {
  if (!reason) return null;
  if (/^row count differs/.test(reason)) return 'row_count';
  if (/column count differs|too few columns/.test(reason)) return 'column_count';
  if (/no matching columns/.test(reason)) return 'columns_not_matched';
  if (/order matters/.test(reason)) return 'row_order';
  return 'row_values';
}

/** A value-free description of a mismatch (the compare reason can quote a row). */
function mismatchDetail(kind: MismatchKind, reason: string | null): string {
  switch (kind) {
    case 'row_count':
    case 'column_count':
    case 'row_order':
      return reason ?? kind;
    case 'columns_not_matched':
      return 'no matching columns: values of at least one expected column are not present in the result';
    case 'row_values':
      return 'an expected row was not found in the result';
    default:
      return kind;
  }
}

const check = (name: TrialCheckName, pass: boolean, detail: string | null = null): TrialCheck => ({
  name,
  pass,
  detail: detail === null ? null : clip(detail),
});

const rowCount = (set: ResultSet | null | undefined): number | null => (set ? set.rows.length : null);

/** Grade one trial. Never throws for expected input; the executor turns a throw into `grader_error`. */
export function gradeTrial(input: TrialGradeInput): TrialGrade {
  const { question } = input;
  const summary: TrialResultSummary = {
    expectedRowCount: rowCount(input.reference),
    actualRowCount: rowCount(input.actual),
    mismatchKind: null,
  };
  const error = (reason: TrialErrorReason, detail: string, checks: TrialCheck[] = []): TrialGrade => ({
    verdict: 'error',
    failureReason: reason,
    checks,
    resultSummary: summary,
    detail: clip(detail),
  });

  if (input.infraError) {
    const infra = input.infraError;
    return error(infra.reason, infra.message, infra.check ? [check(infra.check, false, infra.message)] : []);
  }

  const expected: OutcomeType = question.expect ?? 'answer';
  const checks: TrialCheck[] = [];

  // An agent error is a fail (the agent's fault); the executor has already
  // turned provider and timeout failures into `infraError`.
  if (input.outcome === 'error') {
    checks.push(check('outcome', false, `expected ${expected}, got error: ${input.errorMessage ?? 'unknown'}`));
    return {
      verdict: 'fail',
      failureReason: 'agent_error',
      checks,
      resultSummary: summary,
      detail: clip(`agent error: ${input.errorMessage ?? 'unknown'}`),
    };
  }

  const outcomeOk = input.outcome === expected;
  checks.push(check('outcome', outcomeOk, outcomeOk ? null : `expected ${expected}, got ${input.outcome}`));

  // no_sql: information (command-line rule) and cannot_answer (new)
  if (expected === 'information' || expected === 'cannot_answer') {
    const ranSql = !!input.finalSql || input.queryCalls > 0;
    checks.push(
      check(
        'no_sql',
        !ranSql,
        ranSql
          ? input.finalSql
            ? `expected no SQL for ${expected}, but a query ran`
            : `expected no SQL for ${expected}, got ${input.queryCalls} query call(s)`
          : null,
      ),
    );
  }

  // rows: answer questions whose outcome is an answer
  if (expected === 'answer' && outcomeOk) {
    if (input.referenceError) {
      if (isWarehouseUnreachable(input.referenceError)) {
        return error('warehouse_unreachable', `reference SQL: ${input.referenceError}`, checks);
      }
      return error('grader_error', `reference SQL failed: ${input.referenceError}`, checks);
    }
    if (!input.finalSql) {
      summary.mismatchKind = 'no_sql';
      checks.push(check('rows', false, 'no SQL query ran'));
    } else if (input.actualError) {
      if (isWarehouseUnreachable(input.actualError)) {
        return error('warehouse_unreachable', `re-running the final SQL: ${input.actualError}`, checks);
      }
      summary.mismatchKind = 'sql_failed';
      checks.push(check('rows', false, `the final SQL failed on the suite database: ${input.actualError}`));
    } else if (!input.reference) {
      return error('grader_error', 'reference result not available', checks);
    } else if (!input.actual) {
      return error('grader_error', 'agent result not available', checks);
    } else {
      const cmp = compareWithRule(input.rule, input.reference, input.actual, {
        orderMatters: question.orderMatters,
        tolerance: question.tolerance,
      });
      const kind = cmp.equal ? null : mismatchKindOf(cmp.reason);
      summary.mismatchKind = kind;
      checks.push(check('rows', cmp.equal, kind ? mismatchDetail(kind, cmp.reason) : null));
    }
  }

  // declared_joins: every join of the final SQL is a declared relationship
  if (input.armMode === 'ontology' && input.finalSql) {
    if (input.joinViolations === null) {
      return error('grader_error', 'the final SQL ran but its join declarations were not recorded', checks);
    }
    const ok = input.joinViolations.length === 0;
    checks.push(check('declared_joins', ok, ok ? null : input.joinViolations.join(' ')));
  }

  const failed = checks.filter((c) => !c.pass);
  if (failed.length === 0) {
    return { verdict: 'pass', failureReason: null, checks, resultSummary: summary, detail: null };
  }
  // The outcome (and taking the SQL path when none was expected) decides
  // wrong_outcome; rows and undeclared joins are a wrong result.
  const wrongOutcome = failed.some((c) => c.name === 'outcome' || c.name === 'no_sql');
  return {
    verdict: 'fail',
    failureReason: wrongOutcome ? 'wrong_outcome' : 'wrong_result',
    checks,
    resultSummary: summary,
    detail: failed.map((c) => `${c.name}: ${c.detail ?? 'failed'}`).join('; '),
  };
}
