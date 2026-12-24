/**
 * A query dataset over several sources, run in DuckDB (#676,
 * docs/research/datasets-from-a-query.md section 16). No warehouse sees more
 * than its own tables: nothing is attached and nothing is federated.
 *
 * In this order:
 * 1. `prepareCrossSourceRelation`, pure: the stored query passes the rules of
 *    a dataset query again, every table it reads is a table of a source it
 *    names, and each source has an engine a dataset query runs on. Otherwise
 *    it is refused with a reason code and nothing connects.
 * 2. `withCrossSourceRelation`: for each table, one `SELECT` built in code of
 *    the columns the query can read (all of them when that cannot be told).
 *    The statement passes the shared read-only validator here, then runs on a
 *    read-only session of that table's connection, which validates it again.
 *    At most `rowCap` rows are read; a table with more is
 *    `input_too_large` and nothing runs: never a result over part of the rows.
 * 3. The rows are loaded into one in-memory DuckDB session with the limits of
 *    every DuckDB session (`DUCKDB_MEMORY_LIMIT`, `DUCKDB_THREADS`), which is
 *    locked down (no file, no extension, configuration locked) before the
 *    query runs and closed whatever happens. It holds the loaded tables only.
 *
 * With `rows: 'none'` every table statement ends in `LIMIT 0`: the tables and
 * columns are checked on their connections and no row is read (a dry run).
 *
 * Nothing here logs. An error holds a reason code, a source key and a table
 * name: never the query, a value or a message of a database (a DuckDB error
 * can quote a value of a row).
 */
import type { ColumnInfo, QueryColumn, QueryResult, SessionOptions, WarehouseSession } from '../../connections/drivers/driver.interface';
import { createTypedTable, type TableSession, type TypedTable } from '../../connections/drivers/duckdb-tables';
import { DuckDBSession, mapDuckDBType } from '../../connections/drivers/duckdb.util';
import { validateReadOnly } from '../../connections/drivers/read-only-sql';
import { classifyThrownDryRunError, classifyWarehouseError } from '../../connections/drivers/warehouse-error';
import { inferColumnType } from '../../data-agent/agent/combine/locked-combine';
import { dryRunErrorKind } from '../agent/metrics/dry-run-error-kind';
import type { SqlDialect } from '../../data-agent/agent/sql/sql-analysis';
import { analyzeDatasetQuery, datasetRelationSql, prefixedCrossSourcePlan, type CrossSourceInput, type CrossSourcePlan, type DatasetQueryRead } from './dataset-query';
import { DatasetQueryNotSupportedError, DatasetQueryRefusedError, datasetQueryDialect, type DatasetRelation } from './dataset-relation';
import { formatDatasetSource, parseDatasetSource, setSourceKey, type SourceRef } from './dataset-source';

/**
 * Rows read of one table when no setting can be read: the default of
 * `dataAgent.research.intermediateRowCap`, the cap of a cross-source input
 * (#649). The one place this number is written outside the settings schema.
 */
export const DEFAULT_CROSS_SOURCE_ROW_CAP = 10_000;

/**
 * The most rows one table of a query over several sources may have: what the
 * caller gives, else the setting `dataAgent.research.intermediateRowCap` as
 * the discovery service reads it, else the default. Every reader (the test,
 * the checks, proofs, dry runs, drift, the profile, the value index, the
 * Ontology Doctor, the Data Agent) gets its number here, so one setting
 * applies everywhere.
 */
export async function resolveCrossSourceRowCap(discovery: Pick<CrossSourceDiscovery, 'crossSourceRowCap'> | null | undefined, explicit?: number): Promise<number> {
  let cap = explicit;
  if (cap === undefined && typeof discovery?.crossSourceRowCap === 'function') {
    try {
      cap = await discovery.crossSourceRowCap();
    } catch {
      cap = undefined;
    }
  }
  return Math.max(1, Math.floor(typeof cap === 'number' && Number.isFinite(cap) ? cap : DEFAULT_CROSS_SOURCE_ROW_CAP));
}

/** A source of the model with its engine. */
export interface CrossSource extends SourceRef {
  /** Null when the connection no longer exists. */
  dbType: string | null;
}

