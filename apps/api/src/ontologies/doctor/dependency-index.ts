/**
 * The dependency index of the Ontology Doctor (OD.3, #571): what depends on a
 * source column, a field or a dataset of one ontology. Pure: no I/O, no
 * logging, no model call. Design record: docs/research/ontology-doctor.md,
 * sections 6.2 and 6.4.
 *
 * The index is a graph whose edges run from a thing to what depends on it:
 *
 *   dataset -> its columns, fields and dataset metrics, the concepts mapped to
 *              it, the verified queries that read its table
 *   column  -> the fields that read it, the relationships and metrics that name
 *              it, the verified queries whose SQL names it
 *   field   -> the relationships, metrics, computed fields and concept mappings
 *              that name it, its value-index field
 *
 * An impact is everything reachable, so it is transitive. Names compare without
 * letter case, an exact match first.
 *
 * Nothing is guessed silently: an expression or a statement that cannot be
 * read, and a column that cannot be tied to one table, go to `unresolved`.
 * A reason is a code and a reference holds names, never an expression, SQL or
 * a literal.
 */
import { Parser } from 'node-sql-parser';
import { analyzeSql, SQL_PARSER_GRAMMARS, sqlDialectOf, tableKey, type SqlDialect } from '../../data-agent/agent/sql/sql-analysis';
import { childrenOf, columnsOf, tryParseMetricExpression, type MetricAst } from '../../semantic-models/agent/metrics/metric-expression';
import type { OSISemanticModel } from '../../semantic-models/agent/osi/types';
import { definitionOf, metricKey } from '../../semantic-models/elements/element-document';
import { fieldColumn } from '../../semantic-models/regeneration/merge-regeneration';
import { datasetTable, sameSourceText, sourceNames, sourceOfDataset, tableKey as catalogKeyOf } from '../../semantic-models/sources/dataset-source';
import { prepareDatasetRelation } from '../../semantic-models/sources/dataset-relation-session';
import type { RunSource } from '../../semantic-models/sources/run-sources';
import { emptyAffects, type Affects, type DoctorSubject, type Ref } from './doctor.types';

export interface DependencyConceptMapping {
  concept: string;
  domain: string | null;
  datasets: string[];
  fields: { dataset: string; field: string }[];
}

export interface DependencyInput {
  /** The stored document. */
  model: OSISemanticModel;
  /**
   * SQL dialect of the model's connection (`sqlDialectOf(dbType)`). Null when
   * the engine is unknown: every verified query is then `unresolved`.
   */
  dialect: SqlDialect | null;
  conceptMappings: DependencyConceptMapping[];
  /**
   * `source`: where it runs, for a model with several sources: its tables are
   * those of that source, read in its dialect. Null when it runs on no one
   * source, or on one that cannot be told: the query is then `unresolved`.
   */
  verifiedQueries: { id: string; sql: string; status: string; source?: { key: string; dialect: SqlDialect | null } | null }[];
  valueIndexFields: { dataset: string; field: string }[];
  /** The sources of a model that has several; absent, every dataset is on the connection of `dialect`. */
  sources?: readonly RunSource[];
}

export interface UnresolvedDependency {
  kind: 'metric' | 'computed_field' | 'verified_query';
  /** Element key of the metric or field, or the verified query's id. */
  key: string;
  /**
   * A code only: `parse_error`, `unsupported_dialect`, `unattributed_column`, ...
   * It is copied into finding evidence, and a parser message or an identifier
   * read from the text could quote the expression or the SQL.
   */
  reason: string;
}

/** What a computed field's or a metric's expression names. */
export interface ExpressionReferences {
  /** Source columns. `inModel` is false when no field and no key of the dataset has that column. */
  columns: { dataset: string; column: string; inModel: boolean }[];
  /** Fields named by their field name. */
  fields: { dataset: string; field: string }[];
  /**
   * References that name nothing in the model: `dataset.column` as written,
   * or a bare name without a dataset. A computed field may name a column that
   * is not a field, so such a column is in `columns` and not here.
   */
  missing: string[];
}

/**
 * A table a verified query names. `schema` and `table` are as written in the
 * SQL. `catalogKey` is the key of the catalog read and of `computeSchemaDrift`:
 * lower-case, unquoted `schema.table` (`tableKey`), without the database.
 * When the SQL names no schema, it comes from the `source` of the dataset the
 * table matches; it is null when none matches (or several do), and the table
 * then cannot be compared with the catalog: unknown, not missing.
 */
export interface VerifiedQueryTable {
  catalogKey: string | null;
  schema: string | null;
  table: string;
  /** Databases the SQL names before the schema, in lower case; absent when it names none. `catalogKey` does not hold them. */
  databases?: string[];
  /** Datasets on the table; empty when it is not in the model. */
  datasets: string[];
}

/** A column a verified query names. `column` is as written: compare it without letter case. */
export interface VerifiedQueryColumn extends VerifiedQueryTable {
  column: string;
  /** False when no field and no key of the table's datasets has the column. */
  inModel: boolean;
  /**
   * Set when the SQL names the column with the table or its alias. An
   * unqualified name may belong to another table of the query, for example one
   * around the subquery that uses it.
   */
  qualified?: true;
}

export interface VerifiedQueryReferences {
  tables: VerifiedQueryTable[];
  columns: VerifiedQueryColumn[];
  /** False when a table or a column could not be tied down; the reason is in `unresolved`. */
  complete: boolean;
}

/** A table the query of a query dataset reads (#675), as the query names it. */
export interface QueryDatasetTable {
  /** Null only when the model's sources are not known. */
  sourceKey: string | null;
  schema: string;
  table: string;
}

export interface DependencyIndex {
  /**
   * The tables the query of a query dataset reads (#675); [] for a table
   * dataset, for a query the read-only rules refuse, and when the index was
   * built without the model's sources.
   */
  tablesOfQueryDataset(dataset: string): QueryDatasetTable[];
  /** The query datasets whose query reads `schema.table`, sorted; `sourceKey` narrows it in a model with several sources. */
  queryDatasetsOfTable(table: string, sourceKey?: string | null): string[];
  /**
   * The query datasets whose query is known to name this column of `schema.table` (#675), sorted.
   * Only what the parsed query ties to that table: a column under a star, or one of a join that
   * the query does not qualify, is not known and so not listed.
   */
  queryDatasetsOfColumn(table: string, column: string, sourceKey?: string | null): string[];
  /** Fields that read the column, directly or through another computed field. */
  fieldsOfColumn(dataset: string, column: string): Ref[];
  impactOfColumn(dataset: string, column: string): Affects;
  /** Without the field itself. A plain field stands for its column: what names that column depends on the field too, but not another field that reads it. */
  impactOfField(dataset: string, field: string): Affects;
  impactOfDataset(dataset: string): Affects;
  /** Concepts to group a finding under. A column or field no mapping names falls back to its dataset's concepts. */
  conceptsOf(subject: DoctorSubject): string[];
  /** Null when the field is not computed, unknown or could not be read. */
  referencesOfComputedField(dataset: string, field: string): ExpressionReferences | null;
  /** By element key. Null when the metric is unknown or could not be read. */
  referencesOfMetric(key: string): ExpressionReferences | null;
  /** Null when the query is unknown or its SQL could not be parsed. */
  referencesOfVerifiedQuery(id: string): VerifiedQueryReferences | null;
  unresolved: UnresolvedDependency[];
}

