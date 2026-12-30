import {
  collectColumnRefs,
  COMPARISON_OPERATORS,
  groupByNodes,
  ident,
  isColumnRef,
  isSelect,
  outlineSql,
  splitAnd,
  subqueryAst,
  type SqlAnalysis,
  type SqlDialect,
  type StatementOutline,
} from '../../common/sql/sql-analysis';
import { shapeRead } from './read-shape';
import { ctesOf, fromItems, isBareColumn, nodesOf } from '../../common/sql/sql-nodes';

/**
 * How a statement groups its rows (QU.2, #1053), read from its parsed form.
 * Pure: no I/O, no logging. It returns names of tables and columns and units
 * of time, never the text of an expression or a value. What cannot be told
 * for certain is reported, never left out in silence.
 *
 * Spec: docs/specs/QUESTION-USAGE.md, "Deriving it".
 */

export const TIME_GRAINS = ['year', 'quarter', 'month', 'week', 'day', 'hour'] as const;
/** `raw` groups by the column itself. */
export type Grain = (typeof TIME_GRAINS)[number] | 'raw';
/** A part of a date that is the same every year: with the year it is a step, alone it is none. */
export type DatePart = 'month_of_year' | 'quarter_of_year';

export interface GroupKey {
  /** The base table (`tableKey`) of the one column the key reads; null when it cannot be told. */
  table: string | null;
  column: string | null;
  /** Null when the key is computed in a way that is not recognised. */
  grain: Grain | DatePart | null;
}

export interface StatementGrouping {
  tables: SqlAnalysis['tables'];
  keys: GroupKey[];
  /** False when `keys` may not be all the keys the result is grouped by. */
  certain: boolean;
  /** A condition on a calculated result: HAVING (also without a column, as `COUNT(*) > 5`) or QUALIFY. */
  filtersAfterAggregation: boolean;
  /** False when the statement has a part the reader does not know (`shapeRead`), or a row condition is not a list of comparisons of a column with a value, so the filters do not say it all. */
  conditionsRead: boolean;
  /** Rows are left out before the calculation: a limit, a sample or DISTINCT ON in or below it. A limit on the final result is not one. */
  rowsCutBefore: boolean;
  /** A table, or a named subquery, is read more than once: a column says its table, not which of the two. */
  repeatsRelation: boolean;
  /** Names the analysis takes for columns that are units, the time now (`DATEADD(month, …)`) or aliases (`ORDER BY total`), lower case. */
  notColumns: ReadonlySet<string>;
}

/** The grouping of a statement; null when it cannot be parsed. */
export function readGrouping(sql: string, dialect: SqlDialect): StatementGrouping | null {
  const outline = outlineSql(sql, dialect);
  if (!outline) return null;
  const selects = nodesOf(outline.root, isSelect);
  const keys = keysOf(outline, selects);
  return {
    tables: outline.analysis.tables,
    keys: keys ?? [],
    certain: keys !== null,
    filtersAfterAggregation: selects.some((s) => s.having || s.qualify),
    conditionsRead: shapeRead(outline.root, outline.isJoin) && selects.every((s) => [s.where, ...fromItems(s).map((f) => f.on)].every((c) => conditionRead(c, outline.isJoin))),
    rowsCutBefore: selects.some((s) => cutsRows(s, s === outline.root)),
    repeatsRelation: repeatsRelation(selects),
    notColumns: namesReadAsColumns(outline.root, selects),
  };
}

// ─── Where the rows are grouped ───

/** The keys of the one SELECT that groups the result; null when it cannot be told for certain. */
function keysOf(outline: StatementOutline, selects: any[]): GroupKey[] | null {
  if (selects.some((s) => s._next || s.set_op || fromItems(s).some((f) => /^(union|intersect|except|minus)\b/i.test(String(f.join ?? ''))))) return null;
  const grouping = selects.filter(groups);
  if (grouping.length === 0) {
    // A calculation per group in a window has no GROUP BY to read
    return nodesOf(outline.root, isAggregate).length > 0 ? null : [];
  }
  if (grouping.length > 1) return null;

  // From the outermost SELECT to the one that groups, while each only passes the rows of the next on
  const ctes = new Map<string, any>();
  let select = outline.root;
  while (select !== grouping[0]) {
    for (const cte of ctesOf(select)) ctes.set(cte.name, cte.body);
    const from = fromItems(select);
    if (from.length !== 1 || isDistinct(select)) return null;
    const table = ident(from[0].db) || ident(from[0].schema) ? null : ident(from[0].table);
    const inner = subqueryAst(from[0].expr) ?? subqueryAst(from[0].ast) ?? (table ? ctes.get(table.toLowerCase()) : null);
    if (!inner) return null;
    select = inner;
  }
  return selectKeys(outline, select);
}

