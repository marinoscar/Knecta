import type { VerificationCheck } from '../types';
import type { FanOutClass } from '../utils/fan-out';
import { isFillError } from '../sql/step-values';
import type { SqlDialect } from '../../../common/sql/sql-analysis';
import { findSubtotalRows } from './subtotal-rows';

/**
 * Code checks after execution (DA2.8). Pure functions over the full result
 * set the Executor holds (bounded by the row cap), not a 10-row sample. They
 * cost no LLM call and run for every tier.
 */

export type CodeCheckName =
  | 'row_count'
  | 'grain'
  | 'null_keys'
  | 'fan_out_reconcile'
  | 'truncated'
  /** DA3.2: the filters of an empty result, probed one by one (`verification/empty-result-check.ts`). */
  | 'empty_result_probe';

/**
 * - `ok`: the check ran and found nothing.
 * - `finding`: reported to the Explainer as a caveat; not a failure.
 * - `failed`: the result is wrong; routes to the SQL Builder with the message as diagnosis.
 * - `not_applicable`: the check could not or need not run.
 */
export type CodeCheckOutcome = 'ok' | 'finding' | 'failed' | 'not_applicable';

export interface CodeCheckResult extends VerificationCheck {
  name: CodeCheckName;
  outcome: CodeCheckOutcome;
}

export interface CodeCheckInput {
  columns: string[];
  rows: unknown[][];
  /** The query's declared group-by columns (output names). */
  groupByColumns: string[];
  /** The result hit the row cap. */
  truncated: boolean;
  classification: FanOutClass;
  /**
   * Totals for `fan_out_reconcile`: `expected` from the reconcile query (the
   * measure on its own dataset), `actual` from the main result. `column` names
   * the compared measure column in messages.
   */
  reconcile?: { expected: number; actual: number; column?: string };
  /** Why the reconcile query gave no total, when it failed or could not be sent. */
  reconcileError?: string;
  /** The statement that ran and its dialect: tells subtotal rows from missing matches in `null_keys` (#616). */
  sql?: string;
  dialect?: SqlDialect | null;
}

/** Share of rows with a null group-by value above which `null_keys` reports a finding. */
export const NULL_KEY_THRESHOLD = 0.2;
/** Relative tolerance for `fan_out_reconcile` (rounding, float sums). */
export const RECONCILE_TOLERANCE = 0.005;

function result(name: CodeCheckName, outcome: CodeCheckOutcome, message: string): CodeCheckResult {
  return { name, outcome, passed: outcome !== 'failed', message };
}

const isNull = (v: unknown) => v === null || v === undefined;

/** Index of each declared group-by column in the result (case-insensitive), -1 when absent. */
function groupByIndexes(columns: string[], groupByColumns: string[]): Array<{ name: string; index: number }> {
  const lower = columns.map((c) => String(c).toLowerCase());
  return groupByColumns.map((name) => ({ name, index: lower.indexOf(String(name).toLowerCase()) }));
}

export function checkRowCount(rows: unknown[][]): CodeCheckResult {
  return rows.length === 0
    ? result('row_count', 'finding', 'The query returned no rows.')
    : result('row_count', 'ok', `${rows.length} row(s) returned.`);
}

export function checkGrain(columns: string[], rows: unknown[][], groupByColumns: string[]): CodeCheckResult {
  const declared = [...new Set((groupByColumns ?? []).filter(Boolean))];
  if (declared.length === 0) {
    return result('grain', 'not_applicable', 'No group-by columns declared.');
  }
  const idx = groupByIndexes(columns, declared);
  const missing = idx.filter((g) => g.index < 0).map((g) => g.name);
  if (missing.length > 0) {
    return result(
      'grain',
      'finding',
      `Declared group-by column(s) ${missing.join(', ')} are not in the result (columns: ${columns.join(', ')}); grain not checked.`,
    );
  }
  const seen = new Map<string, number>();
  let duplicates = 0;
  let example: string | null = null;
  for (const row of rows) {
    const key = JSON.stringify(idx.map((g) => row[g.index] ?? null));
    const n = (seen.get(key) ?? 0) + 1;
    seen.set(key, n);
    if (n === 2) {
      duplicates += 1;
      if (example === null) example = idx.map((g) => `${g.name}=${String(row[g.index] ?? 'NULL')}`).join(', ');
    }
  }
  if (duplicates > 0) {
    return result(
      'grain',
      'failed',
      `Grain check failed: ${duplicates} combination(s) of the group-by columns (${declared.join(', ')}) appear more than once (e.g. ${example}). ` +
        'Each group must be one row: group by exactly these columns, or aggregate the duplicated rows before the final select.',
    );
  }
  return result('grain', 'ok', `Each combination of ${declared.join(', ')} is unique (${rows.length} rows).`);
}

