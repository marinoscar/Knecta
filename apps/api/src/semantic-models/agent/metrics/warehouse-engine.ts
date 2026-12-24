/** The SQL engine of a connection in plain words, for prompts (#563). */
const ENGINES: Record<string, string> = {
  postgresql: 'PostgreSQL',
  mysql: 'MySQL',
  sqlserver: 'SQL Server',
  databricks: 'Databricks',
  snowflake: 'Snowflake',
  // Data lakes are queried with DuckDB
  s3: 'DuckDB',
  azure_blob: 'DuckDB',
  // Where a statement over datasets of several connections runs (#676); no connection has this type
  duckdb: 'DuckDB',
};

export function warehouseEngineName(databaseType: string | null | undefined): string | null {
  return ENGINES[(databaseType ?? '').toLowerCase()] ?? null;
}
