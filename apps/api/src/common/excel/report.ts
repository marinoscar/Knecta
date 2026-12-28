/**
 * The parts of the report of a workbook check or import that do not depend on
 * what was imported (XL.5, XL.8). Pure.
 */
import type { RowChange, RowProblem } from './row-types';

/** Most changes and most problems a report lists. */
export const MAX_REPORTED = 500;

export interface KindCounts {
  added: number;
  changed: number;
  renamed: number;
  removed: number;
  unchanged: number;
}

/** Removals first, then what was also changed in Knecta, then the rest, each in the order of the sheets. */
export function orderChanges<T extends RowChange & { changedSince: boolean }>(changes: readonly T[]): T[] {
  const rank = (c: T) => (c.change === 'removed' ? 0 : c.changedSince ? 1 : 2);
  return [...changes].sort((a, b) => rank(a) - rank(b));
}

/** Errors first. */
export const orderProblems = <T extends RowProblem>(problems: readonly T[]): T[] =>
  [...problems].sort((a, b) => Number(a.severity !== 'error') - Number(b.severity !== 'error'));
