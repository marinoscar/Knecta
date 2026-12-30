import { collectColumnRefs, groupByNodes, ident, isColumnRef, isSelect, splitAnd, subqueryAst } from '../../../common/sql/sql-analysis';
import type { CombineLink } from './types';
import { partTable } from './types';

/**
 * What a parsed SELECT returns and how it joins (#649): where each output
 * column comes from, whether it can still be added up, and which rows a join
 * repeats. Pure; reads the AST of `parseSelect`, no I/O.
 *
 * It throws a `ShapeProblem` for a join that is not one of the given links and
 * for a figure that counts rows twice, and for a construct it does not know:
 * the caller never takes a statement it could not follow for a checked one.
 * The texts name tables and columns, never a value.
 */

/** `sum`: adding it up gives the total. `other`: an average, a ratio, a distinct count, a minimum... per group. */
export type ColumnKind = 'raw' | 'sum' | 'other';

export interface ShapeColumn {
  name: string;
  /** Base table and column of a plain reference; null when computed or not known. */
  table: string | null;
  column: string | null;
  kind: ColumnKind;
  /** A join of the select repeats the rows this value came from. */
  repeated: boolean;
}

/** A base table. `columns: null`: not known, so every name is accepted. */
export interface ShapeTable {
  name: string;
  columns: Array<{ name: string; kind: ColumnKind }> | null;
  /** Link columns of which each value is on one row only. */
  unique: string[];
}

export class ShapeProblem extends Error {}

interface Source {
  label: string;
  qualifiers: string[];
  /** Lower-case name to column; null when the columns are not known. */
  columns: Map<string, ShapeColumn> | null;
  table: string | null;
  /** Sets of columns (lower case) of which each combination is on one row only. */
  unique: string[][];
}

interface Derived {
  columns: ShapeColumn[];
  unique: string[][];
}

interface JoinEdge {
  a: number;
  b: number;
  aColumns: string[];
  bColumns: string[];
}

interface Ref {
  source: number;
  column: ShapeColumn;
}

const lc = (s: string) => s.toLowerCase();

/** Words the parser reads as an alias in `a NATURAL JOIN b` and its like. */
const JOIN_WORDS = new Set(['natural', 'cross', 'asof', 'semi', 'anti', 'positional']);

const SUMS = new Set(['SUM', 'FSUM', 'COUNT', 'COUNT_IF', 'COUNTIF']);
/** Aggregates whose figure does not change when a row is repeated. */
const REPEAT_SAFE = /^(MIN|MAX|ANY_VALUE|FIRST|LAST|ARBITRARY|ARG_MIN|ARG_MAX|MIN_BY|MAX_BY|BOOL_AND|BOOL_OR|APPROX_COUNT_DISTINCT|STRING_AGG|LISTAGG|GROUP_CONCAT|LIST|ARRAY_AGG)$/;
const AGGREGATE =
  /^(SUM|FSUM|FAVG|SUMKAHAN|COUNT|COUNT_IF|COUNTIF|AVG|MEAN|MEDIAN|MODE|PRODUCT|QUANTILE\w*|PERCENTILE\w*|STDDEV\w*|VAR|VAR_\w+|VARIANCE|CORR|COVAR_\w+|REGR_\w+|SKEWNESS|KURTOSIS\w*|ENTROPY|HISTOGRAM|APPROX_\w+|GEOMEAN|GEOMETRIC_MEAN|WEIGHTED_AVG|WAVG|MAD|MIN|MAX|ANY_VALUE|FIRST|LAST|ARBITRARY|ARG_MIN|ARG_MAX|MIN_BY|MAX_BY|BOOL_AND|BOOL_OR|STRING_AGG|LISTAGG|GROUP_CONCAT|LIST|ARRAY_AGG)$/;

/** The upper-case name of a function or aggregate node, else null. */
function functionName(node: any): string | null {
  if (node?.type === 'aggr_func') return String(node.name).toUpperCase();
  if (node?.type !== 'function') return null;
  const parts = Array.isArray(node.name?.name) ? node.name.name : [node.name];
  const last = ident(parts[parts.length - 1]);
  return last ? last.toUpperCase() : null;
}

const aggregateName = (node: any): string | null => {
  const name = functionName(node);
  return name && (node.type === 'aggr_func' || AGGREGATE.test(name)) ? name : null;
};

const isDistinct = (node: any): boolean => String(node?.args?.distinct ?? node?.distinct ?? '').toUpperCase() === 'DISTINCT';

