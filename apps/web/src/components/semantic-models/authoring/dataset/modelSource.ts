import type { QuerySourceBody } from '../../../../services/semanticModelDatasetQueries';
import type { SemanticModelSource, SourceChoice } from '../../../../types';
import { placeOfDataset, severalSources, sourceChoice, type TableScope } from '../../modelSources';
import { knectaValue } from '../../review/datasetDocument';

/** Where the tables of a semantic model are, as the authoring dialogs name it (#623). */
export interface ModelSource {
  connectionId: string;
  connectionName: string;
  databaseName: string;
  /** The kind of database ("postgresql"), when the model says. */
  dbType?: string;
  /** The key of this source in a model with several: a query names its one source by it (#672). Left out with one source. */
  key?: string;
  /** #647: how the requests for a new dataset name it. Left out for a model with one source, which needs none. */
  choice?: SourceChoice;
  /**
   * #676: the further connections a query over several reads. This source is
   * then the first of them, and the query is DuckDB SQL that Knecta runs
   * itself. Left out, or empty, for a query over one connection and for a table.
   */
  also?: ModelSource[];
}

/** The place the API gave an entry; null when the model does not have its source. */
export function modelSourceOfEntry(entry: Omit<TableScope, 'table'>, sources: readonly SemanticModelSource[] | undefined): ModelSource | null {
  const source = severalSources(sources) ? sources.find((s) => s.key === entry.sourceKey) : sources?.[0];
  if (!source) return null;
  const choice = sourceChoice(entry, sources);
  return {
    connectionId: source.connectionId,
    connectionName: source.connectionName,
    databaseName: source.databaseName ?? entry.database ?? '',
    dbType: source.dbType,
    ...(severalSources(sources) ? { key: source.key } : {}),
    ...(choice ? { choice } : {}),
  };
}

/** The connection a stored dataset is on in a model with several; null when that cannot be told. */
export function modelSourceOfDataset(dataset: unknown, sources: readonly SemanticModelSource[]): ModelSource | null {
  // #676: a query over several connections is on each of them; all must still be sources of the model
  const keys = querySourceKeys(dataset);
  if (keys.length > 1 && severalSources(sources)) {
    const all = keys.map((key) => modelSourceOfEntry({ sourceKey: key }, sources));
    const [first, ...rest] = all;
    return first && rest.every((s): s is ModelSource => s !== null) ? { ...first, also: rest } : null;
  }
  const place = placeOfDataset(dataset, sources);
  return (
    place && {
      connectionId: place.source.connectionId,
      connectionName: place.source.connectionName,
      databaseName: place.database ?? '',
      dbType: place.source.dbType,
      ...(severalSources(sources) ? { key: place.source.key } : {}),
    }
  );
}

/** The sources of a model as the query step offers them: a query reads one of them (#672). */
export function querySources(sources: readonly SemanticModelSource[] | undefined): ModelSource[] {
  if (!severalSources(sources)) return [];
  return sources.flatMap((s) => modelSourceOfEntry({ sourceKey: s.key }, sources) ?? []);
}

/** Every connection a query reads: the source, then those it reads besides (#676). */
export const sourcesOfQuery = (source: ModelSource | null | undefined): ModelSource[] => (source ? [source, ...(source.also ?? [])] : []);

/** The query reads two or more connections: DuckDB SQL, each table prefixed with its source (#676). */
export const readsSeveral = (source: ModelSource | null | undefined): boolean => (source?.also?.length ?? 0) > 0;

/** `sourceKeys` of a request about a query: the sources it reads, in a model with several. Nothing with one source. */
export function sourceKeysOf(source: ModelSource | null | undefined): { sourceKeys?: string[] } {
  const keys = sourcesOfQuery(source).flatMap((s) => (s.key ? [s.key] : []));
  return keys.length > 0 ? { sourceKeys: keys } : {};
}

/**
 * #1324: the source is a connection the model does not read yet, chosen for a
 * new dataset. It has no key: the model gives it one when the dataset is saved.
 */