type Obj = Record<string, any>;

const isObj = (v: unknown): v is Obj => typeof v === 'object' && v !== null && !Array.isArray(v);
const objects = (v: unknown): Obj[] => (Array.isArray(v) ? v.filter(isObj) : []);
const strings = (v: unknown): string[] => (Array.isArray(v) ? v.filter((s): s is string => typeof s === 'string' && s !== '') : []);
const lc = (s: string) => s.trim().toLowerCase();
const byText = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);
const sorted = (values: Iterable<string>) => [...new Set(values)].sort(byText);
const named = (o: Obj) => typeof o.name === 'string' && o.name !== '';

function pushTo<K, V>(map: Map<K, V[]>, key: K, value: V): void {
  const at = map.get(key);
  if (at) at.push(value);
  else map.set(key, [value]);
}

/** Values by name: an exact match first, then one without letter case. */
class NameMap<T> {
  private readonly exact = new Map<string, T>();
  private readonly folded = new Map<string, T>();

  add(name: string, value: T): void {
    if (!this.exact.has(name)) this.exact.set(name, value);
    if (!this.folded.has(lc(name))) this.folded.set(lc(name), value);
  }
  get(name: string): T | undefined {
    return this.exact.get(name) ?? this.folded.get(lc(name));
  }
}

// ─── Graph ───────────────────────────────────────────────────────────────────

type AffectsList = keyof Affects;

/** A node of the graph. Dataset and column nodes have no `list`: they are passed through, not reported. */
interface Node {
  list?: AffectsList;
  ref?: Ref;
  out: Set<Node>;
}

const node = (list?: AffectsList, ref?: Ref): Node => ({ ...(list ? { list, ref } : {}), out: new Set() });

function impactOf(starts: Iterable<Node>, exclude?: Node): Affects {
  const seen = new Set<Node>(starts);
  const found = new Map<AffectsList, Map<string, Ref>>();
  // A Set iterates over the nodes added while it is walked
  for (const n of seen) {
    if (n.list && n.ref && n !== exclude) {
      const refs = found.get(n.list) ?? new Map<string, Ref>();
      refs.set(n.ref.key, n.ref);
      found.set(n.list, refs);
    }
    for (const next of n.out) seen.add(next);
  }
  const out = emptyAffects();
  for (const [list, refs] of found) {
    out[list] = [...refs.values()].map((r) => ({ ...r })).sort((a, b) => byText(a.key, b.key));
  }
  return out;
}

// ─── Model entries ───────────────────────────────────────────────────────────

interface FieldEntry {
  name: string;
  key: string;
  /** Lower-case source column of a plain field; null for a computed one. */
  column: string | null;
  fragment: Obj;
  node: Node;
}

interface DatasetEntry {
  name: string;
  source: string;
  fragment: Obj;
  node: Node;
  fields: NameMap<FieldEntry>;
  fieldList: FieldEntry[];
  /** Lower-case names of the source columns the model knows. */
  physical: Set<string>;
  columns: Map<string, Node>;
}

/** A `dataset.name` reference an element makes, for grouping by concept. */
interface DatasetReference {
  dataset: DatasetEntry;
  name: string;
}

function columnNode(ds: DatasetEntry, column: string): Node {
  const key = lc(column);
  let n = ds.columns.get(key);
  if (!n) {
    n = node();
    ds.columns.set(key, n);
    ds.node.out.add(n);
  }
  return n;
}

/**
 * Tie `target` to a name that relationships, metrics and mappings use. They
 * name fields, and in SQL the same name is read as a column. Normally a field
 * is called like its column; where the two differ and another field reads a
 * column of that name, both are tied.
 */
function linkName(ds: DatasetEntry, name: string, target: Node): void {
  const field = ds.fields.get(name);
  if (field) field.node.out.add(target);
  if (!field || (field.column !== lc(name) && ds.physical.has(lc(name)))) columnNode(ds, name).out.add(target);
}

// ─── Expressions ─────────────────────────────────────────────────────────────

const DATE_PARTS = new Set([
  'year', 'years', 'yy', 'yyyy', 'quarter', 'qq', 'month', 'months', 'mm', 'week', 'weeks', 'isoweek', 'wk', 'day', 'days', 'dd', 'dayofweek',
  'dayofyear', 'weekday', 'hour', 'hours', 'hh', 'minute', 'minutes', 'mi', 'second', 'seconds', 'ss', 'millisecond', 'milliseconds', 'ms',
  'microsecond', 'nanosecond', 'epoch',
]);

/** Functions that take a date part as a bare word, which the parsers read as a column. */
const DATE_PART_FUNCTIONS = /^(date|time|timestamp|datetime)_?(add|sub|diff|part|trunc|name|from_parts|bucket)$|^(last_day|next_day|trunc|extract)$/;

/** Functions written without parentheses, which the parsers read as a column. */
const BARE_FUNCTIONS = new Set([
  'current_date', 'current_time', 'current_timestamp', 'current_user', 'localtime', 'localtimestamp', 'session_user', 'sysdate', 'systimestamp', 'user',
]);

/** A reference as written: `parts` is `[.., qualifier, name]`. */
type ExpressionParts = string[][];

function firstExpression(expression: unknown): string {
  if (!isObj(expression)) return '';
  const dialects = objects(expression.dialects);
  const text = (dialects.find((d) => d.dialect === 'ANSI_SQL') ?? dialects[0])?.expression;
  return typeof text === 'string' ? text : '';
}

/** Column references of a parsed expression, without the date parts of date functions. */
function partsOf(ast: MetricAst): ExpressionParts {
  const dateParts = new Set<MetricAst>();
  const visit = (n: MetricAst): void => {
    if (n.t === 'fn' && DATE_PART_FUNCTIONS.test(n.name.toLowerCase())) {
      for (const a of n.args) if (a.t === 'col' && a.parts.length === 1 && DATE_PARTS.has(lc(a.parts[0]))) dateParts.add(a);
    }
    childrenOf(n).forEach(visit);
  };
  visit(ast);
  return columnsOf(ast)
    .filter((c) => !dateParts.has(c))
    .map((c) => c.parts);
}

