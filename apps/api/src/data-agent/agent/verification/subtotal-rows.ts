import { groupByNodes, ident, isColumnRef, isSelect, parseSelect, subqueryAst } from '../../../common/sql/sql-analysis';
import type { SqlDialect } from '../../../common/sql/sql-analysis';

/**
 * Subtotal rows a statement writes itself (#616): a `UNION` branch with a NULL
 * literal for a group-by column, or `ROLLUP` / `CUBE`. The evidence is the SQL,
 * never the rows: a missing join match can look like a subtotal in the data.
 * Pure: no I/O, no logging, never throws.
 */
export type SubtotalRows =
  /** The rows whose `column` (the level column, in the result) holds one of `values` are subtotal rows. */
  | { kind: 'level'; column: string; values: Set<string> }
  /** The query writes nulls for subtotals, but the rows cannot be told apart. */
  | { kind: 'unclear' };

/**
 * The subtotal rows of each group-by column in `keys`. A column that is not in
 * the map has none, or could not be traced: only plain column references
 * through CTEs and subqueries are followed.
 */
export function findSubtotalRows(
  sql: string | null | undefined,
  dialect: SqlDialect | null | undefined,
  resultColumns: string[],
  keys: string[],
): Map<string, SubtotalRows> {
  const found = new Map<string, SubtotalRows>();
  if (!sql || !dialect || keys.length === 0) return found;
  try {
    const statement = parseSelect(sql, dialect);
    if (!statement.parsed) return found;
    const query: Query = { body: statement.root, names: null, ctes: new Map() };
    for (const key of keys) {
      const subtotal = subtotalOf(query, key, resultColumns);
      if (subtotal) found.set(key, subtotal);
    }
    return found;
  } catch {
    // An AST shape not covered here: no evidence
    return new Map();
  }
}

/** A statement with the CTEs it can see. `names` is a CTE's column list. */
interface Query {
  body: any;
  names: Array<string | null> | null;
  ctes: Map<string, Query>;
}

type Origin =
  /** `path`: the FROM item taken at each level. Two columns with the same path come from the same row of the union. */
  | { kind: 'union'; path: string; items: any[] }
  | { kind: 'rollup' };

const UNIONS = new Set(['union', 'union all', 'union distinct']);
const same = (a: string | null, b: string | null) => a !== null && b !== null && a.toLowerCase() === b.toLowerCase();

function subtotalOf(query: Query, key: string, resultColumns: string[]): SubtotalRows | null {
  const origin = originOf(query, key);
  if (!origin) return null;
  if (origin.kind === 'rollup') return { kind: 'unclear' };
  const writesNull = origin.items.map(isNullLiteral);
  if (!writesNull.includes(true) || !writesNull.includes(false)) return null;

  for (const column of resultColumns) {
    const level = originOf(query, column);
    if (level?.kind !== 'union' || level.path !== origin.path) continue;
    const values = level.items.map(literalValue);
    // One literal type in every branch: mixed types are converted by the engine
    if (values.includes(null) || new Set(level.items.map((e) => e.type)).size > 1) continue;
    const subtotals = new Set(values.filter((_, i) => writesNull[i]) as string[]);
    // A value that a detail branch writes too does not tell the rows apart
    if (values.some((v, i) => !writesNull[i] && subtotals.has(v!))) continue;
    return { kind: 'level', column, values: subtotals };
  }
  return { kind: 'unclear' };
}

/** Where an output column of a query comes from: a union (its expression in each branch) or a rollup. Null when not traced. */
function originOf(query: Query, column: string, path = ''): Origin | null {
  const branches = branchesOf(query.body);
  if (!branches) return null;
  const outputs = branches.map(outputsOf);
  if (outputs.some((o) => !o || o.length !== outputs[0]?.length)) return null;
  // The first branch names the columns of a union; the others match by position
  const names = query.names ?? outputs[0]!.map((o) => o.name);
  const position = names.findIndex((n) => same(n, column));
  if (position < 0 || names.filter((n) => same(n, column)).length > 1) return null;
  const items = outputs.map((o) => o![position]);
  if (items.some((item) => !item)) return null;
  if (items.some((item, i) => isRolledUp(branches[i], item, position))) return { kind: 'rollup' };
  if (branches.length > 1) return { kind: 'union', path, items: items.map((item) => item.expr) };

  const source = isColumnRef(items[0].expr) ? sourceOf(query, items[0].expr) : null;
  const name = ident(items[0].expr.column);
  return source && name ? originOf(source.query, name, `${path}/${source.index}`) : null;
}

