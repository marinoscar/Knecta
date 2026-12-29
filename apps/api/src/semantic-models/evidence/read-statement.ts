/**
 * One parse of one statement (#1346): its SELECTs, what each reads, and the
 * vocabulary column behind a column reference, through CTEs and derived
 * tables. The extractors (`extract/`) all read this and never the text.
 *
 * It differs from the analysis of the Data Agent (`common/sql/sql-analysis.ts`,
 * whose grammar and token readings it uses) in what a column resolves to: a
 * column of the selected tables, known from the vocabulary, also when the
 * statement does not say of which table it is. What cannot be told for
 * certain resolves to nothing.
 *
 * Pure: no I/O and no logging, and no result or error holds text of a
 * statement that failed.
 */
import {
  bracketedItems,
  collectColumnRefs,
  groupByNodes,
  ident,
  isColumnRef,
  isSelect,
  isSetOperand,
  parseSelect,
  readStatement,
  splitAnd,
  subqueryAst,
  type SqlDialect,
} from '../../common/sql/sql-analysis';
import { DOUBLE_QUOTED_STRINGS, nestsTooDeep, queryOfStatement, sqlFingerprint, withoutComments, writtenNames } from '../../common/sql/sql-text';
import { AGGREGATE_FUNCTIONS } from '../agent/metrics/metric-expression';
import type { EvidenceVocabulary, VocabularyColumn, VocabularyTable } from './vocabulary';

/** Characters; a longer statement is counted `too_long`. */
export const MAX_STATEMENT_LENGTH = 50_000;

export const STATEMENT_FAILURES = ['parse_failed', 'not_a_query', 'too_long', 'no_known_table'] as const;
/** Why a statement gives no claim. */
export type StatementFailure = (typeof STATEMENT_FAILURES)[number];

export interface StatementContext {
  dialect: SqlDialect;
  /** Where a name without a schema or a database is looked up first. */
  defaultDatabase?: string | null;
  defaultSchema?: string | null;
}

/** The column of the vocabulary behind a reference. */
export interface TracedColumn {
  table: VocabularyTable;
  column: VocabularyColumn;
  /** It came through a query that groups, removes duplicates, limits or joins rows of several queries: a sum over it is not a sum over the table. */
  regrouped: boolean;
}

interface Output {
  /** Lower-case output name → column, null when it is computed or ambiguous. */
  columns: Map<string, TracedColumn | null>;
  order: string[];
  /** The sources a `*` passes on. */
  stars: StatementSource[];
  regrouped: boolean;
  /** The queries it comes from; several for a set operation. */
  selects: SelectReading[];
}

/** Something a SELECT reads: a table (null when it is not in the vocabulary), or the output of a query (null when it cannot be read). */
export type StatementSource =
  | { kind: 'table'; qualifiers: string[]; table: VocabularyTable | null }
  | { kind: 'derived'; qualifiers: string[]; output: Output | null };

export interface SelectReading {
  ast: any;
  sources: StatementSource[];
  /** The conditions that are joined by AND: those of every ON, then those of WHERE. */
  conditions: any[];
  /** Those of the ON of an outer join: they choose what is joined, and remove no row. */
  outer: Set<any>;
  /** `USING (column)`: the source it brings in, and those before it. */
  usings: Array<{ column: string; right: StatementSource; left: StatementSource[] }>;
  parent: SelectReading | null;
}

export interface ResolvedColumn {
  source: StatementSource;
  /** Null when it is a computed column of a derived table. */
  traced: TracedColumn | null;
}

export interface StatementReading {
  /** SHA-256 with every literal replaced. */
  fingerprint: string;
  selects: SelectReading[];
  /** Every table of the vocabulary that the statement reads. */
  tables: VocabularyTable[];
  /** Whether a label was written as a name, not only as a text in quotes. */
  isName(label: string): boolean;
  /** The column reference a node is, or null: on some engines the grammar takes a quoted name for a string. */
  columnRef(node: any): any | null;
  resolve(select: SelectReading, ref: any): ResolvedColumn | null;
  /** The column in the only one of some sources that has it. */
  resolveIn(sources: StatementSource[], column: string): ResolvedColumn | null;
}

export type StatementResult = { parsed: true; statement: StatementReading } | { parsed: false; reason: StatementFailure };

const failed = (reason: StatementFailure): StatementResult => ({ parsed: false, reason });

