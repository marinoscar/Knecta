/**
 * A statement that names a query dataset (#674, docs/research/datasets-from-a-query.md
 * sections 11 and 14.2): Data Agent answers and verified queries. Pure: no
 * I/O, no logging.
 *
 * The model, or the person who writes a verified query, names a query dataset
 * as a relation (`FROM customers c`) and never sees its query. Code makes the
 * name readable: `QueryDatasets.expand` puts one CTE per query dataset the
 * statement names in front of it, `WITH <dataset> AS (<query>) …`, merged with
 * the statement's own CTEs. The stored query passes the rules of a dataset
 * query again at that moment (`checkedDatasetCte`), and the statement that
 * holds it then goes where every statement of its caller goes: the drivers'
 * read-only validator and the read-only path of the engine.
 *
 * What is refused, with a code and never the text of a query (see `expand`):
 * - a statement that declares a CTE with the name of a query dataset (it
 *   would shadow the dataset, or be shadowed by it);
 * - a statement that cannot be read, or reads differently under two lexical
 *   readings;
 * - a statement that reads a relation that is no dataset of the model, or a
 *   query dataset in any form but its accepted name: it is never sent as
 *   written, where the engine would read a table of that name;
 * - a query dataset whose stored query no longer passes the rules, that is on
 *   another connection than the statement, or whose engine runs no dataset
 *   query.
 *
 * A dataset whose query reads several sources (#676) is on no connection: a
 * statement over it runs in DuckDB (`CROSS_SOURCE_ENGINE_CONNECTION`), where
 * the tables of its query are loaded under names of their own. There the
 * statement reads such datasets only, and the same rules hold.
 * A model without a query dataset is not concerned: its statements go as
 * they are.
 *
 * This file also says what the graph, the prompts and the MCP tools may show
 * of a query dataset: its kind and the tables it reads, never the query.
 */
import { ident as identOf, parseSelect, sqlDialectOf, subqueryAst, type SqlDialect } from '../../data-agent/agent/sql/sql-analysis';
import { definitionOf } from '../elements/element-document';
import {
  LexicalDisagreementError,
  crossSourcePlanOf,
  datasetQueryBody,
  datasetQueryReads,
  isReservedName,
  prefixedCrossSourcePlan,
  relationAlias,
  statementTokens,
  type StatementToken,
} from './dataset-query';
import {
  CROSS_SOURCE_ENGINE_CONNECTION,
  checkedDatasetCte,
  datasetQueryDialect,
  isCrossSourceQueryDataset,
  isDatasetQueryNotSupported,
  isDatasetQueryRefused,
  QUERY_NOT_READ_ONLY,
} from './dataset-relation';
import { QUERY_DATASET_NOT_SUPPORTED_YET, formatDatasetSource, isQueryDataset, parseDatasetSource, type SourceRef } from './dataset-source';

/** A source of the model with its engine (`ModelSource` and `RunSource` fit). */
export interface StatementSource extends SourceRef {
  /** Null when the connection no longer exists. */
  dbType?: string | null;
}

/** What may be shown of a query dataset: never its query. */
export interface QueryDatasetView {
  sourceKind: 'query';
  /** The tables the query reads, as `database.schema.table` or `schema.table`; empty when they cannot be told. */
  sourceTables: string[];
}

/** The statement declares a CTE with the name of a query dataset. */
export const DATASET_NAME_REDEFINED = 'DATASET_NAME_REDEFINED';
/** The statement names a query dataset and no grammar reads it, so the dataset cannot be supplied. */
export const STATEMENT_NOT_READ = 'STATEMENT_NOT_READ';
/**
 * The statement uses the name of a query dataset in a form that is not the
 * plain relation after FROM or JOIN (ONLY, brackets, another letter case in
 * quotes, a table function, a sample, a column or an alias of that name), or
 * its two readings do not agree on where the dataset is read.
 */
export const DATASET_REFERENCE_NOT_SUPPORTED = 'DATASET_REFERENCE_NOT_SUPPORTED';
/**
 * A statement of a model with a query dataset reads a relation that is no
 * dataset of the model: a table, or a function after FROM. Such a statement
 * reads datasets only, so that no table with the name of a query dataset is
 * reachable through it.
 */
export const TABLE_NOT_A_DATASET = 'TABLE_NOT_A_DATASET';
/** The statement ran with the query of the dataset in front, and the database refused that query. */
export const QUERY_DATASET_FAILS = 'QUERY_DATASET_FAILS';
/** The query dataset is on another connection than the statement. */
export const QUERY_DATASET_OTHER_CONNECTION = 'QUERY_DATASET_OTHER_CONNECTION';
/**
 * A table of a query over several sources has more rows than may be read
 * (#676): nothing ran, and no answer is given from part of the rows.
 */
export const QUERY_DATASET_INPUT_TOO_LARGE = 'QUERY_DATASET_INPUT_TOO_LARGE';
/** The engine of the connection runs no dataset query. */
export const QUERY_DATASET_ENGINE_NOT_SUPPORTED = 'QUERY_DATASET_ENGINE_NOT_SUPPORTED';

export type StatementRefusalCode =
  | typeof DATASET_NAME_REDEFINED
  | typeof STATEMENT_NOT_READ
  | typeof DATASET_REFERENCE_NOT_SUPPORTED
  | typeof TABLE_NOT_A_DATASET
  | typeof QUERY_DATASET_FAILS
  | typeof QUERY_NOT_READ_ONLY
  | typeof QUERY_DATASET_NOT_SUPPORTED_YET
  | typeof QUERY_DATASET_OTHER_CONNECTION
  | typeof QUERY_DATASET_INPUT_TOO_LARGE
  | typeof QUERY_DATASET_ENGINE_NOT_SUPPORTED;