/** The calls of the discovery service a cross-source relation needs. */
export interface CrossSourceDiscovery {
  openReadOnlySession(connectionId: string, databaseName: string | undefined, options: SessionOptions): Promise<WarehouseSession>;
  listColumns(connectionId: string, database: string, schema: string, table: string): Promise<{ data: Pick<ColumnInfo, 'name' | 'dataType'>[] }>;
  /** The setting `dataAgent.research.intermediateRowCap`; a caller that passes no `rowCap` gets this. */
  crossSourceRowCap?(): Promise<number>;
}

export type CrossSourceRefusal = 'not_a_query' | 'not_cross_source' | 'source_unresolved' | 'engine_not_supported' | 'query_not_read_only' | 'query_table_not_in_model';

/** One table of the query, with where and how it is read. */
export interface PreparedInput extends CrossSourceInput {
  source: CrossSource;
  dialect: SqlDialect;
}

export interface PreparedCrossSource {
  ok: true;
  dataset: unknown;
  sources: readonly CrossSource[];
  /** The sources the query names. */
  sourceKeys: string[];
  plan: CrossSourcePlan;
  inputs: PreparedInput[];
  reads: DatasetQueryRead[];
}

export interface RefusedCrossSource {
  ok: false;
  reasonCode: CrossSourceRefusal;
  /** Codes of the rules that refuse the query; never its text. */
  problemCodes: string[];
}

/**
 * Whether code may read a query dataset over several sources, decided on
 * every read and before any connection.
 */
export function prepareCrossSourceRelation(
  dataset: unknown,
  sources: readonly CrossSource[],
  options: { maxQueryLength?: number; datasets?: readonly unknown[] } = {},
): PreparedCrossSource | RefusedCrossSource {
  const refused = (reasonCode: CrossSourceRefusal, problemCodes: string[] = []): RefusedCrossSource => ({ ok: false, reasonCode, problemCodes });
  const parsed = parseDatasetSource(dataset, sources);
  if (parsed.kind !== 'query') return refused('not_a_query');
  if (parsed.engine !== 'duckdb') return refused('not_cross_source');
  return prepareCrossSourceQuery(parsed.sql, parsed.sourceKeys, sources, { ...options, dataset });
}

/**
 * For a statement built in code that reads a dataset: the plan when the
 * dataset is a query over several sources, null when it is anything else.
 * Throws what the checked relation of one connection throws: a query that no
 * longer passes the rules is `DatasetQueryRefusedError` and nothing connects.
 */
export function crossSourceOfRelation(relation: DatasetRelation | undefined): PreparedCrossSource | null {
  if (!relation) return null;
  const parsed = parseDatasetSource(relation.dataset, relation.sources);
  if (parsed.kind !== 'query' || parsed.engine !== 'duckdb') return null;
  const prepared = prepareCrossSourceRelation(relation.dataset, relation.sources as readonly CrossSource[]);
  if (prepared.ok) return prepared;
  if (prepared.reasonCode === 'query_not_read_only' || prepared.reasonCode === 'query_table_not_in_model') throw new DatasetQueryRefusedError(prepared.problemCodes);
  throw new DatasetQueryNotSupportedError();
}

/** `prepareCrossSourceRelation` for a query that is not stored yet (the test of #669). */
export function prepareCrossSourceQuery(
  sql: string,
  sourceKeys: readonly string[],
  sources: readonly CrossSource[],
  options: { maxQueryLength?: number; datasets?: readonly unknown[]; dataset?: unknown } = {},
): PreparedCrossSource | RefusedCrossSource {
  const refused = (reasonCode: CrossSourceRefusal, problemCodes: string[] = []): RefusedCrossSource => ({ ok: false, reasonCode, problemCodes });
  const named = sourceKeys.map((key) => sources.find((s) => s.key === key));
  if (named.some((s) => !s)) return refused('source_unresolved');
  if (named.some((s) => !datasetQueryDialect(s!.dbType))) return refused('engine_not_supported');

  const analysis = analyzeDatasetQuery(sql, 'duckdb', {
    // A stored query was held to the limit when it was written
    maxQueryLength: options.maxQueryLength ?? Number.MAX_SAFE_INTEGER,
    sources,
    sourceKeys,
    datasets: options.datasets,
    crossSource: true,
  });
  if (!analysis.ok || !analysis.crossSource) {
    const codes = [...new Set(analysis.problems.map((p) => p.code))];
    return refused(codes.length > 0 && codes.every((c) => c === 'unknown_table') ? 'query_table_not_in_model' : 'query_not_read_only', codes);
  }
  const plan = analysis.crossSource;
  const inputs = plan.inputs.map((input): PreparedInput => {
    const source = sources.find((s) => s.key === input.sourceKey)!;
    return { ...input, source, dialect: datasetQueryDialect(source.dbType)! };
  });
  // The dataset of a query that is not stored: only the relation is written from it
  const dataset = options.dataset ?? crossSourceDataset(sql, sourceKeys);
  return { ok: true, dataset, sources, sourceKeys: [...sourceKeys], plan, inputs, reads: analysis.reads };
}