/** Read one statement, once. `CREATE … AS <query>` and `INSERT … <query>` are read as their query. */
export function readEvidenceStatement(text: string, context: StatementContext, vocabulary: EvidenceVocabulary): StatementResult {
  if (text.length > MAX_STATEMENT_LENGTH) return failed('too_long');
  const { dialect } = context;
  try {
    const sql = queryOfStatement(text, dialect);
    if (sql === null) return failed('not_a_query');
    const fingerprint = sqlFingerprint(sql, dialect);
    if (fingerprint === null || nestsTooDeep(sql, dialect)) return failed('parse_failed');
    const reading = parsed(sql, dialect);
    if (!reading.parsed) return failed(reading.reason);
    const reader = new StatementReader(context, vocabulary);
    reader.query(reading.root, null, new Map());
    if (reader.tables.size === 0) return failed('no_known_table');
    const names = writtenNames(sql, dialect);
    return {
      parsed: true,
      statement: {
        fingerprint,
        selects: reader.selects,
        tables: [...reader.tables],
        isName: (label) => names.has(label.toLowerCase()),
        columnRef: (node) => reader.columnRef(node),
        resolve: (select, ref) => reader.resolve(select, ref),
        resolveIn: (sources, column) => reader.among(sources, column) ?? null,
      },
    };
  } catch {
    // A shape the reader does not know: nothing is claimed from half a reading. The error may hold SQL, so it goes nowhere
    return failed('parse_failed');
  }
}

/**
 * The tree of a query. The tokens and the grammar must agree on the relations,
 * as for any statement Knecta reads. Where only the tokens hold a name for
 * uncertain (they take the `WHERE` of `FROM a WHERE NOT …` for a possible
 * alias), the grammar alone is enough here: nothing runs, and a relation it
 * missed can only leave a claim out.
 */
function parsed(sql: string, dialect: SqlDialect): { parsed: true; root: any } | { parsed: false; reason: StatementFailure } {
  const reading = readStatement(sql, dialect);
  if (reading.state === 'agreed') return { parsed: true, root: reading.root };
  const alone = reading.reason.startsWith('relation_not_named') ? parseSelect(withoutComments(sql, dialect), dialect) : null;
  if (alone?.parsed) return alone;
  return { parsed: false, reason: reading.reason.startsWith('not_a_query') ? 'not_a_query' : 'parse_failed' };
}

const lower = (s: string) => s.toLowerCase();

/** Whether a node aggregates its rows (an aggregate outside a window), not looking into subqueries. */
export function aggregates(node: any): boolean {
  if (!node || typeof node !== 'object' || subqueryAst(node) || node.over) return false;
  if (Array.isArray(node)) return node.some(aggregates);
  if (node.type === 'aggr_func') return true;
  if (node.type === 'function' && AGGREGATE_FUNCTIONS.has(lower(functionName(node) ?? ''))) return true;
  return Object.values(node).some((v) => typeof v === 'object' && aggregates(v));
}

/** The name of a function call, its parts joined by dots; null when it has none. */
export function functionName(node: any): string | null {
  if (typeof node?.name === 'string') return node.name;
  const parts = [ident(node?.name?.schema), ...(Array.isArray(node?.name?.name) ? node.name.name.map(ident) : [])].filter((p): p is string => !!p);
  return parts.length > 0 ? parts.join('.') : null;
}

class StatementReader {
  readonly selects: SelectReading[] = [];
  readonly tables = new Set<VocabularyTable>();

  constructor(
    private readonly context: StatementContext,
    private readonly vocabulary: EvidenceVocabulary,
  ) {}

  columnRef(node: any): any | null {
    if (isColumnRef(node)) return node;
    return node?.type === 'double_quote_string' && !DOUBLE_QUOTED_STRINGS.has(this.context.dialect) ? { type: 'column_ref', table: null, column: node.value } : null;
  }

  // ─── Queries ───

