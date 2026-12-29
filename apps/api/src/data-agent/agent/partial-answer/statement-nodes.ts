/**
 * The syntax tree of a statement, for the checks of mode `on` (BF.6): the
 * nodes, the tables, CTEs and subqueries with what their columns are, and the
 * expressions of the semantic model. Pure.
 */
import { datasetOfTable, type DatasetTableRef, ident, parseSelect, type SqlDialect, subqueryAst } from '../../../common/sql/sql-analysis';

/** Nodes with a `value` that is no literal of the statement. */
export const NOT_LITERAL = new Set(['null', 'default', 'origin', 'star']);
export const NOW = /^(?:CURRENT_DATE|CURDATE|TODAY|CURRENT_TIMESTAMP|NOW|GETDATE|GETUTCDATE|SYSDATE|SYSDATETIME|SYSTIMESTAMP|LOCALTIMESTAMP)$/;
export const DATE_FUNCTION = /^(?:DATE|TIME|LAST_DAY|TRUNC|EXTRACT|ADD_MONTHS|EOMONTH)/;
export const UNIT = /^(?:day|week|month|quarter|year)s?$/i;
export const ARITHMETIC = new Set(['+', '-', '*', '/', '%', '||', '->', '->>', 'DIV', 'MOD']);
export const AGGREGATES = new Set(['SUM', 'COUNT', 'MIN', 'MAX', 'AVG']);
export const RANKS = new Set(['ROW_NUMBER', 'RANK', 'DENSE_RANK']);

export type Node = Record<string, any>;
export const isNode = (value: unknown): value is Node => typeof value === 'object' && value !== null;
export const children = (node: Node): Node[] => Object.values(node).filter(isNode);
export const isSelect = (node: Node): boolean => node.type === 'select';

/** The name of a column reference, whatever the grammar makes of it. */
export function columnName(node: Node): string {
  const column = node.column;
  const name = isNode(column) ? column.expr?.value ?? column.value : column;
  return typeof name === 'string' ? name : '';
}
export const qualifierOf = (node: Node): string | null => ident(node.table)?.toLowerCase() ?? null;

export function functionName(node: Node): string {
  if (node.type === 'aggr_func' || node.type === 'window_func') return String(ident(node.name) ?? '').toUpperCase();
  if (node.type !== 'function') return '';
  const parts = isNode(node.name) && Array.isArray(node.name.name) ? node.name.name : [node.name];
  return String(ident(parts[parts.length - 1]) ?? '').toUpperCase();
}

export const isLiteral = (node: Node): boolean => ['string', 'number', 'boolean', 'bigint'].includes(typeof node.value) && !NOT_LITERAL.has(node.type);
/** `day` in `DATEADD(day, …)`, which a grammar reads as a column. */
export const isUnitOf = (parent: string, node: unknown): boolean => DATE_FUNCTION.test(parent) && isNode(node) && node.type === 'column_ref' && !qualifierOf(node) && UNIT.test(columnName(node));

/** An expression of the semantic model; a field's has the dataset it belongs to. */
export interface StoredExpression {
  dataset: string | null;
  expression: string;
}

/** A statement that is too much to read: it is then refused. */
export class TooMuchToReadError extends Error {}

/** The parts of `ORDER BY`, also of a window. */
export const orderNodes = (order: unknown): Node[] => (Array.isArray(order) ? order : []).flatMap((o) => (isNode(o?.expr) ? [o.expr] : []));

/** The `ORDER BY` of a window function; empty also for a window with a name. */
export const windowOrder = (node: Node): Node[] => orderNodes(node.over?.as_window_specification?.window_specification?.orderby);

/** What the columns of a SELECT are, by the number or the name that `ORDER BY` and `GROUP BY` say. */
export function outputOf(select: Node, node: Node): Node | null {
  const columns: Node[] = Array.isArray(select.columns) ? select.columns : [];
  if (node.type === 'number') return columns[Number(node.value) - 1]?.expr ?? null;
  if (node.type !== 'column_ref' || qualifierOf(node)) return null;
  return columns.find((c) => ident(c?.as)?.toLowerCase() === columnName(node).toLowerCase())?.expr ?? null;
}

export const fromItems = (select: Node): Node[] => (Array.isArray(select.from) ? select.from : select.from ? [select.from] : []).filter(isNode);