/**
 * The references of a computed field's expression, which has no aggregate. The
 * metric parser reads one inside an aggregate; what it does not cover (for
 * example `EXTRACT(YEAR FROM x)`) is read by the SQL parser.
 */
function computedParts(expression: string, dialect: SqlDialect | null): ExpressionParts | null {
  const parsed = tryParseMetricExpression(`MIN((${expression}))`);
  if (!('error' in parsed)) return partsOf(parsed.ast);
  const ast = parseStatement(`SELECT ${expression} FROM doctor_dataset`, dialect);
  if (!ast) return null;
  const { selects } = readSelects(ast, dialect, () => false);
  if (selects.length !== 1 || selects[0].sources.length !== 1) return null;
  return selects[0].refs.map((r) => (r.qualifier ? [r.qualifier, r.name] : [r.name]));
}

// ─── SQL statements ──────────────────────────────────────────────────────────

/*
 * `analyzeSql` says which tables and columns a statement reads. Three things
 * it leaves open matter here, and the walk below settles them:
 * - it records an output alias (`ORDER BY total`) and a bare date part
 *   (`DATEADD(month, ..)`) as a column of the only table, and a comparison
 *   with the catalog would then report a missing column;
 * - it gives no table for an unqualified column of a join;
 * - it gives no table for a computed column of a CTE, which is no source column.
 */

interface SelectRef {
  qualifier: string | null;
  name: string;
}

/** What a CTE or subquery outputs. */
interface Outputs {
  /** Lower-case names of its explicit outputs, those under its stars included. */
  names: Set<string>;
  /** `tableKey` of the base tables whose columns a star passes on. */
  tables: Set<string>;
  /** A star passes on a source whose columns cannot be listed. */
  unknown: boolean;
}

interface SelectSource {
  /** `tableKey` of a base table; null for a CTE, a subquery or a table function. */
  table: string | null;
  qualifiers: string[];
  /** Of a derived source; null when they cannot be listed. */
  outputs: Outputs | null;
}

interface SelectScope {
  parent: SelectScope | null;
  sources: SelectSource[];
  /** Real column references of this select, not of its subqueries. */
  refs: SelectRef[];
}

interface SelectsRead {
  selects: SelectScope[];
  /** Databases written before the schema, per lower-case `tableKey`. */
  databases: Map<string, Set<string>>;
  /** Lower-case names of CTEs that read themselves: such a name is no table. */
  recursive: Set<string>;
  /** Whether the columns of a table get other names (`t AS o(a, b)`, PIVOT). */
  reshaped: boolean;
}

let sqlParser: Parser | null = null;

function parseStatement(sql: string, dialect: SqlDialect | null): Obj | null {
  for (const database of dialect ? (SQL_PARSER_GRAMMARS[dialect] ?? []) : []) {
    try {
      const ast: unknown = (sqlParser ??= new Parser()).astify(sql, { database });
      const statements = (Array.isArray(ast) ? ast : [ast]).filter(isObj);
      return statements.length === 1 && statements[0].type === 'select' ? statements[0] : null;
    } catch {
      // The next grammar of the dialect
    }
  }
  return null;
}

/** Identifier text of a name node: a string, `{ value }` or `{ expr: { value } }`. */
function ident(n: unknown): string | null {
  if (typeof n === 'string') return n;
  if (!isObj(n)) return null;
  return typeof n.value === 'string' ? n.value : ident(n.expr);
}

function subselect(n: Obj): Obj | null {
  if (n.type === 'select') return n;
  if (isObj(n.ast) && n.ast.type === 'select') return n.ast;
  return isObj(n.expr) && isObj(n.expr.ast) && n.expr.ast.type === 'select' ? n.expr.ast : null;
}

function functionName(n: Obj): string {
  const parts = isObj(n.name) && Array.isArray(n.name.name) ? n.name.name : [n.name];
  return (ident(parts[parts.length - 1]) ?? '').toLowerCase();
}

/** Engines where a select alias may be used in WHERE and in later select items. */
const LATERAL_ALIASES: ReadonlySet<SqlDialect> = new Set<SqlDialect>(['snowflake', 'databricks', 'duckdb']);

/**
 * Every select of a statement with its sources and real column references.
 * `isKnown(tables, column)` says whether the model has the column on one of the
 * tables: outside ORDER BY a source column wins over an alias of that name.
 */
