/**
 * Reading a query dataset from code (#673, docs/research/datasets-from-a-query.md
 * sections 11, 12.1 and 14.1): the profile of a regeneration, the result
 * columns of the drift and the values of the value index.
 *
 * One way in, in this order:
 * 1. `prepareDatasetRelation`, pure: the stored query passes the rules of a
 *    dataset query again (`analyzeDatasetQuery`), or it is refused with a
 *    reason code and nothing connects.
 * 2. `withDatasetRelation`: a read-only session of its own, outside the pool,
 *    with the caller's time limit. Every statement goes through the shared
 *    read-only validator here, and through the driver's again.
 *
 * SQL over the dataset is written with `datasetRelationSql` only. Plain
 * functions over the discovery service, so that `semantic-models` and
 * `ontologies` share them without a module cycle.
 *
 * Nothing here logs, and no error it returns holds the query text, a value or
 * a message of the database: a failure is a reason code.
 */
import type { QueryColumn, QueryResult, SessionOptions, WarehouseSession } from '../../connections/drivers/driver.interface';
import { validateReadOnly } from '../../connections/drivers/read-only-sql';
import { classifyThrownDryRunError, classifyWarehouseError } from '../../connections/drivers/warehouse-error';
import type { SqlDialect } from '../../data-agent/agent/sql/sql-analysis';
import { analyzeDatasetQuery, datasetRelationSql, type DatasetQueryRead } from './dataset-query';
import { datasetQueryDialect } from './dataset-relation';
import { parseDatasetSource, type SourceRef } from './dataset-source';

/** The alias of the relation in every statement built here. */
export const RELATION_ALIAS = 'knecta_relation';

/** A source of the model with its engine (`ModelSource` and `RunSource` fit). */
export interface RelationSource extends SourceRef {
  /** Null when the connection no longer exists. */
  dbType: string | null;
}

/** The one call of the discovery service a relation needs. */
export interface RelationDiscovery {
  openReadOnlySession(connectionId: string, databaseName: string | undefined, options: SessionOptions): Promise<WarehouseSession>;
}

/**
 * Why a query dataset is not read. `query_not_read_only` and
 * `query_table_not_in_model`: the stored query no longer passes the rules.
 */
export type RelationRefusal =
  | 'not_a_query'
  | 'multi_source_not_supported'
  | 'source_unresolved'
  | 'engine_not_supported'
  | 'query_not_read_only'
  | 'query_table_not_in_model';

export interface PreparedRelation {
  ok: true;
  dataset: unknown;
  source: RelationSource;
  sources: readonly RelationSource[];
  dialect: SqlDialect;
  /** The tables the query reads, each with its database where one is known. */
  reads: DatasetQueryRead[];
  /** The database the session opens; undefined: that of the connection. */
  database: string | undefined;
}

export interface RefusedRelation {
  ok: false;
  reasonCode: RelationRefusal;
  /** Codes of the rules that refuse the query; never its text. */
  problemCodes: string[];
}

/**
 * Whether code may read a query dataset, decided on every read, before any
 * connection: one statement, read-only, over tables of the one source it
 * names. `maxQueryLength` is the setting, when the caller has it.
 */
export function prepareDatasetRelation(
  dataset: unknown,
  sources: readonly RelationSource[],
  options: { maxQueryLength?: number; datasets?: readonly unknown[] } = {},
): PreparedRelation | RefusedRelation {
  const refused = (reasonCode: RelationRefusal, problemCodes: string[] = []): RefusedRelation => ({ ok: false, reasonCode, problemCodes });
  const parsed = parseDatasetSource(dataset, sources);
  if (parsed.kind !== 'query') return refused('not_a_query');
  if (parsed.sourceKeys.length > 1) return refused('multi_source_not_supported');
  const source = sources.find((s) => s.key === parsed.sourceKeys[0]);
  if (!source) return refused('source_unresolved');
  const dialect = datasetQueryDialect(source.dbType);
  if (!dialect) return refused('engine_not_supported');

  const analysis = analyzeDatasetQuery(parsed.sql, dialect, {
    // A stored query was held to the limit when it was written
    maxQueryLength: options.maxQueryLength ?? Number.MAX_SAFE_INTEGER,
    sources,
    sourceKeys: [source.key],
    datasets: options.datasets,
  });
  if (!analysis.ok) {
    const codes = [...new Set(analysis.problems.map((p) => p.code))];
    return refused(codes.every((c) => c === 'unknown_table') ? 'query_table_not_in_model' : 'query_not_read_only', codes);
  }
  return {
    ok: true,
    dataset,
    source,
    sources,
    dialect,
    reads: analysis.reads,
    database: source.databaseName ?? analysis.reads.find((r) => r.database)?.database ?? undefined,
  };
}

