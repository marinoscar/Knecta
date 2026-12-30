import { isQueryDataset, sourceNames } from '../../semantic-models/sources/dataset-source';
import { readRelationTokens, type RelationToken, type TokenReading } from '../../semantic-models/sources/relation-tokens';
import { LexicalDisagreementError, statementTokens, type StatementToken } from '../../semantic-models/sources/statement-tokens';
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

/** Whether a statement has a NATURAL JOIN, which names no join columns (#736). False when its text has no one reading. */
export function hasNaturalJoin(sql: string, dialect: SqlDialect): boolean {
  let tokens: StatementToken[];
  try {
    tokens = statementTokens(sql, dialect);
  } catch {
    return false;
  }
  const word = (i: number) => (tokens[i]?.type === 'word' ? tokens[i].value : '');
  return tokens.some((_t, i) => word(i) === 'NATURAL' && ['JOIN', 'INNER', 'LEFT', 'RIGHT', 'FULL'].includes(word(i + 1)));
}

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

/**
 * A statement read twice (#736): by its tokens, which place every relation
 * and miss none, and by the grammar, which knows their structure.
 * - `agreed`: both find the same relations; `commas` of the FROM lists follow
 *   a JOIN and are `FULL JOIN` without a condition in `root`.
 * - `tokens_only`: no grammar of the dialect reads the statement, and the
 *   tokens name every relation.
 * - `unreadable`: the readings differ, or something that may read data has no
 *   name. `names` holds the relations only one reading found.
 */
export type StatementReading =
  | { state: 'agreed'; root: any; relations: RelationToken[]; commas: number }
  | { state: 'tokens_only'; reason: string; relations: RelationToken[] }
  | { state: 'unreadable'; reason: string; names: string[] };

export function readStatement(sql: string, dialect: SqlDialect): StatementReading {
  const unreadable = (reason: string, names: string[] = []): StatementReading => ({ state: 'unreadable', reason, names });
  if (!SQL_PARSER_GRAMMARS[dialect as SqlDialect]) return unreadable('unsupported_dialect: the SQL parser does not support this database');
  if (typeof sql !== 'string' || !sql.trim()) return unreadable('empty_statement: there is no SQL to analyse');
  let tokens: StatementToken[];
  let reading: TokenReading;
  try {
    tokens = statementTokens(sql, dialect);
    reading = readRelationTokens(sql, tokens);
  } catch (error) {
    return unreadable(
      error instanceof LexicalDisagreementError
        ? 'ambiguous_text: the statement reads differently depending on how a backslash in a string is taken'
        : 'parse_error: the SQL parser could not read the statement',
    );
  }
  const statement = parseSelect(grammarText(sql, tokens, reading, dialect), dialect);
  if (!statement.parsed && !statement.reason.startsWith('parse_error')) return unreadable(statement.reason);
  if (reading.unread > 0) return unreadable(statement.parsed ? 'relation_not_named: something the statement reads has no table name' : statement.reason);
  if (!statement.parsed) return { state: 'tokens_only', reason: statement.reason, relations: reading.relations };
  const names = relationsNotAgreed(statement.root, reading.relations);
  if (names.length > 0) return unreadable('relations_not_agreed: the relations of the statement could not be read for certain', names.filter((n) => n !== FUNCTION_RELATION));
  return { state: 'agreed', root: statement.root, relations: reading.relations, commas: reading.commasAfterJoin.length };
}

/**
 * The text the grammar reads: without ONLY (PostgreSQL), which it takes for a
 * table, and with a comma that follows a JOIN of its FROM list as `FULL JOIN`,
 * because it takes what follows such a comma for a part of the join condition.
 * No engine accepts a FULL JOIN without a condition, so the analysis tells it
 * from one that was written. Comments are left out: `FROM t--note` is one
 * name to it. Only the parse reads this text.
 */
