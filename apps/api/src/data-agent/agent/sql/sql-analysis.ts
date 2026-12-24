import { isQueryDataset, sourceNames } from '../../../semantic-models/sources/dataset-source';
import { Parser } from 'node-sql-parser';

/**
 * SQL analysis (DA4.3, #336): what a statement really reads, joins and
 * filters, read from a dialect-aware parse of the SQL. Pure: no I/O, no
 * logging. A statement the parser cannot read is never treated as parsed:
 * `analyzeSql` returns `{ parsed: false, reason }` and the caller falls back
 * to what was declared (and says so in a caveat).
 *
 * Spec: docs/specs/DATA_AGENT_RESEARCH.md ("SqlAnalysis") and
 * docs/specs/DATA_AGENT.md (sections 5, 8 and 15).
 */

export type SqlDialect = 'postgresql' | 'snowflake' | 'mysql' | 'sqlserver' | 'databricks' | 'duckdb';

export interface SqlAnalysis {
  parsed: true;
  /** Base tables the statement reads, one entry per reference (CTE names excluded). */
  tables: Array<{
    name: string;
    alias: string | null;
    schema: string | null;
    /** Only when the statement names a database (or catalog) in front of the schema. */
    database?: string;
  }>;
  /**
   * Joins, with each side named by its table key (`tableKey`: `schema.name` or
   * `name`). A side on a CTE or subquery is traced to the base table of its
   * join columns; when it cannot be traced the side is the derived alias, which
   * matches no entry of `tables`.
   */
  joins: Array<{ left: string; right: string; on: Array<{ leftColumn: string; rightColumn: string }>; type: string }>;
  /** Columns referenced anywhere, with the table key they resolve to (null when it cannot be resolved). */
  columns: Array<{ table: string | null; column: string }>;
  /**
   * Comparisons of a column with a literal in WHERE, HAVING and join conditions
   * (join conditions are reported as `where`). `value` is the SQL literal text
   * (`'EU'`, `10`, `('a', 'b')`, `1 AND 5`, `NULL`), or null when the other side
   * is not a literal.
   */
  filters: Array<{ table: string | null; column: string; operator: string; value: string | null; clause: 'where' | 'having' }>;
  /** GROUP BY of the outermost statement, as `table.column`, column, ordinal or expression text. */
  groupBy: string[];
  /** True when any part of the statement aggregates (an aggregate function outside a window, or GROUP BY). */
  hasAggregate: boolean;
  /** Row limit of the outermost statement (LIMIT, TOP, FETCH), or null. */
  limit: number | null;
}

export interface SqlNotParsed {
  parsed: false;
  /** A reason code and a short explanation. Never contains the SQL text. */
  reason: string;
}

export type SqlAnalysisResult = SqlAnalysis | SqlNotParsed;

/**
 * Parser grammars per dialect, tried in order. A dialect is parsed only by a
 * grammar with the same identifier quoting and string literal rules.
 * - Databricks: the Hive grammar (Spark SQL heritage, backtick identifiers),
 *   then the BigQuery grammar for three-part `catalog.schema.table` names,
 *   which the Hive grammar does not accept.
 * - DuckDB: the PostgreSQL grammar (DuckDB follows PostgreSQL syntax and quoting).
 */
export const SQL_PARSER_GRAMMARS: Readonly<Record<SqlDialect, readonly string[]>> = {
  postgresql: ['postgresql'],
  snowflake: ['snowflake'],
  mysql: ['mysql'],
  sqlserver: ['transactsql'],
  databricks: ['hive', 'bigquery'],
  duckdb: ['postgresql'],
};

/** The SQL dialect of a connection type (`DatabaseType`); null when unknown. */
export function sqlDialectOf(databaseType: string | null | undefined): SqlDialect | null {
  switch ((databaseType ?? '').toLowerCase()) {
    case 'postgresql':
      return 'postgresql';
    case 'snowflake':
      return 'snowflake';
    case 'mysql':
      return 'mysql';
    case 'sqlserver':
      return 'sqlserver';
    case 'databricks':
      return 'databricks';
    case 's3':
    case 'azure_blob':
    case 'duckdb': // a combine of step results
      return 'duckdb';
    default:
      return null;
  }
}

/** The key that names a table in `joins`, `columns` and `filters`: `schema.name` or `name`. */
export function tableKey(table: { name: string; schema: string | null }): string {
  return table.schema ? `${table.schema}.${table.name}` : table.name;
}