/** The children of an AST node, subqueries left out. */
function children(node: any): any[] {
  if (!node || typeof node !== 'object') return [];
  if (Array.isArray(node)) return node;
  return Object.entries(node)
    .filter(([k, v]) => k !== 'loc' && v !== null && typeof v === 'object')
    .map(([, v]) => v);
}

function visit(node: any, seen: (n: any) => boolean): void {
  if (!node || typeof node !== 'object') return;
  if (!Array.isArray(node) && !seen(node)) return;
  for (const c of children(node)) visit(c, seen);
}

function containsAggregate(node: any): boolean {
  let found = false;
  visit(node, (n) => {
    if (found || subqueryAst(n)) return false;
    if (aggregateName(n)) found = true;
    return !found;
  });
  return found;
}

export interface ShapeOptions {
  /**
   * Checks the joins against these links and refuses repeated figures (a
   * combine statement). Absent: only the output is traced (a statement whose
   * joins another check covers).
   */
  links?: readonly CombineLink[];
}

/** The output of a SELECT. Throws `ShapeProblem`. */
export function selectShape(root: any, tables: readonly ShapeTable[], options: ShapeOptions = {}): { columns: ShapeColumn[]; read: Set<string> } {
  const tracer = new ShapeTracer(new Map(tables.map((t) => [lc(t.name), t])), options.links ?? null);
  const { columns } = tracer.statement(root, new Map());
  return { columns, read: tracer.read };
}

class ShapeTracer {
  readonly read = new Set<string>();

  constructor(
    private readonly tables: Map<string, ShapeTable>,
    private readonly links: readonly CombineLink[] | null,
  ) {}

  statement(ast: any, ctes: ReadonlyMap<string, Derived>): Derived {
    const scope = new Map(ctes);
    for (const cte of Array.isArray(ast.with) ? ast.with : ast.with?.value ?? []) {
      const name = ident(cte.name);
      const body = subqueryAst(cte.stmt) ?? subqueryAst(cte);
      if (!name || !body) throw new ShapeProblem('the WITH clause could not be read');
      const derived = this.statement(body, scope);
      scope.set(lc(name), Array.isArray(cte.columns) && cte.columns.length > 0 ? renamed(derived, cte.columns.map(ident)) : derived);
    }
    let out = this.select(ast, scope);
    for (let next = ast._next; isSelect(next); next = next._next) out = union(out, this.select(next, scope));
    return out;
  }

  private select(ast: any, ctes: ReadonlyMap<string, Derived>): Derived {
    const from: any[] = Array.isArray(ast.from) ? ast.from : ast.from ? [ast.from] : [];
    const sources = from.map((item) => this.source(item, ctes));
    const edges: JoinEdge[] = [];
    if (this.links) from.slice(1).forEach((item, i) => edges.push(...this.join(item, i + 1, sources)));
    this.subqueries(ast, sources, ctes);
    if (this.links) this.noOtherEquality(ast.where, sources);

    const items: any[] = Array.isArray(ast.columns) ? ast.columns : [{ expr: { type: 'column_ref', table: null, column: '*' } }];
    const grouping = this.grouping(ast, items, sources);
    // Joins are followed only when they are checked here
    const repeats = (source: number, groups: readonly Ref[]) => this.links !== null && this.repeatedBy(source, sources, edges, groups) !== null;
    if (this.links) {
      for (const part of [items.map((i) => i?.expr ?? i), ast.having, ast.orderby, ast.qualify]) this.aggregates(part, sources, edges, grouping.refs);
    }

    const grouped = grouping.nodes.length > 0 || items.some((i) => containsAggregate(i?.expr ?? i));
    const columns: ShapeColumn[] = [];
    /** Output name per column of a source (`<source>.<column>`). */
    const outputOf = new Map<string, string>();
    const add = (name: string, ref: Ref | null, kind: ColumnKind, repeated: boolean) => {
      columns.push({ name, table: ref?.column.table ?? null, column: ref?.column.column ?? null, kind, repeated });
      if (ref) outputOf.set(`${ref.source}.${lc(ref.column.name)}`, lc(name));
    };
    for (const item of items) {
      const expr = item?.expr ?? item;
      if (isColumnRef(expr) && ident(expr.column) === '*') {
        const q = ident(expr.table);
        sources.forEach((s, i) => {
          if (q && !s.qualifiers.includes(lc(q))) return;
          if (!s.columns) throw new ShapeProblem('the columns of SELECT * are not known');
          for (const c of s.columns.values()) add(c.name, { source: i, column: c }, c.kind, c.repeated || repeats(i, []));
        });
        continue;
      }
      const ref = this.plainRef(expr, sources);
      const name = ident(item?.as) ?? (isColumnRef(expr) ? ident(expr.column) : null) ?? `column_${columns.length + 1}`;
      if (ref) {
        // A grouped column is on as many rows as its group: it is a label, unless the group is one row of its table
        const again = grouped ? !grouping.refs.every((g) => g.source === ref.source) : repeats(ref.source, []);
        add(name, ref, ref.column.kind, ref.column.repeated || again);
      } else {
        const refs = this.refs(expr, sources);
        const aggregated = containsAggregate(expr);
        add(name, null, this.kindOf(expr, sources), !aggregated && refs.some((r) => r.column.repeated || repeats(r.source, [])));
      }
    }

    // Which output columns identify a row
    const unique: string[][] = [];
    if (grouping.nodes.length > 0) {
      const names = grouping.refs.map((g) => outputOf.get(`${g.source}.${lc(g.column.name)}`));
      if (grouping.complete && names.every((n) => n !== undefined)) unique.push(reducedKey(grouping.refs, sources).map((r) => outputOf.get(`${r.source}.${lc(r.column.name)}`)!));
    } else if (!grouped) {
      sources.forEach((s, i) => {
        if (repeats(i, [])) return;
        for (const set of s.unique) {
          const names = set.map((c) => outputOf.get(`${i}.${c}`));
          if (names.every((n) => n !== undefined)) unique.push(names as string[]);
        }
      });
    } else {
      // One row
      unique.push([]);
    }
    const distinct = typeof ast.distinct === 'string' ? ast.distinct : ast.distinct?.type;
    if (distinct && String(distinct).toUpperCase() === 'DISTINCT') unique.push(columns.map((c) => lc(c.name)));
    return { columns, unique };
  }