function grammarText(sql: string, tokens: StatementToken[], reading: TokenReading, dialect: SqlDialect): string {
  const gaps = [...tokens, { start: sql.length }].map((t, i) => ({ start: i === 0 ? 0 : tokens[i - 1].end, end: t.start, text: ' ' }));
  const edits = [
    ...gaps.filter((g) => sql.slice(g.start, g.end).trim() !== ''),
    ...reading.commasAfterJoin.map((at) => ({ start: at, end: at + 1, text: ' FULL JOIN ' })),
    ...(dialect === 'postgresql' ? reading.onlys.map((o) => ({ ...o, text: ' ' })) : []),
  ].sort((a, b) => b.start - a.start);
  return edits.reduce((text, e) => `${text.slice(0, e.start)}${e.text}${text.slice(e.end)}`, sql);
}

const FUNCTION_RELATION = '()';

/** The names of the relations only one of the two readings holds, or holds more often. */
function relationsNotAgreed(root: any, relations: RelationToken[]): string[] {
  const counts = new Map<string, { name: string; n: number }>();
  const add = (name: string, qualified: boolean, by: number) => {
    const key = `${qualified ? 'q' : 'u'}:${lower(name)}`;
    const entry = counts.get(key) ?? { name, n: 0 };
    entry.n += by;
    counts.set(key, entry);
  };
  for (const item of grammarRelations(root)) {
    if (item.name === null) add(FUNCTION_RELATION, false, 1);
    else add(item.name, item.qualified, 1);
  }
  for (const r of relations) {
    if (r.fn) add(FUNCTION_RELATION, false, -1);
    else add(r.parts[r.parts.length - 1].text, r.parts.length > 1, -1);
  }
  return [...counts.values()].filter((c) => c.n !== 0).map((c) => c.name);
}

/** Every relation of a parsed statement, at every depth: tables and CTEs by name, functions and what else is no subquery with a null name. */
function grammarRelations(root: any): Array<{ name: string | null; qualified: boolean }> {
  const out: Array<{ name: string | null; qualified: boolean }> = [];
  const seen = new Set<unknown>();
  const items = (list: any[]): void => {
    for (const item of list) {
      if (!item || typeof item !== 'object' || seen.has(item)) continue;
      const bracket = bracketedItems(item);
      if (bracket) {
        seen.add(item);
        items(bracket);
        walk(item.on);
        continue;
      }
      const name = item.expr ? null : ident(item.table);
      if (name) out.push({ name, qualified: !!ident(item.db) || !!ident(item.schema) });
      else if (!subqueryAst(item.expr) && !isSelect(item.ast) && item.expr?.type !== 'values' && item.type !== 'values') out.push({ name: null, qualified: false });
      walk(item);
    }
  };
  const walk = (node: any): void => {
    if (!node || typeof node !== 'object' || seen.has(node)) return;
    seen.add(node);
    if (Array.isArray(node)) {
      node.forEach(walk);
      return;
    }
    if (isSelect(node) && node.from) items(Array.isArray(node.from) ? node.from : [node.from]);
    for (const [key, value] of Object.entries(node)) if (key !== 'from' || !isSelect(node)) walk(value);
  };
  walk(root);
  return out;
}

/** The FROM items inside brackets that are no subquery (`FROM (a JOIN b ON …)`, `FROM (a)`); null for another item. */
export const bracketedItems = (item: any): any[] | null => (item?.expr?.type === 'tables' && Array.isArray(item.expr.expr) ? item.expr.expr : null);

/** What the grammar makes of `SELECT … UNION (SELECT …)`: a FROM item that is the other query, and no join. */
export const isSetOperand = (item: any): boolean => typeof item?.join === 'string' && /^(union|intersect|except|minus)\b/i.test(item.join);

/**
 * Analyse one SQL statement. Returns `{ parsed: false, reason }` for one that
 * no grammar reads, whose relations the grammar and the tokens do not agree
 * on, or that the analyzer cannot read: a statement is never "parsed" with a
 * relation missing.
 */
