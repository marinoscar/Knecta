import * as yaml from 'js-yaml';
import {
  collectColumnRefs,
  datasetOfTable,
  groupByNodes,
  ident,
  isSelect,
  parseSelect,
  subqueryAst,
  type DatasetTableRef,
  type SqlDialect,
} from '../../../common/sql/sql-analysis';
import type { JoinTreeEdge } from '../../../ontologies/join-paths/join-path-resolver';
import { classifyFanOut, manyToOneReach, worseFanOut, type FanOutClass } from './fan-out';

/**
 * Fan-out class of a statement as it is written (#859; DATA_AGENT_RESEARCH.md
 * section 11, "Checks at submit"). The Standard path classifies a step from
 * the measures its plan declares, before any SQL exists. The investigation
 * loop has no plan, so the measures are read from the statement.
 *
 * Each SELECT is one scope. A scope holds the datasets it reads row by row:
 * its tables, and those of a CTE or subquery that only passes rows on. A CTE
 * or subquery that aggregates (or is DISTINCT) hides its datasets: its rows
 * are at a grain of their own, which is how a fact is aggregated on its own
 * before a join. A scope is safe when no measure of it is repeated by its
 * joins (`classifyFanOut`).
 *
 * Pure. A statement or a measure that cannot be read gives `checked: false`,
 * never a pass.
 */
export interface StatementFanOut {
  classification: FanOutClass;
  /** Every measure was read. */
  checked: boolean;
  /** Datasets whose rows the statement aggregates in the scope that decided the class. */
  measureDatasets: string[];
  reasons: string[];
}

/** Aggregates that count a repeated row twice. MIN, MAX and anything DISTINCT do not. */
const SENSITIVE = /^(sum|avg|count|count_if|countif|median|std|stddev|stddev_pop|stddev_samp|variance|var|var_pop|var_samp)$/;

const lc = (s: string) => s.toLowerCase();

/** The datasets behind each column a source passes on; `null` for a value computed at another grain. */
interface Source {
  qualifiers: string[];
  /** Datasets read row by row through this source. */
  datasets: Set<string>;
  /** Lower-case column → its datasets, for a CTE or subquery; null for a table. */
  columns: Map<string, Set<string>> | null;
  /** Lower-case field names and columns of a table, when its schema is known. */
  fields: Set<string> | null;
}
type Shape = Pick<Source, 'datasets' | 'columns'>;
interface Scope {
  sources: Source[];
  parent: Scope | null;
}

export type FanOutDataset = DatasetTableRef & { yaml?: string };

function fieldNames(dataset: FanOutDataset): Set<string> | null {
  try {
    const doc = yaml.load(dataset.yaml ?? '') as { fields?: Array<{ name?: unknown; expression?: { dialects?: Array<{ expression?: unknown }> } }> } | null;
    const names = (Array.isArray(doc?.fields) ? doc!.fields : []).flatMap((f) => [f?.name, f?.expression?.dialects?.[0]?.expression]);
    return new Set(names.filter((n): n is string => typeof n === 'string').map(lc));
  } catch {
    return null;
  }
}

/** Name of an aggregate node, lower case; null for any other node. */
function aggregateName(node: any): string | null {
  if (node?.type !== 'aggr_func' && node?.type !== 'function') return null;
  const name = typeof node.name === 'string' ? node.name : (ident(node.name?.name?.[0]) ?? ident(node.name));
  return name ? lc(name) : null;
}

const isDistinct = (d: any): boolean => (typeof d === 'string' ? d.toUpperCase().startsWith('DISTINCT') : /^distinct/i.test(String(d?.type ?? '')));

class FanOutReader {
  checked = true;
  worst: { classification: FanOutClass; measures: string[]; reasons: string[] } = { classification: 'safe', measures: [], reasons: [] };

  constructor(
    private readonly datasets: FanOutDataset[],
    private readonly edges: readonly JoinTreeEdge[],
    /** Lower-case names of the datasets the model says it measures. */
    private readonly declared: ReadonlySet<string>,
  ) {}