export interface Relations {
  /** Names and aliases of tables, with the table. */
  tables: Map<string, { name: string; schema: string | null }>;
  /** Names and aliases of CTEs and subqueries. */
  derived: Set<string>;
  /** What the columns of CTEs and subqueries are, by name; only those that are more than a column of the same name. */
  columns: Map<string, Node[]>;
  /** The nodes of `columns`: read again where a condition names them. */
  shared: Set<unknown>;
  /** Columns that are grouped by or inside an aggregate: without the empty ones they stay the same. */
  summed: Set<string>;
  /** A CTE or subquery gives its columns new names in brackets, which are not followed. */
  renamed: boolean;
}

export function readRelations(root: Node): Relations {
  const out: Relations = { tables: new Map(), derived: new Set(), columns: new Map(), shared: new Set(), summed: new Set(), renamed: false };
  const ctes = new Set<string>();
  const items: Node[] = [];
  const walk = (node: unknown, nested: boolean): void => {
    if (!isNode(node)) return;
    if (Array.isArray(node)) return node.forEach((n) => walk(n, nested));
    if (isSelect(node)) {
      for (const cte of Array.isArray(node.with) ? node.with : []) {
        ctes.add(String(ident(cte.name) ?? '').toLowerCase());
        if (Array.isArray(cte.columns) && cte.columns.length > 0) out.renamed = true;
      }
      items.push(...fromItems(node));
      for (const column of nested && Array.isArray(node.columns) ? node.columns : []) {
        const name = ident(column?.as)?.toLowerCase();
        if (!name || !isNode(column.expr) || (column.expr.type === 'column_ref' && columnName(column.expr).toLowerCase() === name)) continue;
        out.columns.set(name, [...(out.columns.get(name) ?? []), column.expr]);
      }
      for (const c of columnsIn(node.groupby)) out.summed.add(c.toLowerCase());
    }
    if (AGGREGATES.has(functionName(node)) && node.type === 'aggr_func') for (const c of columnsIn(node.args)) out.summed.add(c.toLowerCase());
    children(node).forEach((c) => walk(c, true));
  };
  walk(root, false);
  for (const item of items) {
    const name = ident(item.table);
    const alias = ident(item.as)?.toLowerCase();
    if (alias?.includes('(')) out.renamed = true;
    if (name && !ctes.has(name.toLowerCase())) out.tables.set(alias ?? name.toLowerCase(), { name, schema: ident(item.schema) ?? ident(item.db) });
    else if (alias ?? name) out.derived.add((alias ?? name!).toLowerCase());
  }
  const share = (node: unknown): void => {
    if (!isNode(node)) return;
    out.shared.add(node);
    children(node).forEach(share);
  };
  [...out.columns.values()].flat().forEach(share);
  return out;
}

export function columnsIn(node: unknown): string[] {
  if (!isNode(node)) return [];
  return node.type === 'column_ref' ? [columnName(node)] : children(node).flatMap(columnsIn);
}

export const FORMATTING = new Set(['loc', 'parentheses', 'surround', 'collate', 'as', 'tableList', 'columnList', 'suffix']);

/**
 * Which nodes are an expression of the semantic model, exactly as it is
 * stored. A qualifier is compared by the dataset it stands for; a column whose
 * dataset cannot be told is the same as none.
 */
export function storedExpressions(root: Node, dialect: SqlDialect, expressions: readonly StoredExpression[] = [], datasets: readonly DatasetTableRef[] = []): { isMetric(node: Node): boolean; isField(node: Node): boolean } {
  const relations = expressions.length > 0 ? readRelations(root) : null;
  if (!relations) return { isMetric: () => false, isField: () => false };
  const refs = [...datasets];
  const textOfExpression = (node: unknown, datasetOf: (ref: Node) => string | null): string => {
    if (!isNode(node)) return JSON.stringify(node ?? null);
    if (Array.isArray(node)) return `[${node.map((n) => textOfExpression(n, datasetOf)).join()}]`;
    if (node.type === 'column_ref') return `${datasetOf(node) ?? '?'} ${columnName(node).toLowerCase()}`;
    const name = functionName(node);
    const entries = Object.entries(node).filter(([k, v]) => v !== null && v !== undefined && !FORMATTING.has(k) && (k !== 'name' || !name));
    return `{${name}${entries.map(([k, v]) => `${k}:${k === 'operator' ? String(v).toUpperCase() : textOfExpression(v, datasetOf)}`).join()}}`;
  };
  const only = relations.tables.size === 1 && relations.derived.size === 0 ? [...relations.tables.values()][0] : null;
  const inStatement = (ref: Node): string | null => {
    const q = qualifierOf(ref);
    const table = q ? relations.tables.get(q) : only;
    return table ? datasetOfTable(table, refs) : null;
  };
  const metrics = new Set<string>();
  const fields = new Set<string>();
  for (const { dataset, expression } of expressions) {
    const parsed = parseSelect(`SELECT ${expression}`, dialect);
    const node = parsed.parsed ? parsed.root.columns?.[0]?.expr : null;
    if (!isNode(node) || parsed.parsed && parsed.root.columns.length !== 1) continue;
    const text = textOfExpression(node, (ref) => {
      const q = qualifierOf(ref);
      return q ? (refs.find((d) => d.name.toLowerCase() === q)?.name ?? datasetOfTable({ name: q, schema: null }, refs)) : dataset;
    });
    if (text.includes('? ')) continue;
    (operandHasAggregate(node) ? metrics : fields).add(text);
  }
  const has = (set: Set<string>) => (node: Node) => set.size > 0 && typeof node.type === 'string' && node.type !== 'column_ref' && set.has(textOfExpression(node, inStatement));
  return { isMetric: has(metrics), isField: has(fields) };
}