export type ExpandedStatement =
  | {
      ok: true;
      /** The statement to send: the one given when it names no query dataset. */
      sql: string;
      /** The query datasets whose query was put in front, in model order. */
      datasets: string[];
      /** Where the parts of `sql` come from; only when a query was put in front. */
      layout?: StatementLayout;
      /**
       * #676, a statement that runs in DuckDB: the datasets whose tables have to be
       * loaded first, each with the prefix its tables have in `sql`. Not listed with
       * the fields.
       */
      engineParts?: Array<{ dataset: string; prefix: string }>;
    }
  | {
      ok: false;
      code: StatementRefusalCode;
      /** The author of the statement can write it differently; false when the dataset itself cannot be read. */
      repairable: boolean;
      /** The query datasets the refusal is about. */
      datasets: string[];
      /** Codes of the rules a stored query breaks; never its text. */
      problemCodes: string[];
      /** A sentence with dataset names and codes only. */
      message: string;
    };

/**
 * The parts of a statement that was sent with dataset queries in front, as
 * offsets: what of it the author wrote, and what is the query of a dataset.
 * It lets an error position of the database be told apart and counted in the
 * statement as written. Offsets only, never text.
 */
export interface StatementLayout {
  /** Parts of the sent text copied from the statement as written: `sent` and `written` are where each starts. */
  written: Array<{ sent: number; written: number; length: number }>;
  /** The text of each dataset query inside the sent text (`end` exclusive). */
  queries: Array<{ dataset: string; start: number; end: number }>;
}

/** Where a statement runs. */
export interface StatementTarget {
  connectionId: string;
  databaseName?: string | null;
}

const lc = (s: string) => s.trim().toLowerCase();
const list = (names: readonly string[]) => names.map((n) => `"${n}"`).join(', ');

/**
 * What the graph and the tools show of a dataset whose source is a query;
 * null for a table dataset. The tables are read from the query with the
 * grammar of its source, and left empty when that cannot be done.
 */
export function queryDatasetView(dataset: unknown, sources: readonly StatementSource[] = []): QueryDatasetView | null {
  if (!isQueryDataset(dataset, sources)) return null;
  const parsed = parseDatasetSource(dataset, sources);
  if (parsed.kind !== 'query') return null;
  const own = sources.filter((s) => parsed.sourceKeys.includes(s.key));
  const dialect = datasetQueryDialect(own[0]?.dbType ?? sources[0]?.dbType) ?? 'postgresql';
  let tables: string[] = [];
  try {
    // Over several sources (#676) the query is read as DuckDB reads it, each table under its source
    const reads =
      parsed.engine === 'duckdb'
        ? datasetQueryReads(parsed.sql, 'duckdb', sources, { maxQueryLength: Number.MAX_SAFE_INTEGER, sourceKeys: parsed.sourceKeys, crossSource: true })
        : datasetQueryReads(parsed.sql, dialect, sources, { maxQueryLength: Number.MAX_SAFE_INTEGER });
    tables = reads.map((r) => formatDatasetSource({ database: r.database, schema: r.schema, table: r.table }));
  } catch {
    tables = [];
  }
  return { sourceKind: 'query', sourceTables: [...new Set(tables)] };
}

/** A dataset of the document without its `source`: what a graph node, a prompt or a tool may hold of a query dataset. */
export function withoutDatasetQuery<T extends object>(dataset: T): Omit<T, 'source'> {
  const { source: _source, ...rest } = dataset as T & { source?: unknown };
  return rest;
}

/**
 * The name a statement writes for a query dataset, and the name of the CTE
 * that is put in front of the statement: one function for both, so a prompt
 * shows exactly what the CTE answers to. Bare when it is a plain identifier
 * that is no reserved word of the engine, else quoted the way the engine
 * quotes.
 */
export function datasetRelationName(name: string, databaseType?: string | null): string {
  return relationAlias(name, datasetQueryDialect(databaseType) ?? sqlDialectOf(databaseType) ?? 'postgresql');
}

/**
 * How the engine compares two names. PostgreSQL folds a bare name to lower
 * case and Snowflake to upper case, and both keep a quoted name as written;
 * DuckDB compares without case, quoted or not. An engine no dataset query
 * runs on is compared without case.
 */
function nameKey(text: string, quoted: boolean, dialect: SqlDialect): string {
  if (dialect === 'postgresql') return quoted ? text : text.toLowerCase();
  if (dialect === 'snowflake') return quoted ? text : text.toUpperCase();
  return text.toLowerCase();
}

/** PostgreSQL keeps the first 63 bytes of a name: two names with the same ones are one name to it. */
function loose(text: string, dialect: SqlDialect): string {
  const lower = text.toLowerCase();
  return dialect === 'postgresql' ? Buffer.from(lower, 'utf8').subarray(0, 63).toString('latin1') : lower;
}

/** The text inside a quoted identifier. */
function unquoted(raw: string): string {
  const close = raw[0] === '[' ? ']' : raw[0];
  return raw.slice(1, -1).split(close + close).join(close);
}

/** One name of a relation as the statement writes it. */
interface NamePart {
  text: string;
  quoted: boolean;
}

/** A relation the tokens of a statement place after FROM or JOIN. */
interface RelationToken {
  /** `database.schema.table`, as many parts as are written. */
  parts: NamePart[];
  /** ONLY, LATERAL or TABLE in front of it. */
  modifier: string | null;
  /** Inside brackets that are no subquery: `FROM (a JOIN b …)`, `FROM (a)`. */
  bracketed: boolean;
  /** Followed by an opening bracket: a function after FROM. */
  fn: boolean;
  /** The string that is the first argument of that function: `IDENTIFIER('name')` reads the table it names. */
  argument: string | null;
}