/** A dataset as SQL tables map to it: its name and its `source` table (`db.schema.table`). */
export interface DatasetTableRef {
  name: string;
  source: string;
  /** Its connection, when the model has several (#649). */
  sourceKey?: string | null;
  /** `"query"`: the dataset is read through a query, and SQL names it by its own name with no schema (#674). */
  sourceKind?: 'query';
  /** The tables its query reads; never the query. */
  sourceTables?: string[];
}

/** The datasets a statement of one connection can read: two connections may hold a table of the same name. */
export const datasetsIn = <T extends DatasetTableRef>(datasets: T[], sourceKey: string | null | undefined): T[] =>
  sourceKey ? datasets.filter((d) => !d.sourceKey || d.sourceKey === sourceKey) : datasets;

/** A dataset as `DatasetTableRef`, with its connection when it has one. */
export const tableRef = (d: DatasetTableRef): DatasetTableRef => ({
  name: d.name,
  source: d.source,
  ...(d.sourceKey ? { sourceKey: d.sourceKey } : {}),
  ...(d.sourceKind === 'query' ? { sourceKind: d.sourceKind, ...(d.sourceTables ? { sourceTables: d.sourceTables } : {}) } : {}),
});

/** A dataset that is read through a query: by its kind, or by a `source` that is a query (a record written before #674). */
export const isQueryRef = (d: Pick<DatasetTableRef, 'source' | 'sourceKind'>): boolean => d.sourceKind === 'query' || isQueryDataset({ source: d.source });