  /** A SELECT with the queries of its set operations. */
  query(ast: any, parent: SelectReading | null, visible: Map<string, Output | null>): Output {
    const ctes = new Map(visible);
    const list: any[] = Array.isArray(ast.with) ? ast.with : (ast.with?.value ?? []);
    const recursive = list.some((c) => c?.recursive) || !!ast.with?.recursive;
    for (const cte of list) {
      const name = ident(cte.name);
      const body = subqueryAst(cte.stmt) ?? subqueryAst(cte);
      if (!name || !body) throw new Error('unsupported CTE');
      // A recursive one reads itself, which is no table
      if (recursive) ctes.set(lower(name), null);
      const output = this.query(body, null, ctes);
      ctes.set(lower(name), Array.isArray(cte.columns) && cte.columns.length > 0 ? renamed(output, cte.columns.map(ident)) : output);
    }

    const outputs = [this.select(ast, parent, ctes)];
    for (const item of fromItems(ast).filter(isSetOperand)) outputs.push(this.query(subqueryAst(item.expr) ?? item.ast, parent, ctes));
    for (let next = ast._next; isSelect(next); next = next._next) {
      outputs.push(this.select(next, parent, ctes));
      for (const item of fromItems(next).filter(isSetOperand)) outputs.push(this.query(subqueryAst(item.expr) ?? item.ast, parent, ctes));
    }
    return outputs.length === 1 ? outputs[0] : union(outputs);
  }

  private select(ast: any, parent: SelectReading | null, ctes: Map<string, Output | null>): Output {
    const reading: SelectReading = { ast, sources: [], conditions: [], outer: new Set(), usings: [], parent };
    this.selects.push(reading);
    this.from(fromItems(ast).filter((i) => !isSetOperand(i)), reading, ctes);
    reading.conditions.push(...splitAnd(ast.where));

    // Subqueries of every other clause see the sources of this SELECT
    for (const [key, value] of Object.entries(ast)) {
      if (key !== 'from' && key !== 'with' && key !== '_next') this.subqueries(value, reading, ctes);
    }
    return this.outputOf(ast, reading);
  }

  private from(items: any[], reading: SelectReading, ctes: Map<string, Output | null>): void {
    for (const item of items) {
      const inner = bracketedItems(item);
      const alias = ident(item.as);
      if (inner && alias) {
        // `(a JOIN b ON …) AS j` hides what is inside
        const own: SelectReading = { ast: {}, sources: [], conditions: [], outer: new Set(), usings: [], parent: reading.parent };
        this.selects.push(own);
        this.from(inner, own, ctes);
        reading.sources.push({ kind: 'derived', qualifiers: [lower(alias)], output: null });
      } else if (inner) {
        this.from(inner, reading, ctes);
      } else {
        const before = [...reading.sources];
        const source = this.source(item, alias, reading, ctes);
        reading.sources.push(source);
        for (const u of Array.isArray(item.using) ? item.using : []) {
          const column = ident(u);
          if (column) reading.usings.push({ column, right: source, left: before });
        }
      }
      if (item.on) {
        const conditions = splitAnd(item.on);
        reading.conditions.push(...conditions);
        if (/\b(LEFT|RIGHT|FULL)\b/i.test(String(item.join ?? ''))) conditions.forEach((c) => reading.outer.add(c));
        this.subqueries(item.on, reading, ctes);
      }
    }
  }

  private source(item: any, alias: string | null, reading: SelectReading, ctes: Map<string, Output | null>): StatementSource {
    const aliases = alias ? [lower(alias)] : [];
    const sub = subqueryAst(item.expr) ?? (isSelect(item.ast) ? item.ast : null);
    // A lateral subquery sees the sources to its left
    if (sub) return { kind: 'derived', qualifiers: aliases, output: this.query(sub, reading, ctes) };
    const name = item.expr ? null : ident(item.table);
    if (!name) {
      this.subqueries(item.expr ?? item, reading, ctes);
      return { kind: 'derived', qualifiers: aliases, output: null };
    }
    const schema = ident(item.schema) ?? ident(item.db);
    const database = ident(item.schema) ? ident(item.db) : null;
    if (!schema && ctes.has(lower(name))) return { kind: 'derived', qualifiers: alias ? aliases : [lower(name)], output: ctes.get(lower(name))! };
    const table = this.vocabulary.resolve({ database, schema: schema ?? null, name }, { database: this.context.defaultDatabase, schema: this.context.defaultSchema });
    if (table) this.tables.add(table);
    return { kind: 'table', qualifiers: alias ? aliases : [lower(name), ...(schema ? [lower(`${schema}.${name}`)] : [])], table };
  }

  private subqueries(node: any, reading: SelectReading, ctes: Map<string, Output | null>): void {
    if (!node || typeof node !== 'object') return;
    const sub = Array.isArray(node) ? null : subqueryAst(node);
    if (sub) {
      this.query(sub, reading, ctes);
      return;
    }
    for (const value of Object.values(node)) if (value && typeof value === 'object') this.subqueries(value, reading, ctes);
  }