/** What the tokens alone say; the second reading of a statement. */
interface TokenReading {
  relations: RelationToken[];
  /** The names declared as CTEs. */
  ctes: NamePart[];
  leadingWith: { start: number; end: number } | null;
  /** Where the first token starts. */
  start: number;
}

const isWord = (t: StatementToken | undefined, ...words: string[]): boolean => !!t && t.type === 'word' && words.includes(t.value.toUpperCase());
const isName = (t: StatementToken | undefined): boolean => !!t && (t.type === 'word' || t.type === 'quoted_identifier');

/** Functions whose brackets hold a FROM that is no FROM clause: `EXTRACT(year FROM d)`, `TRIM(BOTH 'x' FROM s)`. */
const FROM_INSIDE = ['EXTRACT', 'SUBSTRING', 'TRIM', 'OVERLAY', 'POSITION', 'DATE_PART'];
/** Words that end the FROM list of their level. */
const AFTER_FROM = ['WHERE', 'GROUP', 'HAVING', 'ORDER', 'LIMIT', 'WINDOW', 'UNION', 'INTERSECT', 'EXCEPT', 'MINUS', 'OFFSET', 'FETCH', 'FOR', 'QUALIFY', 'RETURNING'];
/** What follows a WITH that declares no CTE: `WITH ORDINALITY`, `WITH TIME ZONE`, `WITH TIES`. */
const WITH_NO_CTE = ['ORDINALITY', 'TIME', 'TIES', 'LOCAL', 'NO', 'DATA', 'CHECK', 'OFFSET'];

/**
 * The relations and the CTE names of a statement, by its tokens: the name
 * that stands where a relation is expected, which is directly after FROM or
 * JOIN, after ONLY, LATERAL or TABLE there, after a comma of a FROM list, or
 * after an opening bracket there that opens no subquery. A FROM list ends at
 * the next clause of its level; the FROM inside EXTRACT and its like, and IS
 * DISTINCT FROM, start none. A name anywhere else (a column, an alias, a
 * type, a function, a literal) is no relation.
 */
function readTokens(sql: string, all: StatementToken[]): TokenReading {
  interface Level {
    inFrom: boolean;
    expect: boolean;
    bracketed: boolean;
    fromInside: boolean;
    inWith: boolean;
    expectCte: boolean;
    modifier: string | null;
  }
  const level = (over: Partial<Level> = {}): Level => ({ inFrom: false, expect: false, bracketed: false, fromInside: false, inWith: false, expectCte: false, modifier: null, ...over });
  const stack: Level[] = [level()];
  const relations: RelationToken[] = [];
  const ctes: NamePart[] = [];
  const partOf = (t: StatementToken): NamePart => {
    const raw = sql.slice(t.start, t.end);
    return t.type === 'quoted_identifier' ? { text: unquoted(raw), quoted: true } : { text: raw, quoted: false };
  };
  /** `name [ (columns) ] AS [ [NOT] MATERIALIZED ] (`: a CTE of that name. */
  const declaresCte = (i: number): boolean => {
    let at = i + 1;
    if (all[at]?.type === 'open_paren') {
      let depth = 0;
      for (; at < all.length; at += 1) {
        if (all[at].type === 'open_paren') depth += 1;
        else if (all[at].type === 'close_paren' && (depth -= 1) === 0) break;
      }
      at += 1;
    }
    if (!isWord(all[at], 'AS')) return false;
    at += 1;
    if (isWord(all[at], 'NOT')) at += 1;
    if (isWord(all[at], 'MATERIALIZED')) at += 1;
    return all[at]?.type === 'open_paren';
  };

  for (let i = 0; i < all.length; i += 1) {
    const t = all[i];
    const top = stack[stack.length - 1];
    if (t.type === 'open_paren') {
      if (top.expect) {
        const subquery = isWord(all[i + 1], 'SELECT', 'WITH', 'VALUES', 'TABLE');
        top.expect = false;
        top.modifier = null;
        stack.push(subquery ? level() : level({ inFrom: true, expect: true, bracketed: true }));
      } else {
        stack.push(level({ fromInside: isWord(all[i - 1], ...FROM_INSIDE) }));
      }
      continue;
    }
    if (t.type === 'close_paren') {
      if (stack.length > 1) stack.pop();
      continue;
    }
    if (t.type === 'comma') {
      if (top.inFrom) {
        top.expect = true;
        top.modifier = null;
      }
      if (top.inWith) top.expectCte = true;
      continue;
    }
    if (!isName(t)) {
      top.expect = false;
      continue;
    }
    const bare = t.type === 'word';
    if (top.inWith && top.expectCte) {
      if (bare && isWord(t, 'RECURSIVE') && isName(all[i + 1])) continue;
      top.expectCte = false;
      if (declaresCte(i)) {
        ctes.push(partOf(t));
        continue;
      }
    }
    if (top.expect) {
      if (bare && isWord(t, 'ONLY', 'LATERAL', 'TABLE')) {
        top.modifier = t.value.toUpperCase();
        continue;
      }
      // Whatever name stands here is the relation, also one that is a clause word elsewhere (`FROM t, qualify x`)
      if (!(bare && isWord(t, 'SELECT', 'WITH', 'VALUES'))) {
        const parts = [partOf(t)];
        let j = i;
        while (all[j + 1]?.type === 'dot' && isName(all[j + 2])) {
          parts.push(partOf(all[j + 2]));
          j += 2;
        }
        const fn = all[j + 1]?.type === 'open_paren';
        const argument = fn && all[j + 2]?.type === 'string' ? sql.slice(all[j + 2].start, all[j + 2].end) : null;
        relations.push({ parts, modifier: top.modifier, bracketed: top.bracketed, fn, argument });
        top.expect = false;
        top.modifier = null;
        i = j;
        continue;
      }
      top.expect = false;
      top.modifier = null;
    }
    if (!bare) continue;
    if (isWord(t, 'WITH')) {
      if (isName(all[i + 1]) && !isWord(all[i + 1], ...WITH_NO_CTE)) {
        top.inWith = true;
        top.expectCte = true;
      }
    } else if (isWord(t, 'SELECT', 'VALUES')) {
      top.inWith = false;
      top.expectCte = false;
      top.inFrom = false;
    } else if (isWord(t, 'FROM')) {
      const distinctFrom = isWord(all[i - 1], 'DISTINCT') && isWord(all[i - 2], 'IS', 'NOT');
      if (!top.fromInside && !distinctFrom) {
        top.inFrom = true;
        top.expect = true;
      }
    } else if (isWord(t, 'JOIN')) {
      top.inFrom = true;
      top.expect = true;
    } else if (isWord(t, 'TABLE') && isName(all[i + 1]) && !isWord(all[i - 1], 'CREATE', 'ALTER', 'DROP', 'TRUNCATE')) {
      // `TABLE name` stands for `SELECT * FROM name`
      top.expect = true;
      top.modifier = 'TABLE';
    } else if (isWord(t, ...AFTER_FROM)) {
      top.inFrom = false;
    }
  }
  const first = all[0];
  const second = all[1];
  const leadingWith = isWord(first, 'WITH') ? { start: first.start, end: isWord(second, 'RECURSIVE') ? second.end : first.end } : null;
  return { relations, ctes, leadingWith, start: first ? first.start : sql.length };
}