export const isNewToModel = (source: ModelSource | null | undefined): boolean => !!source && !source.key && !!source.choice && 'connectionId' in source.choice;

/**
 * What every request about a query (test, draft, save) says about where it
 * runs: the sources of the model it reads by their keys, or the connection
 * and database the model does not have yet. Never both: the API refuses that.
 */
export function querySourceBody(source: ModelSource | null | undefined): QuerySourceBody {
  return isNewToModel(source) ? { datasetSource: source?.choice } : sourceKeysOf(source);
}

/**
 * The source of the model that reads exactly this connection and database, or
 * the place itself. "Another connection" lists every connection, so a person
 * can choose one the model has: the query is then one of that source.
 */
export function asSourceOfModel(place: ModelSource, own: readonly ModelSource[]): ModelSource {
  return own.find((s) => s.connectionId === place.connectionId && s.databaseName === place.databaseName) ?? place;
}

/** The same connection and database, whatever else the query reads. */
export const sameSource = (a: ModelSource | null, b: ModelSource | null): boolean =>
  a !== null && b !== null && a.connectionId === b.connectionId && a.databaseName === b.databaseName && a.key === b.key;

/**
 * How a query over several connections names a source: its key, with `-`
 * written as `_` (the rule of the API, `sourceAlias`).
 */
export const sourceAlias = (key: string): string => key.replace(/-/g, '_');

/** Where `GET tables/available` read the tables: the database, and whether the source fixes it (#676). */
export interface TablePlace {
  database?: string;
  databaseFixed?: boolean;
}

/**
 * A table as a query writes it. Over one connection: `database.schema.table`.
 * Over several (#676): `<source>.<schema>.<table>`, the source being the
 * alias of its key. The database of the source is not written, since the
 * source says it; a source of a whole connection fixes none, so the database
 * the tables were read in (`place`) stands in front of the schema:
 * `<source>.<database>.<schema>.<table>`.
 */
export function tableNameIn(source: ModelSource, table: { schema: string; table: string }, several: boolean, place?: TablePlace): string {
  if (several && source.key) {
    const database = place && place.databaseFixed === false ? place.database : undefined;
    return [sourceAlias(source.key), database, table.schema, table.table].filter(Boolean).join('.');
  }
  return [source.databaseName, table.schema, table.table].filter(Boolean).join('.');
}

/** The `source_keys` a query dataset states (`source_kind: query`); empty for a table and for a model with one source. */
export function querySourceKeys(dataset: unknown): string[] {
  if (knectaValue(dataset, 'source_kind') !== 'query') return [];
  const keys = knectaValue(dataset, 'source_keys');
  return Array.isArray(keys) ? keys.filter((k): k is string => typeof k === 'string' && k.trim() !== '') : [];
}

const ENGINES: Record<string, string> = {
  postgresql: 'PostgreSQL',
  postgres: 'PostgreSQL',
  mysql: 'MySQL',
  sqlserver: 'SQL Server',
  mssql: 'SQL Server',
  snowflake: 'Snowflake',
  databricks: 'Databricks',
  bigquery: 'BigQuery',
  redshift: 'Redshift',
  duckdb: 'DuckDB',
  s3: 'Amazon S3',
  azure_blob: 'Azure Blob Storage',
};

/** "PostgreSQL" for `postgresql`; null when the kind is not known. */
export function engineLabel(dbType: string | undefined): string | null {
  if (!dbType) return null;
  return ENGINES[dbType.toLowerCase()] ?? dbType;
}

/** "Shop warehouse · PostgreSQL". */
export const sourceLabel = (source: ModelSource): string => [source.connectionName, engineLabel(source.dbType)].filter(Boolean).join(' · ');

/** The connection names of the keys a test answers with, for a query over several: `{ sales: "Warehouse" }`. */
export function sourceNamesByKey(source: ModelSource | null | undefined): Record<string, string> {
  return Object.fromEntries(sourcesOfQuery(source).flatMap((s) => (s.key ? [[s.key, s.connectionName] as const] : [])));
}
