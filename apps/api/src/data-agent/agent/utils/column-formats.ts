/**
 * The number format of each result column (NF.1; docs/specs/NUMBER-FORMATS.md).
 * The first rule that applies wins: what is known of the column (the semantic
 * model, then the SQL; a metric's stated format for a calculated column of its
 * name, NF.4), the name and the values together, and a default by
 * size. Code decides; no model is asked. Pure: no I/O, no logging.
 */
import { autoDecimals, type NumberFormat } from '../../../common/format/number-format';
import { outputFormats, type FormatOfColumn, type HintFormat, type OutputFormatHint } from '../../../common/sql/output-formats';
import { sqlDialectOf } from '../../../common/sql/sql-analysis';
import { toNumber } from '../charts/build-chart-spec';
import type { ResultColumn } from '../types';
import { inferColumnType } from './result-columns';

const whole = (values: number[], min = -Infinity, max = Infinity) => values.every((v) => Number.isInteger(v) && v >= min && v <= max);

/** Words that say a "year" column is no calendar year (`orders_this_year`, `sales_per_year`). */
const NOT_A_YEAR = new Set(['this', 'last', 'prior', 'previous', 'per', 'next', 'to', 'over', 'current']);
const CODE_WORDS = new Set(['id', 'code', 'key', 'zip', 'postcode', 'sku', 'phone']);

/** `order_year`, `ORDER YEAR` and `orderYear` as `['order', 'year']`. */
const wordsOf = (name: string): string[] =>
  name
    .replace(/([a-z0-9])([A-Z])/g, '$1 $2')
    .replace(/([A-Z]+)([A-Z][a-z])/g, '$1 $2')
    .split(/[^A-Za-z0-9]+/)
    .filter(Boolean)
    .map((w) => w.toLowerCase());

const isPeriod = (v: number) => Number.isInteger(v) && v >= 190001 && v <= 210012 && v % 100 >= 1 && v % 100 <= 12;

function byName(name: string, values: number[]): NumberFormat | null {
  const words = wordsOf(name);
  if (values.length === 0 || words.length === 0) return null;
  const last = words[words.length - 1];
  if ((last === 'year' || words[0] === 'year') && !words.some((w) => NOT_A_YEAR.has(w)) && whole(values, 1900, 2100)) {
    return { kind: 'year', source: 'name' };
  }
  const coded = CODE_WORDS.has(last) && whole(values);
  const period = (words.includes('month') || words.includes('period')) && values.every(isPeriod);
  return coded || period ? { kind: 'code', source: 'name' } : null;
}

/** The digits a currency is written with (`JPY`: 0); 2 when `Intl` does not know it. */
function currencyDigits(currency: string | undefined): number {
  if (!currency) return 2;
  try {
    return new Intl.NumberFormat('en-US', { style: 'currency', currency }).resolvedOptions().maximumFractionDigits ?? 2;
  } catch {
    return 2;
  }
}

/** A known format made complete for these values; null when the values refuse it. */
function fromHint(hint: HintFormat, values: number[]): NumberFormat | null {
  const source = hint.source ?? 'sql';
  const { kind, decimals } = hint;
  if (kind === 'year') return whole(values, 0, 9999) ? { kind, source } : null;
  if (kind === 'code') return { kind, source };
  if (kind === 'count') return { ...hint, decimals: 0, source };
  // A percent without its scale would be a guess
  if (kind === 'percent' && !hint.percentScale) return null;
  const fallback = () => (kind === 'amount' ? currencyDigits(hint.currency) : kind === 'percent' ? 1 : autoDecimals(values));
  return { ...hint, decimals: decimals ?? fallback(), source };
}

export interface ResolveColumnFormatsInput {
  columns: string[];
  rows: unknown[][];
  types: Array<ResultColumn['type']>;
  /** By position (`outputFormats`); absent: the SQL was not read. */
  hints?: OutputFormatHint[];
  /** The format of the metric of this name (`ModelFormats`, NF.4). */
  formatOfMetric?: (name: string) => NumberFormat | null;
}

/** One format per column, by position; null for a column that is not a number. */
export function resolveColumnFormats({ columns, rows, types, hints, formatOfMetric }: ResolveColumnFormatsInput): Array<NumberFormat | null> {
  return columns.map((name, i) => {
    if (types[i] !== 'number') return null;
    const values: number[] = [];
    for (const row of rows) {
      const v = toNumber(row?.[i]);
      if (v !== null && Number.isFinite(v)) values.push(v);
    }
    const hint = hints?.[i];
    // A calculated column that carries a metric's name is that metric: its format wins over the SQL's
    const metric = hint?.computed ? formatOfMetric?.(name) : null;
    const stated = metric ? fromHint(metric, values) : null;
    if (stated) return stated;
    const known = hint?.format ? fromHint(hint.format, values) : null;
    if (known) return known;
    const named = hint?.computed ? null : byName(name, values);
    return named ?? { kind: 'number', decimals: autoDecimals(values), source: 'default' };
  });
}

/**
 * The formats of a result: types over all rows, the SQL that ran, then the
 * rules. A failure gives null (no format), never a failed step; `onError` gets
 * the kind of error only, never a value or SQL.
 */
export function columnFormatsOf(input: {
  columns: string[];
  rows: unknown[][];
  /** The SQL that ran, and the connection type it ran on (`duckdb` for a combine). */
  sql: string;
  databaseType: string | null | undefined;
  formatOfColumn?: FormatOfColumn;
  formatOfMetric?: ResolveColumnFormatsInput['formatOfMetric'];
  onError?: (errorKind: string) => void;
}): Array<NumberFormat | null> | null {
  try {
    const { columns, rows, sql } = input;
    const dialect = sqlDialectOf(input.databaseType);
    const types = columns.map((_name, i) => inferColumnType(rows.map((r) => (Array.isArray(r) ? r[i] : null))));
    const hints = dialect ? outputFormats(sql, dialect, columns, input.formatOfColumn) : undefined;
    return resolveColumnFormats({ columns, rows, types, hints, formatOfMetric: input.formatOfMetric });
  } catch (error) {
    input.onError?.(error instanceof Error ? error.constructor.name : 'error');
    return null;
  }
}

/**
 * For a combine: the format of a column, by name, as its inputs have it. Null
 * when two inputs differ, and for a default: that is a fact about one result's
 * values, not about the column.
 */
export function formatOfInputColumns(inputs: Array<ResultColumn[] | undefined>): FormatOfColumn {
  const written = (f: NumberFormat | undefined) => JSON.stringify([f?.kind, f?.decimals, f?.currency, f?.percentScale, f?.unit]);
  return (_table, column) => {
    const key = column.toLowerCase();
    const found = inputs.flatMap((columns) => (columns ?? []).filter((c) => c.name.toLowerCase() === key));
    const first = found[0]?.format;
    if (!first || first.source === 'default') return null;
    return found.every((c) => written(c.format) === written(first)) ? first : null;
  };
}