  // ─── Sources and joins ───

  private source(item: any, ctes: ReadonlyMap<string, Derived>): Source {
    const alias = ident(item.as);
    if (alias && this.links && (JOIN_WORDS.has(lc(alias)) || alias.includes('('))) {
      throw new ShapeProblem(`${JOIN_WORDS.has(lc(alias)) ? `a ${alias.toUpperCase()} JOIN` : 'a column list after an alias'} is not allowed; use JOIN ... ON`);
    }
    const sub = subqueryAst(item.expr) ?? (isSelect(item.ast) ? item.ast : null);
    if (sub) return derivedSource(this.statement(sub, ctes), alias ?? '(subquery)', alias ? [lc(alias)] : []);
    const name = typeof item.table === 'string' ? item.table : ident(item.table);
    if (!name) {
      if (this.links) throw new ShapeProblem('the FROM clause reads something that is not a table');
      return { label: alias ?? '(expression)', qualifiers: alias ? [lc(alias)] : [], columns: null, table: null, unique: [] };
    }
    const schema = ident(item.schema) ?? ident(item.db);
    const derived = schema ? undefined : ctes.get(lc(name));
    if (derived) return derivedSource(derived, alias ?? name, [lc(alias ?? name)]);
    const table = this.tables.get(lc(name));
    if (!table) {
      if (this.links) throw new ShapeProblem(`${name} is not one of the tables`);
      const qualifiers = alias ? [lc(alias)] : [lc(name), ...(schema ? [lc(`${schema}.${name}`)] : [])];
      return { label: alias ?? name, qualifiers, columns: null, table: schema ? `${schema}.${name}` : name, unique: [] };
    }
    this.read.add(table.name);
    const columns = table.columns && new Map(table.columns.map((c) => [lc(c.name), { name: c.name, table: table.name, column: c.name, kind: c.kind, repeated: false }]));
    return { label: alias ?? name, qualifiers: [lc(alias ?? name)], columns, table: table.name, unique: table.unique.map((u) => [lc(u)]) };
  }