/** The selects of a statement: one, or the branches of its unions. Null with another set operation. */
function branchesOf(body: any): any[] | null {
  const branches = [body];
  for (let select = body; isSelect(select._next); select = select._next) {
    if (!UNIONS.has(String(select.set_op).toLowerCase())) return null;
    branches.push(select._next);
  }
  return branches;
}

/** The output columns of a select in order. Null with `SELECT *`: names and positions are then unknown. */
function outputsOf(select: any): Array<{ name: string | null; expr: any }> | null {
  if (!Array.isArray(select.columns)) return null;
  const outputs = select.columns.map((c: any) => {
    const expr = c?.expr ?? c;
    return { name: ident(c?.as) ?? (isColumnRef(expr) ? ident(expr.column) : null), expr };
  });
  return outputs.some((o: any) => isColumnRef(o.expr) && ident(o.expr.column) === '*') ? null : outputs;
}

/** The CTE or subquery a column reference reads, and its place in FROM. Null for a base table or an unclear source. */
function sourceOf(query: Query, ref: any): { query: Query; index: number } | null {
  const from: any[] = Array.isArray(query.body.from) ? query.body.from : [];
  // PIVOT and the like change the columns
  if (ref.schema || ref.db || from.some((f) => f.operator)) return null;
  const qualifier = ident(ref.table);
  const matches = from.filter((f) => !qualifier || same(ident(f.as) ?? ident(f.table), qualifier));
  if (matches.length !== 1) return null;
  const item = matches[0];
  // `AS x(a, b)` renames the columns
  if (ident(item.as)?.includes('(')) return null;

  const index = from.indexOf(item);
  const ctes = visibleCtes(query);
  const subquery = subqueryAst(item.expr) ?? (isSelect(item.ast) ? item.ast : null);
  if (subquery) return { query: { body: subquery, names: null, ctes }, index };
  const cte = item.schema || item.db ? undefined : ctes.get((ident(item.table) ?? '').toLowerCase());
  return cte ? { query: cte, index } : null;
}

/** The CTEs of the enclosing statements and of this one; each sees the CTEs before it. */
function visibleCtes(query: Query): Map<string, Query> {
  const ctes = new Map(query.ctes);
  for (const cte of Array.isArray(query.body.with) ? query.body.with : query.body.with?.value ?? []) {
    const name = ident(cte.name);
    const body = subqueryAst(cte.stmt) ?? subqueryAst(cte);
    if (!name || !body) throw new Error('unsupported CTE');
    const names = Array.isArray(cte.columns) && cte.columns.length > 0 ? cte.columns.map((c: any) => ident(isColumnRef(c) ? c.column : c)) : null;
    ctes.set(name.toLowerCase(), { body, names, ctes: new Map(ctes) });
  }
  return ctes;
}

/** True when `ROLLUP`, `CUBE` or `WITH ROLLUP` groups by this output column (by name, alias or position). */
function isRolledUp(select: any, output: { name: string | null; expr: any }, position: number): boolean {
  const nodes = groupByNodes(select);
  const withRollup = (select.groupby?.modifiers ?? []).some((m: any) => /\brollup\b/i.test(String(m?.value ?? '')));
  const rolled = withRollup ? nodes : nodes.filter((n) => /^(rollup|cube)$/i.test(functionName(n))).flatMap((n) => n.args?.value ?? []);
  const column = isColumnRef(output.expr) ? ident(output.expr.column) : null;
  const groups = (n: any): boolean => {
    if (n?.type === 'expr_list') return (n.value ?? []).some(groups);
    if (n?.type === 'number') return Number(n.value) === position + 1;
    return isColumnRef(n) && (same(ident(n.column), column) || same(ident(n.column), output.name));
  };
  return rolled.some(groups);
}

/** A function's name; the BigQuery grammar keeps `ROLLUP` in `schema`. */
const functionName = (n: any): string => (n?.type === 'function' ? ident(n.name?.name?.[0]) ?? ident(n.name?.schema) ?? '' : '');

/** `NULL`, `CAST(NULL AS ...)` or `NULL::...`. */
const isNullLiteral = (n: any): boolean => n?.type === 'null' || (n?.type === 'cast' && isNullLiteral(n.expr));

/** The value of a string or number literal as text, else null. */
function literalValue(n: any): string | null {
  if (n?.type === 'single_quote_string') return String(n.value).replace(/''/g, "'");
  if (n?.type === 'number') return String(Number(n.value));
  return null;
}