/** A dataset that holds a query over these sources and nothing else, for a query that is not stored. */
function crossSourceDataset(sql: string, sourceKeys: readonly string[]): unknown {
  return {
    name: 'knecta_query',
    source: sql,
    custom_extensions: [{ vendor_name: 'COMMON', data: JSON.stringify({ knecta: { source_kind: 'query', source_keys: [...sourceKeys] } }) }],
  };
}

// ─── Failures ────────────────────────────────────────────────────────────────

/** Why one table of the query could not be read, or the query could not run in DuckDB. */
export type CrossSourceFailureCode =
  /** The table has more rows than the cap: nothing ran. */
  | 'input_too_large'
  | 'query_table_missing'
  | 'query_column_missing'
  | 'database_unknown'
  | 'query_not_read_only'
  /** The rows of a table could not be loaded into DuckDB. */
  | 'input_not_loaded'
  | 'query_fails'
  | 'timeout'
  | 'permission_denied'
  | 'not_supported'
  | 'connection_unavailable';

/** A failure of a cross-source read: a code and, for a table, its source and name. Never a message of a database. */
export class CrossSourceError extends Error {
  /** The dataset whose table or query failed, when several were read together. */
  readonly dataset?: string;
  /** What kind of mistake DuckDB found in a statement, from a fixed list (`dryRunErrorKind`): never its message. */
  readonly kind?: string;
  constructor(
    readonly reasonCode: CrossSourceFailureCode,
    readonly input?: { sourceKey: string; table: string },
    more: { dataset?: string; kind?: string } = {},
  ) {
    super(`cross-source relation: ${reasonCode}`);
    this.name = 'CrossSourceError';
    if (more.dataset) this.dataset = more.dataset;
    if (more.kind) this.kind = more.kind;
  }
}

export const isCrossSourceError = (error: unknown): error is CrossSourceError => (error as { name?: string } | null)?.name === 'CrossSourceError';

/** Thrown past the time limit of a statement in DuckDB; read as a timeout by the error classifier of the drivers. */
const statementTimeout = () => new Error('statement timeout');

// ─── Types ───────────────────────────────────────────────────────────────────

/**
 * The DuckDB type a column of a table is loaded with, from the type its
 * catalog declares; null when the values decide (`inferColumnType`). An exact
 * decimal has no scale in the catalog's type name, so its values decide and,
 * with no row, it is a wide DECIMAL: exact with or without rows.
 */
export function duckdbTypeOfColumn(dataType: string | null | undefined, hasRows: boolean): string | null {
  const t = String(dataType ?? '').trim().toLowerCase();
  if (/^(bool|boolean)\b/.test(t)) return 'BOOLEAN';
  if (/^(tinyint|smallint|int|integer|bigint|int2|int4|int8|serial|bigserial|smallserial)\b/.test(t)) return 'BIGINT';
  if (/^(real|float|float4|float8|double|double precision)\b/.test(t)) return 'DOUBLE';
  if (/^(numeric|decimal|number|money|hugeint)\b/.test(t)) return hasRows ? null : 'DECIMAL(38,9)';
  if (/^date$/.test(t)) return 'DATE';
  if (/^(timestamptz|timestamp with time zone|timestamp_tz|timestamp_ltz)\b/.test(t)) return 'TIMESTAMPTZ';
  if (/^(timestamp|datetime|timestamp_ntz)\b/.test(t)) return 'TIMESTAMP';
  if (/^(character varying|varchar|text|character|char|bpchar|string|uuid|citext|name)\b/.test(t)) return 'VARCHAR';
  return hasRows ? null : 'VARCHAR';
}

