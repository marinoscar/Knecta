import { sourceParts } from '../../../semantic-models/sources/dataset-source';
import { Parser } from 'node-sql-parser';
import { metricUsage } from '../evidence/build-evidence';
import { analyzeSql, datasetOfTable, isQueryRef, SQL_PARSER_GRAMMARS } from '../../../common/sql/sql-analysis';
import type { DatasetTableRef, SqlDialect } from '../../../common/sql/sql-analysis';
import { relationNameOf } from '../utils/dataset-queries';

/**
 * Corroboration statements of a research finding (DA4.13, #346;
 * docs/specs/DATA_AGENT_RESEARCH.md, "Corroborate as built"). Pure: builds
 * SQL in code from the parsed statement, never asks a model, never logs.
 *
 * - **Total check**: for a grouped result with an additive measure (`SUM`,
 *   `COUNT` without `DISTINCT`, optionally inside `ROUND`, `CAST` or
 *   `COALESCE`) and no top-N or `HAVING`, the grand total of the measure is
 *   computed on the measure's own table with the statement's filters, without
 *   the joins and the grouping. The sum of the groups must match it: a join
 *   that multiplies rows (double counting) makes the groups add up to more,
 *   a join that drops rows to less.
 * - **Second route**: the same number computed from another pack metric that
 *   defines the measure on another dataset or grain.
 *
 * A shape the builder cannot handle safely is `not_applicable` (the check
 * does not apply) or `inconclusive` (it applies but cannot be built, e.g. the
 * statement does not parse): never a pass.
 */

export type CorroborationBuild<T> =
  | { ok: true; plan: T }
  | { ok: false; outcome: 'not_applicable' | 'inconclusive'; detail: string };

export interface TotalCheckPlan {
  /** The statement to run: one row, one column per checked measure (`corroborate_total_<n>`). */
  sql: string;
  /** Checked measures: the index of the column in the finding's result and its name there. */
  measures: Array<{ resultIndex: number; column: string }>;
  /** Dataset (or table, when no dataset matches) the total was computed on. */
  table: string;
}

export interface SecondRoutePlan {
  sql: string;
  /** The finding's result column computing the measure. */
  resultIndex: number;
  column: string;
  /** The metric the finding used and the one computed the other way. */
  metric: string;
  otherMetric: string;
  otherDataset: string;
}

/** A pack metric, as the second route reads it. */
export interface RouteMetric {
  name: string;
  expression: string;
  datasets: string[];
  synonyms?: string[];
}

const lower = (s: string) => s.toLowerCase();

let parser: Parser | null = null;
const getParser = (): Parser => (parser ??= new Parser());

const notApplicable = <T>(detail: string): CorroborationBuild<T> => ({ ok: false, outcome: 'not_applicable', detail });
const inconclusive = <T>(detail: string): CorroborationBuild<T> => ({ ok: false, outcome: 'inconclusive', detail });

// ─── Parsing ───

interface ParsedSelect {
  ast: any;
  grammar: string;
}

/** The single SELECT of `sql` with the first grammar of the dialect that reads it, or null. */
function parseSelect(sql: string, dialect: SqlDialect): ParsedSelect | null {
  for (const grammar of SQL_PARSER_GRAMMARS[dialect] ?? []) {
    try {
      const ast = getParser().astify(sql, { database: grammar });
      const list = (Array.isArray(ast) ? ast : [ast]).filter((s) => s && typeof s === 'object');
      if (list.length !== 1 || (list[0] as any).type !== 'select') return null;
      return { ast: list[0], grammar };
    } catch {
      // try the next grammar
    }
  }
  return null;
}

/** Visits every object of an AST subtree. */
function walk(node: any, visit: (n: any) => void): void {
  if (!node || typeof node !== 'object') return;
  if (Array.isArray(node)) {
    for (const n of node) walk(n, visit);
    return;
  }
  visit(node);
  for (const key of Object.keys(node)) {
    if (key === 'loc') continue;
    walk(node[key], visit);
  }
}