export function analyzeSql(sql: string, dialect: SqlDialect): SqlAnalysisResult {
  const statement = readStatement(sql, dialect);
  if (statement.state !== 'agreed') return notParsed(statement.reason);
  try {
    return new Analyzer(getParser(), SQL_PARSER_GRAMMARS[dialect][0], statement.commas).run(statement.root);
  } catch {
    // An AST shape the analyzer does not know: never a partial "parsed" result
    return notParsed('unsupported_construct: the statement uses a construct the analysis does not cover');
  }
}

/**
 * A statement with its parsed form (#1053): for a reader that needs the
 * structure `analyzeSql` flattens. `trace` names the base table (`tableKey`)
 * and column behind a column reference of one SELECT of the statement; its
 * table is null when it cannot be told. `isJoin` tells whether an equality
 * node of the statement was read as a join condition.
 */
export interface StatementOutline {
  analysis: SqlAnalysis;
  root: any;
  trace: (select: any, columnRef: any) => { table: string | null; column: string } | null;
  isJoin: (node: any) => boolean;
}

/** The outline of a statement; null exactly when `analyzeSql` does not parse it. */
export function outlineSql(sql: string, dialect: SqlDialect): StatementOutline | null {
  const statement = readStatement(sql, dialect);
  if (statement.state !== 'agreed') return null;
  try {
    const analyzer = new Analyzer(getParser(), SQL_PARSER_GRAMMARS[dialect][0], statement.commas);
    const analysis = analyzer.run(statement.root);
    return { analysis, root: statement.root, trace: (select, ref) => analyzer.traceIn(select, ref), isJoin: (node) => analyzer.joinConditions.has(node) };
  } catch {
    return null;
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

/** A FROM item with the sources it brings; `inner` for a bracket, with the scope of its own when it has an alias. */
interface FromUnit {
  item: any;
  sources: Source[];
  inner: FromUnit[] | null;
  scope: Scope | null;
}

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

export const COMPARISON_OPERATORS: ReadonlySet<string> = new Set([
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

export const LITERAL_TYPES: ReadonlySet<string> = new Set([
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
  /** FULL JOINs without a condition read so far. */
  private readonly conditionless = new Set<any>();
  /** The scope of each SELECT read, for `traceIn`. */
  private readonly scopes = new Map<any, Scope>();
  /** The equalities read as join conditions. */
  readonly joinConditions = new Set<any>();

  constructor(
    private readonly parser: Parser,
    private readonly database: string,
    /** Commas after a JOIN, written `FULL JOIN` for the grammar (`grammarText`). */
    private readonly commas: number,
  ) {}

  run(root: any): SqlAnalysis {
    const { scope } = this.visitStatement(root, null);
    // One more FULL JOIN without a condition than commas: they cannot be told apart
    if (this.conditionless.size !== this.commas) throw new Error('unsupported FULL JOIN');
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

  /** The base table and column behind a reference in a SELECT that `run` read; null for `*` or another SELECT. */
  traceIn(select: any, ref: any): { table: string | null; column: string } | null {
    const scope = this.scopes.get(select);
    const resolved = scope ? this.resolve(ref, scope) : null;
    return resolved && { table: resolved.trace?.table ?? null, column: resolved.trace?.column ?? resolved.column };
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
    this.scopes.set(ast, scope);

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
    const operands = from.filter(isSetOperand);
    const units = this.unitsOf(from.filter((item) => !isSetOperand(item)), scope);

    const whereConjuncts = splitAnd(ast.where);
    const consumed = new Set<any>();
    this.joinUnits(units, scope, whereConjuncts, consumed);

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

    const info = this.outputOf(ast, scope);
    if (operands.length === 0) return { info, scope };
    // The other queries of a set operation read their own tables; the columns come from several selects
    for (const item of operands) this.visitStatement(subqueryAst(item.expr) ?? item.ast, parent);
    return { info: { columns: new Map(info.order.map((name) => [lower(name), null])), star: null, order: info.order }, scope };
  }

  /**
   * The FROM items with the sources each brings. A bracket without an alias
   * brings the sources inside it, which the rest of the statement names; one
   * with an alias (`(a JOIN b ON …) AS j`) hides them, and its columns are
   * not traced.
   */
  private unitsOf(items: any[], scope: Scope): FromUnit[] {
    return items.map((item) => {
      const inner = bracketedItems(item);
      if (!inner) {
        const source = this.sourceOf(item, scope);
        scope.sources.push(source);
        return { item, sources: [source], inner: null, scope: null };
      }
      const alias = ident(item.as);
      if (!alias) {
        const units = this.unitsOf(inner, scope);
        return { item, sources: units.flatMap((u) => u.sources), inner: units, scope: null };
      }
      const own: Scope = { sources: [], ctes: scope.ctes, parent: scope.parent };
      const units = this.unitsOf(inner, own);
      const source: Source = { kind: 'derived', alias, qualifiers: [lower(alias)], info: null };
      scope.sources.push(source);
      return { item, sources: [source], inner: units, scope: own };
    });
  }

  /** The joins between the units of one FROM list, those inside a bracket first. */
  private joinUnits(units: FromUnit[], scope: Scope, whereConjuncts: any[], consumed: Set<any>): void {
    const left: Source[] = [];
    units.forEach((unit, i) => {
      if (unit.inner) this.joinUnits(unit.inner, unit.scope ?? scope, unit.scope ? [] : whereConjuncts, consumed);
      if (i > 0) this.joinOf(unit.item, left, unit.sources, scope, whereConjuncts, consumed);
      left.push(...unit.sources);
    });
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

  /**
   * The join that brings a FROM item in, from its ON, its USING or (comma
   * joins) the WHERE equalities. `left` holds the sources of its list before
   * it, `right` its own: one, or those of a bracket.
   */
  private joinOf(item: any, left: Source[], right: Source[], scope: Scope, whereConjuncts: any[], consumed: Set<any>): void {
    const using = Array.isArray(item.using) && item.using.length > 0;
    const comma = String(item.join ?? '').toUpperCase() === 'FULL JOIN' && !item.on && !using;
    if (comma) this.conditionless.add(item);
    const implicit = !item.join || comma;
    const type = implicit ? 'IMPLICIT' : String(item.join).toUpperCase();
    const last = left[left.length - 1];
    const pairs: Array<{ left: Resolved; right: Resolved }> = [];

    if (using) {
      // Which table of a bracket holds the column is not known
      if (right.length > 1) throw new Error('unsupported USING');
      for (const u of item.using) {
        const column = ident(u);
        if (!column) continue;
        // The left side is a CTE or subquery to the left that outputs the column, else the item just before
        const derived = [...left].reverse().find((s) => s.kind === 'derived' && s.info?.columns.has(lower(column)));
        pairs.push({ left: this.resolveIn(derived ?? last, column), right: this.resolveIn(right[0], column) });
      }
    } else {
      const conjuncts = implicit ? whereConjuncts : splitAnd(item.on);
      for (const c of conjuncts) {
        const pair = this.columnEquality(c, scope);
        const isRight = (r: Resolved) => right.includes(r.source!);
        // Comma joins: only equalities between this item and a source to its left
        if (pair && isRight(pair.left) !== isRight(pair.right)) {
          const [l, r] = isRight(pair.right) ? [pair.left, pair.right] : [pair.right, pair.left];
          if (!left.includes(l.source!)) {
            if (!implicit) this.filterWalk(c, scope, 'where');
            continue;
          }
          pairs.push({ left: l, right: r });
          this.joinConditions.add(c);
          if (implicit) consumed.add(c);
          // Record the columns of the join condition
          this.walk(c, scope);
        } else if (!implicit) {
          this.filterWalk(c, scope, 'where');
        }
      }
    }

    if (pairs.length === 0) {
      this.joins.push({ left: sideName(last, null), right: sideName(right[0], null), on: [], type });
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