// ─── The run ─────────────────────────────────────────────────────────────────

/** What was read of one table. Counts and timings only. */
export interface CrossSourceInputRead {
  sourceKey: string;
  /** `schema.table`, with the database in front where the source covers several. */
  table: string;
  rows: number;
  durationMs: number;
}

/** The DuckDB session a cross-source relation needs (a `DuckDBSession`; a stub in tests). */
export type CrossSourceEngine = TableSession & { queryCapped(sql: string, limit: number): Promise<{ columns: string[]; rows: unknown[][] }>; interrupt?(): void };

export interface CrossSourceOptions {
  /** Time limit of each statement: on a connection and in DuckDB. */
  statementTimeoutMs: number;
  /** Rows a table may have; absent, the setting `dataAgent.research.intermediateRowCap` (`resolveCrossSourceRowCap`). */
  rowCap?: number;
  /** `none`: a dry run, no row is read from any table. Default `all`. */
  rows?: 'all' | 'none';
  /** Stops between two statements. */
  signal?: AbortSignal;
  /** When every statement has to be done, in ms since the epoch: a statement gets no more time than is left. */
  deadlineAt?: number;
  /** Called once a connection of the query has answered: a failure before it says nothing about the query. */
  onOpened?: () => void;
  /** Opens the DuckDB session; tests pass their own. */
  openEngine?: () => Promise<CrossSourceEngine>;
}

/** The DuckDB session that holds the loaded tables of one or more queries over several sources. */
export interface CrossSourceStatements {
  dialect: 'duckdb';
  /** One read-only statement over the loaded tables; the shared validator runs on it first. */
  query(sql: string, maxRows: number): Promise<QueryResult>;
  /** The result columns of a statement with DuckDB's types mapped to the usual names; no row is read. */
  describe(sql: string): Promise<QueryColumn[]>;
  /** DuckDB offers no read-only session: the validator and the loaded tables are the protection. */
  readOnlySession: false;
  /** What was read of each table, in the order of the queries. */
  inputs: CrossSourceInputRead[];
  /** True when every connection read its tables in a session whose engine refuses a write. */
  inputsReadOnly: boolean;
  /** Time spent in DuckDB statements so far. */
  joinMs(): number;
}

/** The relation of a query over several sources, in its DuckDB session. */
export interface CrossSourceSession extends CrossSourceStatements {
  /** What stands after FROM for the dataset, with its alias. */
  relation(alias?: string): string;
  /** The columns of the dataset. */
  columns(): Promise<QueryColumn[]>;
  /** The first rows of the dataset: at most `maxRows`, `truncated` when it has more. */
  firstRows(maxRows: number): Promise<QueryResult>;
  /** Reads at most `maxRows` rows of the dataset and tells only how many there were; the rows are dropped here. */
  sampleRows(maxRows: number): Promise<number>;
  /** How many rows the dataset has; null when DuckDB gives no number. */
  countRows(): Promise<number | null>;
}

const RELATION_ALIAS = 'knecta_relation';
const quote = (name: string): string => `"${name.replace(/"/g, '""')}"`;
const lc = (text: string): string => text.toLowerCase();

/** `schema.table` of an input, with its database where the source covers several. */
export function inputTableName(input: Pick<PreparedInput, 'database' | 'schema' | 'table' | 'source'>): string {
  return formatDatasetSource({ database: input.source.databaseName === null ? input.database : null, schema: input.schema, table: input.table });
}

/**
 * The one statement that reads a table of the query on its connection: the
 * columns the query can read, by name, from the table. Built in code from
 * names of the catalog; `LIMIT 0` for a dry run.
 */