const unquote = (s: string) => s.trim().replace(/^["`\[]|["`\]]$/g, '');

/**
 * The dataset a parsed table reads: the dataset whose `source` ends with the
 * table (and its schema, when the SQL names one), else the dataset of that
 * name. Null when none or several match.
 *
 * A query dataset (#674) is a relation of its own name: a name with no schema
 * that equals it resolves to it first, before any table of that name, and a
 * name with a schema never does.
 */
export function datasetOfTable(table: { name: string; schema: string | null }, datasets: DatasetTableRef[]): string | null {
  const name = lower(unquote(table.name));
  const schema = table.schema ? lower(unquote(table.schema)) : null;
  if (!schema) {
    const queries = [...new Set(datasets.filter((d) => isQueryRef(d) && lower(d.name) === name).map((d) => d.name))];
    if (queries.length === 1) return queries[0];
    if (queries.length > 1) return null;
  }
  const bySource = datasets.filter((d) => {
    if (isQueryRef(d)) return false;
    const parts = (sourceNames(d.source) ?? []).map(lower);
    if (parts[parts.length - 1] !== name) return false;
    return !schema || (parts.length > 1 && parts[parts.length - 2] === schema);
  });
  const unique = [...new Set(bySource.map((d) => d.name))];
  if (unique.length === 1) return unique[0];
  if (unique.length > 1) return null;
  if (schema) return null;
  const byName = [...new Set(datasets.filter((d) => lower(d.name) === name).map((d) => d.name))];
  return byName.length === 1 ? byName[0] : null;
}


let parser: Parser | null = null;
const getParser = (): Parser => (parser ??= new Parser());

const notParsed = (reason: string): SqlNotParsed => ({ parsed: false, reason });

/**
 * The AST of one SELECT, by the first grammar of the dialect that reads it.
 * Not parsed: an unknown dialect, an empty statement, several statements, a
 * statement that is not a query, or one no grammar can read.
 */
export function parseSelect(sql: string, dialect: SqlDialect): { parsed: true; root: any } | SqlNotParsed {
  const grammars = SQL_PARSER_GRAMMARS[dialect as SqlDialect];
  if (!grammars) return notParsed('unsupported_dialect: the SQL parser does not support this database');
  if (typeof sql !== 'string' || !sql.trim()) return notParsed('empty_statement: there is no SQL to analyse');

  let ast: any = null;
  for (const database of grammars) {
    try {
      ast = getParser().astify(sql, { database });
      break;
    } catch {
      ast = null;
    }
  }
  if (ast === null) return notParsed('parse_error: the SQL parser could not read the statement');

  const statements = (Array.isArray(ast) ? ast : [ast]).filter((s) => s && typeof s === 'object');
  if (statements.length === 0) return notParsed('empty_statement: there is no SQL to analyse');
  if (statements.length > 1) return notParsed('multiple_statements: the SQL holds more than one statement');
  const root = statements[0];
  if (root.type !== 'select') return notParsed('not_a_query: the statement is not a SELECT');
  return { parsed: true, root };
}

/** Analyse one SQL statement. Returns `{ parsed: false, reason }` for one `parseSelect` or the analyzer cannot read. */
export function analyzeSql(sql: string, dialect: SqlDialect): SqlAnalysisResult {
  const statement = parseSelect(sql, dialect);
  if (!statement.parsed) return statement;
  try {
    return new Analyzer(getParser(), SQL_PARSER_GRAMMARS[dialect][0]).run(statement.root);
  } catch {
    // An AST shape the analyzer does not know: never a partial "parsed" result
    return notParsed('unsupported_construct: the statement uses a construct the analysis does not cover');
  }
}

// ─── Analyzer ───

/** A column traced to a base table. */
interface Trace {
  table: string;
  column: string;
}

/** The output columns of a CTE or subquery, traced to base tables where possible. */
interface DerivedInfo {
  /** Output column (lower case) → trace, or null when it is computed. */
  columns: Map<string, Trace | null>;
  /** `SELECT *` (or `t.*`) from this source: unknown columns resolve through it. */
  star: Source | null;
  /** Output column names in order (for a CTE column list). */
  order: string[];
}

type Source =
  | { kind: 'table'; key: string; qualifiers: string[] }
  | { kind: 'derived'; alias: string; qualifiers: string[]; info: DerivedInfo | null };

interface Scope {
  sources: Source[];
  ctes: Map<string, DerivedInfo>;
  parent: Scope | null;
}

interface Resolved {
  source: Source | null;
  trace: Trace | null;
  column: string;
}

const COMPARISON_OPERATORS = new Set([
  '=', '!=', '<>', '<', '>', '<=', '>=', 'LIKE', 'NOT LIKE', 'ILIKE', 'NOT ILIKE', 'IN', 'NOT IN',
  'BETWEEN', 'NOT BETWEEN', 'IS', 'IS NOT', 'REGEXP', 'RLIKE', 'SIMILAR TO', 'NOT SIMILAR TO',
]);

const lower = (s: string) => s.toLowerCase();

/** Identifier text of a name node: a string, `{ value }` or `{ expr: { value } }`. */
export function ident(node: any): string | null {
  if (node === null || node === undefined) return null;
  if (typeof node === 'string') return node;
  if (typeof node === 'number') return String(node);
  if (typeof node === 'object') {
    if (typeof node.value === 'string') return node.value;
    if (node.expr) return ident(node.expr);
  }
  return null;
}

export const isColumnRef = (n: any): boolean => n && typeof n === 'object' && n.type === 'column_ref';
export const isSelect = (n: any): boolean => n && typeof n === 'object' && n.type === 'select';

/** The statement of a subquery node: `{ ast }`, `{ expr: { ast } }` or a select itself. */
export function subqueryAst(n: any): any | null {
  if (!n || typeof n !== 'object') return null;
  if (isSelect(n)) return n;
  if (isSelect(n.ast)) return n.ast;
  if (n.expr && isSelect(n.expr.ast)) return n.expr.ast;
  return null;
}

const LITERAL_TYPES = new Set([
  'number', 'bool', 'boolean', 'null', 'string', 'single_quote_string', 'double_quote_string',
  'natural_string', 'hex_string', 'full_hex_string', 'bit_string', 'regex_string',
  'date', 'time', 'timestamp', 'datetime',
]);

/** SQL literal text of a literal node, or null when the node is not a literal. */
function literalText(n: any): string | null {
  if (!n || typeof n !== 'object' || !LITERAL_TYPES.has(n.type)) return null;
  switch (n.type) {
    case 'null':
      return 'NULL';
    case 'number':
    case 'bool':
    case 'boolean':
      return String(n.value).toUpperCase() === 'TRUE' || String(n.value).toUpperCase() === 'FALSE'
        ? String(n.value).toUpperCase()
        : String(n.value);
    case 'date':
    case 'time':
    case 'timestamp':
    case 'datetime':
      return `${n.type.toUpperCase()} '${String(n.value)}'`;
    default:
      return `'${String(n.value).replace(/'/g, "''")}'`;
  }
}