function hasSubquery(node: any): boolean {
  let found = false;
  walk(node, (n) => {
    if (n.type === 'select' || (n.ast && typeof n.ast === 'object')) found = true;
  });
  return found;
}

function columnRefs(node: any): any[] {
  const refs: any[] = [];
  walk(node, (n) => {
    if (n.type === 'column_ref') refs.push(n);
  });
  return refs;
}

function hasWindow(node: any): boolean {
  let found = false;
  walk(node, (n) => {
    if (n.over) found = true;
  });
  return found;
}

const qualifierOf = (ref: any): string | null => (typeof ref.table === 'string' && ref.table ? ref.table : null);

/** Name of a FROM entry as columns qualify it: its alias, else its table name. */
const fromKey = (entry: any): string => lower(String(entry.as || entry.table || ''));

/** Function name of a `function` node (`ROUND`, `COALESCE`). */
function functionName(node: any): string {
  const n = node?.name;
  if (typeof n === 'string') return n.toUpperCase();
  const parts = n?.name;
  if (Array.isArray(parts)) return parts.map((p: any) => String(p?.value ?? '')).join('.').toUpperCase();
  return '';
}

/**
 * The additive aggregate of a select column (`SUM(x)`, `COUNT(*)`,
 * `COUNT(x)`), unwrapping `ROUND`, `CAST` and `COALESCE`; null when the
 * column is not one (a group key, `AVG`, `COUNT(DISTINCT ...)`, a window).
 */
function additiveAggregate(expr: any): any | null {
  let node = expr;
  for (let depth = 0; depth < 4 && node; depth++) {
    if (node.type === 'aggr_func') {
      if (node.over) return null;
      const name = String(node.name ?? '').toUpperCase();
      if (name !== 'SUM' && name !== 'COUNT') return null;
      if (node.args?.distinct) return null;
      return node;
    }
    if (node.type === 'cast') {
      node = node.expr;
      continue;
    }
    if (node.type === 'function' && ['ROUND', 'COALESCE', 'IFNULL', 'NVL', 'ISNULL'].includes(functionName(node))) {
      node = node.args?.value?.[0];
      continue;
    }
    return null;
  }
  return null;
}

const isCountStar = (agg: any): boolean =>
  String(agg.name ?? '').toUpperCase() === 'COUNT' && (agg.args?.expr?.type === 'star' || agg.args?.expr?.value === '*');

/** AND conjuncts of a WHERE tree. */
function conjuncts(node: any): any[] {
  if (!node) return [];
  if (node.type === 'binary_expr' && String(node.operator).toUpperCase() === 'AND') {
    return [...conjuncts(node.left), ...conjuncts(node.right)];
  }
  return [node];
}

/** True when a join condition only equates columns (no literal, no function): it cannot filter rows by value. */
function isColumnEquality(on: any): boolean {
  if (!on) return true;
  return conjuncts(on).every(
    (c) => c?.type === 'binary_expr' && c.operator === '=' && c.left?.type === 'column_ref' && c.right?.type === 'column_ref',
  );
}

// ─── Identifier quoting ───

const QUOTES: Record<string, string> = { '"': '"', '`': '`', '[': ']' };
const SIMPLE_IDENT = /^[A-Za-z_][A-Za-z0-9_$]*$/;

/** Walks `sql` outside single-quoted strings; `onQuoted` replaces each quoted identifier. */
function mapQuotedIdentifiers(sql: string, onQuoted: (inner: string, open: string, close: string) => string): string {
  let out = '';
  let i = 0;
  while (i < sql.length) {
    const ch = sql[i];
    if (ch === "'") {
      let j = i + 1;
      while (j < sql.length) {
        if (sql[j] === "'" && sql[j + 1] === "'") j += 2;
        else if (sql[j] === "'") break;
        else j++;
      }
      out += sql.slice(i, j + 1);
      i = j + 1;
      continue;
    }
    const close = QUOTES[ch];
    if (close) {
      const end = sql.indexOf(close, i + 1);
      if (end < 0) {
        out += sql.slice(i);
        break;
      }
      out += onQuoted(sql.slice(i + 1, end), ch, close);
      i = end + 1;
      continue;
    }
    out += ch;
    i++;
  }
  return out;
}