function readSelects(
  root: Obj,
  dialect: SqlDialect | null,
  isKnown: (tables: string[], column: string) => boolean,
): SelectsRead {
  const selects: SelectScope[] = [];
  const databases = new Map<string, Set<string>>();
  const recursive = new Set<string>();
  let reshaped = false;
  const lateral = dialect !== null && LATERAL_ALIASES.has(dialect);

  /** Reads a select and its set operations; returns the output names. */
  const statement = (ast: Obj, parent: SelectScope | null, ctes: Map<string, Outputs | null>): Outputs => {
    const chain: Obj[] = [];
    for (let s: unknown = ast; isObj(s) && s.type === 'select'; s = s._next) chain.push(s);
    // ORDER BY of a set operation names the outputs of its first select
    const { names } = explicitOutputs(chain[0]);
    // CTEs belong to the first select and hold for the whole chain
    const scopeCtes = new Map(ctes);
    for (const cte of objects(Array.isArray(chain[0].with) ? chain[0].with : chain[0].with?.value)) {
      const name = ident(cte.name);
      const body = isObj(cte.stmt) ? (subselect(cte.stmt) ?? subselect(cte)) : subselect(cte);
      if (!name || !body) continue;
      const renamed = strings((Array.isArray(cte.columns) ? cte.columns : []).map((c: unknown) => ident(isObj(c) && c.column ? c.column : c)));
      const outputsOf = (own: Outputs): Outputs =>
        renamed.length > 0 ? { names: new Set(renamed.map(lc)), tables: new Set(), unknown: false } : own;
      if (cte.recursive || readsItself(body, name)) {
        recursive.add(lc(name));
        scopeCtes.set(lc(name), outputsOf(outputsWith([body], [])));
      }
      scopeCtes.set(lc(name), outputsOf(statement(body, null, scopeCtes)));
    }
    return outputsWith(chain, chain.map((s) => select(s, parent, scopeCtes, chain.length > 1 ? names : null)));
  };

  const select = (ast: Obj, parent: SelectScope | null, ctes: Map<string, Outputs | null>, chainOutputs: Set<string> | null): SelectScope => {
    const scope: SelectScope = { parent, sources: [], refs: [] };
    selects.push(scope);

    const from = objects(Array.isArray(ast.from) ? ast.from : [ast.from]);
    const loose: unknown[] = [];
    for (const item of from) {
      // `t AS o(a, b)` is read as one alias; its columns have other names than those of the table
      const [alias = null, renamed = null] = (ident(item.as) ?? '').split('(').map((part) => part.trim() || null);
      const sub = subselect(item);
      const table = sub ? null : ident(item.table);
      if (sub) {
        // Only a lateral subquery sees the sources beside it
        const outputs = statement(sub, item.prefix === 'lateral' ? scope : parent, ctes);
        scope.sources.push({ table: null, qualifiers: alias ? [lc(alias)] : [], outputs: renamed ? null : outputs });
      } else if (table) {
        const schema = ident(item.schema) ?? ident(item.db);
        const isCte = !schema && ctes.has(lc(table));
        const key = tableKey({ name: table, schema });
        const database = ident(item.schema) ? ident(item.db) : null;
        if (database) databases.set(lc(key), (databases.get(lc(key)) ?? new Set()).add(lc(database)));
        const isReshaped = !isCte && (renamed !== null || isObj(item.operator));
        if (isReshaped) reshaped = true;
        scope.sources.push({
          table: isCte || isReshaped ? null : key,
          qualifiers: [...(alias ? [lc(alias)] : []), lc(table)],
          outputs: isCte && !renamed ? (ctes.get(lc(table)) ?? null) : null,
        });
      } else {
        scope.sources.push({ table: null, qualifiers: alias ? [lc(alias)] : [], outputs: null });
        loose.push(item.expr);
      }
    }

    const tables = scope.sources.flatMap((s) => (s.table ? [s.table] : []));
    const items = Array.isArray(ast.columns) ? objects(ast.columns) : [];
    const aliases = new Set<string>();
    const ifNotColumn = (name: string) => aliases.has(name) && !isKnown(tables, name);

    const walk = (n: unknown, isAlias: (name: string) => boolean): void => {
      if (Array.isArray(n)) return n.forEach((x) => walk(x, isAlias));
      if (!isObj(n)) return;
      const sub = subselect(n);
      if (sub) {
        statement(sub, scope, ctes);
        return;
      }
      if (n.type === 'column_ref') {
        const name = ident(n.column);
        if (!name || name === '*') return;
        const qualifier = ident(n.table);
        if (!qualifier && isAlias(lc(name))) return;
        // `COUNT(o)` names a row of the table `o`, not a column
        if (!qualifier && (BARE_FUNCTIONS.has(lc(name)) || sourceOf(scope, name)) && !isKnown(tables, lc(name))) return;
        scope.refs.push({ qualifier, name });
        return;
      }
      const datePart = n.type === 'function' && DATE_PART_FUNCTIONS.test(functionName(n));
      for (const [key, value] of Object.entries(n)) {
        if (key === 'loc' || !value || typeof value !== 'object') continue;
        const args = datePart && key === 'args' && isObj(value) && Array.isArray(value.value) ? value.value : null;
        if (args) walk(args.filter((a) => !isDatePart(a)), isAlias);
        else walk(value, isAlias);
      }
    };

    const never = () => false;
    for (const item of items) {
      walk(item.expr ?? item, lateral ? ifNotColumn : never);
      const alias = ident(item.as);
      if (alias) aliases.add(lc(alias));
    }
    loose.forEach((e) => walk(e, never));
    from.forEach((item) => walk(item.on, never));
    walk(ast.where, lateral ? ifNotColumn : never);
    walk(ast.groupby, ifNotColumn);
    walk(ast.having, ifNotColumn);
    walk(ast.qualify, ifNotColumn);
    walk(ast.window, never);
    walk(ast.orderby, (name) => aliases.has(name) || (chainOutputs?.has(name) ?? false));
    return scope;
  };

  statement(root, null, new Map());
  return { selects, databases, recursive, reshaped };
}

/** A CTE whose later set operands read its own name: recursion that some engines take without the keyword. */
function readsItself(body: Obj, name: string): boolean {
  for (let s: unknown = body._next; isObj(s); s = s._next) {
    for (const item of objects(Array.isArray(s.from) ? s.from : [s.from])) {
      if (!ident(item.schema) && !ident(item.db) && lc(ident(item.table) ?? '') === lc(name)) return true;
    }
  }
  return false;
}

function isDatePart(n: unknown): boolean {
  if (!isObj(n) || n.type !== 'column_ref' || ident(n.table)) return false;
  return DATE_PARTS.has(lc(ident(n.column) ?? ''));
}

/** The lower-case output names a select writes out, and the qualifiers of its stars (null for a bare `*`). */
function explicitOutputs(ast: Obj): { names: Set<string>; stars: (string | null)[] } {
  const names = new Set<string>();
  const stars: (string | null)[] = Array.isArray(ast.columns) ? [] : [null];
  for (const item of objects(ast.columns)) {
    const expr: unknown = item.expr ?? item;
    const column = isObj(expr) && expr.type === 'column_ref' ? ident(expr.column) : null;
    if (column === '*') {
      stars.push(isObj(expr) ? ident(expr.table) : null);
      continue;
    }
    const name = ident(item.as) ?? column;
    if (name) names.add(lc(name));
  }
  return { names, stars };
}

/** The outputs of a select and its set operations: the names of the first one, and what the stars of each pass on. */
function outputsWith(chain: Obj[], scopes: SelectScope[]): Outputs {
  const out: Outputs = { names: new Set(), tables: new Set(), unknown: false };
  chain.forEach((ast, i) => {
    const { names, stars } = explicitOutputs(ast);
    if (i === 0) names.forEach((n) => out.names.add(n));
    for (const star of stars) {
      const sources = (scopes[i]?.sources ?? []).filter((src) => !star || src.qualifiers.includes(lc(star)));
      if (sources.length === 0) out.unknown = true;
      for (const src of sources) {
        if (src.table) out.tables.add(src.table);
        else if (!src.outputs) out.unknown = true;
        else {
          if (i === 0) src.outputs.names.forEach((n) => out.names.add(n));
          src.outputs.tables.forEach((t) => out.tables.add(t));
          out.unknown ||= src.outputs.unknown;
        }
      }
    }
  });
  return out;
}

// ─── Tables ──────────────────────────────────────────────────────────────────