class Analyzer {
  private readonly tables: SqlAnalysis['tables'] = [];
  private readonly tableSeen = new Set<string>();
  private readonly joins: SqlAnalysis['joins'] = [];
  private readonly columns = new Map<string, { table: string | null; column: string }>();
  private readonly filters: SqlAnalysis['filters'] = [];
  private readonly filterSeen = new Set<string>();
  private hasAggregate = false;

  constructor(
    private readonly parser: Parser,
    private readonly database: string,
  ) {}

  run(root: any): SqlAnalysis {
    const { scope } = this.visitStatement(root, null);
    return {
      parsed: true,
      tables: this.tables,
      joins: this.joins,
      columns: [...this.columns.values()],
      filters: this.filters,
      groupBy: this.groupByOf(root, scope),
      hasAggregate: this.hasAggregate,
      limit: this.limitOf(root),
    };
  }

  // ─── Statements ───

  /** A select and its set operations (UNION ...). Only a single select is traced. */
  private visitStatement(ast: any, parent: Scope | null): { info: DerivedInfo; scope: Scope } {
    const first = this.visitSelect(ast, parent);
    let next = ast._next;
    let traced = true;
    while (isSelect(next)) {
      traced = false;
      this.visitSelect(next, parent);
      next = next._next;
    }
    if (!traced) {
      // A union's columns come from several selects: none is traced
      const columns = new Map<string, Trace | null>();
      for (const name of first.info.order) columns.set(lower(name), null);
      return { info: { columns, star: null, order: first.info.order }, scope: first.scope };
    }
    return first;
  }

  private visitSelect(ast: any, parent: Scope | null): { info: DerivedInfo; scope: Scope } {
    const scope: Scope = { sources: [], ctes: new Map(parent?.ctes ?? []), parent };

    // CTEs: each sees the CTEs before it
    for (const cte of Array.isArray(ast.with) ? ast.with : ast.with?.value ?? []) {
      const name = ident(cte.name);
      const body = subqueryAst(cte.stmt) ?? subqueryAst(cte);
      if (!name || !body) throw new Error('unsupported CTE');
      const { info } = this.visitStatement(body, { sources: [], ctes: scope.ctes, parent: null });
      const renamed = Array.isArray(cte.columns) && cte.columns.length > 0 ? renameColumns(info, cte.columns.map(ident)) : info;
      scope.ctes.set(lower(name), renamed);
    }

    // FROM: sources first, then joins (ON may name any source to its left)
    const from: any[] = Array.isArray(ast.from) ? ast.from : ast.from ? [ast.from] : [];
    for (const item of from) scope.sources.push(this.sourceOf(item, scope));

    const whereConjuncts = splitAnd(ast.where);
    const consumed = new Set<any>();
    from.forEach((item, i) => {
      if (i === 0) return;
      this.joinOf(item, i, scope, whereConjuncts, consumed);
    });

    // Columns, filters and nested subqueries of every clause
    for (const col of Array.isArray(ast.columns) ? ast.columns : []) {
      this.walk(col?.expr ?? col, scope);
    }
    for (const c of whereConjuncts) {
      if (consumed.has(c)) continue;
      this.filterWalk(c, scope, 'where');
    }
    for (const g of groupByNodes(ast)) this.walk(g, scope);
    if (groupByNodes(ast).length > 0) this.hasAggregate = true;
    if (ast.having) this.filterWalk(ast.having, scope, 'having');
    for (const o of Array.isArray(ast.orderby) ? ast.orderby : []) this.walk(o?.expr ?? o, scope);
    if (ast.qualify) this.walk(ast.qualify, scope);

    return { info: this.outputOf(ast, scope), scope };
  }