  private outputOf(ast: any, reading: SelectReading): Output {
    const items: any[] = Array.isArray(ast.columns) ? ast.columns : ast.columns === '*' ? [{ expr: { type: 'column_ref', column: '*' } }] : [];
    const regrouped =
      groupByNodes(ast).length > 0 ||
      !!(typeof ast.distinct === 'string' ? ast.distinct : ast.distinct?.type) ||
      (ast.limit?.value?.length ?? 0) > 0 ||
      !!ast.limit?.fetch ||
      !!ast.top ||
      items.some((i) => aggregates(i?.expr ?? i));
    const output: Output = { columns: new Map(), order: [], stars: [], regrouped, selects: [reading] };
    for (const item of items) {
      const expr = item?.expr ?? item;
      const ref = this.columnRef(expr);
      if (ref && ident(ref.column) === '*') {
        const qualifier = ident(ref.table);
        output.stars.push(...(qualifier ? reading.sources.filter((s) => s.qualifiers.includes(lower(qualifier))) : reading.sources));
        // The names and the order of the columns after a `*` are not known, so a list of names cannot be laid over them
        continue;
      }
      const name = ident(item?.as) ?? (ref ? ident(ref.column) : null);
      if (!name) {
        output.order.push('');
        continue;
      }
      output.order.push(name);
      const key = lower(name);
      const traced = ref ? this.mark(this.resolve(reading, ref)?.traced ?? null, regrouped) : null;
      output.columns.set(key, output.columns.has(key) ? null : traced);
    }
    return output;
  }

  private mark(traced: TracedColumn | null, regrouped: boolean): TracedColumn | null {
    return traced && regrouped && !traced.regrouped ? { ...traced, regrouped } : traced;
  }

  // ─── Columns ───

  /** The source of a column reference and the table column behind it; null when it is ambiguous or unknown. */
  resolve(select: SelectReading, ref: any): ResolvedColumn | null {
    const column = ident(ref?.column);
    // A path into a value (`a.b.c`, `v:email`) is no column
    if (!column || column === '*' || hasItems(ref.subFields) || hasItems(ref.arrows) || hasItems(ref.array_index) || hasItems(ref.column?.offset)) return null;
    const table = ident(ref.table);
    if (table) {
      const schema = ident(ref.schema) ?? ident(ref.db);
      const qualifier = lower(schema ? `${schema}.${table}` : table);
      for (let s: SelectReading | null = select; s; s = s.parent) {
        const named = s.sources.filter((src) => src.qualifiers.includes(qualifier));
        if (named.length > 1) return null;
        if (named.length === 1) return this.columnIn(named[0], column) ?? null;
      }
      return null;
    }
    for (let s: SelectReading | null = select; s; s = s.parent) {
      const found = this.among(s.sources, column);
      if (found !== undefined) return found;
    }
    return null;
  }

  /** The only source that has the column; null when it cannot be told; undefined when none has it. */
  among(sources: StatementSource[], column: string): ResolvedColumn | null | undefined {
    let found: ResolvedColumn | undefined;
    for (const source of sources) {
      const here = this.columnIn(source, column);
      if (here === null || (here && found)) return null;
      found = here ?? found;
    }
    return found;
  }

  /** Undefined: the source does not have the column. Null: it may, and what it is cannot be told. */
  private columnIn(source: StatementSource, column: string): ResolvedColumn | null | undefined {
    if (source.kind === 'table') {
      if (!source.table) return null;
      const known = source.table.column(column);
      return known ? { source, traced: { table: source.table, column: known, regrouped: false } } : undefined;
    }
    const { output } = source;
    if (!output) return null;
    const own = output.columns.get(lower(column));
    if (own !== undefined) return { source, traced: own };
    const passed = this.among(output.stars, column);
    return passed ? { source, traced: this.mark(passed.traced, output.regrouped) } : passed;
  }
}

const hasItems = (value: unknown): boolean => Array.isArray(value) && value.length > 0;

const fromItems = (ast: any): any[] => (Array.isArray(ast.from) ? ast.from : ast.from ? [ast.from] : []).filter((i: any) => i && typeof i === 'object');

