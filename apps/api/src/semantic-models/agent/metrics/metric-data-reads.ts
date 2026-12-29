/**
 * What the data checks of a metric read from its formula (#1345). Pure.
 *
 * - `filterValuesOf`: the text values a formula compares a column with
 *   (`status = 'delivered'`), to count whether the column holds them.
 * - `measuredDatasets`: the datasets whose rows each aggregate adds up, to
 *   tell whether a join repeats them.
 */
import { MetricAst, aggregatesOf, childrenOf, columnsOf } from './metric-expression';

export interface FilterValue {
  /** The column as the formula names it. */
  parts: string[];
  /** Functions around the column, outermost first (`lower`). */
  wrappers: string[];
  value: string;
}

/** Functions of one text that a comparison is still about that column's values. */
const TEXT_WRAPPERS = new Set(['lower', 'upper', 'trim']);
const EQUALITY = new Set(['=', '<>', '!=']);

function textColumn(n: MetricAst): Omit<FilterValue, 'value'> | null {
  if (n.t === 'col') return { parts: n.parts, wrappers: [] };
  if (n.t !== 'fn' || n.distinct || n.filter || n.args.length !== 1 || !TEXT_WRAPPERS.has(n.name)) return null;
  const inner = textColumn(n.args[0]);
  return inner && { ...inner, wrappers: [n.name, ...inner.wrappers] };
}

/**
 * Every text value the formula compares a column with by `=`, `<>`, `IN` or
 * `CASE column WHEN`. An empty text is left out: it stands for "no value".
 */
export function filterValuesOf(n: MetricAst): FilterValue[] {
  const pair = (a: MetricAst, b: MetricAst): FilterValue[] => {
    const column = textColumn(a);
    return column && b.t === 'str' && b.v.trim() !== '' ? [{ ...column, value: b.v }] : [];
  };
  const own =
    n.t === 'bin' && EQUALITY.has(n.op)
      ? [...pair(n.l, n.r), ...pair(n.r, n.l)]
      : n.t === 'in'
        ? n.list.flatMap((v) => pair(n.e, v))
        : n.t === 'case' && n.operand
          ? n.whens.flatMap((w) => pair(n.operand!, w.w))
          : [];
  return [...own, ...childrenOf(n).flatMap(filterValuesOf)];
}

/** Aggregates whose result does not change when a row is read twice. */
const REPEAT_SAFE = new Set(['min', 'max', 'approx_count_distinct', 'bool_and', 'bool_or']);

/** The columns that give the value: the branches of a CASE, not its conditions. */
function valueColumns(n: MetricAst): string[][] {
  if (n.t === 'col') return [n.parts];
  const children = n.t === 'case' ? [...n.whens.map((w) => w.then), ...(n.else ? [n.else] : [])] : childrenOf(n);
  return children.flatMap(valueColumns);
}

/**
 * For each aggregate that a repeated row changes, the datasets it measures:
 * those of the columns it adds up; without one (`SUM(CASE ... THEN 1 END)`)
 * those it names; for `COUNT(*)` every dataset of the formula.
 */
export function measuredDatasets(ast: MetricAst, datasetOf: (parts: string[]) => string | null, used: readonly string[]): string[][] {
  const names = (columns: string[][]) => [...new Set(columns.flatMap((c) => datasetOf(c) ?? []))];
  return aggregatesOf(ast)
    .filter((a) => !a.distinct && !REPEAT_SAFE.has(a.name))
    .map((a) => {
      const values = names(a.args.flatMap(valueColumns));
      if (values.length > 0) return values;
      const named = names(columnsOf(a).map((c) => c.parts));
      return named.length > 0 ? named : [...used];
    });
}
