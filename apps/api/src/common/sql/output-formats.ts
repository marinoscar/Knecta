/**
 * What the SQL says about the numbers of each result column (NF.1;
 * docs/specs/NUMBER-FORMATS.md, "What the SQL says"): `EXTRACT(YEAR FROM …)`
 * is a year, `COUNT` a count. Read from the parsed statement, with a plain
 * column followed into the CTE or subquery that made it. Pure: no I/O, no
 * logging; never throws.
 */
import type { NumberFormat, NumberFormatKind } from '../format/number-format';
import { bracketedItems, ident, isColumnRef, isSelect, isSetOperand, outlineSql, subqueryAst, type SqlDialect, type StatementOutline } from './sql-analysis';
import { ctesOf, isBareColumn } from './sql-nodes';

/** A format without its source; `source` is kept when a column's own format states one. */
export type HintFormat = Omit<NumberFormat, 'source'> & { source?: NumberFormat['source'] };

export interface OutputFormatHint {
  /** A format the expression proves; null: nothing known. */
  format: HintFormat | null;
  /** The expression calculates something: the name rule must not be used. */
  computed: boolean;
}

/** The format of a column of a base table (`tableKey`, null when it cannot be told), as the caller knows it. */
export type FormatOfColumn = (table: string | null, column: string) => NumberFormat | null;

/** How many CTEs and subqueries a plain column is followed into. */
const MAX_DEPTH = 10;

interface CteRef {
  body: any;
  columns: Array<string | null>;
  /** The CTEs its body sees: those before it. */
  ctes: Map<string, CteRef>;
}

interface Scope {
  select: any;
  ctes: Map<string, CteRef>;
}

type Source = { names: string[] } & ({ kind: 'table' } | { kind: 'derived'; body: any; columns: Array<string | null>; ctes: Map<string, CteRef> } | { kind: 'other' });

type Resolved = { kind: 'column'; select: any; ref: any } | { kind: 'expression'; expr: any; scope: Scope } | null;

const lower = (s: string) => s.toLowerCase();
const unknown = (computed: boolean): OutputFormatHint => ({ format: null, computed });

export function outputFormats(sql: string, dialect: SqlDialect, columns: string[], formatOfColumn?: FormatOfColumn): OutputFormatHint[] {
  const nothing = () => columns.map(() => unknown(false));
  try {
    const outline = outlineSql(sql, dialect);
    if (!outline) return nothing();
    const { root } = outline;
    const items: any[] = Array.isArray(root.columns) ? root.columns : [];
    // Items are matched by position: not possible with `*`, another count, or a set operation
    if (items.length !== columns.length || items.some(isStar) || isSetOperation(root)) return nothing();
    const reader = new Reader(outline, dialect, formatOfColumn);
    const scope = scopeOf(root, new Map());
    return items.map((item) => {
      try {
        return reader.hint(item.expr ?? item, scope, 0);
      } catch {
        return unknown(false);
      }
    });
  } catch {
    return nothing();
  }
}

const isStar = (item: any): boolean => {
  const expr = item?.expr ?? item;
  return isColumnRef(expr) && ident(expr.column) === '*';
};

const fromOf = (select: any): any[] => (Array.isArray(select.from) ? select.from : select.from ? [select.from] : []);

const isSetOperation = (select: any): boolean => isSelect(select._next) || fromOf(select).some(isSetOperand);

function scopeOf(select: any, outer: Map<string, CteRef>): Scope {
  const ctes = new Map(outer);
  for (const cte of ctesOf(select)) ctes.set(cte.name, { body: cte.body, columns: renamedColumns(select, cte.name), ctes: new Map(ctes) });
  return { select, ctes };
}

/** The column names of `WITH name(a, b) AS …`: a name, or a column reference in some grammars. */
function renamedColumns(select: any, name: string): Array<string | null> {
  const node = (Array.isArray(select.with) ? select.with : []).find((c: any) => ident(c.name)?.toLowerCase() === name);
  return Array.isArray(node?.columns) ? node.columns.map((c: any) => ident(c) ?? ident(c?.column)) : [];
}

/** The relations of a SELECT's FROM list; null when a bracket with an alias hides what is in it. */
function sourcesOf(scope: Scope): Source[] | null {
  const out: Source[] = [];
  const add = (items: any[]): boolean => {
    for (const item of items) {
      const inner = bracketedItems(item);
      if (inner) {
        if (ident(item.as) || !add(inner)) return false;
        continue;
      }
      const alias = ident(item.as);
      const names = alias ? [lower(alias)] : [];
      const sub = subqueryAst(item.expr) ?? (isSelect(item.ast) ? item.ast : null);
      if (sub) {
        out.push({ kind: 'derived', names, body: sub, columns: [], ctes: scope.ctes });
        continue;
      }
      const table = ident(item.table);
      if (!table) {
        out.push({ kind: 'other', names });
        continue;
      }
      const schema = ident(item.schema) ?? ident(item.db);
      const cte = schema ? undefined : scope.ctes.get(lower(table));
      if (!alias) names.push(lower(table), ...(schema ? [lower(`${schema}.${table}`)] : []));
      out.push(cte ? { kind: 'derived', names, body: cte.body, columns: cte.columns, ctes: cte.ctes } : { kind: 'table', names });
    }
    return true;
  };
  return add(fromOf(scope.select)) ? out : null;
}