/**
 * The SQL printer quotes every identifier. A quoted identifier is case
 * sensitive (PostgreSQL folds unquoted names to lower case, Snowflake to
 * upper case), so the printed text keeps quotes only on identifiers the
 * original statement quoted, or that are not plain names.
 */
export function restoreQuoting(printed: string, original: string): string {
  const quotedInOriginal = new Set<string>();
  mapQuotedIdentifiers(original, (inner, open, close) => {
    quotedInOriginal.add(inner);
    return `${open}${inner}${close}`;
  });
  return mapQuotedIdentifiers(printed, (inner, open, close) =>
    SIMPLE_IDENT.test(inner) && !quotedInOriginal.has(inner) ? inner : `${open}${inner}${close}`,
  );
}

function print(ast: any, grammar: string, original: string): string | null {
  try {
    return restoreQuoting(getParser().sqlify(ast, { database: grammar }), original);
  } catch {
    return null;
  }
}

// ─── Total check ───

export interface TotalCheckInput {
  /** The statement that produced the finding's result (after any repair). */
  sql: string;
  dialect: SqlDialect | null;
  /** Result column names of the finding's statement, in order. */
  resultColumns: string[];
  /** Datasets the statement aggregates (the model's `measureDatasets`): places `COUNT(*)` when the statement joins. */
  measureDatasets?: string[];
  /** Pack datasets, to name tables as datasets. */
  datasets?: DatasetTableRef[];
}

/**
 * Builds the total check of a grouped statement. `not_applicable` when the
 * statement is not grouped, has a top-N or `HAVING`, has no additive measure,
 * or has a shape whose total cannot be taken on the measure's table alone
 * (a filter or join condition on another table, a subquery, a CTE, a set
 * operation, `DISTINCT`, `SELECT *`). `inconclusive` when the statement
 * cannot be parsed or printed.
 */