  statement(ast: any, ctes: ReadonlyMap<string, Shape>, parent: Scope | null): Shape {
    const shape = this.select(ast, ctes, parent);
    for (let next = ast._next; isSelect(next); next = next._next) {
      // The columns of a set operation come from several selects, by place
      const other = [...(this.select(next, ctes, parent).columns ?? [])].map(([, from]) => from);
      [...(shape.columns ?? [])].forEach(([, from], i) => other[i]?.forEach((d) => from.add(d)));
      other.forEach((from) => from.forEach((d) => shape.datasets.add(d)));
    }
    return shape;
  }

  private select(ast: any, outer: ReadonlyMap<string, Shape>, parent: Scope | null): Shape {
    const ctes = new Map(outer);
    for (const cte of Array.isArray(ast.with) ? ast.with : (ast.with?.value ?? [])) {
      const name = ident(cte.name);
      const body = subqueryAst(cte.stmt) ?? subqueryAst(cte);
      if (!name || !body) throw new Error('unsupported CTE');
      const shape = this.statement(body, ctes, null);
      const renamed = Array.isArray(cte.columns) ? cte.columns.map(ident) : [];
      if (renamed.length > 0) shape.columns = new Map([...(shape.columns ?? [])].map(([column, from], i) => [renamed[i] ? lc(renamed[i]!) : column, from]));
      ctes.set(lc(name), shape);
    }
    const scope: Scope = { sources: [], parent };
    this.addSources(Array.isArray(ast.from) ? ast.from : ast.from ? [ast.from] : [], scope, ctes);

    // Subqueries of every clause are statements of their own
    const clauses = [ast.columns, ast.where, ast.having, ast.orderby, ast.qualify, groupByNodes(ast)];
    this.nested(clauses, ctes, scope);
    const aggregates: any[] = [];
    let seen = 0;
    let aggregated = groupByNodes(ast).length > 0 || isDistinct(ast.distinct);
    const visit = (node: any): void => {
      if (!node || typeof node !== 'object' || subqueryAst(node)) return;
      if (Array.isArray(node)) return node.forEach(visit);
      const name = aggregateName(node);
      if (name && (node.type === 'aggr_func' || SENSITIVE.test(name))) {
        if (!node.over) aggregated = true;
        // The outer one of two nested aggregates reads the groups, not the rows
        const inner = (seen += 1);
        Object.values(node).forEach(visit);
        if (seen === inner && SENSITIVE.test(name) && !isDistinct(node.args?.distinct)) aggregates.push(node);
        return;
      }
      Object.values(node).forEach(visit);
    };
    visit([ast.columns, ast.having, ast.orderby, ast.qualify]);
    if (aggregates.length > 0) this.classify(aggregates, scope);

    const columns = new Map<string, Set<string>>();
    for (const c of Array.isArray(ast.columns) ? ast.columns : []) {
      const expr = c?.expr ?? c;
      const star = expr === '*' || ident(expr?.column) === '*';
      if (star) {
        const qualifier = ident(expr?.table);
        for (const s of scope.sources) {
          if (qualifier && !s.qualifiers.includes(lc(qualifier))) continue;
          if (s.columns) for (const [name, from] of s.columns) columns.set(name, new Set(from));
          else for (const field of s.fields ?? []) columns.set(field, new Set(s.datasets));
        }
        continue;
      }
      const name = ident(c?.as) ?? ident(expr?.column) ?? `?${columns.size}`;
      columns.set(lc(name), aggregated ? new Set() : (this.datasetsOf(expr, scope) ?? new Set()));
    }
    return { datasets: aggregated ? new Set() : new Set(scope.sources.flatMap((s) => [...s.datasets])), columns };
  }