/** A read-only session over one query dataset. */
export interface RelationSession {
  dialect: SqlDialect;
  /** What stands after FROM for the dataset, with its alias (`RELATION_ALIAS` when none is given). */
  relation(alias?: string): string;
  /** One read-only statement; the shared validator runs on it first. */
  query(sql: string, maxRows: number): Promise<QueryResult>;
  /** The columns of the dataset by a run of zero rows; `unknown` types where the engine tells none. */
  columns(): Promise<QueryColumn[]>;
  /**
   * Reads at most `maxRows` rows of the dataset and tells only how many there were: the rows are
   * dropped here and never returned. The engine has to work out every field of those rows, so an
   * error that only rows raise (a division by zero, a value that does not cast) rejects.
   */
  sampleRows(maxRows: number): Promise<number>;
  /** True when the engine itself refuses a write in this session. */
  readOnlySession: boolean;
}

/**
 * Opens the session, runs `work` and closes it. Rejects with the driver's
 * error when the session cannot be opened or a statement fails: the caller
 * turns it into a reason code (`relationFailureCode`), never into text.
 */
export async function withDatasetRelation<T>(
  discovery: RelationDiscovery,
  prepared: PreparedRelation,
  options: {
    statementTimeoutMs: number;
    /**
     * Called once the session is open. A caller that has not been called when this rejects knows the
     * session never opened, which says nothing about the query (`relationFailureCode(error, true)`).
     */
    onOpened?: () => void;
  },
  work: (session: RelationSession) => Promise<T>,
): Promise<T> {
  const { dataset, dialect, sources, source } = prepared;
  const session = await discovery.openReadOnlySession(source.connectionId, prepared.database, { statementTimeoutMs: options.statementTimeoutMs });
  try {
    options.onOpened?.();
    const relation = (alias = RELATION_ALIAS) => datasetRelationSql(dataset, dialect, alias, sources);
    const checked = (sql: string): string => {
      validateReadOnly(sql, { dialect });
      return sql;
    };
    return await work({
      dialect,
      relation,
      readOnlySession: session.readOnlySession === true,
      query: (sql, maxRows) => session.query(checked(sql), maxRows),
      sampleRows: async (maxRows) => {
        const limit = Math.max(1, Math.floor(maxRows));
        return (await session.query(checked(`SELECT * FROM ${relation()} LIMIT ${limit}`), limit)).rowCount;
      },
      columns: async () => {
        const sql = checked(`SELECT * FROM ${relation()} LIMIT 0`);
        if (session.describe) return session.describe(sql);
        return (await session.query(sql, 1)).columns.map((name) => ({ name, dataType: 'unknown' }));
      },
    });
  } finally {
    await session.close();
  }
}

/**
 * A failure of the session or of a statement as a reason code:
 * `query_fails` when the database refuses the statement itself
 * (`query_column_missing`, `query_table_missing` where the engine says so),
 * `query_not_read_only` when a validator or the read-only session refuses a
 * write, otherwise why it could not run (`timeout`, `permission_denied`,
 * `not_supported`, `connection_unavailable`). With `opening`, the session never
 * opened: no statement was judged, so the code is never one of the query's.
 */
export function relationFailureCode(error: unknown, opening = false): string {
  const failure = opening ? classifyThrownDryRunError(error) : classifyWarehouseError(error);
  // 25006: PostgreSQL refused a write in a read-only transaction
  if (failure.class === 'read_only' || failure.engineCode === '25006') return 'query_not_read_only';
  if (failure.class === 'sql' && !opening) {
    // PostgreSQL says which name is gone; other engines only that the statement fails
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

/** True for the codes of `relationFailureCode` that say the query itself is at fault. */
export const isQueryFault = (code: string): boolean => code.startsWith('query_');

/** `"col"`, as PostgreSQL, Snowflake and DuckDB quote a name. */
export const quoteColumn = (name: string): string => `"${name.replace(/"/g, '""')}"`;
