/**
 * Whether a stored answer found data (QU.13, #1095; docs/specs/QUESTION-USAGE.md,
 * "Suggestions"). An answer that found none is not offered as a verified query:
 * saved, it would be an example of a query that returns nothing. Pure.
 */

/**
 * What `answersToSaveSql` reads of an answer for this, and nothing else of its
 * result. `rows` are warehouse values: read to see whether they are all null,
 * never returned or logged.
 */
export interface AnswerResultFacts {
  /** `metadata.periodCoverage.overlap` (#855). Null without a date filter, or with the guard off. */
  periodOverlap?: unknown;
  /** Of the last step of `metadata.stepResults` that has a `sqlResult`: the statement the answer ends with. */
  result?: {
    /** `sqlResult.rowCount`. */
    rowCount?: unknown;
    /** `sqlResult.rows`, read only for a result of one row. Absent on older answers. */
    rows?: unknown;
    /** `periodCoverage.overlap` of the step. */
    periodOverlap?: unknown;
  } | null;
}

/**
 * True when what is stored says the answer found no data:
 *
 * - the period of the answer, or of its last statement, and the data do not
 *   overlap (`overlap: 'none'`, which the guard gives only for a result without data);
 * - its last statement returned no row;
 * - or it returned one row whose values are all null (`SELECT SUM(...)` over nothing).
 *
 * False when nothing says so: an answer without a recorded coverage or result
 * (an older one) counts as having data, and so does one row with a zero in it.
 */
export function foundNoData(facts: AnswerResultFacts): boolean {
  const result = facts.result && typeof facts.result === 'object' ? facts.result : null;
  if (facts.periodOverlap === 'none' || result?.periodOverlap === 'none') return true;
  if (!result) return false;
  // A count stored as text is still a count
  const rowCount = typeof result.rowCount === 'number' || typeof result.rowCount === 'string' ? Number(result.rowCount) : NaN;
  if (rowCount === 0) return true;
  if (rowCount !== 1 || !Array.isArray(result.rows) || result.rows.length !== 1) return false;
  const [row] = result.rows;
  return Array.isArray(row) && row.length > 0 && row.every((value) => value === null);
}