/** Whether a SELECT leaves rows out by number. The limit of the final result is outside the pattern. */
function cutsRows(select: any, isResult: boolean): boolean {
  if (/distinct on/i.test(distinctOf(select)) || fromItems(select).some((f) => f.tablesample)) return true;
  const { limit, top } = select;
  return !isResult && !!(top || limit?.fetch || limit?.offset || (Array.isArray(limit?.value) && limit.value.length > 0));
}

/** Whether two FROM items of the statement read the same table (by its last name) or the same CTE. */
function repeatsRelation(selects: any[]): boolean {
  const ctes = new Set(selects.flatMap(ctesOf).map((cte) => cte.name));
  const seen = new Set<string>();
  return selects.flatMap(fromItems).some((item) => {
    const name = item.expr ? null : ident(item.table)?.toLowerCase();
    if (!name) return false;
    const key = ctes.has(name) && !ident(item.db) && !ident(item.schema) ? `cte:${name}` : name;
    return seen.has(key) || !seen.add(key);
  });
}

const distinctOf = (select: any): string => (typeof select.distinct === 'string' ? select.distinct : String(select.distinct?.type ?? ''));
const isDistinct = (select: any): boolean => /distinct/i.test(distinctOf(select));

const isAggregate = (node: any): boolean => node.type === 'aggr_func';

/** A SELECT that aggregates its own rows: GROUP BY, or an aggregate that is no window. */
function groups(select: any): boolean {
  if (groupByNodes(select).length > 0) return true;
  const own = [select.columns, select.having, select.orderby];
  return nodesOf(own, (n) => isAggregate(n) && !n.over, true).length > 0;
}

function selectKeys(outline: StatementOutline, select: any): GroupKey[] | null {
  // WITH ROLLUP and the like add rows of other groupings
  if (Array.isArray(select.groupby?.modifiers) && select.groupby.modifiers.some(Boolean)) return null;
  const nodes = groupByNodes(select).flatMap((n) => (n?.type === 'expr_list' && Array.isArray(n.value) ? n.value : [n]));
  const keys: GroupKey[] = [];
  for (const node of nodes) {
    const expr = selectedExpression(node, select);
    if (!expr || expr.type === 'origin' || /^(rollup|cube|grouping sets?)$/.test(functionName(expr))) return null;
    keys.push(keyOf(outline, select, expr));
  }
  return keys;
}

/** The expression a key stands for: a position or an alias of the select list is looked up there. Null when it is not found. */
function selectedExpression(node: any, select: any): any | null {
  const items: any[] = Array.isArray(select.columns) ? select.columns : [];
  if (node?.type === 'number') {
    const before = items.slice(0, Number(node.value));
    if (before.length !== Number(node.value) || before.some((i) => isStar(i?.expr ?? i))) return null;
    const item = before[before.length - 1];
    return item?.expr ?? item ?? null;
  }
  if (!isColumnRef(node) || ident(node.table)) return node;
  const name = ident(node.column)?.toLowerCase();
  const named = items.filter((i) => (ident(i?.as) ?? (isColumnRef(i?.expr) ? ident(i.expr.column) : null))?.toLowerCase() === name);
  if (named.length !== 1) return node;
  const expr = named[0].expr;
  if (isColumnRef(expr)) return expr;
  // A column of the table wins over an alias: `date_trunc('month', d) AS d … GROUP BY d` groups by the column
  const readsIt = columnRefs(expr).some((r) => ident(r.column)?.toLowerCase() === name);
  return readsIt || nodesOf(expr, isAggregate).length > 0 ? node : expr;
}

const isStar = (expr: any): boolean => expr === '*' || expr?.type === 'star' || (isColumnRef(expr) && ident(expr.column) === '*');

// ─── One key ───

function keyOf(outline: StatementOutline, select: any, expr: any): GroupKey {
  const refs = columnRefs(expr);
  const traces = refs.map((r) => outline.trace(select, r));
  const first = traces[0];
  const one = !!first && traces.every((t) => t && t.table === first.table && t.column.toLowerCase() === first.column.toLowerCase());
  if (!one || nodesOf(expr, isSelect).length > 0) return { table: null, column: null, grain: null };
  return { ...first, grain: grainOf(expr) };
}

/** Types a date is cast to without changing its day. */
const DATE_TYPE = /^(date|datetime2?|timestamp\w*)\b/i;
/** A date written as text down to the month, by function: `MM` is a month to `FORMAT`, and `mm` its minutes. */
const MONTH_FORMATS: Array<[RegExp, RegExp]> = [
  [/^to_char$/, /^(YYYY|yyyy)-MM$/],
  [/^(date_format|strftime)$/, /^%Y-%m(-01)?$/],
  [/^(date_format|format)$/, /^yyyy-MM(-01)?$/],
];