export const operandHasAggregate = (node: unknown): boolean => isNode(node) && (node.type === 'aggr_func' || children(node).some(operandHasAggregate));


/** What an expression rests on. */
export interface Basis {
  columns: Set<string>;
  /** Columns that are only read as a date. */
  dates: Set<string>;
  /** It counts rows. */
  counts: boolean;
  numbers: number[];
}

const DATE_PARTS = /^(?:YEAR|QUARTER|MONTH|WEEK|DAY|DAYOFWEEK|DAYOFYEAR|TO_DATE|TO_TIMESTAMP)$/;
/** `COUNT(o.id)` counts rows; `COUNT(c.vip)` counts those that have a value. */
const KEY_WORD = /(?:^|_)(?:id|key|uuid|guid|number|no|code)$|Id$|ID$/;

/** The columns of tables an expression is made of, through CTEs and subqueries. Each expression is read once. */
export function basisOf(node: unknown, relations: Relations): Basis {
  const out: Basis = { columns: new Set(), dates: new Set(), counts: false, numbers: [] };
  const seen = new Set<unknown>();
  const walk = (n: unknown, inDate: boolean, parent: string): void => {
    if (!isNode(n) || isUnitOf(parent, n) || seen.has(n)) return;
    seen.add(n);
    if (n.type === 'column_ref') {
      const derived = derivedColumns(n, relations);
      if (derived.length === 0) (inDate ? out.dates : out.columns).add(columnName(n).toLowerCase());
      return derived.forEach((e) => walk(e, inDate, ''));
    }
    const name = functionName(n);
    if (n.type === 'aggr_func' && name === 'COUNT') {
      out.counts = true;
      const counted = n.args?.expr;
      if (n.args?.distinct || !isNode(counted) || counted.type === 'star' || (counted.type === 'column_ref' && KEY_WORD.test(columnName(counted)))) return;
    }
    if (isLiteral(n) && n.type === 'number') out.numbers.push(Number(n.value));
    const isDate = inDate || n.type === 'extract' || DATE_FUNCTION.test(name) || DATE_PARTS.test(name);
    if (n.type === 'window_func' && RANKS.has(name)) windowOrder(n).forEach((o) => walk(o, inDate, ''));
    // The condition of a CASE is read as a condition
    for (const [key, child] of Object.entries(n)) if (key !== 'over' && key !== 'cond') walk(child, isDate, name || parent);
  };
  walk(node, false, '');
  return out;
}

/** What a column of a subquery or CTE is there; nothing for a column of a table. */
export function derivedColumns(ref: Node, relations: Relations): Node[] {
  const qualifier = qualifierOf(ref);
  if (qualifier && relations.tables.has(qualifier) && !relations.derived.has(qualifier)) return [];
  return (relations.columns.get(columnName(ref).toLowerCase()) ?? []).filter((e) => e !== ref);
}

/** Every node of a statement once, with the SELECT it stands in. */
export function walkStatement(root: Node, visit: (node: Node, select: Node) => boolean): void {
  const walk = (node: unknown, select: Node): void => {
    if (!isNode(node)) return;
    const within = isSelect(node) ? node : select;
    if (!Array.isArray(node) && !visit(node, within)) return;
    children(node).forEach((c) => walk(c, within));
  };
  walk(root, root);
}
