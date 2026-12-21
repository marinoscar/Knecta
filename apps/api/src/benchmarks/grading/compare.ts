import { ResultSet } from './types';

export interface CompareOptions {
  /** rows must be in the same order (column order is still ignored) */
  orderMatters?: boolean;
  /** absolute / relative tolerance for numbers (default 1e-6) */
  tolerance?: number;
  /**
   * When true (default) the actual result may have extra columns, as long as
   * every expected column is present. When false the column counts must match.
   */
  allowExtraColumns?: boolean;
}

export interface CompareResult {
  equal: boolean;
  reason: string | null;
}

type Norm = number | string | boolean | null;

const NUMERIC = /^-?(?:0|[1-9]\d*)(?:\.\d+)?(?:[eE][+-]?\d+)?$/;
const DATE_ONLY = /^(\d{4}-\d{2}-\d{2})(?:[T ]00:00:00(?:\.0+)?(?:Z|[+-]00:?00)?)?$/;

/** Bring driver-specific values (pg strings, bigint, Date) to a comparable form. */
export function normalizeValue(value: unknown): Norm {
  if (value === null || value === undefined) return null;
  if (typeof value === 'bigint') return Number(value);
  if (typeof value === 'number') return value;
  if (typeof value === 'boolean') return value;
  if (value instanceof Date) {
    const iso = value.toISOString();
    return iso.endsWith('T00:00:00.000Z') ? iso.slice(0, 10) : iso;
  }
  if (typeof value === 'object') {
    // pg returns some numerics as objects in odd configs; fall back to JSON text.
    return JSON.stringify(value);
  }
  const text = String(value).trim();
  if (NUMERIC.test(text)) return Number(text);
  const date = DATE_ONLY.exec(text);
  if (date) return date[1];
  return text;
}

function sameValue(a: Norm, b: Norm, tol: number): boolean {
  if (a === null || b === null) return a === b;
  if (typeof a === 'number' && typeof b === 'number') {
    if (Number.isNaN(a) && Number.isNaN(b)) return true;
    return Math.abs(a - b) <= tol * Math.max(1, Math.abs(a), Math.abs(b));
  }
  return a === b;
}

function sortKey(v: Norm): string {
  if (v === null) return '0:';
  if (typeof v === 'number') return `1:${v.toFixed(3).padStart(24, '0')}`;
  return `2:${String(v)}`;
}

function normalizeRows(set: ResultSet): Norm[][] {
  return set.rows.map((row) => row.map(normalizeValue));
}

function columnOf(rows: Norm[][], index: number): Norm[] {
  return rows.map((r) => r[index]);
}

/** Do two columns hold the same values (as a multiset, or in order)? */
function columnsMatch(a: Norm[], b: Norm[], tol: number, ordered: boolean): boolean {
  if (a.length !== b.length) return false;
  if (ordered) return a.every((v, i) => sameValue(v, b[i], tol));
  const sa = [...a].sort((x, y) => sortKey(x).localeCompare(sortKey(y)));
  const sb = [...b].sort((x, y) => sortKey(x).localeCompare(sortKey(y)));
  return sa.every((v, i) => sameValue(v, sb[i], tol));
}

/**
 * Find, for every expected column, a distinct actual column with the same
 * values. Backtracking: result sets have a handful of columns.
 */
function matchColumns(expected: Norm[][], actual: Norm[][], expCols: number, actCols: number, tol: number, ordered: boolean): number[] | null {
  const candidates: number[][] = [];
  for (let e = 0; e < expCols; e++) {
    const ec = columnOf(expected, e);
    const options: number[] = [];
    for (let a = 0; a < actCols; a++) {
      if (columnsMatch(ec, columnOf(actual, a), tol, ordered)) options.push(a);
    }
    if (options.length === 0) return null;
    candidates.push(options);
  }
  const used = new Set<number>();
  const mapping: number[] = [];
  const solve = (e: number): boolean => {
    if (e === expCols) return true;
    for (const a of candidates[e]) {
      if (used.has(a)) continue;
      used.add(a);
      mapping[e] = a;
      if (solve(e + 1)) return true;
      used.delete(a);
    }
    return false;
  };
  return solve(0) ? mapping : null;
}

function rowsEqual(a: Norm[], b: Norm[], tol: number): boolean {
  return a.every((v, i) => sameValue(v, b[i], tol));
}

/**
 * Compare an agent result against the reference result.
 *
 * Column names and column order are ignored (columns are matched by their
 * values). Row order is ignored unless `orderMatters`. Numbers compare within
 * a tolerance (default 1e-6, relative above 1).
 */
export function compareResultSets(expected: ResultSet, actual: ResultSet, options: CompareOptions = {}): CompareResult {
  const tol = options.tolerance ?? 1e-6;
  const ordered = options.orderMatters === true;
  const allowExtra = options.allowExtraColumns !== false;

  const expRows = normalizeRows(expected);
  const actRows = normalizeRows(actual);
  const expCols = expected.columns.length;
  const actCols = actual.columns.length;

  if (expRows.length !== actRows.length) {
    return { equal: false, reason: `row count differs: expected ${expRows.length}, got ${actRows.length}` };
  }
  if (actCols < expCols) {
    return { equal: false, reason: `too few columns: expected ${expCols}, got ${actCols}` };
  }
  if (!allowExtra && actCols !== expCols) {
    return { equal: false, reason: `column count differs: expected ${expCols}, got ${actCols}` };
  }
  if (expRows.length === 0) return { equal: true, reason: null };

  const mapping = matchColumns(expRows, actRows, expCols, actCols, tol, false);
  if (!mapping) {
    return { equal: false, reason: 'no matching columns: values of at least one expected column are not present in the result' };
  }

  const projected = actRows.map((row) => mapping.map((idx) => row[idx]));

  if (ordered) {
    for (let i = 0; i < expRows.length; i++) {
      if (!rowsEqual(expRows[i], projected[i], tol)) {
        return { equal: false, reason: `row ${i + 1} differs (order matters)` };
      }
    }
    return { equal: true, reason: null };
  }

  // Unordered: pair every expected row with an unused actual row.
  const buckets = new Map<string, number[]>();
  projected.forEach((row, i) => {
    const key = sortKey(row[0]);
    const list = buckets.get(key);
    if (list) list.push(i);
    else buckets.set(key, [i]);
  });
  const used = new Array(projected.length).fill(false);
  const fallbackScan = (row: Norm[]): number => {
    for (let i = 0; i < projected.length; i++) {
      if (!used[i] && rowsEqual(row, projected[i], tol)) return i;
    }
    return -1;
  };
  for (const row of expRows) {
    let found = -1;
    const list = buckets.get(sortKey(row[0]));
    if (list) {
      for (const i of list) {
        if (!used[i] && rowsEqual(row, projected[i], tol)) {
          found = i;
          break;
        }
      }
    }
    // The first column may differ within the tolerance, so fall back to a scan.
    if (found === -1) found = fallbackScan(row);
    if (found === -1) {
      return { equal: false, reason: `expected row not found: ${JSON.stringify(row)}` };
    }
    used[found] = true;
  }
  return { equal: true, reason: null };
}