  private addSources(from: any[], scope: Scope, ctes: ReadonlyMap<string, Shape>): void {
    for (const item of from) {
      const inner = item?.expr?.type === 'tables' && Array.isArray(item.expr.value) ? item.expr.value : null;
      if (inner) {
        this.addSources(inner, scope, ctes);
        continue;
      }
      const alias = ident(item?.as);
      const sub = subqueryAst(item?.expr) ?? (isSelect(item?.ast) ? item.ast : null);
      if (sub) {
        scope.sources.push({ qualifiers: alias ? [lc(alias)] : [], fields: null, ...this.statement(sub, ctes, scope) });
        continue;
      }
      const table = typeof item?.table === 'string' ? item.table : ident(item?.table);
      // A function that only makes rows
      if (!table) continue;
      const schema = ident(item.schema) ?? ident(item.db);
      const cte = schema ? undefined : ctes.get(lc(table));
      if (cte) {
        scope.sources.push({ qualifiers: [lc(alias ?? table)], fields: null, datasets: new Set(cte.datasets), columns: cte.columns });
        continue;
      }
      const name = datasetOfTable({ name: table, schema: schema ?? null }, this.datasets);
      if (!name) this.checked = false;
      const dataset = this.datasets.find((d) => d.name === name);
      scope.sources.push({
        qualifiers: alias ? [lc(alias)] : [lc(table), ...(schema ? [lc(`${schema}.${table}`)] : [])],
        datasets: new Set(name ? [name] : []),
        columns: null,
        fields: dataset ? fieldNames(dataset) : null,
      });
      this.nested(item.on, ctes, scope);
    }
  }

  private nested(node: any, ctes: ReadonlyMap<string, Shape>, scope: Scope): void {
    if (!node || typeof node !== 'object') return;
    const sub = subqueryAst(node);
    if (sub) {
      this.statement(sub, ctes, scope);
      return;
    }
    for (const child of Object.values(node)) this.nested(child, ctes, scope);
  }

  /** The datasets a value is read from; null when one of its columns cannot be told. */
  private datasetsOf(node: any, scope: Scope): Set<string> | null {
    const refs: any[] = [];
    collectColumnRefs(node, refs);
    const out = new Set<string>();
    for (const ref of refs) {
      const column = ident(ref.column);
      const qualifier = ident(ref.table);
      if (!column || column === '*') return null;
      let found: Set<string> | null = null;
      for (let s: Scope | null = scope; s && !found; s = s.parent) {
        const has = (src: Source) => (src.columns ? src.columns.get(lc(column)) : src.fields === null || src.fields.has(lc(column)) ? src.datasets : undefined);
        if (qualifier) {
          const source = s.sources.find((src) => src.qualifiers.includes(lc(qualifier)));
          // A qualified column of a table is that table's, in its schema here or not
          if (source) found = source.columns ? (source.columns.get(lc(column)) ?? null) : source.datasets;
          if (source && !found) return null;
        } else if (s.sources.length === 1 && !s.sources[0].columns) {
          found = s.sources[0].datasets;
        } else {
          const holders = s.sources.map(has).filter((d): d is Set<string> => d !== undefined);
          if (holders.length === 1) found = holders[0];
          else if (holders.length > 1) return null;
        }
      }
      if (!found) return null;
      found.forEach((d) => out.add(d));
    }
    return out;
  }

  /** The columns whose value is aggregated: of a CASE, what it returns, not what it tests. */
  private valueOf(node: any): any[] {
    const results: any[] = [];
    let conditional = false;
    const visit = (n: any): void => {
      if (!n || typeof n !== 'object') return;
      if (Array.isArray(n)) return n.forEach(visit);
      if (n.type === 'when') {
        conditional = true;
        visit(n.result);
        return;
      }
      if (n.type === 'column_ref') {
        results.push(n);
        return;
      }
      Object.entries(n).forEach(([key, v]) => key !== 'over' && visit(v));
    };
    visit(node.args);
    // `SUM(CASE WHEN … THEN 1 …)` counts the rows of what it tests
    return conditional && results.length === 0 ? [node.args] : results;
  }