/** The name a select item gives its column: the alias, else the column's own name. */
const outputName = (item: any): string | null => ident(item?.as) ?? (isColumnRef(item?.expr ?? item) ? ident((item.expr ?? item).column) : null);

/** The items of a derived relation that give the column `name`, and whether a `*` may give it too. */
function outputsOf(source: Extract<Source, { kind: 'derived' }>, name: string): { items: any[]; stars: any[] } | null {
  if (isSetOperation(source.body)) return null;
  const all: any[] = Array.isArray(source.body.columns) ? source.body.columns : [{ expr: { type: 'column_ref', table: null, column: '*' } }];
  const stars = all.filter(isStar);
  // `WITH y(k) AS …`: the names are the CTE's, matched by position
  if (source.columns.length > 0) {
    if (stars.length > 0) return null;
    return { items: all.filter((_item, i) => !!source.columns[i] && lower(source.columns[i]!) === lower(name)), stars };
  }
  return { items: all.filter((item) => !isStar(item) && lower(outputName(item) ?? '') === lower(name)), stars };
}

/** Where a column reference of a SELECT comes from; null when it is not found, or found twice. */
function resolveColumn(ref: any, scope: Scope, depth: number): Resolved {
  if (depth > MAX_DEPTH) return null;
  const name = ident(ref.column);
  const sources = sourcesOf(scope);
  if (!name || !sources) return null;
  const column: Resolved = { kind: 'column', select: scope.select, ref };
  const table = ident(ref.table);
  const schema = ident(ref.schema) ?? ident(ref.db);

  let source: Source;
  if (table) {
    const qualifier = lower(schema ? `${schema}.${table}` : table);
    const named = sources.filter((s) => s.names.includes(qualifier));
    if (named.length !== 1) return null;
    source = named[0];
  } else if (sources.length === 1) {
    source = sources[0];
  } else {
    // Several relations: only a derived one says which columns it has
    const derived = sources.flatMap((s) => (s.kind === 'derived' ? [{ source: s, outputs: outputsOf(s, name) }] : []));
    if (derived.some((d) => d.outputs === null)) return null;
    const giving = derived.filter((d) => d.outputs!.items.length > 0);
    if (giving.length === 0) return derived.some((d) => d.outputs!.stars.length > 0) ? null : column;
    if (giving.length > 1) return null;
    source = giving[0].source;
  }

  if (source.kind === 'table') return column;
  if (source.kind !== 'derived') return null;
  const outputs = outputsOf(source, name);
  if (!outputs || outputs.items.length > 1) return null;
  const inner = scopeOf(source.body, source.ctes);
  if (outputs.items.length === 1) return { kind: 'expression', expr: outputs.items[0].expr ?? outputs.items[0], scope: inner };
  if (outputs.stars.length !== 1) return null;
  const star = outputs.stars[0].expr ?? outputs.stars[0];
  return resolveColumn({ type: 'column_ref', table: star.table ?? null, column: name }, inner, depth + 1);
}

// ─── Expressions ───

/** The parts of a date that are a small number. */
const DATE_PARTS = new Map<string, NumberFormatKind>([
  ['year', 'year'],
  ['quarter', 'code'],
  ['month', 'code'],
  ['week', 'code'],
  ['day', 'code'],
  ['hour', 'code'],
]);

/** The abbreviations `DATEPART` and `DATE_PART` also take. */
const PART_ABBREVIATIONS: Readonly<Record<string, string>> = {
  yy: 'year', yyyy: 'year', qq: 'quarter', q: 'quarter', mm: 'month', m: 'month', wk: 'week', ww: 'week', dd: 'day', d: 'day', hh: 'hour',
};

const TEXT_FUNCTIONS = new Set(['TO_CHAR', 'DATE_FORMAT', 'FORMAT', 'STRFTIME']);
const AGGREGATES = new Set(['SUM', 'AVG', 'MIN', 'MAX', 'MEDIAN']);
const FIRST_ARGUMENT = new Set(['COALESCE', 'NULLIF', 'ABS']);

/** Upper-case name of a function or aggregate node. */
function functionName(node: any): string | null {
  if (node.type === 'aggr_func') return typeof node.name === 'string' ? node.name.toUpperCase() : null;
  if (node.type !== 'function') return null;
  // The BigQuery grammar writes a function's own name as its schema
  const parts: any[] = Array.isArray(node.name?.name) ? node.name.name : [];
  const name = parts.length > 0 ? ident(parts[parts.length - 1]) : ident(node.name?.schema) ?? ident(node.name);
  return name?.toUpperCase() ?? null;
}

const argumentsOf = (node: any): any[] => (Array.isArray(node.args?.value) ? node.args.value : node.args?.expr ? [node.args.expr] : []);

