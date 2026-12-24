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
 * What is refused, with a code and never the text of a query:
 * - a statement that declares a CTE with the name of a query dataset (it
 *   would shadow the dataset, or be shadowed by it);
 * - a statement that names a query dataset and cannot be read;
 * - a statement that uses the name of a query dataset in any form that is not
 *   positively understood (see `expand`): it is never sent as written, where
 *   the engine would read a table of that name;
 * - a query dataset whose stored query no longer passes the rules, that reads
 *   several sources (#676), that is on another connection than the statement,
 *   or whose engine runs no dataset query.
 *
 * This file also says what the graph, the prompts and the MCP tools may show
 * of a query dataset: its kind and the tables it reads, never the query.
 */
import { ident, parseSelect, sqlDialectOf, type SqlDialect } from '../../data-agent/agent/sql/sql-analysis';
import { definitionOf } from '../elements/element-document';
import { datasetQueryReads, relationAlias, statementTokens, type StatementToken } from './dataset-query';
import { checkedDatasetCte, datasetQueryDialect, isDatasetQueryNotSupported, isDatasetQueryRefused, QUERY_NOT_READ_ONLY } from './dataset-relation';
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
/** The statement ran with the query of the dataset in front, and the database refused that query. */
export const QUERY_DATASET_FAILS = 'QUERY_DATASET_FAILS';
/** The query dataset is on another connection than the statement. */
export const QUERY_DATASET_OTHER_CONNECTION = 'QUERY_DATASET_OTHER_CONNECTION';
/** The engine of the connection runs no dataset query. */
export const QUERY_DATASET_ENGINE_NOT_SUPPORTED = 'QUERY_DATASET_ENGINE_NOT_SUPPORTED';

export type StatementRefusalCode =
  | typeof DATASET_NAME_REDEFINED
  | typeof STATEMENT_NOT_READ
  | typeof DATASET_REFERENCE_NOT_SUPPORTED
  | typeof QUERY_DATASET_FAILS
  | typeof QUERY_NOT_READ_ONLY
  | typeof QUERY_DATASET_NOT_SUPPORTED_YET
  | typeof QUERY_DATASET_OTHER_CONNECTION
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
    tables = datasetQueryReads(parsed.sql, dialect, sources, { maxQueryLength: Number.MAX_SAFE_INTEGER }).map((r) =>
      formatDatasetSource({ database: r.database, schema: r.schema, table: r.table }),
    );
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

const PLAIN_NAME = /^[A-Za-z_][A-Za-z0-9_]*$/;

/**
 * How the engine compares two names. PostgreSQL folds a bare name to lower
 * case and Snowflake to upper case, and both keep a quoted name as written;
 * DuckDB compares without case, quoted or not. An engine no dataset query
 * runs on is compared without case, so that a mention always ends in a refusal.
 */
function nameKey(text: string, quoted: boolean, dialect: SqlDialect): string {
  if (dialect === 'postgresql') return quoted ? text : text.toLowerCase();
  if (dialect === 'snowflake') return quoted ? text : text.toUpperCase();
  return text.toLowerCase();
}

/** The text inside a quoted identifier. */
function unquoted(raw: string): string {
  const close = raw[0] === '[' ? ']' : raw[0];
  return raw.slice(1, -1).split(close + close).join(close);
}

/** How a token with the name of a query dataset is used, by the tokens around it. */
type NameUse =
  /** The plain relation after FROM, JOIN or a comma: the one form that is supplied. */
  | 'relation'
  /** The name of a CTE the statement declares. */
  | 'declared'
  /** Anything else: ONLY, brackets, another letter case, a table function, a sample, a column, an alias without AS. */
  | 'unknown';

interface NameToken {
  dataset: string;
  use: NameUse;
}

/** What the tokens of a statement say about the query datasets; null when it cannot be tokenized. */
type TokenReading = { tokens: NameToken[]; leadingWith: { start: number; end: number } | null; start: number } | null;

const isWord = (t: StatementToken | undefined, ...words: string[]): boolean => !!t && t.type === 'word' && words.includes(t.value.toUpperCase());

/** The names a parsed statement declares as CTEs and reads without a schema, at every depth. */
function namesOf(root: unknown): { ctes: string[]; bare: string[]; hasLeadingWith: boolean } {
  const ctes: string[] = [];
  const bare: string[] = [];
  const seen = new Set<unknown>();
  const walk = (node: any): void => {
    if (!node || typeof node !== 'object' || seen.has(node)) return;
    seen.add(node);
    if (Array.isArray(node)) {
      node.forEach(walk);
      return;
    }
    const declared = Array.isArray(node.with) ? node.with : Array.isArray(node.with?.value) ? node.with.value : [];
    for (const cte of declared) {
      const name = ident(cte?.name);
      if (name) ctes.push(name);
    }
    for (const item of Array.isArray(node.from) ? node.from : []) {
      const table = ident(item?.table);
      // Only the plain form: an item with a sample or anything else beside its name and alias is not counted
      if (table && !ident(item?.db) && !ident(item?.schema) && !item?.tablesample) bare.push(table);
    }
    Object.values(node).forEach(walk);
  };
  walk(root);
  const top = (root as { with?: unknown } | null)?.with;
  return { ctes, bare, hasLeadingWith: Array.isArray(top) ? top.length > 0 : !!top };
}

/**
 * The query datasets of one semantic model, for the statements of an answer
 * or a verified query. Built from the stored document on every use: nothing of
 * a query is kept anywhere else.
 */
export class QueryDatasets {
  private readonly byName = new Map<string, { name: string; dataset: unknown }>();

  constructor(
    model: unknown,
    private readonly sources: readonly StatementSource[],
  ) {
    const datasets = definitionOf(model)?.datasets;
    for (const d of Array.isArray(datasets) ? datasets : []) {
      if (typeof d?.name === 'string' && d.name.trim() && isQueryDataset(d, sources)) this.byName.set(lc(d.name), { name: d.name, dataset: d });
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

  /** The source key of a query dataset over one source; null over several, or when it cannot be told. */
  sourceKeyOf(name: string): string | null {
    const entry = this.byName.get(lc(name));
    if (!entry) return null;
    const parsed = parseDatasetSource(entry.dataset, this.sources);
    return parsed.kind === 'query' && parsed.sourceKeys.length === 1 ? parsed.sourceKeys[0] : null;
  }

  /**
   * The first reading, by the grammar: every relation without a schema whose
   * name is that of a query dataset (once per place it is read), and the
   * names of query datasets the statement declares as CTEs itself. Null when
   * the statement cannot be read in that dialect.
   */
  named(sql: string, dialect: SqlDialect): { used: string[]; declared: string[]; hasLeadingWith: boolean; reads: Map<string, number> } | null {
    const parsed = parseSelect(sql, dialect);
    if (!parsed.parsed) return null;
    const { ctes, bare, hasLeadingWith } = namesOf(parsed.root);
    const own = (names: string[]) => [...this.byName.values()].filter((d) => names.some((n) => lc(n) === lc(d.name))).map((d) => d.name);
    const reads = new Map<string, number>();
    for (const table of bare) {
      const entry = this.byName.get(lc(table));
      if (entry) reads.set(entry.name, (reads.get(entry.name) ?? 0) + 1);
    }
    return { used: own(bare), declared: own(ctes), hasLeadingWith, reads };
  }

  /**
   * The second reading, by the tokens alone: comments are no tokens and a
   * string is one token, so neither hides nor fakes a name. Every word or
   * quoted name that equals a query dataset without regard to case is
   * classified by the tokens around it. Three uses are no read of a relation
   * of that name and are left out: a part of a dotted name (`ds.column`,
   * `schema.ds`), a name after AS (an alias), and the bare keyword of a
   * dataset whose name is a reserved word (`order` in ORDER BY).
   */
  private tokensOf(sql: string, dialect: SqlDialect, aliasDialect: SqlDialect): TokenReading {
    let all: StatementToken[];
    try {
      all = statementTokens(sql, dialect);
    } catch {
      return null;
    }
    const entries = [...this.byName.values()].map((d) => {
      const quoted = relationAlias(d.name, aliasDialect) !== d.name;
      return { name: d.name, loose: lc(d.name), key: nameKey(d.name, quoted, dialect), reserved: quoted && PLAIN_NAME.test(d.name) };
    });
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

    const tokens: NameToken[] = [];
    all.forEach((t, i) => {
      const prev = all[i - 1];
      const next = all[i + 1];
      if (t.type === 'string') {
        // A table named by a string: IDENTIFIER('ds') and TABLE('ds') read the table of that name
        if (prev?.type !== 'open_paren' || !isWord(all[i - 2], 'IDENTIFIER', 'TABLE')) return;
        const text = sql.slice(t.start, t.end).toLowerCase();
        for (const d of entries) if (text.includes(d.loose)) tokens.push({ dataset: d.name, use: 'unknown' });
        return;
      }
      if (t.type !== 'word' && t.type !== 'quoted_identifier') return;
      const quoted = t.type === 'quoted_identifier';
      const raw = sql.slice(t.start, t.end);
      const text = quoted ? unquoted(raw) : raw;
      const loose = text.toLowerCase();
      for (const d of entries) {
        if (d.loose !== loose) continue;
        if (prev?.type === 'dot' || next?.type === 'dot' || isWord(prev, 'AS')) continue;
        const afterFrom = isWord(prev, 'FROM', 'JOIN');
        if (d.reserved && !quoted && !afterFrom) continue;
        if (declaresCte(i)) tokens.push({ dataset: d.name, use: 'declared' });
        else if (nameKey(text, quoted, dialect) !== d.key) tokens.push({ dataset: d.name, use: 'unknown' });
        else if ((afterFrom || prev?.type === 'comma') && next?.type !== 'open_paren' && !isWord(next, 'TABLESAMPLE', 'SAMPLE')) tokens.push({ dataset: d.name, use: 'relation' });
        else tokens.push({ dataset: d.name, use: 'unknown' });
      }
    });
    const first = all[0];
    const second = all[1];
    const leadingWith = isWord(first, 'WITH') ? { start: first.start, end: isWord(second, 'RECURSIVE') ? second.end : first.end } : null;
    return { tokens, leadingWith, start: first ? first.start : sql.length };
  }

  /**
   * The statement as it is sent to `target`: with the query of every query
   * dataset it names in front. Decided again on every call: the stored
   * queries are checked at this moment, and a refusal sends nothing.
   *
   * Two readings decide, the grammar and the tokens, and neither alone:
   * - no token has the name of a query dataset (parts of dotted names and
   *   aliases after AS aside): the statement is returned as it is, whatever
   *   it holds;
   * - else the statement is sent only when the grammar reads it, every such
   *   token is the plain relation after FROM, JOIN or a comma, written so
   *   that the engine resolves it to the CTE, and the grammar found as many
   *   reads of each dataset as the tokens did. The CTE then answers for
   *   every read of that name, at every depth;
   * - anything else is refused: the statement is never sent as written, where
   *   the engine would look for a table with the name of the dataset.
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

    const at = this.sources.filter((s) => s.connectionId === target.connectionId);
    const database = (target.databaseName ?? '').trim();
    const here = at.filter((s) => !s.databaseName || !database || lc(s.databaseName) === lc(database));
    const engine = (here[0] ?? at[0])?.dbType ?? null;
    // The grammar of the connection the statement runs on; one the parser lacks is read as PostgreSQL to find names only
    const dialect = sqlDialectOf(engine) ?? 'postgresql';
    const queryDialect = datasetQueryDialect(engine);
    const plainName = (name: string) => `\`${relationAlias(name, queryDialect ?? dialect)}\``;

    const read = this.tokensOf(sql, dialect, queryDialect ?? dialect);
    if (!read) {
      // No tokens: the name anywhere in the text, whatever surrounds it, is a mention
      const text = sql.toLowerCase();
      const mentioned = this.names.filter((name) => text.includes(lc(name)));
      if (mentioned.length === 0) return { ok: true, sql, datasets: [] };
      return refuse(
        STATEMENT_NOT_READ,
        true,
        mentioned,
        `The statement names ${list(mentioned)}, a dataset that is read through its own query, and the statement could not be read to supply it. ` +
          'Write one plain SELECT that names the dataset after FROM or JOIN.',
      );
    }
    if (read.tokens.length === 0) return { ok: true, sql, datasets: [] };
    const mentioned = inModelOrder(read.tokens.map((t) => t.dataset));

    const named = this.named(sql, dialect);
    const declared = inModelOrder([...(named?.declared ?? []), ...read.tokens.filter((t) => t.use === 'declared').map((t) => t.dataset)]);
    if (declared.length > 0) {
      return refuse(
        DATASET_NAME_REDEFINED,
        true,
        declared,
        `The statement declares a CTE named ${list(declared)}, which is the name of a dataset. ` +
          'Name the dataset directly after FROM or JOIN and give your own CTEs other names.',
      );
    }
    if (!named) {
      return refuse(
        STATEMENT_NOT_READ,
        true,
        mentioned,
        `The statement names ${list(mentioned)}, a dataset that is read through its own query, and the statement could not be read to supply it. ` +
          `Write one plain SELECT that reads the dataset by its plain name (${mentioned.map(plainName).join(', ')}) directly after FROM or JOIN.`,
      );
    }
    const relations = new Map<string, number>();
    for (const t of read.tokens) if (t.use === 'relation') relations.set(t.dataset, (relations.get(t.dataset) ?? 0) + 1);
    const notUnderstood = inModelOrder([
      ...read.tokens.filter((t) => t.use === 'unknown').map((t) => t.dataset),
      // The two readings must find the same reads of each dataset
      ...this.names.filter((n) => (relations.get(n) ?? 0) !== (named.reads.get(n) ?? 0)),
    ]);
    if (notUnderstood.length > 0) {
      return refuse(
        DATASET_REFERENCE_NOT_SUPPORTED,
        true,
        notUnderstood,
        `The statement uses the name ${list(notUnderstood)} in a form that cannot be read as the dataset, which is read through its own query. ` +
          `Read the dataset by exactly its plain name (${notUnderstood.map(plainName).join(', ')}) directly after FROM or JOIN: ` +
          'no ONLY, no brackets around it or around a join, no schema, no other quoting or letter case, no table function and no sample. ' +
          'Do not use the name for a column, an alias or anything else.',
      );
    }
    const used = inModelOrder(relations.keys());
    if (used.length === 0) return { ok: true, sql, datasets: [] };

    const ctes: Array<{ dataset: string; text: string; queryStart: number }> = [];
    for (const name of used) {
      const { dataset } = this.byName.get(lc(name))!;
      const parsed = parseDatasetSource(dataset, this.sources);
      if (parsed.kind !== 'query') continue;
      if (parsed.sourceKeys.length > 1) {
        return refuse(QUERY_DATASET_NOT_SUPPORTED_YET, false, [name], `The dataset "${name}" is a query over several connections, which is not read yet.`);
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

    if (named.hasLeadingWith !== !!read.leadingWith) {
      // A WITH that does not lead the text (inside brackets): nothing is merged on a guess
      return refuse(
        STATEMENT_NOT_READ,
        true,
        used,
        `The statement names ${list(used)}, a dataset that is read through its own query, and its WITH clause does not start the statement. ` +
          'Write one SELECT, with any WITH clause at its start.',
      );
    }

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
    const expanded: ExpandedStatement = { ok: true, sql: text + sql.slice(rest), datasets: used };
    // Not listed with the fields: offsets for `locateInStatement`, which nothing stores or prints
    Object.defineProperty(expanded, 'layout', { value: layout, enumerable: false });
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
  constructor(refusal: Pick<Extract<ExpandedStatement, { ok: false }>, 'message' | 'code' | 'datasets' | 'problemCodes'>) {
    super(refusal.message);
    this.name = 'DatasetStatementRefusedError';
    this.code = refusal.code;
    this.datasets = refusal.datasets;
    this.problemCodes = refusal.problemCodes;
  }
}

export const isDatasetStatementRefused = (error: unknown): error is DatasetStatementRefusedError =>
  (error as { name?: string } | null)?.name === 'DatasetStatementRefusedError';
