import { ident, isColumnRef, isSelect, subqueryAst } from './sql-analysis';

/** Reading the nodes of a parsed statement (#1079). Pure; shared by the readers of a usage record and of result column formats (NF.1). */

/** The nodes below one (itself included) that match, in reading order; with `own`, none inside a subquery. */
export function nodesOf(root: any, matches: (node: any) => boolean, own = false): any[] {
  const out: any[] = [];
  const seen = new Set<any>();
  const walk = (node: any): void => {
    if (!node || typeof node !== 'object' || seen.has(node)) return;
    seen.add(node);
    if (own && isSelect(node)) return;
    if (!Array.isArray(node) && matches(node)) out.push(node);
    for (const value of Object.values(node)) walk(value);
  };
  walk(root);
  return out;
}

/** The FROM items, those inside brackets (`FROM (a JOIN b ON …)`) after their bracket. */
export function fromItems(select: any): any[] {
  const flat = (items: any): any[] =>
    (Array.isArray(items) ? items : [items]).filter(Boolean).flatMap((item) => [item, ...(item.expr?.type === 'tables' ? flat(item.expr.expr) : [])]);
  return flat(select.from);
}

export interface Cte {
  /** Lower case. */
  name: string;
  body: any;
  /** The names it gives its columns: `WITH x(id, region) AS …`. */
  columns: Array<string | null>;
}

export const ctesOf = (select: any): Cte[] =>
  (Array.isArray(select.with) ? select.with : []).flatMap((cte: any) => {
    const name = ident(cte.name)?.toLowerCase();
    const body = subqueryAst(cte.stmt) ?? subqueryAst(cte);
    return name && body ? [{ name, body, columns: Array.isArray(cte.columns) ? cte.columns.map(ident) : [] }] : [];
  });

/** Whether a part of a node says something: the grammar leaves empty objects and lists where nothing was written. */
export const isWritten = (value: any): boolean =>
  value !== null && typeof value === 'object' ? Object.values(value).some(isWritten) : value !== null && value !== undefined && value !== false && value !== '';

/** What the grammar writes on a column that is only a column. A collation says how text is compared, not which value it is. */
const COLUMN_PARTS = new Set(['type', 'table', 'column', 'schema', 'db', 'catalog', 'notations', 'collate', 'parentheses', 'loc', 'tableList', 'columnList']);

/** A column and nothing more: `d AT TIME ZONE 'UTC'`, `tags[1]` and `doc:a` are columns to the grammar, and other values. */
export const isBareColumn = (node: any): boolean => isColumnRef(node) && Object.keys(node).every((key) => COLUMN_PARTS.has(key) || !isWritten(node[key]));