  /** The join that brings source `i` in. */
  private join(item: any, i: number, sources: Source[]): JoinEdge[] {
    const label = sources[i].label;
    if (!item.join) throw new ShapeProblem(`${label} is joined with a comma; join it with JOIN ... ON a shared join key`);
    if (Array.isArray(item.using) && item.using.length > 0) {
      const names = item.using.map(ident).filter((n: string | null): n is string => n !== null);
      const left = sources.slice(0, i).findIndex((s) => names.every((n: string) => s.columns?.has(lc(n))));
      if (left < 0) throw new ShapeProblem(`the USING clause of ${label} names a column that no table before it has`);
      return names.map((n: string) => this.edge({ source: left, column: sources[left].columns!.get(lc(n))! }, this.columnIn(sources, i, n)));
    }
    const edges: JoinEdge[] = [];
    for (const c of splitAnd(item.on)) {
      const refs = this.refs(c, sources);
      const across = new Set(refs.map((r) => r.source));
      if (across.size < 2) continue;
      const equality = c?.type === 'binary_expr' && c.operator === '=' ? ([this.plainRef(c.left, sources), this.plainRef(c.right, sources)] as const) : null;
      if (!equality || !equality[0] || !equality[1]) {
        throw new ShapeProblem(`${label} is joined on something other than the equality of a join key${this.keysText()}`);
      }
      edges.push(this.edge(equality[0], equality[1]));
    }
    if (!edges.some((e) => e.a === i || e.b === i)) throw new ShapeProblem(`${label} is joined without a join key${this.keysText()}`);
    return edges;
  }

  /** The equality of two columns as a join: the same link on its two sides, or the same column of one table. */
  private edge(left: Ref, right: Ref): JoinEdge {
    const [a, b] = [left.column, right.column];
    const same = a.table !== null && a.table === b.table && a.column === b.column;
    const link = this.links!.find((l) => l.name === a.column && l.name === b.column);
    const sides = link ? [partTable(link.from.stepId), partTable(link.to.stepId)] : [];
    if (!same && !(a.table && b.table && a.table !== b.table && sides.includes(a.table) && sides.includes(b.table))) {
      throw new ShapeProblem(`it joins ${shown(a)} to ${shown(b)}, which is not a join key${this.keysText()}`);
    }
    return { a: left.source, b: right.source, aColumns: [lc(a.name)], bColumns: [lc(b.name)] };
  }

  private keysText(): string {
    const pairs = this.links!.map((l) => `${partTable(l.from.stepId)}.${l.name} = ${partTable(l.to.stepId)}.${l.name}`);
    return `; the only joins allowed are ${pairs.join(' and ')}`;
  }

  /** WHERE holds no equality of columns of two tables: that is a join on something else. */
  private noOtherEquality(where: any, sources: Source[]): void {
    for (const c of splitAnd(where)) {
      if (c?.type !== 'binary_expr' || c.operator !== '=') continue;
      const [a, b] = [this.plainRef(c.left, sources), this.plainRef(c.right, sources)];
      if (a && b && a.source !== b.source) this.edge(a, b);
    }
  }

  /** Subqueries outside FROM: `<join key> IN (SELECT <join key> ...)`, or one row of totals. */
  private subqueries(ast: any, sources: Source[], ctes: ReadonlyMap<string, Derived>): void {
    const clauses = [ast.columns, ast.where, ast.having, groupByNodes(ast), ast.orderby, ast.qualify, ...(Array.isArray(ast.from) ? ast.from.map((f: any) => f?.on) : [])];
    for (const clause of clauses) {
      visit(clause, (n) => {
        const inList = n.type === 'binary_expr' && /^(NOT )?IN$/i.test(String(n.operator)) && Array.isArray(n.right?.value) ? n.right.value : null;
        const list = inList?.length === 1 ? subqueryAst(inList[0]) : null;
        if (list && this.links) {
          const inner = this.statement(list, ctes);
          const left = this.plainRef(n.left, sources);
          if (!left || inner.columns.length !== 1) throw new ShapeProblem(`IN (SELECT ...) is allowed on a join key only${this.keysText()}`);
          if (/^NOT/i.test(String(n.operator))) throw new ShapeProblem('NOT IN (SELECT ...) finds nothing when a key is empty; use LEFT JOIN ... WHERE ... IS NULL');
          this.edge(left, { source: -1, column: inner.columns[0] });
          return false;
        }
        const sub = subqueryAst(n);
        if (!sub) return true;
        if (!this.links) {
          // Only the output matters; the subquery reads other tables or the outer row
          return false;
        }
        const inner = this.statement(sub, ctes);
        if (groupByNodes(sub).length > 0 || isSelect(sub._next) || inner.unique.every((u) => u.length > 0)) {
          throw new ShapeProblem('a subquery outside FROM must return one row of totals; use JOIN ... ON a join key instead');
        }
        return false;
      });
    }
  }

  // ─── Rows and figures ───