export function buildTotalCheck(input: TotalCheckInput): CorroborationBuild<TotalCheckPlan> {
  if (!input.dialect) return inconclusive('not_parsed: the SQL parser does not support this database');
  const analysis = analyzeSql(input.sql, input.dialect);
  if (!analysis.parsed) return inconclusive(`not_parsed: ${reasonText(analysis.reason)}`);
  if (analysis.groupBy.length === 0) return notApplicable('the result is not grouped');
  if (analysis.limit !== null) return notApplicable('the result keeps only the top rows (a row limit)');

  const parsed = parseSelect(input.sql, input.dialect);
  if (!parsed) return inconclusive('not_parsed: the SQL parser could not read the statement');
  const a = parsed.ast;
  if (a.having) return notApplicable('the statement filters groups (HAVING)');
  if (a.with) return notApplicable('the statement uses a common table expression');
  if (a._next || a.set_op) return notApplicable('the statement combines several queries');
  if (a.distinct?.type) return notApplicable('the statement selects DISTINCT rows');
  if (a.top) return notApplicable('the result keeps only the top rows (a row limit)');
  const columns: any[] = Array.isArray(a.columns) ? a.columns : [];
  if (columns.length === 0 || columns.some((c) => c?.expr?.type === 'star' || c === '*')) {
    return notApplicable('the statement selects every column (*)');
  }
  if (input.resultColumns.length !== columns.length) return notApplicable('the result columns do not match the statement');
  const from: any[] = Array.isArray(a.from) ? a.from : [];
  if (from.length === 0 || from.some((f) => !f?.table || f.expr)) {
    return notApplicable('the statement reads a subquery or a table function');
  }
  const single = from.length === 1;

  // The table each additive measure aggregates
  const measures: Array<{ index: number; key: string; expr: any }> = [];
  for (let i = 0; i < columns.length; i++) {
    const agg = additiveAggregate(columns[i]?.expr);
    if (!agg || hasSubquery(agg)) continue;
    const quals = [...new Set(columnRefs(agg).map((r) => qualifierOf(r)))];
    let key: string | null = null;
    if (quals.length === 0 && isCountStar(agg)) {
      key = single ? fromKey(from[0]) : tableOfMeasureDataset(from, input.measureDatasets, input.datasets);
    } else if (quals.length === 1 && quals[0]) {
      key = lower(quals[0]);
    } else if (quals.length === 1 && single) {
      key = fromKey(from[0]);
    }
    if (!key || !from.some((f) => fromKey(f) === key)) continue;
    measures.push({ index: i, key, expr: columns[i].expr });
  }
  if (measures.length === 0) return notApplicable('no additive measure (SUM or COUNT) on one table');

  const key = measures[0].key;
  const checked = measures.filter((m) => m.key === key);
  const measureEntry = from.find((f) => fromKey(f) === key);

  // Joins only equate columns: they cannot filter by value
  if (!from.every((f) => isColumnEquality(f.on))) return notApplicable('a join condition filters rows by value');

  // Every filter is on the measure's table
  for (const c of conjuncts(a.where)) {
    if (hasSubquery(c)) return notApplicable('a filter uses a subquery');
    for (const ref of columnRefs(c)) {
      const q = qualifierOf(ref);
      if (q ? lower(q) !== key : !single) return notApplicable('a filter is on another table, so the total cannot be taken on the measure table alone');
    }
  }

  const total: any = JSON.parse(JSON.stringify(a));
  const { join: _join, on: _on, using: _using, ...base } = measureEntry;
  total.from = [base];
  total.columns = checked.map((m, k) => ({ expr: m.expr, as: `corroborate_total_${k + 1}` }));
  total.groupby = null;
  total.having = null;
  total.orderby = null;
  total.limit = a.limit && typeof a.limit === 'object' ? { ...a.limit, value: [] } : null;
  total.window = null;
  const sql = print(total, parsed.grammar, input.sql);
  if (!sql) return inconclusive('the total statement could not be built from the parsed statement');

  const tableRef = { name: String(measureEntry.table), schema: measureEntry.db ? String(measureEntry.schema ?? measureEntry.db) : null };
  const table = (input.datasets && datasetOfTable(tableRef, input.datasets)) || String(measureEntry.table);
  return {
    ok: true,
    plan: { sql, measures: checked.map((m) => ({ resultIndex: m.index, column: input.resultColumns[m.index] })), table },
  };
}

/** The FROM key of the table of the single measure dataset, or null. */
function tableOfMeasureDataset(from: any[], measureDatasets: string[] | undefined, datasets: DatasetTableRef[] | undefined): string | null {
  const wanted = [...new Set((measureDatasets ?? []).map(lower))];
  if (wanted.length !== 1 || !datasets) return null;
  const hits = from.filter((f) => {
    const name = datasetOfTable({ name: String(f.table), schema: f.db ? String(f.schema ?? f.db) : null }, datasets);
    return name !== null && lower(name) === wanted[0];
  });
  return hits.length === 1 ? fromKey(hits[0]) : null;
}

function reasonText(reason: string): string {
  const i = reason.indexOf(': ');
  return i >= 0 ? reason.slice(i + 2) : reason;
}

// ─── Second route ───

export interface SecondRouteInput {
  sql: string;
  dialect: SqlDialect | null;
  resultColumns: string[];
  /** The pack's metrics (expression in the connection's dialect). */
  metrics: RouteMetric[];
  datasets: DatasetTableRef[];
}

const sameMeasure = (a: RouteMetric, b: RouteMetric): boolean => {
  const an = lower(a.name);
  const bn = lower(b.name);
  return an === bn || (b.synonyms ?? []).some((s) => lower(s) === an) || (a.synonyms ?? []).some((s) => lower(s) === bn);
};

/**
 * The other metric that defines the measure the statement used: a pack metric
 * with the same name (or a synonym) on another dataset, which is how the
 * semantic model states one measure at two grains. Null when there is none.
 */