/**
 * Share of nulls per group-by column. For a column above the threshold, the
 * rows the statement itself writes as subtotals (#616) are left out before the
 * finding is made; the rows left are held to the same threshold.
 */
export function checkNullKeys(
  columns: string[],
  rows: unknown[][],
  groupByColumns: string[],
  threshold: number = NULL_KEY_THRESHOLD,
  statement?: { sql?: string; dialect?: SqlDialect | null },
): CodeCheckResult {
  const idx = groupByIndexes(columns, [...new Set((groupByColumns ?? []).filter(Boolean))]).filter((g) => g.index >= 0);
  if (idx.length === 0 || rows.length === 0) {
    return result('null_keys', 'not_applicable', 'No group-by column in the result to check.');
  }
  const nullShare = (index: number, of: unknown[][]) => (of.length === 0 ? 0 : of.filter((r) => isNull(r[index])).length / of.length);
  const percent = (share: number) => `${Math.round(share * 100)}% null`;

  const high = idx.filter((g) => nullShare(g.index, rows) > threshold);
  const subtotals = findSubtotalRows(statement?.sql, statement?.dialect, columns, high.map((g) => g.name));
  const found: string[] = [];
  const leftOut: string[] = [];
  const unclear: string[] = [];
  for (const g of high) {
    const subtotal = subtotals.get(g.name);
    if (subtotal?.kind !== 'level') {
      found.push(`${g.name} (${percent(nullShare(g.index, rows))})`);
      if (subtotal) unclear.push(g.name);
      continue;
    }
    const level = groupByIndexes(columns, [subtotal.column])[0].index;
    const share = nullShare(g.index, rows.filter((r) => isNull(r[level]) || !subtotal.values.has(String(r[level]))));
    if (share > threshold) found.push(`${g.name} (${percent(share)} outside subtotal rows)`);
    else leftOut.push(g.name);
  }

  if (found.length > 0) {
    const causes = [
      ...(unclear.length < found.length ? ['Rows without a key may come from missing join matches.'] : []),
      ...(unclear.length > 0
        ? [`The query also writes nulls for subtotals in ${unclear.join(', ')}: those nulls may be subtotal rows or missing join matches.`]
        : []),
    ];
    return result('null_keys', 'finding', `Group-by column(s) with many nulls: ${found.join(', ')}. ${causes.join(' ')}`);
  }
  const note = leftOut.length > 0 ? ` Subtotal rows were left out for ${leftOut.join(', ')}.` : '';
  return result('null_keys', 'ok', `Null share in group-by columns is at most ${Math.round(threshold * 100)}%.${note}`);
}

export function checkTruncated(truncated: boolean, rowCount: number): CodeCheckResult {
  return truncated
    ? result('truncated', 'finding', `The result hit the row cap; only the first ${rowCount} rows were returned.`)
    : result('truncated', 'ok', 'The result is complete (below the row cap).');
}