/** A CTE with a list of column names. */
function renamed(output: Output, names: Array<string | null>): Output {
  const columns = new Map<string, TracedColumn | null>();
  names.forEach((name, i) => {
    if (name) columns.set(lower(name), output.stars.length === 0 && output.order[i] ? (output.columns.get(lower(output.order[i])) ?? null) : null);
  });
  return { ...output, columns, order: names.map((n) => n ?? ''), stars: [] };
}

/** The rows of several queries under the names of the first: a column stays traced when each query puts the same one there. */
function union(outputs: Output[]): Output {
  const [first] = outputs;
  const selects = outputs.flatMap((o) => o.selects);
  const tablesOf = (o: Output) => o.stars.map((s) => (s.kind === 'table' ? s.table : null));
  const onlyStar = outputs.every((o) => o.order.length === 0 && o.stars.length === 1);
  if (onlyStar) {
    const table = tablesOf(first)[0];
    const same = !!table && outputs.every((o) => tablesOf(o)[0] === table);
    return { columns: new Map(), order: [], stars: same ? first.stars : [{ kind: 'derived', qualifiers: [], output: null }], regrouped: true, selects };
  }
  const columns = new Map<string, TracedColumn | null>();
  const aligned = outputs.every((o) => o.stars.length === 0 && o.order.length === first.order.length);
  first.order.forEach((name, i) => {
    if (!name) return;
    const at = outputs.map((o) => (aligned && o.order[i] ? o.columns.get(lower(o.order[i])) : null));
    const one = at[0];
    columns.set(lower(name), one && at.every((t) => t?.table === one.table && t.column === one.column) ? { ...one, regrouped: true } : null);
  });
  return { columns, order: first.order, stars: aligned ? [] : [{ kind: 'derived', qualifiers: [], output: null }], regrouped: true, selects };
}

/** The column references of a node, those of a quoted name included, not looking into subqueries. */
export function columnRefsOf(statement: StatementReading, node: any): any[] {
  const refs: any[] = [];
  collectColumnRefs(node, refs);
  const quoted = (n: any): void => {
    if (!n || typeof n !== 'object' || isColumnRef(n) || subqueryAst(n)) return;
    const ref = Array.isArray(n) ? null : statement.columnRef(n);
    if (ref) refs.push(ref);
    else Object.values(n).forEach(quoted);
  };
  quoted(node);
  return refs;
}

/** Words that stand where a column can and name none: the units of a date function and the current date. */
const KEYWORDS: ReadonlySet<string> = new Set([
  ...['year', 'years', 'quarter', 'month', 'months', 'week', 'isoweek', 'day', 'days', 'dayofweek', 'dayofyear', 'hour', 'hours', 'minute', 'minutes', 'second', 'seconds'],
  ...['yy', 'yyyy', 'qtr', 'mm', 'mon', 'wk', 'dd', 'hh', 'mi', 'ss', 'millisecond', 'microsecond', 'epoch', 'dow', 'doy'],
  ...['current_date', 'current_timestamp', 'current_time', 'localtime', 'localtimestamp', 'sysdate', 'systimestamp'],
]);

/** The word a reference is when it names no column of what the SELECT reads, else null. */
export function keywordOf(statement: StatementReading, select: SelectReading, ref: any): string | null {
  const word = isColumnRef(ref) && !ident(ref.table) ? ident(ref.column) : null;
  return word && KEYWORDS.has(lower(word)) && !statement.resolve(select, ref) ? word.toUpperCase() : null;
}

/** What a GROUP BY item names: a column of the inputs, else the item of the select list at that position or with that alias. */
export function groupedColumns(statement: StatementReading, select: SelectReading): TracedColumn[] {
  const items: any[] = Array.isArray(select.ast.columns) ? select.ast.columns : [];
  const out: TracedColumn[] = [];
  for (const node of groupByNodes(select.ast)) {
    let ref = statement.columnRef(node);
    let traced = ref ? (statement.resolve(select, ref)?.traced ?? null) : null;
    if (!traced) {
      const alias = ref && !ident(ref.table) ? ident(ref.column) : null;
      const named = alias ? items.filter((i) => lower(ident(i?.as) ?? '') === lower(alias)) : [];
      const item = node?.type === 'number' ? items[Number(node.value) - 1] : named.length === 1 ? named[0] : null;
      ref = item ? statement.columnRef(item.expr) : null;
      traced = ref ? (statement.resolve(select, ref)?.traced ?? null) : null;
    }
    if (traced) out.push(traced);
  }
  return out;
}