  /** A FROM item as a source; base tables are recorded. */
  private sourceOf(item: any, scope: Scope): Source {
    const alias = ident(item.as);
    const sub = subqueryAst(item.expr) ?? (isSelect(item.ast) ? item.ast : null);
    if (sub) {
      // Lateral subqueries may see the sources to their left
      const { info } = this.visitStatement(sub, scope);
      return { kind: 'derived', alias: alias ?? '(subquery)', qualifiers: alias ? [lower(alias)] : [], info };
    }
    const table = typeof item.table === 'string' ? item.table : ident(item.table);
    if (table) {
      const schema = ident(item.schema) ?? ident(item.db);
      if (!schema && scope.ctes.has(lower(table))) {
        const name = alias ?? table;
        return { kind: 'derived', alias: name, qualifiers: [lower(name)], info: scope.ctes.get(lower(table))! };
      }
      const key = tableKey({ name: table, schema: schema ?? null });
      const database = ident(item.schema) ? ident(item.db) : null;
      const seen = `${database ? lower(database) : ''}|${lower(key)}|${alias ? lower(alias) : ''}`;
      if (!this.tableSeen.has(seen)) {
        this.tableSeen.add(seen);
        this.tables.push({ name: table, alias: alias ?? null, schema: schema ?? null, ...(database ? { database } : {}) });
      }
      const qualifiers = alias ? [lower(alias), lower(table), lower(key)] : [lower(table), lower(key)];
      return { kind: 'table', key, qualifiers };
    }
    // A table function, VALUES or another source: not a table; walk it for columns and subqueries
    this.walk(item.expr ?? item, scope);
    return { kind: 'derived', alias: alias ?? '(expression)', qualifiers: alias ? [lower(alias)] : [], info: null };
  }

  /** The join that brings FROM item `i` in, from its ON, its USING or (comma joins) the WHERE equalities. */
  private joinOf(item: any, i: number, scope: Scope, whereConjuncts: any[], consumed: Set<any>): void {
    const right = scope.sources[i];
    const implicit = !item.join;
    const type = implicit ? 'IMPLICIT' : String(item.join).toUpperCase();
    const pairs: Array<{ left: Resolved; right: Resolved }> = [];

    if (Array.isArray(item.using) && item.using.length > 0) {
      for (const u of item.using) {
        const column = ident(u);
        if (!column) continue;
        // The left side is a CTE or subquery to the left that outputs the column, else the item just before
        const derived = scope.sources
          .slice(0, i)
          .reverse()
          .find((s) => s.kind === 'derived' && s.info?.columns.has(lower(column)));
        const left = derived ?? scope.sources[i - 1];
        pairs.push({ left: this.resolveIn(left, column), right: this.resolveIn(right, column) });
      }
    } else {
      const conjuncts = implicit ? whereConjuncts : splitAnd(item.on);
      for (const c of conjuncts) {
        const pair = this.columnEquality(c, scope);
        // Comma joins: only equalities between this item and a source to its left
        if (pair && (pair.left.source === right || pair.right.source === right) && pair.left.source !== pair.right.source) {
          const leftIdx = scope.sources.indexOf(pair.left.source!);
          const rightIdx = scope.sources.indexOf(pair.right.source!);
          if (leftIdx < 0 || rightIdx < 0 || leftIdx > i || rightIdx > i) {
            if (!implicit) this.filterWalk(c, scope, 'where');
            continue;
          }
          pairs.push(pair.right.source === right ? pair : { left: pair.right, right: pair.left });
          if (implicit) consumed.add(c);
          // Record the columns of the join condition
          this.walk(c, scope);
        } else if (!implicit) {
          this.filterWalk(c, scope, 'where');
        }
      }
    }

    if (pairs.length === 0) {
      this.joins.push({ left: sideName(scope.sources[i - 1], null), right: sideName(right, null), on: [], type });
      return;
    }
    // One join per pair of tables the conditions connect (a derived side traces to its base tables)
    const groups = new Map<string, SqlAnalysis['joins'][number]>();
    for (const p of pairs) {
      const l = sideName(p.left.source, p.left.trace);
      const r = sideName(p.right.source, p.right.trace);
      const k = `${l}\u0000${r}`;
      if (!groups.has(k)) groups.set(k, { left: l, right: r, on: [], type });
      groups.get(k)!.on.push({ leftColumn: p.left.trace?.column ?? p.left.column, rightColumn: p.right.trace?.column ?? p.right.column });
    }
    this.joins.push(...groups.values());
  }

  /** `a.x = b.y` between two resolved sources, else null. */
  private columnEquality(node: any, scope: Scope): { left: Resolved; right: Resolved } | null {
    if (!node || node.type !== 'binary_expr' || node.operator !== '=') return null;
    if (!isColumnRef(node.left) || !isColumnRef(node.right)) return null;
    const left = this.resolve(node.left, scope);
    const right = this.resolve(node.right, scope);
    if (!left?.source || !right?.source) return null;
    return { left, right };
  }

  // ─── Columns ───