export function checkFanOutReconcile(
  classification: FanOutClass,
  reconcile: CodeCheckInput['reconcile'],
  truncated: boolean,
  tolerance: number = RECONCILE_TOLERANCE,
  reconcileError?: string,
): CodeCheckResult {
  if (classification === 'safe') {
    return result('fan_out_reconcile', 'not_applicable', 'Joins are many-to-one from every measure; no reconciliation needed.');
  }
  if (reconcileError) {
    // Check messages are kept in shareable diagnostics, and an engine error can quote data: only our own text is repeated
    const why = isFillError(reconcileError) ? reconcileError : 'the reconcile query failed.';
    return result(
      'fan_out_reconcile',
      'not_applicable',
      `Join classification is ${classification} but the reconcile total could not be computed, so totals were not reconciled: ${why}`,
    );
  }
  if (!reconcile || !Number.isFinite(reconcile.expected) || !Number.isFinite(reconcile.actual)) {
    return result(
      'fan_out_reconcile',
      'not_applicable',
      `Join classification is ${classification} but no reconcile total was available; totals were not reconciled.`,
    );
  }
  if (truncated) {
    return result('fan_out_reconcile', 'not_applicable', 'The result was truncated at the row cap; totals cannot be reconciled.');
  }
  const { expected, actual } = reconcile;
  const diff = Math.abs(actual - expected);
  const scale = Math.max(Math.abs(expected), 1e-9);
  const label = reconcile.column ? `"${reconcile.column}"` : 'the measure';
  if (diff / scale > tolerance && diff > 1e-9) {
    const ratio = expected !== 0 ? ` (${(actual / expected).toFixed(2)}x)` : '';
    return result(
      'fan_out_reconcile',
      'failed',
      `Fan-out check failed: the total of ${label} in the result is ${actual} but the same measure aggregated on its own dataset with the same filters is ${expected}${ratio}. ` +
        'The joins multiplied the measure. Aggregate each measure dataset to the join grain in its own CTE, then join the CTEs.',
    );
  }
  return result('fan_out_reconcile', 'ok', `The total of ${label} (${actual}) matches the measure on its own dataset (${expected}).`);
}

/** Every code check for one step's result. Always returns the five checks in a fixed order. */
export function runCodeChecks(input: CodeCheckInput): CodeCheckResult[] {
  const columns = input.columns ?? [];
  const rows = input.rows ?? [];
  const groupBy = input.groupByColumns ?? [];
  return [
    checkRowCount(rows),
    checkGrain(columns, rows, groupBy),
    checkNullKeys(columns, rows, groupBy, NULL_KEY_THRESHOLD, input),
    checkFanOutReconcile(input.classification, input.reconcile, input.truncated, RECONCILE_TOLERANCE, input.reconcileError),
    checkTruncated(input.truncated, rows.length),
  ];
}

const toNumber = (v: unknown): number | null => {
  if (v === null || v === undefined || v === '') return null;
  if (typeof v === 'bigint') return Number(v);
  const n = typeof v === 'number' ? v : Number(v);
  return Number.isFinite(n) ? n : null;
};

/**
 * The totals `fan_out_reconcile` compares, from the reconcile query's one row
 * and the main result: for every reconcile column that is also a result
 * column (case-insensitive), the expected total and the sum of the result
 * column. Returns the column that differs most, or undefined when no column
 * can be compared.
 */
export function reconcileTotals(
  columns: string[],
  rows: unknown[][],
  reconcileColumns: string[],
  reconcileRow: unknown[] | null | undefined,
): { expected: number; actual: number; column: string } | undefined {
  if (!reconcileRow) return undefined;
  const lower = columns.map((c) => String(c).toLowerCase());
  let worst: { expected: number; actual: number; column: string; rel: number } | undefined;
  reconcileColumns.forEach((name, i) => {
    const idx = lower.indexOf(String(name).toLowerCase());
    if (idx < 0) return;
    const expected = toNumber(reconcileRow[i]);
    if (expected === null) return;
    let actual = 0;
    for (const row of rows) {
      const v = row[idx];
      if (v === null || v === undefined) continue;
      const n = toNumber(v);
      if (n === null) return; // not a numeric column
      actual += n;
    }
    const rel = Math.abs(actual - expected) / Math.max(Math.abs(expected), 1e-9);
    if (!worst || rel > worst.rel) worst = { expected, actual, column: columns[idx], rel };
  });
  if (!worst) return undefined;
  return { expected: worst.expected, actual: worst.actual, column: worst.column };
}