export function findSecondRoute(sql: string, metrics: RouteMetric[]): { used: RouteMetric; other: RouteMetric } | null {
  const usedNames = new Set(metricUsage([sql], metrics).filter((m) => m.usage === 'verbatim').map((m) => m.name));
  for (const used of metrics.filter((m) => usedNames.has(m.name))) {
    const usedSets = new Set(used.datasets.map(lower));
    const other = metrics.find(
      (m) =>
        m !== used &&
        m.name !== used.name &&
        sameMeasure(used, m) &&
        m.datasets.length === 1 &&
        !usedSets.has(lower(m.datasets[0])),
    );
    if (other) return { used, other };
  }
  return null;
}

/** A table reference for a dataset `source` (`db.schema.table`): PostgreSQL and DuckDB name `schema.table` only. */
export function tableRefOfSource(source: string, dialect: SqlDialect): string {
  const parts = (sourceParts(source) ?? []).map((part) => (part.quoted ? `"${part.name.replace(/"/g, '""')}"` : part.name));
  if (parts.length === 0) return source;
  if ((dialect === 'postgresql' || dialect === 'duckdb' || dialect === 'mysql') && parts.length > 2) return parts.slice(-2).join('.');
  return parts.join('.');
}

/**
 * Builds the second route: `SELECT <other metric> FROM <its dataset>`,
 * compared with the sum of the finding's column for the measure.
 * `not_applicable` when no other metric defines the measure, or when the
 * statement's filters, top-N or `HAVING` cannot be carried to the other
 * dataset.
 */
export function buildSecondRoute(input: SecondRouteInput): CorroborationBuild<SecondRoutePlan> {
  const route = findSecondRoute(input.sql, input.metrics);
  if (!route) return notApplicable('no second route: no other dataset or grain of the semantic model defines the measure');
  if (!input.dialect) return inconclusive('not_parsed: the SQL parser does not support this database');
  const analysis = analyzeSql(input.sql, input.dialect);
  if (!analysis.parsed) return inconclusive(`not_parsed: ${reasonText(analysis.reason)}`);
  if (analysis.limit !== null) return notApplicable('the result keeps only the top rows, which the other route cannot repeat');
  const parsed = parseSelect(input.sql, input.dialect);
  if (!parsed) return inconclusive('not_parsed: the SQL parser could not read the statement');
  const a = parsed.ast;
  if (a.where || a.having || a.with || a._next || a.top || a.distinct?.type) {
    return notApplicable(`the statement's filters cannot be carried to ${route.other.datasets[0]}`);
  }
  const columns: any[] = Array.isArray(a.columns) ? a.columns : [];
  if (columns.length !== input.resultColumns.length) return notApplicable('the result columns do not match the statement');

  let resultIndex = -1;
  for (let i = 0; i < columns.length; i++) {
    const expr = columns[i]?.expr;
    if (!expr || hasWindow(expr)) continue;
    const one = { ...JSON.parse(JSON.stringify(a)), columns: [columns[i]], groupby: null, orderby: null };
    const text = print(one, parsed.grammar, input.sql);
    if (text && metricUsage([text], [route.used]).some((m) => m.usage === 'verbatim')) {
      resultIndex = i;
      break;
    }
  }
  if (resultIndex < 0) return notApplicable(`the result column computing ${route.used.name} was not found`);

  const dataset = input.datasets.find((d) => lower(d.name) === lower(route.other.datasets[0]));
  // A query dataset (#674) is read by its own name: its query is put in front when the statement is sent
  const relation = dataset && isQueryRef(dataset) ? relationNameOf(dataset, input.dialect) : dataset?.source ? tableRefOfSource(dataset.source, input.dialect) : null;
  if (!dataset || !relation) return notApplicable(`the dataset of ${route.other.name} is not in the context pack`);
  const sql = `SELECT ${route.other.expression} AS corroborate_second_route FROM ${relation}`;
  return {
    ok: true,
    plan: {
      sql,
      resultIndex,
      column: input.resultColumns[resultIndex],
      metric: route.used.name,
      otherMetric: route.other.name,
      otherDataset: dataset.name,
    },
  };
}