  private resolve(ref: any, scope: Scope): Resolved | null {
    const column = ident(ref.column);
    if (!column || column === '*') return null;
    const qualifier = ident(ref.table);
    const schema = ident(ref.schema) ?? ident(ref.db);
    if (qualifier) {
      const q = lower(schema ? `${schema}.${qualifier}` : qualifier);
      for (let s: Scope | null = scope; s; s = s.parent) {
        const source = s.sources.find((src) => src.qualifiers.includes(q));
        if (source) return this.resolveIn(source, column);
      }
      return { source: null, trace: null, column };
    }
    // Unqualified: only a scope with one source resolves it without the schema
    if (scope.sources.length === 1) return this.resolveIn(scope.sources[0], column);
    return { source: null, trace: null, column };
  }

  private resolveIn(source: Source, column: string): Resolved {
    if (source.kind === 'table') return { source, trace: { table: source.key, column }, column };
    return { source, trace: traceDerived(source.info, column), column };
  }

  /** Record every column and visit every subquery below a node. */
  private walk(node: any, scope: Scope): void {
    if (!node || typeof node !== 'object') return;
    if (Array.isArray(node)) {
      for (const n of node) this.walk(n, scope);
      return;
    }
    const sub = subqueryAst(node);
    if (sub) {
      this.visitStatement(sub, scope);
      return;
    }
    if (isColumnRef(node)) {
      const r = this.resolve(node, scope);
      if (r) this.addColumn(r);
      return;
    }
    if (node.type === 'aggr_func' && !node.over) this.hasAggregate = true;
    for (const [k, v] of Object.entries(node)) {
      if (k === 'parentheses' || k === 'loc') continue;
      if (v && typeof v === 'object') this.walk(v, scope);
    }
  }

  private addColumn(r: Resolved): void {
    const table = r.trace?.table ?? null;
    const column = r.trace?.column ?? r.column;
    const k = `${table ? lower(table) : ''}|${lower(column)}`;
    if (!this.columns.has(k)) this.columns.set(k, { table, column });
  }

  // ─── Filters ───

  /** Walk a WHERE or HAVING condition: comparisons of a column with a literal become filters. */
  private filterWalk(node: any, scope: Scope, clause: 'where' | 'having'): void {
    if (!node || typeof node !== 'object') return;
    if (node.type === 'binary_expr') {
      const op = String(node.operator).toUpperCase();
      if (op === 'AND' || op === 'OR') {
        this.filterWalk(node.left, scope, clause);
        this.filterWalk(node.right, scope, clause);
        return;
      }
      if (COMPARISON_OPERATORS.has(op)) {
        const column = this.filterColumn(node.left, scope);
        if (column) this.addFilter(column, op, valueText(node.right, op), clause);
      }
    }
    this.walk(node, scope);
  }

  /** The column a comparison filters: a column, or the one column inside a function or cast. */
  private filterColumn(node: any, scope: Scope): Resolved | null {
    if (isColumnRef(node)) return this.resolve(node, scope);
    if (!node || typeof node !== 'object' || subqueryAst(node)) return null;
    const refs: any[] = [];
    collectColumnRefs(node, refs);
    return refs.length === 1 ? this.resolve(refs[0], scope) : null;
  }

  private addFilter(r: Resolved, operator: string, value: string | null, clause: 'where' | 'having'): void {
    const filter = { table: r.trace?.table ?? null, column: r.trace?.column ?? r.column, operator, value, clause };
    const k = JSON.stringify([filter.table && lower(filter.table), lower(filter.column), operator, value, clause]);
    if (this.filterSeen.has(k)) return;
    this.filterSeen.add(k);
    this.filters.push(filter);
  }

  // ─── Output, GROUP BY and LIMIT ───

  private outputOf(ast: any, scope: Scope): DerivedInfo {
    const columns = new Map<string, Trace | null>();
    const order: string[] = [];
    let star: Source | null = null;
    const items = Array.isArray(ast.columns) ? ast.columns : ast.columns === '*' ? [{ expr: { type: 'column_ref', column: '*' } }] : [];
    for (const item of items) {
      const expr = item?.expr ?? item;
      const as = ident(item?.as);
      if (isColumnRef(expr) && ident(expr.column) === '*') {
        const q = ident(expr.table);
        star = q ? scope.sources.find((s) => s.qualifiers.includes(lower(q))) ?? null : scope.sources.length === 1 ? scope.sources[0] : null;
        continue;
      }
      const name = as ?? (isColumnRef(expr) ? ident(expr.column) : null);
      if (!name) continue;
      order.push(name);
      const trace = isColumnRef(expr) ? this.resolve(expr, scope)?.trace ?? null : null;
      columns.set(lower(name), trace);
    }
    return { columns, star, order };
  }