/** A table the grammar places after FROM or JOIN. */
interface ParsedTable {
  name: string;
  qualified: boolean;
  /** Named like a CTE that is visible where the table is read. */
  inCteScope: boolean;
  sampled: boolean;
}

/** What the grammar says; the first reading of a statement. */
interface ParsedReading {
  tables: ParsedTable[];
  /** The CTE names, at every depth. */
  ctes: string[];
  /** FROM items that are neither a table nor a subquery: a function, a bracketed join, values. */
  others: number;
  hasLeadingWith: boolean;
}

/**
 * The tables and CTEs of a parsed statement, at every depth. A CTE is
 * visible in the statement it leads and in the CTEs after it, and in itself
 * only when the list is recursive: a table of that name read anywhere else
 * is a table of the database.
 */
function readParsed(root: unknown, nameOf: (name: string) => string = (name) => name): ParsedReading {
  const out: ParsedReading = { tables: [], ctes: [], others: 0, hasLeadingWith: false };
  const ident = (node: unknown): string | null => {
    const name = identOf(node);
    return name === null ? null : nameOf(name);
  };
  const seen = new Set<unknown>();
  const walk = (node: any, scope: ReadonlySet<string>): void => {
    if (!node || typeof node !== 'object' || seen.has(node)) return;
    seen.add(node);
    if (Array.isArray(node)) {
      for (const child of node) walk(child, scope);
      return;
    }
    let inner = scope;
    const declared: any[] = Array.isArray(node.with) ? node.with : Array.isArray(node.with?.value) ? node.with.value : [];
    if (declared.length > 0) {
      const recursive = declared.some((cte) => cte?.recursive) || !!node.with?.recursive;
      const visible = new Set(scope);
      for (const cte of declared) {
        const name = ident(cte?.name);
        if (name) out.ctes.push(name);
        if (name && recursive) visible.add(name.toLowerCase());
        walk(cte, new Set(visible));
        if (name) visible.add(name.toLowerCase());
      }
      inner = visible;
    }
    if (Array.isArray(node.from)) {
      for (const item of node.from) {
        if (!item || typeof item !== 'object') continue;
        const table = item.expr ? null : ident(item.table);
        if (table) {
          const qualified = !!ident(item.db) || !!ident(item.schema);
          out.tables.push({ name: table, qualified, inCteScope: !qualified && inner.has(table.toLowerCase()), sampled: !!item.tablesample });
        } else if (!(item.expr && (subqueryAst(item.expr) || item.expr.type === 'values')) && item.type !== 'dual') {
          out.others += 1;
        }
        walk(item, inner);
      }
    }
    for (const [key, value] of Object.entries(node)) {
      if (key !== 'with' && key !== 'from') walk(value, inner);
    }
    if (node.from && !Array.isArray(node.from)) walk(node.from, inner);
  };
  walk(root, new Set());
  const top = (root as { with?: unknown } | null)?.with;
  out.hasLeadingWith = Array.isArray(top) ? top.length > 0 : !!top;
  return out;
}

/** A table dataset as a statement may read it. */
interface DatasetTable {
  dataset: string;
  connectionId: string | null;
  database: string | null;
  schema: string;
  table: string;
}

/**
 * The query datasets of one semantic model, for the statements of an answer
 * or a verified query. Built from the stored document on every use: nothing of
 * a query is kept anywhere else.
 */
export class QueryDatasets {
  private readonly byName = new Map<string, { name: string; dataset: unknown }>();
  /** The tables of the table datasets: what a statement of this model may read beside the query datasets. */
  private readonly tables: DatasetTable[] = [];
  private readonly all: unknown[];

  constructor(
    model: unknown,
    private readonly sources: readonly StatementSource[],
  ) {
    const datasets = definitionOf(model)?.datasets;
    this.all = Array.isArray(datasets) ? datasets : [];
    for (const d of Array.isArray(datasets) ? datasets : []) {
      if (typeof d?.name !== 'string' || !d.name.trim()) continue;
      if (isQueryDataset(d, sources)) {
        this.byName.set(lc(d.name), { name: d.name, dataset: d });
        continue;
      }
      const parsed = parseDatasetSource(d, sources);
      if (parsed.kind === 'table') {
        this.tables.push({ dataset: d.name, connectionId: parsed.connectionId, database: parsed.database, schema: parsed.schema, table: parsed.table });
      }
    }
  }