export function inputStatement(input: PreparedInput, columns: readonly string[], sources: readonly SourceRef[], rows: 'all' | 'none'): string {
  const table = { name: input.name, source: formatDatasetSource({ database: input.database, schema: input.schema, table: input.table }) };
  setSourceKey(table, input.sourceKey);
  const relation = datasetRelationSql(table, input.dialect, 't', sources);
  return `SELECT ${columns.map((c) => `t.${quote(c)}`).join(', ')} FROM ${relation}${rows === 'none' ? ' LIMIT 0' : ''}`;
}

/** The columns of a table that the query can read: those it names, or all. One at least, so that the rows are counted. */
export function columnsToRead(all: readonly string[], plan: Pick<CrossSourcePlan, 'columnNames'>): string[] {
  if (plan.columnNames === null) return [...all];
  const named = new Set(plan.columnNames);
  const used = all.filter((c) => named.has(lc(c)));
  return used.length > 0 ? used : all.slice(0, 1);
}

const plainValue = (v: unknown): unknown =>
  typeof v === 'bigint' ? (v <= BigInt(Number.MAX_SAFE_INTEGER) && v >= BigInt(Number.MIN_SAFE_INTEGER) ? Number(v) : v.toString()) : v;

/**
 * Reads every table of the query on its own connection, loads the rows into a
 * locked DuckDB session and runs `work` over the relation there. Rejects with
 * a `CrossSourceError`; the session and every connection are closed whatever
 * happens.
 */
export function withCrossSourceRelation<T>(
  discovery: CrossSourceDiscovery,
  prepared: PreparedCrossSource,
  options: CrossSourceOptions,
  work: (session: CrossSourceSession) => Promise<T>,
): Promise<T> {
  const { dataset, sources } = prepared;
  return withCrossSourceTables(discovery, [prepared], options, (statements) => {
    const { query, describe } = statements;
    const relation = (alias = RELATION_ALIAS) => datasetRelationSql(dataset, 'duckdb', alias, sources);
    return work({
      ...statements,
      relation,
      firstRows: (maxRows) => query(`SELECT * FROM ${relation()} LIMIT ${Math.max(0, Math.floor(maxRows)) + 1}`, maxRows),
      sampleRows: async (maxRows) => {
        const limit = Math.max(1, Math.floor(maxRows));
        return (await query(`SELECT * FROM ${relation()} LIMIT ${limit}`, limit)).rowCount;
      },
      countRows: async () => {
        const counted = await query(`SELECT COUNT(*) AS n FROM ${relation()}`, 1);
        const n = Number(counted.rows[0]?.[0]);
        return counted.rows.length === 1 && Number.isFinite(n) ? n : null;
      },
      columns: () => describe(`SELECT * FROM ${relation()} LIMIT 0`),
    });
  });
}

/**
 * The tables of a query under `prefix` + their names: two queries read in one
 * session (a statement that names two datasets) then never share a name.
 */
export function prefixedCrossSource(prepared: PreparedCrossSource, prefix: string): PreparedCrossSource {
  if (!prefix) return prepared;
  const plan = prefixedCrossSourcePlan(prepared.plan, prefix);
  return { ...prepared, plan, inputs: prepared.inputs.map((input) => ({ ...input, name: prefix + input.name })) };
}

const datasetNameOf = (prepared: PreparedCrossSource): string | undefined => {
  const name = (prepared.dataset as { name?: unknown } | null)?.name;
  return typeof name === 'string' && name ? name : undefined;
};

/**
 * Reads every table of every query on its own connection, loads the rows into
 * one locked DuckDB session and runs `work` there. The session holds these
 * tables and nothing else. Rejects with a `CrossSourceError`; the session and
 * every connection are closed whatever happens.
 */
