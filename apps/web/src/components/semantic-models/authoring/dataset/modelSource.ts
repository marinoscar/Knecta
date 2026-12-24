import type { SemanticModelSource, SourceChoice } from '../../../../types';
import { placeOfDataset, severalSources, sourceChoice, type TableScope } from '../../modelSources';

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

/** `sourceKeys` of a request about a query: the one source it reads, in a model with several. */
export const sourceKeysOf = (source: ModelSource | null | undefined): { sourceKeys?: string[] } => (source?.key ? { sourceKeys: [source.key] } : {});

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