/** Datasets by the table their `source` names; `datasetOfTable` without its linear scan. */
class TableMap {
  private readonly bySchemaTable = new Map<string, DatasetEntry[]>();
  private readonly byTable = new Map<string, DatasetEntry[]>();

  constructor(
    datasets: DatasetEntry[],
    private readonly byName: NameMap<DatasetEntry>,
  ) {
    for (const ds of datasets) {
      const [table, schema] = [...(sourceNames(ds.source) ?? [])].reverse();
      if (!table) continue;
      pushTo(this.byTable, lc(table), ds);
      if (schema) pushTo(this.bySchemaTable, `${lc(schema)}\u0000${lc(table)}`, ds);
    }
  }

  /** The dataset with the names of its source alone, however they are quoted. */
  private readonly unquoted = (ds: DatasetEntry) => ({ ...ds.fragment, source: JSON.stringify(sourceNames(ds.source)) });

  /** The datasets on one table (several may share it), [] when there is none, null when several tables match. */
  find(table: string, schema: string | null): DatasetEntry[] | null {
    const matches = (schema ? this.bySchemaTable.get(`${lc(schema)}\u0000${lc(table)}`) : this.byTable.get(lc(table))) ?? [];
    if (matches.length === 0) {
      const ds = schema ? undefined : this.byName.get(table);
      return ds ? [ds] : [];
    }
    const [first, ...rest] = matches;
    return rest.every((d) => sameSourceText(this.unquoted(d), this.unquoted(first))) ? matches : null;
  }
}

// ─── Index ───────────────────────────────────────────────────────────────────

