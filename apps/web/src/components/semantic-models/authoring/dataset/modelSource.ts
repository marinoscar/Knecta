/** Where the tables of a semantic model are, as the authoring dialogs name it (#623). */
export interface ModelSource {
  connectionId: string;
  connectionName: string;
  databaseName: string;
  /** The kind of database ("postgresql"), when the model says. */
  dbType?: string;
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