/** The step by which a key groups the one column it reads; null for any other calculation. */
function grainOf(expr: any): GroupKey['grain'] {
  if (isBareColumn(expr)) return 'raw';
  const type = castType(expr);
  if (type !== null) return DATE_TYPE.test(type) ? castGrain(grainOf(expr.expr), /^date$/i.test(type)) : null;
  if (expr?.type === 'extract') return isDateColumn(expr.args?.source) ? partOf(String(expr.args?.field ?? '')) : null;
  const name = functionName(expr);
  const args: any[] = Array.isArray(expr?.args?.value) ? expr.args.value : [];
  if (args.length === 1) {
    if (/^(date|to_date)$/.test(name)) return castGrain(grainOf(args[0]), true);
    return /^(year|month|quarter)$/.test(name) && isDateColumn(args[0]) ? partOf(name) : null;
  }
  if (args.length !== 2) return null;
  if (/^(date_part|datepart)$/.test(name)) return isDateColumn(args[1]) ? partOf(unitOf(args[0])) : null;
  if (/^(date_trunc|datetrunc)$/.test(name)) {
    const unit = unitOf(args[0]);
    return isDateColumn(args[1]) && (TIME_GRAINS as readonly string[]).includes(unit) ? (unit as Grain) : null;
  }
  const format = ident(args[1]) ?? '';
  return isDateColumn(args[0]) && MONTH_FORMATS.some(([names, formats]) => names.test(name) && formats.test(format)) ? 'month' : null;
}

/** The step of a date that is cast; `toDay` when the cast drops the time of day. */
function castGrain(grain: GroupKey['grain'], toDay: boolean): GroupKey['grain'] {
  if (grain === 'raw') return toDay ? 'day' : null;
  if (grain === 'hour') return toDay ? 'day' : 'hour';
  return grain === 'month_of_year' || grain === 'quarter_of_year' ? null : grain;
}

/** A column, or its cast to a type that keeps its day. */
function isDateColumn(expr: any): boolean {
  const type = castType(expr);
  return type === null ? isBareColumn(expr) : DATE_TYPE.test(type) && isDateColumn(expr.expr);
}

function partOf(unit: string): GroupKey['grain'] {
  if (isYear(unit)) return 'year';
  if (/^(month|mm)$/i.test(unit)) return 'month_of_year';
  return /^(quarter|qq)$/i.test(unit) ? 'quarter_of_year' : null;
}

/** The unit of time of an argument, quoted or not, lower case. */
const unitOf = (arg: any): string => String((isColumnRef(arg) ? ident(arg.column) : ident(arg)) ?? '').toLowerCase();

/** The type a cast casts to; null for another node, '' when it cannot be read. */
function castType(expr: any): string | null {
  if (expr?.type !== 'cast') return null;
  const targets = Array.isArray(expr.target) ? expr.target : [expr.target];
  return targets.length === 1 ? String(targets[0]?.dataType ?? '') : '';
}

/** The name of a function node, lower case; '' for another node. */
function functionName(expr: any): string {
  if (expr?.type !== 'function') return '';
  const name = expr.name;
  const parts: any[] = Array.isArray(name?.name) ? [name.schema, ...name.name] : [name];
  return parts.map(ident).filter(Boolean).join('.').toLowerCase();
}

// ─── Conditions ───

/** Whether the filters of the evidence say what a condition does: ANDed comparisons of one column with a value, or a join condition. */
function conditionRead(condition: any, isJoin: StatementOutline['isJoin']): boolean {
  return splitAnd(condition).every((c) => {
    if (c.type === 'binary_expr' && String(c.operator).toUpperCase() === 'OR') {
      // Alternatives of one column are its filter; alternatives between columns are not a list of filters
      const names = new Set(columnRefs(c).map((r) => `${ident(r.table) ?? ''}.${ident(r.column)}`.toLowerCase()));
      // `x < 1 OR x > 9` reads as `x < 1 AND x > 9`; two whole ranges (`x >= 1 AND x < 3 OR …`) are periods
      const openEnded = [c.left, c.right].some((side) => /^[<>]=?$/.test(String(side?.operator ?? '')));
      // Some grammars read `a OR b AND c` as `(a OR b) AND c`: an OR inside an AND was only written so in brackets
      const misread = c !== condition && !c.parentheses;
      return names.size === 1 && !openEnded && !misread && conditionRead(c.left, isJoin) && conditionRead(c.right, isJoin);
    }
    if (isAlwaysTrue(c)) return true;
    if (c.type !== 'binary_expr' || !COMPARISON_OPERATORS.has(String(c.operator).toUpperCase())) return false;
    if (isJoin(c)) return true;
    // The evidence writes `IS TRUE` and `IS NULL` alike
    if (/^IS\b/i.test(String(c.operator)) && c.right?.type !== 'null') return false;
    // The analysis lists no filter when it takes a second name for a column, as the unit of `DATEPART(year, d)`
    const named: any[] = [];
    collectColumnRefs(c.left, named);
    return named.length === 1 && readsColumn(c.left) && nodesOf(c.right, isSelect).length === 0 && columnRefs(c.right).length === 0;
  });
}