  /**
   * The source whose join repeats the rows of `from`, or null: walking the
   * joins outward, every source must have one row per joined value (within a
   * group of the statement).
   */
  private repeatedBy(from: number, sources: Source[], edges: JoinEdge[], groups: readonly Ref[]): string | null {
    const seen = new Set([from]);
    const queue = [from];
    while (queue.length > 0) {
      const at = queue.shift()!;
      const next = new Map<number, string[]>();
      for (const e of edges) {
        if (e.a === at && !seen.has(e.b)) next.set(e.b, [...(next.get(e.b) ?? []), ...e.bColumns]);
        if (e.b === at && !seen.has(e.a)) next.set(e.a, [...(next.get(e.a) ?? []), ...e.aColumns]);
      }
      for (const [to, joined] of next) {
        const fixed = new Set([...joined, ...groups.filter((g) => g.source === to).map((g) => lc(g.column.name))]);
        if (!sources[to].unique.some((set) => set.every((c) => fixed.has(c)))) return sources[to].label;
        seen.add(to);
        queue.push(to);
      }
    }
    return null;
  }

  /** Refuses an aggregate that adds a value once per joined row, or adds up something that is no total. */
  private aggregates(node: any, sources: Source[], edges: JoinEdge[], groups: readonly Ref[]): void {
    visit(node, (n) => {
      if (subqueryAst(n)) return false;
      const name = aggregateName(n);
      if (!name || containsAggregate(n.args)) return true;
      if (REPEAT_SAFE.test(name)) return false;
      if (isDistinct(n)) {
        if (name === 'COUNT') return false;
        throw new ShapeProblem(`${name}(DISTINCT ...) leaves out equal values of different rows; aggregate the table before it is joined instead`);
      }
      const within = n.over ? [] : groups;
      const refs = this.refs(n.args, sources);
      const used = refs.length > 0 ? [...new Set(refs.map((r) => r.source))] : sources.map((_, i) => i);
      const repeated = used.map((i) => this.repeatedBy(i, sources, edges, within));
      if (used.length > 0 && repeated.every((r) => r !== null)) {
        throw new ShapeProblem(
          `${name} over ${sources[used[0]].label} counts its rows more than once, because ${repeated[0]} has several rows per join key. ` +
            `Aggregate ${repeated[0]} to one row per join key (and per column you group by) in a CTE first, then join`,
        );
      }
      const twice = refs.find((r) => r.column.repeated);
      if (twice) throw new ShapeProblem(`${name} over ${twice.column.name} counts a value that an earlier join repeated; aggregate it before that join`);
      if (name !== 'COUNT') {
        const other = refs.find((r) => r.column.kind === 'other');
        if (other) throw new ShapeProblem(`${name} over ${shown(other.column)}, which is an average, a ratio, a distinct count or an extreme of each group and cannot be aggregated again`);
      }
      return false;
    });
  }

  /** Whether a computed column is still a sum. */
  private kindOf(expr: any, sources: Source[]): ColumnKind {
    let kind: ColumnKind = this.refs(expr, sources).reduce<ColumnKind>((k, r) => worse(k, containsAggregate(expr) ? 'raw' : r.column.kind), 'raw');
    visit(expr, (n) => {
      if (subqueryAst(n)) {
        kind = 'other';
        return false;
      }
      if (n.type === 'binary_expr' && ['/', '%'].includes(n.operator) && (containsAggregate(n.right) || this.refs(n.right, sources).some((r) => r.column.kind !== 'raw'))) kind = 'other';
      if (n.type === 'binary_expr' && n.operator === '*' && containsAggregate(n.left) && containsAggregate(n.right)) kind = 'other';
      const name = aggregateName(n);
      if (!name) return true;
      kind = worse(kind, SUMS.has(name) && !isDistinct(n) && !n.over ? 'sum' : 'other');
      return false;
    });
    return kind;
  }

  private grouping(ast: any, items: any[], sources: Source[]): { nodes: any[]; refs: Ref[]; complete: boolean } {
    const nodes = groupByNodes(ast);
    const refs: Ref[] = [];
    let complete = true;
    for (const node of nodes) {
      let expr = node;
      if (node?.type === 'number') expr = items[Number(node.value) - 1]?.expr;
      let ref = this.plainRef(expr, sources, true);
      if (!ref && isColumnRef(node) && !ident(node.table)) {
        // A name of the select list
        const item = items.find((i) => lc(ident(i?.as) ?? '') === lc(ident(node.column) ?? ''));
        if (item) ref = this.plainRef(item.expr, sources, true);
      }
      if (ref) refs.push(ref);
      else complete = false;
    }
    return { nodes, refs, complete };
  }