export async function withCrossSourceTables<T>(
  discovery: CrossSourceDiscovery,
  parts: readonly PreparedCrossSource[],
  options: CrossSourceOptions,
  work: (session: CrossSourceStatements) => Promise<T>,
): Promise<T> {
  const rowCap = await resolveCrossSourceRowCap(discovery, options.rowCap);
  const rows = options.rows ?? 'all';
  const sessions = new Map<string, WarehouseSession>();
  const inputs: CrossSourceInputRead[] = [];
  const tables: TypedTable[] = [];
  let inputsReadOnly = parts.some((p) => p.inputs.length > 0);
  /** The limit of the next statement: the caller's, or what is left of its time. */
  const limitMs = (): number => {
    if (options.deadlineAt === undefined) return options.statementTimeoutMs;
    const left = Math.floor(options.deadlineAt - Date.now());
    if (left <= 0) throw new CrossSourceError('timeout');
    return Math.min(options.statementTimeoutMs, left);
  };

  try {
    // 1. Each table on its own connection
    for (const [prepared, input] of parts.flatMap((p) => p.inputs.map((input) => [p, input] as const))) {
      const { sources, plan } = prepared;
      const more = { dataset: datasetNameOf(prepared) };
      options.signal?.throwIfAborted();
      const at = { sourceKey: input.sourceKey, table: inputTableName(input) };
      const database = input.database ?? input.source.databaseName;
      if (!database) throw new CrossSourceError('database_unknown', at, more);
      const started = Date.now();
      let catalog: Pick<ColumnInfo, 'name' | 'dataType'>[];
      try {
        catalog = (await discovery.listColumns(input.source.connectionId, database, input.schema, input.table)).data;
      } catch (error) {
        throw new CrossSourceError(connectionFailure(error, true), at, more);
      }
      // The connection answered: from here a failure can be the query's
      options.onOpened?.();
      if (catalog.length === 0) throw new CrossSourceError('query_table_missing', at, more);
      const names = columnsToRead(catalog.map((c) => c.name), plan);

      let statement: string;
      try {
        statement = inputStatement(input, names, sources, rows);
        // The shared validator, before the connection; the driver validates again
        validateReadOnly(statement, { dialect: input.dialect });
      } catch {
        throw new CrossSourceError('query_not_read_only', at, more);
      }
      const sessionKey = JSON.stringify([input.source.connectionId, lc(database)]);
      let session = sessions.get(sessionKey);
      if (!session) {
        try {
          session = await discovery.openReadOnlySession(input.source.connectionId, database, { statementTimeoutMs: limitMs() });
        } catch (error) {
          if (isCrossSourceError(error)) throw new CrossSourceError(error.reasonCode, at, more);
          throw new CrossSourceError(connectionFailure(error, true), at, more);
        }
        sessions.set(sessionKey, session);
        if (!session.readOnlySession) inputsReadOnly = false;
      }
      let result: QueryResult;
      try {
        result = await session.query(statement, rowCap);
      } catch (error) {
        throw new CrossSourceError(connectionFailure(error, false), at, more);
      }
      if (result.truncated || result.rows.length > rowCap) throw new CrossSourceError('input_too_large', at, more);
      const types = new Map(catalog.map((c) => [lc(c.name), c.dataType]));
      tables.push({
        name: input.name,
        // The names the statement asked for, in its order: an engine may return them in another letter case
        columns: names.map((name, i) => ({
          name,
          type: duckdbTypeOfColumn(types.get(lc(name)), result.rows.length > 0) ?? inferColumnType(result.rows.map((r) => r[i])),
        })),
        rows: result.rows,
      });
      inputs.push({ ...at, rows: result.rows.length, durationMs: Date.now() - started });
    }
  } catch (error) {
    await closeAll(sessions);
    throw error;
  }
  await closeAll(sessions);
  options.signal?.throwIfAborted();

  // 2. One DuckDB session that holds these tables and nothing else
  let engine: CrossSourceEngine;
  try {
    engine = await (options.openEngine ?? (() => DuckDBSession.createInMemory() as Promise<CrossSourceEngine>))();
  } catch {
    throw new CrossSourceError('not_supported');
  }
  let joinMs = 0;
  let closed = false;
  const close = async () => {
    if (closed) return;
    closed = true;
    await engine.close().catch(() => undefined);
  };
  /** DuckDB has no statement timeout: past the limit the call fails and the session is closed. */
  const timed = async <R>(run: () => Promise<R>): Promise<R> => {
    if (closed) throw statementTimeout();
    const limit = limitMs();
    const started = Date.now();
    let timer: NodeJS.Timeout | undefined;
    const pending = run();
    const expired = new Promise<never>((_, reject) => {
      timer = setTimeout(() => {
        engine.interrupt?.();
        void close();
        reject(statementTimeout());
      }, limit);
    });
    try {
      return await Promise.race([pending, expired]);
    } finally {
      if (timer) clearTimeout(timer);
      pending.catch(() => undefined);
      joinMs += Date.now() - started;
    }
  };
  /** A failure in DuckDB as a code: its text can quote a value of a row. */
  const inDuckDb = async <R>(run: () => Promise<R>): Promise<R> => {
    try {
      return await timed(run);
    } catch (error) {
      if (isCrossSourceError(error)) throw error;
      // DuckDB names no error code: a column the loaded tables lack is told from the kind of its message, which is not kept
      if (/binder error:[^\n]*(\bcolumn\b[^\n]*\bnot found\b|\bdoes not have a column\b)/i.test(String((error as { message?: unknown } | null)?.message ?? ''))) {
        throw new CrossSourceError('query_column_missing', undefined, { kind: 'undefined column' });
      }
      const code = connectionFailure(error, false);
      // The kind of the mistake from a fixed list; the message, which can quote a value, is dropped here
      const kind = code === 'query_fails' ? dryRunErrorKind(String((error as { message?: unknown } | null)?.message ?? ''), undefined) : undefined;
      throw new CrossSourceError(code, undefined, { kind });
    }
  };

  try {
    try {
      for (const table of tables) await timed(() => createTypedTable(engine, table));
      await engine.lockDown();
    } catch (error) {
      if (isCrossSourceError(error)) throw error;
      const timeout = connectionFailure(error, false) === 'timeout';
      throw new CrossSourceError(timeout ? 'timeout' : 'input_not_loaded');
    }
    const checked = (sql: string): string => {
      try {
        validateReadOnly(sql, { dialect: 'duckdb' });
      } catch {
        throw new CrossSourceError('query_not_read_only');
      }
      return sql;
    };
    const describe = async (sql: string): Promise<QueryColumn[]> => {
      const statement = checked(sql);
      const { columns, rows: described } = await inDuckDb(() => engine.query(`DESCRIBE\n${statement.trim().replace(/;+\s*$/, '')}\n`));
      const [name, type] = [columns.indexOf('column_name'), columns.indexOf('column_type')];
      if (described.length > 0 && (name < 0 || type < 0)) throw new CrossSourceError('not_supported');
      return described.map((row) => ({ name: String(row[name]), dataType: mapDuckDBType(String(row[type])) }));
    };
    const query = async (sql: string, maxRows: number): Promise<QueryResult> => {
      options.signal?.throwIfAborted();
      const statement = checked(sql);
      const cap = Math.max(0, Math.floor(maxRows));
      const result = await inDuckDb(() => engine.queryCapped(statement, cap + 1));
      const kept = result.rows.slice(0, cap).map((r) => r.map(plainValue));
      return { columns: result.columns, rows: kept, rowCount: kept.length, truncated: result.rows.length > cap };
    };
    return await work({
      dialect: 'duckdb',
      readOnlySession: false,
      inputs,
      inputsReadOnly,
      joinMs: () => joinMs,
      describe,
      query,
    });
  } finally {
    await close();
  }
}

async function closeAll(sessions: Map<string, WarehouseSession>): Promise<void> {
  for (const session of sessions.values()) await session.close().catch(() => undefined);
  sessions.clear();
}

/** A failure of a connection or a statement as a code, read from the class of the error: its text is never kept. */
function connectionFailure(error: unknown, opening: boolean): CrossSourceFailureCode {
  const failure = opening ? classifyThrownDryRunError(error) : classifyWarehouseError(error);
  // While a connection opens or its catalog is read no statement was judged: never a code of the query
  // 25006: PostgreSQL refused a write in a read-only transaction
  if (!opening && (failure.class === 'read_only' || failure.engineCode === '25006')) return 'query_not_read_only';
  if (failure.class === 'sql' && !opening) {
    if (failure.engineCode === '42703') return 'query_column_missing';
    if (failure.engineCode === '42P01') return 'query_table_missing';
    return 'query_fails';
  }
  switch (failure.class) {
    case 'timeout':
      return 'timeout';
    case 'permission':
      return 'permission_denied';
    case 'unsupported':
      return 'not_supported';
    default:
      return 'connection_unavailable';
  }
}
