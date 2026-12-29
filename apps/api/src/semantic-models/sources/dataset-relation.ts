/**
 * A dataset as SQL built in code reads it (#673, docs/research/datasets-from-a-query.md
 * section 14.1): the relationship proof, the metric dry run and the key reads
 * between two sources. Pure: no I/O, no logging.
 *
 * A table dataset is named by its table. A query dataset is read through its
 * query, and only while the stored text still passes the rules of a dataset
 * query (`checkDatasetQuery`): one imported before a rule existed, or changed
 * outside the product, reaches no warehouse. The statement that holds the
 * query then runs where every statement of these readers runs: the drivers'
 * validator on the final statement, and the read-only session of the engine.
 *
 * Nothing here holds or returns the query text but the SQL to run.
 */
import type { SqlDialect } from '../../common/sql/sql-analysis';
import { supportsDiscovery } from '../../connections/drivers';
import { checkDatasetQuery, datasetCteSql, datasetRelationRef, DatasetRelationError } from './dataset-query';
import { QUERY_DATASET_NOT_SUPPORTED_YET, parseDatasetSource, sourceOfDataset, type SourceRef } from './dataset-source';

/** Reason code of a check whose query dataset no longer passes the read-only rules: nothing is sent. */
export const QUERY_NOT_READ_ONLY = 'QUERY_NOT_READ_ONLY';

/** A dataset with the sources of its model, as a statement built in code takes it. */
export interface DatasetRelation {
  /** The dataset of the document; its `source` is read, never logged. */
  dataset: unknown;
  /** The sources of the model: the table rules of a query need them. */
  sources: readonly SourceRef[];
  /**
   * #676: the statement runs in the DuckDB session of a query over several
   * sources, which holds its loaded tables (`cross-source-relation.ts`). Only
   * then may a statement hold such a query; on a connection it names tables
   * no engine has.
   */
  inDuckDb?: boolean;
}

/** The query of a dataset does not pass the rules of a dataset query. Holds codes, never the text. */
export class DatasetQueryRefusedError extends Error {
  readonly code = QUERY_NOT_READ_ONLY;
  constructor(readonly problemCodes: string[]) {
    super('The query of the dataset does not pass the read-only rules');
    this.name = 'DatasetQueryRefusedError';
  }
}

/** A query dataset over several sources: no statement of one connection reads it (#676). */
export class DatasetQueryNotSupportedError extends Error {
  readonly code = QUERY_DATASET_NOT_SUPPORTED_YET;
  constructor() {
    super('A query dataset over several sources is not read by a statement of one connection');
    this.name = 'DatasetQueryNotSupportedError';
  }
}

export const isDatasetQueryRefused = (error: unknown): error is DatasetQueryRefusedError =>
  (error as { name?: string } | null)?.name === 'DatasetQueryRefusedError';
export const isDatasetQueryNotSupported = (error: unknown): error is DatasetQueryNotSupportedError =>
  (error as { name?: string } | null)?.name === 'DatasetQueryNotSupportedError';

/**
 * The SQL dialect a dataset query is written in on an engine; null for an
 * engine no dataset query runs on (those without a catalog Knecta reads).
 */
export function datasetQueryDialect(dbType: string | null | undefined): SqlDialect | null {
  switch (dbType) {
    case 'postgresql':
    case 'snowflake':
      return dbType;
    case 'databricks':
      // Follows the one switch of its driver (`NOT_OFFERED`)
      return supportsDiscovery(dbType) ? dbType : null;
    case 's3':
    case 'azure_blob':
      return 'duckdb';
    default:
      return null;
  }
}

/**
 * The stand-in source of the datasets whose query reads several sources
 * (#676). A statement over them runs in DuckDB, on no connection: where code
 * routes a statement by the source of its datasets, they are of this one. No
 * source of a model has the key (a source key is a slug, with no `_`), and no
 * connection the id (an id is a UUID).
 */
export const CROSS_SOURCE_ENGINE_KEY = 'knecta_duckdb';
export const CROSS_SOURCE_ENGINE_CONNECTION = 'knecta:duckdb';
/** The engine type of that source: `sqlDialectOf` reads it as DuckDB. */
export const CROSS_SOURCE_ENGINE_TYPE = 'duckdb';

export interface CrossSourceEngineSource {
  key: typeof CROSS_SOURCE_ENGINE_KEY;
  connectionId: typeof CROSS_SOURCE_ENGINE_CONNECTION;
  databaseName: null;
  dbType: typeof CROSS_SOURCE_ENGINE_TYPE;
}

export const CROSS_SOURCE_ENGINE: CrossSourceEngineSource = Object.freeze({
  key: CROSS_SOURCE_ENGINE_KEY,
  connectionId: CROSS_SOURCE_ENGINE_CONNECTION,
  databaseName: null,
  dbType: CROSS_SOURCE_ENGINE_TYPE,
});