export function buildDependencyIndex(input: DependencyInput): DependencyIndex {
  const def = definitionOf(input.model) ?? {};
  const unresolved: UnresolvedDependency[] = [];

  // Datasets, fields and the source columns the model knows
  const datasets: DatasetEntry[] = [];
  const byName = new NameMap<DatasetEntry>();
  for (const fragment of objects(def.datasets).filter(named)) {
    const ds: DatasetEntry = {
      name: fragment.name,
      source: typeof fragment.source === 'string' ? fragment.source : '',
      fragment,
      node: node(),
      fields: new NameMap(),
      fieldList: [],
      physical: new Set(),
      columns: new Map(),
    };
    for (const f of objects(fragment.fields).filter(named)) {
      const key = `${ds.name}.${f.name}`;
      const entry: FieldEntry = {
        name: f.name,
        key,
        column: fieldColumn(f),
        fragment: f,
        node: node('fields', { kind: 'field', key, name: f.name }),
      };
      ds.fields.add(f.name, entry);
      ds.fieldList.push(entry);
      ds.node.out.add(entry.node);
      if (entry.column) {
        ds.physical.add(entry.column);
        columnNode(ds, entry.column).out.add(entry.node);
      }
    }
    for (const k of [fragment.primary_key, ...(Array.isArray(fragment.unique_keys) ? fragment.unique_keys : [])].flatMap(strings)) {
      if (!ds.fields.get(k)) ds.physical.add(lc(k));
    }
    datasets.push(ds);
    byName.add(ds.name, ds);
  }
  const tables = new TableMap(datasets, byName);
  const severalSources = (input.sources?.length ?? 0) > 1 ? input.sources! : [];
  const modelSourceOf = new Map(datasets.map((ds) => [ds, sourceOfDataset(ds.fragment, severalSources)]));
  /** The tables of one source: `schema.table` may be in another too. */
  const tablesOfSource = new Map(
    severalSources.map((s) => {
      const own = datasets.filter((ds) => modelSourceOf.get(ds)?.key === s.key);
      const names = new NameMap<DatasetEntry>();
      for (const ds of own) names.add(ds.name, ds);
      return [s.key, new TableMap(own, names)] as const;
    }),
  );
  const knowsName = (ds: DatasetEntry, name: string) => ds.physical.has(lc(name)) || ds.fields.get(name) !== undefined;

  // #675: a query dataset depends on the tables its query reads. Derived from the stored query on
  // every build, by the one decider of dataset queries; a query the rules refuse reads nothing here
  const queryReads = new Map<string, QueryDatasetTable[]>();
  const queryDatasetsByTable = new Map<string, { dataset: string; sourceKey: string | null }[]>();
  const queryDatasetsByColumn = new Map<string, { dataset: string; sourceKey: string | null }[]>();
  for (const ds of input.sources?.length ? datasets : []) {
    // (#676: also of a query over several sources, each table with the source it is on)
    const prepared = prepareDatasetRelation(ds.fragment, input.sources!, { crossSource: true });
    if (!prepared.ok) continue;
    const reads = prepared.reads.map(({ sourceKey, schema, table }) => ({ sourceKey, schema, table }));
    queryReads.set(ds.name, reads);
    for (const read of reads) {
      pushTo(queryDatasetsByTable, `${lc(read.schema)}.${lc(read.table)}`, { dataset: ds.name, sourceKey: read.sourceKey });
      // What stands on the query dataset depends on the datasets of the tables it reads
      const onTable = ((read.sourceKey && tablesOfSource.get(read.sourceKey)) || tables).find(read.table, read.schema) ?? [];
      for (const other of onTable) if (other !== ds) other.node.out.add(ds.node);
    }
    // The columns the query names, where the parser ties one to a table the query reads
    const sql: unknown = (ds.fragment as { source?: unknown } | null)?.source;
    const analysis = typeof sql === 'string' ? analyzeSql(sql, prepared.dialect) : null;
    if (!analysis?.parsed) continue;
    const sourceOfTable = new Map(reads.map((read) => [`${lc(read.schema)}.${lc(read.table)}`, read.sourceKey]));
    const seen = new Set<string>();
    for (const { table, column } of analysis.columns) {
      const key = table ? `${lc(table)}\u0000${lc(column)}` : null;
      if (!key || seen.has(key) || !sourceOfTable.has(lc(table!))) continue;
      seen.add(key);
      pushTo(queryDatasetsByColumn, key, { dataset: ds.name, sourceKey: sourceOfTable.get(lc(table!)) ?? null });
    }
  }

  /** The datasets and the name a dotted reference means (several datasets may share a table); [] when no dataset, or more than one table, matches. */
  const resolveParts = (parts: string[], own: DatasetEntry | null): DatasetReference[] => {
    const name = parts[parts.length - 1];
    if (parts.length === 1) return own ? [{ dataset: own, name }] : [];
    const qualifier = parts[parts.length - 2];
    const schema = parts.length > 2 ? parts[parts.length - 3] : null;
    const byDataset = schema ? undefined : byName.get(qualifier);
    if (byDataset) return [{ dataset: byDataset, name }];
    const ownSource = own && modelSourceOf.get(own);
    const onTable = ((ownSource && tablesOfSource.get(ownSource.key)) || tables).find(qualifier, schema) ?? [];
    return (own && onTable.includes(own) ? [own] : onTable).map((dataset) => ({ dataset, name }));
  };
  /** The datasets to name as the reference: those that have the column, else all. */
  const reported = (refs: DatasetReference[]): DatasetReference[] => {
    const having = refs.filter((r) => knowsName(r.dataset, r.name));
    return having.length > 0 ? having : refs;
  };

  const dialectOf = (ds: DatasetEntry): SqlDialect | null => {
    const source = modelSourceOf.get(ds);
    return source ? sqlDialectOf(source.dbType) : input.dialect;
  };

  // Computed fields: a name is a source column, or another field when only a field has it
  const computedRefs = new Map<string, ExpressionReferences>();
  for (const ds of datasets) {
    for (const field of ds.fieldList) {
      if (field.column !== null) continue;
      const parts = computedParts(firstExpression(field.fragment.expression), dialectOf(ds));
      if (!parts) {
        unresolved.push({ kind: 'computed_field', key: field.key, reason: 'parse_error' });
        continue;
      }
      const refs = new ReferenceList();
      for (const p of parts) {
        const ats = resolveParts(p, ds);
        if (ats.length === 0) refs.miss(p);
        const toReport = reported(ats);
        for (const at of ats) {
          const other = at.dataset.fields.get(at.name);
          const known = at.dataset.physical.has(lc(at.name));
          if (!known && p.length === 1 && BARE_FUNCTIONS.has(lc(at.name)) && !other) continue;
          if (other && other !== field && !known) {
            refs.field(at.dataset, other);
            other.node.out.add(field.node);
          } else {
            if (toReport.includes(at)) refs.column(at.dataset, at.name, known);
            columnNode(at.dataset, at.name).out.add(field.node);
          }
        }
      }
      if (!computedRefs.has(field.key)) computedRefs.set(field.key, refs.done());
    }
  }

  // Relationships
  const elementRefs = new Map<string, DatasetReference[]>();
  for (const r of objects(def.relationships).filter(named)) {
    const target = node('relationships', { kind: 'relationship', key: r.name, name: r.name });
    for (const [end, columns] of [
      [r.from, r.from_columns],
      [r.to, r.to_columns],
    ] as const) {
      const ds = typeof end === 'string' ? byName.get(end) : undefined;
      if (!ds) continue;
      ds.node.out.add(target);
      const names = strings(columns);
      for (const c of names) {
        linkName(ds, c, target);
        pushTo(elementRefs, `relationship:${r.name}`, { dataset: ds, name: c });
      }
    }
  }

  // Metrics of the model and metrics declared on a dataset
  const metricRefs = new Map<string, ExpressionReferences>();
  const metricDataset = new Map<string, string>();
  const addMetric = (m: Obj, own: DatasetEntry | null): void => {
    const key = metricKey(m.name, own?.name);
    const target = node('metrics', { kind: 'metric', key, name: m.name });
    if (own) {
      own.node.out.add(target);
      metricDataset.set(key, own.name);
    }
    const parsed = tryParseMetricExpression(firstExpression(m.expression));
    if ('error' in parsed) {
      unresolved.push({ kind: 'metric', key, reason: 'parse_error' });
      return;
    }
    const refs = new ReferenceList();
    for (const p of partsOf(parsed.ast)) {
      const ats = resolveParts(p, own);
      if (ats.length === 0 && (p.length > 1 || !BARE_FUNCTIONS.has(lc(p[0])))) refs.miss(p);
      const toReport = reported(ats);
      for (const at of ats) {
        const known = at.dataset.physical.has(lc(at.name));
        const field = at.dataset.fields.get(at.name);
        if (p.length === 1 && !known && !field && BARE_FUNCTIONS.has(lc(p[0]))) continue;
        linkName(at.dataset, at.name, target);
        pushTo(elementRefs, `metric:${key}`, at);
        if (!toReport.includes(at)) continue;
        if (field) refs.field(at.dataset, field);
        if (known || !field) refs.column(at.dataset, at.name, known);
        if (!known && !field) refs.miss([at.dataset.name, at.name]);
      }
    }
    if (!metricRefs.has(key)) metricRefs.set(key, refs.done());
  };
  for (const m of objects(def.metrics).filter(named)) addMetric(m, null);
  for (const ds of datasets) for (const m of objects(ds.fragment.metrics).filter(named)) addMetric(m, ds);

  // Concept mappings. The dataset names are kept also when the model has no such dataset.
  const conceptsByDataset = new Map<string, string[]>();
  for (const cm of input.conceptMappings) {
    const target = node('concepts', { kind: 'concept', key: cm.concept, name: cm.concept });
    const withFields = new Set<string>();
    for (const f of cm.fields) {
      withFields.add(lc(f.dataset));
      const ds = byName.get(f.dataset);
      if (ds) linkName(ds, f.field, target);
    }
    for (const name of new Set([...cm.datasets.map(lc), ...withFields])) {
      pushTo(conceptsByDataset, name, cm.concept);
      const ds = byName.get(name);
      if (!ds) continue;
      ds.node.out.add(target);
      // A mapping that names no field of the dataset stands on the whole of it
      if (!withFields.has(name)) for (const f of ds.fieldList) f.node.out.add(target);
    }
  }

  for (const v of input.valueIndexFields) {
    const ds = byName.get(v.dataset);
    if (!ds) continue;
    const field = ds.fields.get(v.field);
    const target = node('valueIndexFields', {
      kind: 'field',
      key: `${ds.name}.${field?.name ?? v.field}`,
      name: field?.name ?? v.field,
    });
    linkName(ds, v.field, target);
  }

  // Verified queries
  const queryRefs = new Map<string, VerifiedQueryReferences>();
  for (const q of input.verifiedQueries) {
    const fail = (reason: string) => unresolved.push({ kind: 'verified_query', key: q.id, reason });
    if (q.source === null) {
      fail('source_unresolved');
      continue;
    }
    const read = q.source
      ? readVerifiedQuery(q.sql, q.source.dialect, tablesOfSource.get(q.source.key) ?? tables, knowsName)
      : readVerifiedQuery(q.sql, input.dialect, tables, knowsName);
    if ('error' in read) {
      fail(read.error);
      continue;
    }
    read.problems.forEach(fail);
    queryRefs.set(q.id, read.references);
    const target = node('verifiedQueries', { kind: 'verified_query', key: q.id, name: q.id });
    for (const t of read.references.tables) for (const d of t.datasets) byName.get(d)!.node.out.add(target);
    for (const c of read.references.columns) for (const d of c.datasets) columnNode(byName.get(d)!, c.column).out.add(target);
  }

  unresolved.sort((a, b) => byText(a.kind, b.kind) || byText(a.key, b.key) || byText(a.reason, b.reason));

  const impactOfColumn = (dataset: string, column: string): Affects => {
    const start = byName.get(dataset)?.columns.get(lc(column));
    return start ? impactOf([start]) : emptyAffects();
  };
  const impactOfField = (dataset: string, field: string): Affects => {
    const ds = byName.get(dataset);
    const entry = ds?.fields.get(field);
    if (!ds || !entry) return emptyAffects();
    const starts = [entry.node];
    // What names the column of a plain field uses that field, except another field that reads the column itself
    if (entry.column) for (const n of columnNode(ds, entry.column).out) if (n.list !== 'fields') starts.push(n);
    return impactOf(starts, entry.node);
  };
  const conceptsOfDataset = (dataset: string) => sorted(conceptsByDataset.get(lc(dataset)) ?? []);
  const conceptsOfName = (dataset: string, name: string, kind: 'field' | 'column'): string[] => {
    const affects = kind === 'field' ? impactOfField(dataset, name) : impactOfColumn(dataset, name);
    return affects.concepts.length > 0 ? affects.concepts.map((c) => c.key) : conceptsOfDataset(dataset);
  };

  return {
    tablesOfQueryDataset: (dataset) => queryReads.get(byName.get(dataset)?.name ?? dataset) ?? [],
    queryDatasetsOfColumn: (table, column, sourceKey) =>
      sorted(
        (queryDatasetsByColumn.get(`${lc(table)}\u0000${lc(column)}`) ?? [])
          .filter((q) => !sourceKey || q.sourceKey === null || q.sourceKey === sourceKey)
          .map((q) => q.dataset),
      ),
    queryDatasetsOfTable: (table, sourceKey) =>
      sorted(
        (queryDatasetsByTable.get(lc(table)) ?? [])
          .filter((q) => !sourceKey || q.sourceKey === null || q.sourceKey === sourceKey)
          .map((q) => q.dataset),
      ),
    fieldsOfColumn: (dataset, column) => impactOfColumn(dataset, column).fields,
    impactOfColumn,
    impactOfField,
    impactOfDataset: (dataset) => {
      const ds = byName.get(dataset);
      return ds ? impactOf([ds.node]) : emptyAffects();
    },
    conceptsOf: (subject) => {
      switch (subject.kind) {
        case 'concept':
          return [subject.key];
        case 'dataset':
          return conceptsOfDataset(subject.key);
        case 'table': {
          if (subject.dataset) return conceptsOfDataset(subject.dataset);
          const [table, schema] = [...(sourceNames(subject.key) ?? [subject.key])].reverse();
          const found = tables.find(table, schema ?? null);
          return sorted((found ?? []).flatMap((d) => conceptsOfDataset(d.name)));
        }
        case 'column':
        case 'field':
          return subject.dataset && subject.field ? conceptsOfName(subject.dataset, subject.field, subject.kind) : [];
        case 'relationship':
        case 'metric': {
          const refs = elementRefs.get(`${subject.kind}:${subject.key}`) ?? [];
          // A dataset's metric that names no column, for example COUNT(*)
          const own = subject.kind === 'metric' ? metricDataset.get(subject.key) : undefined;
          if (refs.length === 0 && own) return conceptsOfDataset(own);
          return sorted(
            refs.flatMap((r) => conceptsOfName(r.dataset.name, r.name, r.dataset.fields.get(r.name) ? 'field' : 'column')),
          );
        }
        case 'verified_query':
          return sorted((queryRefs.get(subject.key)?.tables ?? []).flatMap((t) => t.datasets.flatMap(conceptsOfDataset)));
        case 'ontology':
          return [];
      }
    },
    referencesOfComputedField: (dataset, field) => {
      const entry = byName.get(dataset)?.fields.get(field);
      return (entry && computedRefs.get(entry.key)) ?? null;
    },
    referencesOfMetric: (key) => metricRefs.get(key) ?? null,
    referencesOfVerifiedQuery: (id) => queryRefs.get(id) ?? null,
    unresolved,
  };
}