  private classify(aggregates: any[], scope: Scope): void {
    const datasets = [...new Set(scope.sources.flatMap((s) => [...s.datasets]))];
    if (datasets.length < 2) return;
    const tree = {
      datasets,
      bridgeDatasets: [],
      edges: this.edges.filter((e) => datasets.includes(e.fromDataset) && datasets.includes(e.toDataset)),
    };
    const measures = new Set<string>();
    let rowsCounted = false;
    for (const node of aggregates) {
      const isStar = node.args?.expr?.type === 'star' || node.args?.expr?.column === '*';
      const values = isStar ? [] : this.valueOf(node);
      const from = isStar ? new Set<string>() : this.datasetsOf(values, scope);
      if (!from) {
        this.checked = false;
        continue;
      }
      if (from.size === 0) {
        // COUNT(*), COUNT(1), or a column of an aggregated CTE
        if (isStar || values.length === 0) rowsCounted = true;
        continue;
      }
      // `quantity * price`: a value of the row that reaches the others, one each
      const root = [...from].find((d) => {
        const reach = manyToOneReach(tree, d);
        return [...from].every((other) => reach.has(other));
      });
      (root ? [root] : [...from]).forEach((d) => measures.add(d));
    }
    // Rows of a join are counted: of the dataset the model says it counts
    if (measures.size === 0 && rowsCounted) datasets.filter((d) => this.declared.has(lc(d))).forEach((d) => measures.add(d));
    if (measures.size === 0) return;
    const { classification, reasons } = classifyFanOut(tree, [...measures]);
    if (classification !== 'safe' && worseFanOut(this.worst.classification, classification) === classification && this.worst.classification !== classification) {
      this.worst = { classification, measures: [...measures], reasons };
    } else if (this.worst.classification === 'safe') {
      this.worst.measures = [...new Set([...this.worst.measures, ...measures])];
    }
  }
}

/**
 * Classifies one statement. `edges` are the declared relationships it joins
 * through. `declaredMeasures` are `dataset.field` or metric names, read only
 * for a scope that counts rows and nothing else.
 */
export function statementFanOut(input: {
  sql: string;
  dialect: SqlDialect | null;
  datasets: FanOutDataset[];
  edges: readonly JoinTreeEdge[];
  declaredMeasures?: readonly string[];
}): StatementFanOut {
  const notChecked: StatementFanOut = { classification: 'safe', checked: false, measureDatasets: [], reasons: [] };
  if (!input.dialect) return notChecked;
  const parsed = parseSelect(input.sql, input.dialect);
  if (!parsed.parsed) return notChecked;
  const declared = new Set((input.declaredMeasures ?? []).map((m) => lc(m.includes('.') ? m.slice(0, m.lastIndexOf('.')) : m)));
  const reader = new FanOutReader(input.datasets, input.edges, declared);
  try {
    reader.statement(parsed.root, new Map(), null);
  } catch {
    return notChecked;
  }
  const { classification, measures, reasons } = reader.worst;
  return { classification, checked: reader.checked, measureDatasets: measures, reasons };
}

/**
 * The output columns that define one result row: the GROUP BY of the
 * outermost select, by the names the result has (#859). Empty for no GROUP BY,
 * and when one of its columns is not in the result or cannot be told.
 */
export function resultGroupColumns(sql: string, dialect: SqlDialect | null): string[] {
  const parsed = dialect ? parseSelect(sql, dialect) : null;
  if (!parsed?.parsed || isSelect(parsed.root._next) || !Array.isArray(parsed.root.columns)) return [];
  const outputs: Array<{ name: string | null; column: string | null; expr: any }> = parsed.root.columns.map((c: any) => {
    const column = c?.expr?.type === 'column_ref' ? ident(c.expr.column) : null;
    return { name: ident(c?.as) ?? column, column, expr: c?.expr };
  });
  const same = (a: string | null, b: string | null) => a !== null && b !== null && lc(a) === lc(b);
  const text = (node: any) => JSON.stringify(node, (key, v) => (key === 'loc' || key === 'location' ? undefined : v));
  const names = groupByNodes(parsed.root).map((g) => {
    if (g?.type === 'number') return outputs[Number(g.value) - 1]?.name ?? null;
    const column = g?.type === 'column_ref' ? ident(g.column) : null;
    const output = column
      ? (outputs.find((o) => same(o.column, column)) ?? outputs.find((o) => same(o.name, column)))
      : outputs.find((o) => o.expr && text(o.expr) === text(g));
    return output?.name ?? null;
  });
  return names.includes(null) ? [] : [...new Set(names as string[])];
}