  /** The names of the query datasets, in model order. */
  get names(): string[] {
    return [...this.byName.values()].map((d) => d.name);
  }

  get isEmpty(): boolean {
    return this.byName.size === 0;
  }

  has(name: string): boolean {
    return this.byName.has(lc(name));
  }

  /** What may be shown of a query dataset; null for another name. */
  view(name: string): QueryDatasetView | null {
    const entry = this.byName.get(lc(name));
    return entry ? queryDatasetView(entry.dataset, this.sources) : null;
  }

  /** The stored dataset and the sources of the model, for a dataset whose query reads several sources (#676); null for another. */
  crossSourceOf(name: string): { dataset: unknown; sources: readonly StatementSource[]; datasets: unknown[] } | null {
    const entry = this.byName.get(lc(name));
    if (!entry || !isCrossSourceQueryDataset(entry.dataset, this.sources)) return null;
    return { dataset: entry.dataset, sources: this.sources, datasets: this.all };
  }

  /** The source key of a query dataset over one source; null over several, or when it cannot be told. */
  sourceKeyOf(name: string): string | null {
    const entry = this.byName.get(lc(name));
    if (!entry) return null;
    const parsed = parseDatasetSource(entry.dataset, this.sources);
    return parsed.kind === 'query' && parsed.sourceKeys.length === 1 ? parsed.sourceKeys[0] : null;
  }