/** Collects the references of one expression, without duplicates and in a stable order. */
class ReferenceList {
  private readonly columns = new Map<string, ExpressionReferences['columns'][number]>();
  private readonly fields = new Map<string, ExpressionReferences['fields'][number]>();
  private readonly missing = new Set<string>();

  column(ds: DatasetEntry, column: string, inModel: boolean): void {
    this.columns.set(`${ds.name}\u0000${lc(column)}`, { dataset: ds.name, column: lc(column), inModel });
  }
  field(ds: DatasetEntry, field: FieldEntry): void {
    this.fields.set(`${ds.name}\u0000${field.name}`, { dataset: ds.name, field: field.name });
  }
  miss(parts: string[]): void {
    this.missing.add(parts.join('.'));
  }
  done(): ExpressionReferences {
    const values = <T>(map: Map<string, T>): T[] => [...map.entries()].sort((a, b) => byText(a[0], b[0])).map(([, v]) => v);
    return { columns: values(this.columns), fields: values(this.fields), missing: sorted(this.missing) };
  }
}

/** The tables and columns of one verified query, tied to the model's datasets. */
function readVerifiedQuery(
  sql: string,
  dialect: SqlDialect | null,
  tables: TableMap,
  knowsName: (ds: DatasetEntry, name: string) => boolean,
): { error: string } | { references: VerifiedQueryReferences; problems: string[] } {
  if (!dialect) return { error: 'unsupported_dialect' };
  const analysis = analyzeSql(sql, dialect);
  if (!analysis.parsed) return { error: analysis.reason.split(':')[0] };
  const ast = parseStatement(sql, dialect);
  if (!ast) return { error: 'parse_error' };

  interface QueryTable {
    schema: string | null;
    table: string;
    datasets: DatasetEntry[];
    columns: Map<string, string>;
  }
  const problems = new Set<string>();
  const byKey = new Map<string, QueryTable>();
  for (const t of analysis.tables) {
    const key = lc(tableKey(t));
    if (byKey.has(key)) continue;
    const found = tables.find(t.name, t.schema);
    if (found === null) problems.add('ambiguous_table');
    byKey.set(key, { schema: t.schema, table: t.name, datasets: found ?? [], columns: new Map() });
  }
  const knows = (t: QueryTable | undefined, column: string) => t?.datasets.some((d) => knowsName(d, column)) ?? false;
  const { selects, databases, recursive, reshaped } = readSelects(ast, dialect, (keys, column) =>
    keys.some((k) => knows(byKey.get(lc(k)), column)),
  );
  // `analyzeSql` lists a CTE that reads itself as a table
  for (const name of recursive) byKey.delete(name);
  if (reshaped) problems.add('renamed_columns');

  // Which names each table is really asked for: `analyzeSql` also reports aliases and date parts
  const asked = new Map<string, Set<string>>();
  const qualified = new Set<string>();
  const throughStar = new Set<string>();
  const ask = (table: string, column: string) => {
    const key = lc(table);
    if (!asked.has(key)) asked.set(key, new Set());
    asked.get(key)!.add(lc(column));
  };
  const add = (key: string | null, column: string): void => {
    const t = key ? byKey.get(lc(key)) : undefined;
    if (t && !t.columns.has(lc(column))) t.columns.set(lc(column), column);
  };
  /** Ties a name to the tables a star takes it from; false when neither an explicit output nor a table is known to have it. */
  const readThrough = (outputs: Outputs, name: string): boolean => {
    if (outputs.names.has(lc(name))) return true;
    const from = [...outputs.tables].filter((t) => knows(byKey.get(lc(t)), name));
    from.forEach((t) => add(t, name));
    return from.length > 0;
  };
  for (const s of selects) {
    for (const r of s.refs) {
      const own = r.qualifier ? sourceOf(s, r.qualifier) : null;
      if (own?.outputs && !readThrough(own.outputs, r.name)) problems.add('unattributed_column');
      if (own?.table) qualified.add(`${lc(own.table)}\u0000${lc(r.name)}`);
      const only = !r.qualifier && s.parent && s.sources.length === 1 ? s.sources[0].table : null;
      if (only && !knows(byKey.get(lc(only)), r.name)) {
        // The table of a subquery is not known to have the column: it may belong to the query around it
        const outer = ownerOf(s.parent!, r.name, (key) => knows(byKey.get(lc(key)), r.name), () => false);
        if (outer === null) problems.add('unattributed_column');
        else if (outer !== 'covered') add(outer, r.name);
        continue;
      }
      for (const src of r.qualifier ? (own ? [own] : []) : s.sources) {
        if (src.table) ask(src.table, r.name);
        else if (!src.outputs?.names.has(lc(r.name))) throughStar.add(lc(r.name));
      }
    }
  }
  const isAsked = (table: string, column: string) => asked.get(lc(table))?.has(lc(column)) ?? false;
  for (const c of analysis.columns) if (c.table && isAsked(c.table, c.column)) add(c.table, c.column);
  /** A join side traced through a star may be computed beside it: it is the table's only when the model has it there. */
  const addTraced = (table: string, column: string): void => {
    if (isAsked(table, column) || !throughStar.has(lc(column)) || knows(byKey.get(lc(table)), column)) add(table, column);
  };
  for (const j of analysis.joins) {
    for (const on of j.on) {
      addTraced(j.left, on.leftColumn);
      addTraced(j.right, on.rightColumn);
    }
  }

  // References `analyzeSql` could not tie to a table
  for (const s of selects) {
    for (const r of s.refs) {
      if (r.qualifier) {
        // A column of a CTE or subquery is covered by the select that computes it
        if (!sourceOf(s, r.qualifier)) problems.add('unattributed_column');
        continue;
      }
      if (s.sources.length === 1) {
        const only = s.sources[0];
        // One base table: `analyzeSql` has it
        if (only.table || (only.outputs && readThrough(only.outputs, r.name))) continue;
      }
      const owner = ownerOf(s, r.name, (key) => knows(byKey.get(lc(key)), r.name), (key) => byKey.get(lc(key))?.columns.has(lc(r.name)) ?? false);
      if (owner === 'covered') continue;
      if (owner === null) problems.add('unattributed_column');
      else add(owner, r.name);
    }
  }

  const all = [...byKey.entries()]
    .sort((a, b) => byText(a[0], b[0]))
    .map(([key, t]) => {
      const at = t.schema ? { schema: t.schema, table: t.table } : datasetTable(t.datasets[0]?.fragment);
      const reference: VerifiedQueryTable = {
        catalogKey: at && catalogKeyOf(at),
        schema: t.schema,
        table: t.table,
        ...(databases.has(key) ? { databases: sorted(databases.get(key)!) } : {}),
        datasets: sorted(t.datasets.map((d) => d.name)),
      };
      return { key, t, reference };
    });
  return {
    problems: sorted(problems),
    references: {
      tables: all.map(({ reference }) => reference),
      columns: all.flatMap(({ key, t, reference }) =>
        [...t.columns.entries()]
          .sort((a, b) => byText(a[0], b[0]))
          .map(([name, column]) => ({
            ...reference,
            column,
            inModel: knows(t, column),
            ...(qualified.has(`${key}\u0000${name}`) ? { qualified: true as const } : {}),
          })),
      ),
      complete: problems.size === 0,
    },
  };
}