  private groupByOf(ast: any, scope: Scope): string[] {
    return groupByNodes(ast).map((g) => {
      if (isColumnRef(g)) {
        const r = this.resolve(g, scope);
        const column = r?.trace?.column ?? r?.column ?? ident(g.column) ?? '';
        const table = r?.trace?.table;
        return table ? `${table}.${column}` : column;
      }
      if (g?.type === 'number') return String(g.value);
      try {
        return this.parser.exprToSQL(g, { database: this.database });
      } catch {
        return '(expression)';
      }
    });
  }

  private limitOf(ast: any): number | null {
    const num = (n: any): number | null => (n && n.type === 'number' && Number.isFinite(Number(n.value)) ? Number(n.value) : null);
    const limit = ast.limit;
    if (limit) {
      if (Array.isArray(limit.value) && limit.value.length > 0) {
        // `LIMIT offset, count` (MySQL) puts the count second; `LIMIT n OFFSET m` puts it first
        const idx = limit.seperator === ',' && limit.value.length > 1 ? 1 : 0;
        const n = num(limit.value[idx]);
        if (n !== null) return n;
      }
      if (limit.fetch) {
        const n = num(limit.fetch.value);
        if (n !== null) return n;
      }
    }
    if (ast.top && !ast.top.percent) {
      const n = Number(ast.top.value?.value ?? ast.top.value);
      if (Number.isFinite(n)) return n;
    }
    return null;
  }
}

// ─── Helpers ───

/** The name of a join side: the traced base table, a base table's key, or the derived alias. */
function sideName(source: Source | null | undefined, trace: Trace | null): string {
  if (trace) return trace.table;
  if (!source) return '(unknown)';
  return source.kind === 'table' ? source.key : source.alias;
}

function traceDerived(info: DerivedInfo | null, column: string): Trace | null {
  if (!info) return null;
  const c = lower(column);
  if (info.columns.has(c)) return info.columns.get(c) ?? null;
  if (info.star) {
    if (info.star.kind === 'table') return { table: info.star.key, column };
    return traceDerived(info.star.info, column);
  }
  return null;
}

function renameColumns(info: DerivedInfo, names: Array<string | null>): DerivedInfo {
  const columns = new Map<string, Trace | null>();
  const order: string[] = [];
  names.forEach((name, i) => {
    if (!name) return;
    const original = info.order[i];
    order.push(name);
    columns.set(lower(name), original ? info.columns.get(lower(original)) ?? null : null);
  });
  return { columns, star: null, order };
}

/** Top-level AND conjuncts of a condition. */
export function splitAnd(node: any): any[] {
  if (!node || typeof node !== 'object') return [];
  if (node.type === 'binary_expr' && String(node.operator).toUpperCase() === 'AND') {
    return [...splitAnd(node.left), ...splitAnd(node.right)];
  }
  return [node];
}

export function groupByNodes(ast: any): any[] {
  const g = ast.groupby;
  if (!g) return [];
  if (Array.isArray(g)) return g;
  if (Array.isArray(g.columns)) return g.columns;
  return [];
}

export function collectColumnRefs(node: any, out: any[]): void {
  if (!node || typeof node !== 'object' || subqueryAst(node)) return;
  if (Array.isArray(node)) {
    for (const n of node) collectColumnRefs(n, out);
    return;
  }
  if (isColumnRef(node)) {
    if (ident(node.column) !== '*') out.push(node);
    return;
  }
  for (const v of Object.values(node)) if (v && typeof v === 'object') collectColumnRefs(v, out);
}

/** The literal side of a comparison as SQL text, or null when it is not a literal. */
function valueText(node: any, operator: string): string | null {
  if (!node || typeof node !== 'object') return null;
  if (node.type === 'expr_list' && Array.isArray(node.value)) {
    const parts = node.value.map(literalText);
    if (parts.some((p: string | null) => p === null)) return null;
    if (operator.endsWith('BETWEEN')) return parts.length === 2 ? `${parts[0]} AND ${parts[1]}` : null;
    return `(${parts.join(', ')})`;
  }
  return literalText(node);
}