  /**
   * The statement as it is sent to `target`: with the query of every query
   * dataset it reads in front. Decided again on every call: the stored
   * queries are checked at this moment, and a refusal sends nothing. A model
   * without a query dataset is not looked at: its statements go as they are.
   *
   * For a model with one, a statement is sent only when all of this holds:
   * 1. every lexical reading of the text gives the same tokens (strings with
   *    and without backslash escapes, and what else the read-only validator
   *    varies), so no reading hides a name in a string or a comment;
   * 2. the grammar reads the whole statement;
   * 3. every relation it reads is a table of a table dataset on the
   *    connection of the statement, a query dataset in its accepted name
   *    form (what `datasetRelationName` prints, as the engine compares
   *    names), a CTE the statement declares, or a derived table. A table
   *    that is no dataset, a function after FROM, or the name of a query
   *    dataset in any other form (a schema in front, ONLY, brackets, a
   *    sample, other quoting or letter case, a longer spelling the engine
   *    would cut to the name) is refused;
   * 4. the tokens that stand where a relation stands (after FROM or JOIN, in
   *    a FROM list) are the relations the grammar found: a relation only one
   *    reading sees is refused.
   * A name of a dataset in the place of a column, an alias, a type, a
   * function or a literal is none of this and changes nothing. So a statement
   * that is sent reads datasets only, and a table that has the name of a
   * query dataset is not reachable through it.
   */
  expand(sql: string, target: StatementTarget): ExpandedStatement {
    if (this.isEmpty || typeof sql !== 'string') return { ok: true, sql, datasets: [] };
    const refuse = (code: StatementRefusalCode, repairable: boolean, datasets: string[], message: string, problemCodes: string[] = []): ExpandedStatement => ({
      ok: false,
      code,
      repairable,
      datasets,
      problemCodes,
      message,
    });
    const inModelOrder = (names: Iterable<string>) => {
      const set = new Set(names);
      return this.names.filter((n) => set.has(n));
    };

    // #676: the statement runs in DuckDB, over datasets whose query reads several sources
    const inEngine = target.connectionId === CROSS_SOURCE_ENGINE_CONNECTION;
    const at = this.sources.filter((s) => s.connectionId === target.connectionId);
    const database = (target.databaseName ?? '').trim();
    const here = at.filter((s) => !s.databaseName || !database || lc(s.databaseName) === lc(database));
    const engine = inEngine ? 'duckdb' : ((here[0] ?? at[0])?.dbType ?? null);
    // The grammar of the connection the statement runs on; one the parser lacks is read as PostgreSQL to find names only
    const dialect = sqlDialectOf(engine) ?? 'postgresql';
    const queryDialect = inEngine ? 'duckdb' : datasetQueryDialect(engine);
    const aliasDialect = queryDialect ?? dialect;
    const plainName = (name: string) => `\`${relationAlias(name, aliasDialect)}\``;
    const howToRead = `Read a dataset that is a table by its table, and ${this.names.length === 1 ? 'the dataset' : 'each of the datasets'} ${this.names
      .map((n) => `"${n}"`)
      .join(', ')} by exactly ${this.names.map(plainName).join(', ')} directly after FROM or JOIN.`;

    // 1. One lexical reading
    let all: StatementToken[];
    try {
      all = statementTokens(sql, dialect);
    } catch (error) {
      return refuse(
        STATEMENT_NOT_READ,
        true,
        [],
        error instanceof LexicalDisagreementError
          ? 'The statement reads differently depending on how a backslash in a string is taken, so it was not sent. ' +
              "Write every string without a backslash escape: no E'…' string, a quote inside a string doubled (''), and no backslash before a quote."
          : 'The statement could not be read (a string, a quoted name or a comment does not end), so it was not sent. Write one plain SELECT.',
      );
    }
    const read = readTokens(sql, all);

    // The names of the query datasets as the engine compares them
    const entries = [...this.byName.values()].map((d) => {
      const alias = relationAlias(d.name, aliasDialect);
      const quoted = alias !== d.name;
      return { name: d.name, loose: loose(d.name, dialect), key: nameKey(d.name, quoted, dialect), reserved: isReservedName(d.name, aliasDialect) };
    });
    const datasetsLike = (text: string) => entries.filter((d) => d.loose === loose(text, dialect));

    // 2. The grammar reads it
    // The grammar does not read a doubled quote inside a quoted name: such a name is given to it under another one
    const standIns = new Map<string, string>();
    let forGrammar = sql;
    for (const t of [...all].reverse()) {
      if (t.type !== 'quoted_identifier') continue;
      const raw = sql.slice(t.start, t.end);
      const inner = unquoted(raw);
      if (raw[0] !== '"' || inner.length === raw.length - 2) continue;
      const standIn = `qds_quoted_name_${standIns.size}_`;
      standIns.set(standIn, inner);
      forGrammar = `${forGrammar.slice(0, t.start)}"${standIn}"${forGrammar.slice(t.end)}`;
    }
    const statement = parseSelect(forGrammar, dialect);
    const parsed = statement.parsed ? readParsed(statement.root, (name) => standIns.get(name) ?? name) : null;

    const declared = inModelOrder([...(parsed?.ctes ?? []), ...read.ctes.map((c) => c.text)].flatMap((name) => datasetsLike(name).map((d) => d.name)));
    if (declared.length > 0) {
      return refuse(
        DATASET_NAME_REDEFINED,
        true,
        declared,
        `The statement declares a CTE named ${list(declared)}, which is the name of a dataset. ` +
          'Name the dataset directly after FROM or JOIN and give your own CTEs other names.',
      );
    }

    // 3. Every relation, by the tokens: the form of each is known only there (quotes, ONLY, brackets)
    const last = (r: RelationToken) => r.parts[r.parts.length - 1];
    const written = (r: RelationToken) => r.parts.map((p) => (p.quoted ? `"${p.text}"` : p.text)).join('.');
    const cteKeys = new Set(read.ctes.map((c) => nameKey(c.text, c.quoted, dialect)));
    const tablesHere = this.tables.filter((t) => t.connectionId === target.connectionId);
    const isDatasetTable = (r: RelationToken): boolean => {
      const names = r.parts.map((p) => lc(p.text));
      const table = names[names.length - 1];
      const schema = names.length > 1 ? names[names.length - 2] : null;
      const db = names.length > 2 ? names[names.length - 3] : null;
      if (names.length > 3) return false;
      const found = tablesHere.filter(
        (t) =>
          lc(t.table) === table &&
          (schema === null || lc(t.schema) === schema) &&
          (db === null || (t.database !== null && lc(t.database) === db)) &&
          (!database || !t.database || db !== null || lc(t.database) === lc(database)),
      );
      // Without its schema only when one table of that name is a dataset here
      return schema === null ? new Set(found.map((t) => `${lc(t.database ?? '')}.${lc(t.schema)}`)).size === 1 : found.length > 0;
    };
    /** Per lower-case name, how the grammar saw the tables without a schema: all inside the scope of a CTE of that name, or not. */
    const scoped = new Map<string, { inside: number; outside: number }>();
    for (const t of parsed?.tables ?? []) {
      if (t.qualified) continue;
      const entry = scoped.get(lc(t.name)) ?? { inside: 0, outside: 0 };
      if (t.inCteScope) entry.inside += 1;
      else entry.outside += 1;
      scoped.set(lc(t.name), entry);
    }

    const notSupported = new Set<string>();
    const notDatasets: string[] = [];
    const used = new Set<string>();
    let otherForms = 0;
    for (const r of read.relations) {
      const name = last(r);
      const like = datasetsLike(name.text);
      const plain = r.parts.length === 1 && !r.modifier && !r.bracketed && !r.fn;
      if (plain && cteKeys.has(nameKey(name.text, name.quoted, dialect)) && like.length === 0) {
        const scope = scoped.get(lc(name.text));
        // A CTE read where it is visible; read outside too, the name is a table there
        if (scope && scope.outside === 0) continue;
        notDatasets.push(written(r));
        continue;
      }
      if (r.parts.length > 1 && !r.fn && !r.bracketed && isDatasetTable(r)) continue;
      if (like.length > 0) {
        const exact = like.filter((d) => d.key === nameKey(name.text, name.quoted, dialect) && (name.quoted || !d.reserved));
        if (plain && exact.length === 1) used.add(exact[0].name);
        else for (const d of like) notSupported.add(d.name);
        continue;
      }
      if (r.fn || r.bracketed) {
        otherForms += 1;
        // A table named by a string: the function reads the table of that name
        const byString = r.argument ? entries.filter((d) => r.argument!.toLowerCase().includes(d.name.toLowerCase())) : [];
        if (byString.length > 0) {
          for (const d of byString) notSupported.add(d.name);
          continue;
        }
        if (r.fn) notDatasets.push(`${written(r)}(…)`);
        continue;
      }
      if (!isDatasetTable(r)) notDatasets.push(written(r));
    }

    if (notSupported.size > 0) {
      const names = inModelOrder(notSupported);
      return refuse(
        DATASET_REFERENCE_NOT_SUPPORTED,
        true,
        names,
        `The statement reads ${list(names)} in a form that cannot be read as the dataset, which is read through its own query. ` +
          `Read the dataset by exactly ${names.map(plainName).join(', ')} directly after FROM or JOIN: ` +
          'no schema in front, no ONLY, no brackets around it or around a join, no other quoting or letter case, no table function and no sample. ' +
          'A column of it is written `alias.column`.',
      );
    }
    if (!parsed) {
      const mentioned = inModelOrder(read.relations.flatMap((r) => datasetsLike(last(r).text).map((d) => d.name)));
      return refuse(
        STATEMENT_NOT_READ,
        true,
        mentioned,
        `The statement could not be read, so it was not sent: in this model ${this.names.length === 1 ? 'the dataset' : 'the datasets'} ${list(this.names)} ` +
          `${this.names.length === 1 ? 'is' : 'are'} read through ${this.names.length === 1 ? 'its' : 'their'} own query, and every relation of a statement must be recognised. ` +
          `Write one plain SELECT, with any WITH clause at its start. ${howToRead}`,
      );
    }

    // 4. Both readings find the same relations
    const count = (names: string[]) => {
      const counts = new Map<string, number>();
      for (const n of names) counts.set(n, (counts.get(n) ?? 0) + 1);
      return counts;
    };
    const byTokens = count(read.relations.filter((r) => !r.fn).map((r) => `${r.parts.length > 1 ? 'q' : 'u'}:${lc(last(r).text)}`));
    const byGrammar = count(parsed.tables.map((t) => `${t.qualified ? 'q' : 'u'}:${lc(t.name)}`));
    const differing = [...new Set([...byTokens.keys(), ...byGrammar.keys()])].filter((k) => byTokens.get(k) !== byGrammar.get(k));
    if (differing.length > 0 || otherForms > 0 || parsed.others > 0 || parsed.tables.some((t) => t.sampled && datasetsLike(t.name).length > 0)) {
      const names = inModelOrder([
        ...differing.flatMap((k) => datasetsLike(k.slice(2)).map((d) => d.name)),
        ...parsed.tables.filter((t) => t.sampled).flatMap((t) => datasetsLike(t.name).map((d) => d.name)),
      ]);
      if (names.length > 0) {
        return refuse(
          DATASET_REFERENCE_NOT_SUPPORTED,
          true,
          names,
          `The statement uses the name ${list(names)} where a relation stands, in a form that cannot be read as the dataset, which is read through its own query. ` +
            `Read the dataset by exactly ${names.map(plainName).join(', ')} directly after FROM or JOIN: ` +
            'no schema in front, no ONLY, no brackets around it or around a join, no other quoting or letter case, no table function and no sample.',
        );
      }
      if (notDatasets.length === 0) {
        return refuse(
          STATEMENT_NOT_READ,
          true,
          [],
          'The relations of the statement could not be read for certain, so it was not sent. ' +
            `Write each table directly after FROM or JOIN, as \`schema.table\`: no brackets around a join, no ONLY, no function after FROM. ${howToRead}`,
        );
      }
    }
    if (notDatasets.length > 0) {
      const tables = [...new Set(notDatasets)];
      return refuse(
        TABLE_NOT_A_DATASET,
        true,
        [],
        `The statement reads ${tables.map((t) => `\`${t}\``).join(', ')}, which is not a dataset. A statement reads datasets only. ${howToRead}`,
      );
    }
    if (parsed.hasLeadingWith !== !!read.leadingWith) {
      // A WITH that does not lead the text (inside brackets): nothing is merged on a guess
      return refuse(
        STATEMENT_NOT_READ,
        true,
        inModelOrder(used),
        'The WITH clause of the statement does not start it, so it was not sent. Write one SELECT, with any WITH clause at its start.',
      );
    }
    const usedNames = inModelOrder(used);
    if (usedNames.length === 0) return { ok: true, sql, datasets: [] };

    const ctes: Array<{ dataset: string; text: string; queryStart: number }> = [];
    const engineParts: Array<{ dataset: string; prefix: string }> = [];
    for (const name of usedNames) {
      const { dataset } = this.byName.get(lc(name))!;
      const parsed = parseDatasetSource(dataset, this.sources);
      if (parsed.kind !== 'query') continue;
      if (parsed.sourceKeys.length > 1) {
        if (!inEngine) {
          return refuse(
            QUERY_DATASET_OTHER_CONNECTION,
            false,
            [name],
            `The dataset "${name}" is read through a query over several connections, which runs on none of them alone: not on the one this statement runs on.`,
          );
        }
        try {
          // The rules again, at this moment; a query that no longer passes them throws
          checkedDatasetCte({ dataset, sources: this.sources, inDuckDb: true }, 'duckdb', name);
        } catch (error) {
          if (isDatasetQueryRefused(error)) {
            return refuse(
              QUERY_NOT_READ_ONLY,
              false,
              [name],
              `The query of the dataset "${name}" no longer passes the read-only rules (${error.problemCodes.join(', ') || 'not readable'}), so nothing was run.`,
              error.problemCodes,
            );
          }
          if (isDatasetQueryNotSupported(error)) {
            return refuse(QUERY_DATASET_NOT_SUPPORTED_YET, false, [name], `The dataset "${name}" is a query over several connections that cannot be placed, so nothing was run.`);
          }
          throw error;
        }
        const plan = crossSourcePlanOf(parsed.sql, this.sources, parsed.sourceKeys);
        if (!plan) return refuse(QUERY_NOT_READ_ONLY, false, [name], `The query of the dataset "${name}" no longer passes the read-only rules (not readable), so nothing was run.`);
        // Its tables under names of their own: two datasets of one statement never share one
        const prefix = `kq${engineParts.length}_`;
        engineParts.push({ dataset: name, prefix });
        const head = `${relationAlias(name, 'duckdb')} AS (\n`;
        ctes.push({ dataset: name, text: `${head}${datasetQueryBody(prefixedCrossSourcePlan(plan, prefix).sql, 'duckdb')}\n)`, queryStart: head.length });
        continue;
      }
      const source = this.sources.find((s) => s.key === parsed.sourceKeys[0]);
      if (!source || !here.some((s) => s.key === source.key)) {
        return refuse(
          QUERY_DATASET_OTHER_CONNECTION,
          false,
          [name],
          `The dataset "${name}" is read through a query on another connection than the one this statement runs on.`,
        );
      }
      if (!queryDialect) {
        return refuse(QUERY_DATASET_ENGINE_NOT_SUPPORTED, false, [name], `The dataset "${name}" is read through a query, which this kind of connection does not run.`);
      }
      try {
        const cte = checkedDatasetCte({ dataset, sources: this.sources }, queryDialect, name);
        // `<name> AS (` and a line break stand before the query, a line break and `)` after it
        if (cte) ctes.push({ dataset: name, text: cte, queryStart: `${relationAlias(name, queryDialect)} AS (\n`.length });
      } catch (error) {
        if (isDatasetQueryRefused(error)) {
          return refuse(
            QUERY_NOT_READ_ONLY,
            false,
            [name],
            `The query of the dataset "${name}" no longer passes the read-only rules (${error.problemCodes.join(', ') || 'not readable'}), so nothing was run.`,
            error.problemCodes,
          );
        }
        if (isDatasetQueryNotSupported(error)) {
          return refuse(QUERY_DATASET_NOT_SUPPORTED_YET, false, [name], `The dataset "${name}" is a query over several connections, which is not read yet.`);
        }
        throw error;
      }
    }
    if (ctes.length === 0) return { ok: true, sql, datasets: [] };

    // The query of a dataset stands on lines of its own: no line of the sent text holds both a query and what the author wrote
    const own = read.leadingWith;
    const head = own ? `${sql.slice(own.start, own.end)} ` : 'WITH ';
    const rest = own ? own.end : read.start;
    let text = head;
    const layout: StatementLayout = { written: own ? [{ sent: 0, written: own.start, length: own.end - own.start }] : [], queries: [] };
    ctes.forEach((cte, i) => {
      layout.queries.push({ dataset: cte.dataset, start: text.length + cte.queryStart, end: text.length + cte.text.length - 2 });
      text += cte.text + (i < ctes.length - 1 ? ',\n' : own ? ',' : '\n');
    });
    layout.written.push({ sent: text.length, written: rest, length: sql.length - rest });
    const expanded: ExpandedStatement = { ok: true, sql: text + sql.slice(rest), datasets: usedNames };
    // Not listed with the fields: offsets for `locateInStatement`, which nothing stores or prints
    Object.defineProperty(expanded, 'layout', { value: layout, enumerable: false });
    if (engineParts.length > 0) Object.defineProperty(expanded, 'engineParts', { value: engineParts, enumerable: false });
    return expanded;
  }
}

/** Where an error of a sent statement lies: in what its author wrote, in the query of a dataset, or it cannot be told. */
export type StatementLocation =
  | { in: 'written'; line: number; column?: number; offset?: number }
  | { in: 'query'; dataset: string }
  | { in: 'unknown' };

const lineOf = (text: string, offset: number): { line: number; column: number } => {
  const before = text.slice(0, offset);
  const lastBreak = before.lastIndexOf('\n');
  return { line: before.split('\n').length, column: offset - lastBreak };
};

/**
 * Tells what a place in the sent text belongs to. `position` is the offset
 * of a character from 0, `line` a line from 1 (when the engine gives no
 * more). A place in the statement as written is counted there, from line 1
 * of that statement. A place on the name or the brackets that code wrote, or
 * no place at all, is unknown: nothing is guessed.
 */
export function locateInStatement(layout: StatementLayout | undefined, sent: string, written: string, at: { position?: number; line?: number }): StatementLocation {
  if (!layout) return { in: 'unknown' };
  if (typeof at.position === 'number' && at.position >= 0 && at.position <= sent.length) {
    const position = at.position;
    const query = layout.queries.find((q) => position >= q.start && position < q.end);
    if (query) return { in: 'query', dataset: query.dataset };
    const part = layout.written.find((w) => position >= w.sent && position < w.sent + w.length);
    if (!part) return { in: 'unknown' };
    const offset = part.written + (position - part.sent);
    return { in: 'written', offset, ...lineOf(written, offset) };
  }
  if (typeof at.line === 'number' && at.line >= 1) {
    const lines = sent.split('\n');
    if (at.line > lines.length) return { in: 'unknown' };
    const start = lines.slice(0, at.line - 1).reduce((sum, l) => sum + l.length + 1, 0);
    const end = start + lines[at.line - 1].length;
    // The query of a dataset stands on lines of its own
    const query = layout.queries.find((q) => start >= q.start && start < q.end);
    if (query) return { in: 'query', dataset: query.dataset };
    const part = layout.written.find((w) => w.length > 0 && w.sent <= end && w.sent + w.length > start);
    if (!part) return { in: 'unknown' };
    return { in: 'written', line: lineOf(written, part.written + Math.max(0, start - part.sent)).line };
  }
  return { in: 'unknown' };
}

/**
 * A statement that names a query dataset was refused before anything was sent, or the database refused the query of
 * the dataset (`QUERY_DATASET_FAILS`). Holds codes and names, never a query.
 */
export class DatasetStatementRefusedError extends Error {
  readonly code: StatementRefusalCode;
  readonly datasets: string[];
  readonly problemCodes: string[];
  /** #676: the table of a query over several sources that the refusal is about: its source key and name, never a value. */
  readonly input?: { sourceKey: string; table: string };
  constructor(
    refusal: Pick<Extract<ExpandedStatement, { ok: false }>, 'message' | 'code' | 'datasets' | 'problemCodes'> & { input?: { sourceKey: string; table: string } },
  ) {
    super(refusal.message);
    this.name = 'DatasetStatementRefusedError';
    this.code = refusal.code;
    this.datasets = refusal.datasets;
    this.problemCodes = refusal.problemCodes;
    if (refusal.input) this.input = { ...refusal.input };
  }
}

export const isDatasetStatementRefused = (error: unknown): error is DatasetStatementRefusedError =>
  (error as { name?: string } | null)?.name === 'DatasetStatementRefusedError';
