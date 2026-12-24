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
 * - a query dataset whose stored query no longer passes the rules, that reads
 *   several sources (#676), that is on another connection than the statement,
 *   or whose engine runs no dataset query.
 *
 * This file also says what the graph, the prompts and the MCP tools may show
 * of a query dataset: its kind and the tables it reads, never the query.
 */
import { ident, parseSelect, sqlDialectOf, type SqlDialect } from '../../data-agent/agent/sql/sql-analysis';
import { definitionOf } from '../elements/element-document';
import { datasetQueryReads, relationAlias } from './dataset-query';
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
/** The query dataset is on another connection than the statement. */
export const QUERY_DATASET_OTHER_CONNECTION = 'QUERY_DATASET_OTHER_CONNECTION';
/** The engine of the connection runs no dataset query. */
export const QUERY_DATASET_ENGINE_NOT_SUPPORTED = 'QUERY_DATASET_ENGINE_NOT_SUPPORTED';

export type StatementRefusalCode =
  | typeof DATASET_NAME_REDEFINED
  | typeof STATEMENT_NOT_READ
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
 * The name a statement writes for a query dataset: bare when it is a plain
 * identifier, else quoted as the CTE in front of the statement is.
 */
export function datasetRelationName(name: string, databaseType?: string | null): string {
  return relationAlias(name, datasetQueryDialect(databaseType) ?? sqlDialectOf(databaseType) ?? 'postgresql');
}

/** SQL without comments and string literals, for a word search only. */
const codeOnly = (sql: string): string =>
  sql
    .replace(/'(?:[^']|'')*'/g, "''")
    .replace(/--[^\n]*/g, ' ')
    .replace(/\/\*[\s\S]*?\*\//g, ' ');

const wordPattern = (name: string) => new RegExp(`(^|[^A-Za-z0-9_$])${name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}($|[^A-Za-z0-9_$])`, 'i');

/** Where the first word of the statement starts, after spaces and comments. */
function firstWordAt(sql: string): number {
  let at = 0;
  for (;;) {
    if (/\s/.test(sql[at] ?? '')) at += 1;
    else if (sql.startsWith('--', at)) {
      const end = sql.indexOf('\n', at);
      if (end < 0) return sql.length;
      at = end + 1;
    } else if (sql.startsWith('/*', at)) {
      const end = sql.indexOf('*/', at + 2);
      if (end < 0) return sql.length;
      at = end + 2;
    } else return at;
  }
}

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
      if (table && !ident(item?.db) && !ident(item?.schema)) bare.push(table);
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
   * The query datasets a statement names, read in one dialect: every relation
   * without a schema whose name is that of a query dataset. `declared`: the
   * names of query datasets the statement declares as CTEs itself. Null when
   * the statement cannot be read in that dialect.
   */
  named(sql: string, dialect: SqlDialect): { used: string[]; declared: string[]; hasLeadingWith: boolean } | null {
    const parsed = parseSelect(sql, dialect);
    if (!parsed.parsed) return null;
    const { ctes, bare, hasLeadingWith } = namesOf(parsed.root);
    const own = (names: string[]) => [...this.byName.values()].filter((d) => names.some((n) => lc(n) === lc(d.name))).map((d) => d.name);
    return { used: own(bare), declared: own(ctes), hasLeadingWith };
  }

  /** The query datasets whose name stands in the text as a word; for a statement no grammar reads. */
  mentioned(sql: string): string[] {
    const code = codeOnly(sql).replace(/["`[\]]/g, ' ');
    return this.names.filter((name) => wordPattern(name).test(code));
  }

  /**
   * The statement as it is sent to `target`: with the query of every query
   * dataset it names in front. A statement that names none is returned as it
   * is, whatever it holds. Decided again on every call: the stored queries
   * are checked at this moment, and a refusal sends nothing.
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

    const at = this.sources.filter((s) => s.connectionId === target.connectionId);
    const database = (target.databaseName ?? '').trim();
    const here = at.filter((s) => !s.databaseName || !database || lc(s.databaseName) === lc(database));
    const engine = (here[0] ?? at[0])?.dbType ?? null;
    // The grammar of the connection the statement runs on; one the parser lacks is read as PostgreSQL to find names only
    const dialect = sqlDialectOf(engine) ?? 'postgresql';

    const named = this.named(sql, dialect);
    if (!named) {
      const mentioned = this.mentioned(sql);
      if (mentioned.length === 0) return { ok: true, sql, datasets: [] };
      return refuse(
        STATEMENT_NOT_READ,
        true,
        mentioned,
        `The statement names ${list(mentioned)}, a dataset that is read through its own query, and the statement could not be read to supply it. ` +
          'Write one plain SELECT that names the dataset after FROM or JOIN.',
      );
    }
    if (named.declared.length > 0) {
      return refuse(
        DATASET_NAME_REDEFINED,
        true,
        named.declared,
        `The statement declares a CTE named ${list(named.declared)}, which is the name of a dataset. ` +
          'Name the dataset directly after FROM or JOIN and give your own CTEs other names.',
      );
    }
    if (named.used.length === 0) return { ok: true, sql, datasets: [] };

    const queryDialect = datasetQueryDialect(engine);
    const ctes: string[] = [];
    for (const name of named.used) {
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
        if (cte) ctes.push(cte);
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

    const start = firstWordAt(sql);
    const leading = /^with(?![\w$])(\s+recursive(?![\w$]))?/i.exec(sql.slice(start));
    if (named.hasLeadingWith !== !!leading) {
      // A WITH that does not lead the text (inside brackets): nothing is merged on a guess
      return refuse(
        STATEMENT_NOT_READ,
        true,
        named.used,
        `The statement names ${list(named.used)}, a dataset that is read through its own query, and its WITH clause does not start the statement. ` +
          'Write one SELECT, with any WITH clause at its start.',
      );
    }
    const front = ctes.join(',\n');
    if (!leading) return { ok: true, sql: `WITH ${front}\n${sql.slice(start)}`, datasets: named.used };
    const after = start + leading[0].length;
    return { ok: true, sql: `${sql.slice(start, after)} ${front},${sql.slice(after)}`, datasets: named.used };
  }
}

/** A statement that names a query dataset was refused before anything was sent. Holds codes and names, never a query. */
export class DatasetStatementRefusedError extends Error {
  readonly code: StatementRefusalCode;
  readonly datasets: string[];
  readonly problemCodes: string[];
  constructor(refusal: Extract<ExpandedStatement, { ok: false }>) {
    super(refusal.message);
    this.name = 'DatasetStatementRefusedError';
    this.code = refusal.code;
    this.datasets = refusal.datasets;
    this.problemCodes = refusal.problemCodes;
  }
}

export const isDatasetStatementRefused = (error: unknown): error is DatasetStatementRefusedError =>
  (error as { name?: string } | null)?.name === 'DatasetStatementRefusedError';