/** The source a qualifier names, in the select or one around it. */
function sourceOf(scope: SelectScope, qualifier: string): SelectSource | null {
  for (let s: SelectScope | null = scope; s; s = s.parent) {
    const found = s.sources.find((src) => src.qualifiers.includes(lc(qualifier)));
    if (found) return found;
  }
  return null;
}

/**
 * The table of an unqualified column where several sources are in reach: the
 * only one known to have it. `covered` when nothing needs adding (a derived
 * source outputs it, or every table that has it already lists it, as after
 * USING). Null when it cannot be told.
 */
function ownerOf(
  scope: SelectScope,
  name: string,
  knows: (table: string) => boolean,
  listed: (table: string) => boolean,
): string | 'covered' | null {
  for (let s: SelectScope | null = scope; s; s = s.parent) {
    const candidates = new Set<string>();
    let output = false;
    let opaque = false;
    let open = false;
    for (const src of s.sources) {
      if (src.table) {
        if (knows(src.table)) candidates.add(src.table);
      } else if (src.outputs?.names.has(lc(name))) {
        output = true;
      } else {
        const tables = [...(src.outputs?.tables ?? [])];
        tables.filter(knows).forEach((t) => candidates.add(t));
        opaque ||= src.outputs?.unknown ?? true;
        open ||= tables.length > 0;
      }
    }
    const [first] = candidates;
    if (first && [...candidates].every(listed)) return 'covered';
    if (candidates.size === 1 && !output && !opaque) return first;
    if (!first && output) return 'covered';
    if (first || opaque || open) return null;
  }
  return null;
}