  // ─── Columns ───

  /** A plain column, also inside a cast-free COALESCE of one join key; null for anything computed. */
  private plainRef(node: any, sources: Source[], quiet = false): Ref | null {
    if (isColumnRef(node)) return ident(node.column) === '*' ? null : this.resolve(node, sources, quiet);
    if (functionName(node) !== 'COALESCE') return null;
    const args = (node.args?.value ?? []).map((a: any) => (isColumnRef(a) ? this.resolve(a, sources, quiet) : null)) as Array<Ref | null>;
    const first = args[0];
    return first && this.links?.some((l) => l.name === first.column.column) && args.every((a) => a?.column.column === first.column.column) ? first : null;
  }

  private refs(node: any, sources: Source[]): Ref[] {
    const nodes: any[] = [];
    collectColumnRefs(node, nodes);
    return nodes.map((n) => this.resolve(n, sources, false)).filter((r): r is Ref => r !== null);
  }

  private resolve(node: any, sources: Source[], quiet: boolean): Ref | null {
    const name = ident(node.column);
    if (!name) return null;
    const q = ident(node.table);
    const schema = ident(node.schema) ?? ident(node.db);
    if (q) {
      const i = sources.findIndex((s) => s.qualifiers.includes(lc(schema ? `${schema}.${q}` : q)));
      if (i >= 0) return { source: i, column: this.columnIn(sources, i, name).column };
    } else {
      const holding = sources.map((s, i) => (s.columns === null || s.columns.has(lc(name)) ? i : -1)).filter((i) => i >= 0);
      if (holding.length === 1) return { source: holding[0], column: this.columnIn(sources, holding[0], name).column };
      // Joined with USING: one name for both sides
      if (holding.length > 1 && this.links?.some((l) => l.name === lc(name))) return { source: holding[0], column: this.columnIn(sources, holding[0], name).column };
      // Not told apart: the column is known by its name only
      if (holding.length > 1 && !this.links) return { source: holding[0], column: { name, table: null, column: name, kind: 'raw', repeated: false } };
    }
    if (quiet || !this.links) return null;
    throw new ShapeProblem(`the column ${q ? `${q}.` : ''}${name} could not be traced to one of the tables; name its table`);
  }

  private columnIn(sources: Source[], source: number, name: string): Ref {
    const s = sources[source];
    const column = s.columns ? s.columns.get(lc(name)) : { name, table: s.table, column: name, kind: 'raw' as const, repeated: false };
    if (!column) throw new ShapeProblem(`${s.label} has no column ${name}`);
    return { source, column };
  }
}

const worse = (a: ColumnKind, b: ColumnKind): ColumnKind => (a === 'other' || b === 'other' ? 'other' : a === 'sum' || b === 'sum' ? 'sum' : 'raw');

const shown = (c: ShapeColumn) => (c.table && c.column ? `${c.table}.${c.column}` : c.name);

function derivedSource(d: Derived, label: string, qualifiers: string[]): Source {
  return { label, qualifiers, columns: new Map(d.columns.map((c) => [lc(c.name), c])), table: null, unique: d.unique };
}

function renamed(d: Derived, names: Array<string | null>): Derived {
  const to = new Map(d.columns.map((c, i) => [lc(c.name), lc(names[i] ?? c.name)]));
  return { columns: d.columns.map((c, i) => ({ ...c, name: names[i] ?? c.name })), unique: d.unique.map((set) => set.map((c) => to.get(c) ?? c)) };
}

function union(a: Derived, b: Derived): Derived {
  return {
    columns: a.columns.map((c, i) => {
      const other = b.columns[i];
      const same = other && other.table === c.table && other.column === c.column;
      return { ...c, ...(same ? {} : { table: null, column: null }), kind: other ? worse(c.kind, other.kind) : c.kind, repeated: c.repeated || (other?.repeated ?? false) };
    }),
    unique: [],
  };
}

/** The group columns without those that a unique column of the same source already fixes. */
function reducedKey(refs: Ref[], sources: Source[]): Ref[] {
  const fixed = refs.filter((r) => sources[r.source].unique.some((set) => set.length === 1 && set[0] === lc(r.column.name)));
  return refs.filter((r) => fixed.includes(r) || !fixed.some((f) => f.source === r.source));
}