/**
 * Where a dataset is read, as one key: the key of its source, or the stand-in
 * key of DuckDB for a dataset whose query reads several sources. Null when it
 * cannot be told. Two datasets with different keys cannot be joined in one
 * statement of a connection.
 */
export function datasetPlaceKey(dataset: unknown, sources: readonly SourceRef[]): string | null {
  if (isCrossSourceQueryDataset(dataset, sources)) return CROSS_SOURCE_ENGINE_KEY;
  return sourceOfDataset(dataset, sources)?.key ?? null;
}

/** True for a dataset whose query reads several sources of the model. */
export function isCrossSourceQueryDataset(dataset: unknown, sources: readonly SourceRef[]): boolean {
  if (sources.length < 2) return false;
  const parsed = parseDatasetSource(dataset, sources);
  return parsed.kind === 'query' && parsed.engine === 'duckdb';
}

/** How SQL built in code can read a dataset. */
export type DatasetReadiness =
  /** A table, or a `source` that names nothing: read as ever. */
  | { kind: 'table' }
  /** A query over one source that passes the rules. */
  | { kind: 'query' }
  /** A query that does not pass the rules: `problemCodes` say why. */
  | { kind: 'refused'; problemCodes: string[] }
  /** A query over several sources that passes the rules (#676): it runs in DuckDB, never on one connection. */
  | { kind: 'several_sources' };

/**
 * Whether SQL may read a dataset, decided again on every read. The length
 * limit of the setting is not applied: it is a rule of writing a query, and a
 * stored one was held to it then.
 */
export function datasetReadiness(dataset: unknown, dialect: SqlDialect, sources: readonly SourceRef[] = []): DatasetReadiness {
  const parsed = parseDatasetSource(dataset, sources);
  if (parsed.kind !== 'query') return { kind: 'table' };
  if (parsed.engine !== 'connection') {
    // Without the sources of the model its tables cannot be placed: not read
    if (sources.length === 0) return { kind: 'several_sources' };
    const cross = checkDatasetQuery(parsed.sql, 'duckdb', { maxQueryLength: Number.MAX_SAFE_INTEGER, sources, sourceKeys: parsed.sourceKeys, crossSource: true });
    return cross.ok ? { kind: 'several_sources' } : { kind: 'refused', problemCodes: [...new Set(cross.problems.map((p) => p.code))] };
  }
  const check = checkDatasetQuery(parsed.sql, dialect, {
    maxQueryLength: Number.MAX_SAFE_INTEGER,
    ...(sources.length > 0 ? { sources, sourceKeys: parsed.sourceKeys } : {}),
  });
  return check.ok ? { kind: 'query' } : { kind: 'refused', problemCodes: [...new Set(check.problems.map((p) => p.code))] };
}

/**
 * Throws unless SQL may read the dataset. A query over several sources is read
 * only by a statement of its DuckDB session (`inDuckDb`).
 */
export function assertDatasetReadable(dataset: unknown, dialect: SqlDialect, sources: readonly SourceRef[] = [], inDuckDb = false): void {
  const ready = datasetReadiness(dataset, dialect, sources);
  if (ready.kind === 'refused') throw new DatasetQueryRefusedError(ready.problemCodes);
  if (ready.kind === 'several_sources' && !(inDuckDb && dialect === 'duckdb' && sources.length > 0)) throw new DatasetQueryNotSupportedError();
}

/**
 * A query dataset as a CTE of a statement built in code (`<name> AS (<query>)`),
 * after the rules were checked; null for a table dataset, which the statement
 * names by its table. Throws `DatasetQueryRefusedError` for a query that does
 * not pass, before anything is built.
 */
export function checkedDatasetCte(relation: DatasetRelation, dialect: SqlDialect, name: string): string | null {
  assertDatasetReadable(relation.dataset, dialect, relation.sources, relation.inDuckDb);
  try {
    return datasetCteSql(relation.dataset, dialect, name, relation.sources);
  } catch (error) {
    if (error instanceof DatasetRelationError) throw new DatasetQueryRefusedError([error.code]);
    throw error;
  }
}

/**
 * What stands after FROM for a dataset, without an alias, after the rules were
 * checked: the quoted table, or the query in brackets.
 */
export function checkedDatasetRef(relation: DatasetRelation, dialect: SqlDialect): string {
  assertDatasetReadable(relation.dataset, dialect, relation.sources, relation.inDuckDb);
  try {
    return datasetRelationRef(relation.dataset, dialect, relation.sources);
  } catch (error) {
    if (error instanceof DatasetRelationError) throw new DatasetQueryRefusedError([error.code]);
    throw error;
  }
}