/** `TRUE`, or a literal that equals itself (`1 = 1`). Any other condition without a column may leave rows out: `random() < 0.1`. */
function isAlwaysTrue(condition: any): boolean {
  if (/^bool/.test(String(condition.type))) return String(condition.value).toLowerCase() === 'true';
  const { left, right } = condition;
  return condition.operator === '=' && /^(number|single_quote_string)$/.test(String(left?.type)) && left.type === right?.type && left.value === right.value;
}

/**
 * Whether a comparison of this expression says something of the column itself:
 * the column, or its cast, letter case, trim, date step or year. Any other
 * calculation (the month of a year, a weekday, a length) is another condition.
 */
function readsColumn(expr: any): boolean {
  if (isBareColumn(expr)) return true;
  const type = castType(expr);
  // The time of day is not the date, and a truth value is not the number
  if (type !== null) return type !== '' && !/^(time(tz)?|bool(ean)?|bit)\b/i.test(type) && readsColumn(expr.expr);
  if (expr?.type === 'extract') return isYear(String(expr.args?.field ?? '')) && readsColumn(expr.args?.source);
  const name = functionName(expr);
  const args: any[] = Array.isArray(expr?.args?.value) ? expr.args.value : [];
  if (/^(lower|upper|trim|date|to_date|year)$/.test(name)) return args.length === 1 && readsColumn(args[0]);
  if (/^(date_part|datepart)$/.test(name)) return args.length === 2 && isYear(unitOf(args[0])) && readsColumn(args[1]);
  return /^(date_trunc|datetrunc)$/.test(name) && grainOf(expr) !== null;
}

const isYear = (unit: string): boolean => /^(year|yyyy|yy)$/i.test(unit);

// ─── Nodes ───

/** Words some grammars read as a column although they are a unit (`DATEADD(month, …)`) or the time now. */
const NOT_A_COLUMN = /^(years?|quarters?|months?|weeks?|days?|hours?|minutes?|seconds?|yy|yyyy|qq|mm|wk|dd|hh|current_date|current_time|current_timestamp|localtimestamp|sysdate)$/i;

/** Tells the references of an expression that are no column: a unit is the first argument of a function. */
export function isWordIn(expr: any): (ref: any) => boolean {
  const first = new Set(nodesOf(expr, (n) => n.type === 'function').map((f) => f.args?.value?.[0]));
  return (ref) => {
    const name = ident(ref.column) ?? '';
    return !ident(ref.table) && NOT_A_COLUMN.test(name) && (first.has(ref) || /^(current|local|sys)/i.test(name));
  };
}

/** The columns an expression reads, subqueries left out. */
function columnRefs(expr: any): any[] {
  const refs: any[] = [];
  collectColumnRefs(expr, refs);
  const isWord = isWordIn(expr);
  return refs.filter((r) => !isWord(r));
}

/** The names of a statement read as columns, without those it also names as a real column. */
function namesReadAsColumns(root: any, selects: any[]): Set<string> {
  const isWord = isWordIn(root);
  const aliases = new Set(selects.flatMap(aliasRefs));
  const isName = (r: any) => aliases.has(r) || isWord(r);
  const nameOf = (r: any) => (ident(r.column) ?? '').toLowerCase();
  const refs = nodesOf(root, isColumnRef);
  const real = new Set(refs.filter((r) => !isName(r)).map(nameOf));
  return new Set(refs.filter(isName).map(nameOf).filter((n) => !real.has(n)));
}

/** The references after the select list that name one of its aliases. */
export function aliasRefs(select: any): any[] {
  const aliases = new Set((Array.isArray(select.columns) ? select.columns : []).map((i: any) => ident(i?.as)?.toLowerCase()));
  return nodesOf([select.groupby, select.having, select.qualify, select.orderby], isColumnRef, true).filter(
    (r) => !ident(r.table) && aliases.has(ident(r.column)?.toLowerCase()),
  );
}