const literalNumber = (node: any): number | null => (node?.type === 'number' || node?.type === 'bigint' ? Number(node.value) : null);

const format = (kind: NumberFormatKind): HintFormat => (kind === 'count' ? { kind, decimals: 0 } : { kind });

const datePart = (part: string | null): HintFormat | null => {
  const kind = DATE_PARTS.get(lower(part ?? ''));
  return kind ? { kind } : null;
};

const sameFormat = (a: HintFormat, b: HintFormat): boolean =>
  a.kind === b.kind && a.decimals === b.decimals && a.currency === b.currency && a.percentScale === b.percentScale && a.unit === b.unit;

class Reader {
  constructor(
    private readonly outline: StatementOutline,
    private readonly dialect: SqlDialect,
    private readonly formatOfColumn?: FormatOfColumn,
  ) {}

  /** What one expression of a SELECT says. Casts and brackets are looked through. */
  hint(node: any, scope: Scope, depth: number): OutputFormatHint {
    const expr = this.uncast(node);
    if (!isColumnRef(expr)) return { format: this.read(expr, scope, depth), computed: true };
    if (!isBareColumn(expr)) return unknown(true);
    const resolved = resolveColumn(expr, scope, depth);
    if (!resolved) return unknown(false);
    if (resolved.kind === 'expression') return depth >= MAX_DEPTH ? unknown(false) : this.hint(resolved.expr, resolved.scope, depth + 1);
    const traced = this.outline.trace(resolved.select, resolved.ref);
    const column = traced?.column ?? ident(resolved.ref.column) ?? '';
    return { format: this.formatOfColumn?.(traced?.table ?? null, column) ?? null, computed: false };
  }

  private uncast(node: any): any {
    let expr = node;
    for (;;) {
      if (expr?.type === 'cast') expr = expr.expr;
      // SQL Server writes a cast as `CONVERT(type, value)`
      else if (this.dialect === 'sqlserver' && expr?.type === 'function' && functionName(expr) === 'CONVERT') expr = argumentsOf(expr)[1];
      else return expr;
    }
  }

  private formatOf(node: any, scope: Scope, depth: number): HintFormat | null {
    return this.hint(node, scope, depth).format;
  }

  /** The format of an expression that is not a column. */
  private read(expr: any, scope: Scope, depth: number): HintFormat | null {
    if (!expr || typeof expr !== 'object') return null;
    if (expr.type === 'extract') return datePart(ident(expr.args?.field));
    if (expr.type === 'binary_expr') return this.binary(expr, scope, depth);

    const name = functionName(expr);
    if (!name) return null;
    const args = argumentsOf(expr);
    if (DATE_PARTS.has(lower(name))) return datePart(name);
    if (name === 'DATE_PART' || name === 'DATEPART') {
      const part = lower((isColumnRef(args[0]) ? ident(args[0].column) : ident(args[0])) ?? '');
      return datePart(PART_ABBREVIATIONS[part] ?? part);
    }
    if (TEXT_FUNCTIONS.has(name)) return format('code');
    if (name === 'COUNT') return format('count');
    if (AGGREGATES.has(name)) {
      const inner = args[0] ? this.formatOf(args[0], scope, depth) : null;
      if (!inner) return null;
      if (inner.kind === 'count' && (name === 'AVG' || name === 'MEDIAN')) return null;
      if ((inner.kind === 'year' || inner.kind === 'code') && (name === 'SUM' || name === 'AVG')) return null;
      return inner;
    }
    if (FIRST_ARGUMENT.has(name)) return args[0] ? this.formatOf(args[0], scope, depth) : null;
    if (name === 'ROUND') {
      const places = literalNumber(args[1]);
      if (args.length !== 2 || places === null || !Number.isInteger(places) || places < 0 || places > 10) return null;
      const inner = this.formatOf(args[0], scope, depth) ?? format('number');
      return inner.kind === 'year' || inner.kind === 'code' || inner.kind === 'count' ? inner : { ...inner, decimals: places };
    }
    return null;
  }

  private binary(expr: any, scope: Scope, depth: number): HintFormat | null {
    if (expr.operator === '+' || expr.operator === '-') {
      const left = this.formatOf(expr.left, scope, depth);
      const right = left ? this.formatOf(expr.right, scope, depth) : null;
      return left && right && sameFormat(left, right) ? left : null;
    }
    // A share written as a percent: one chain of `*` and `/` that divides and multiplies by 100
    let divides = false;
    let hundred = false;
    const chain = (node: any, divisor: boolean): void => {
      const n = this.uncast(node);
      if (n?.type === 'binary_expr' && (n.operator === '*' || n.operator === '/')) {
        if (n.operator === '/') divides = true;
        chain(n.left, divisor);
        chain(n.right, n.operator === '/' ? !divisor : divisor);
      } else if (!divisor && literalNumber(n) === 100) {
        hundred = true;
      }
    };
    chain(expr, false);
    return divides && hundred ? { kind: 'percent', percentScale: 'percent' } : null;
  }
}
