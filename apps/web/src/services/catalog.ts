/**
 * The catalog over all connections (#640): browse and search tables for the
 * table picker. Names, types, estimates and comments, never a data value.
 */
import { ApiError, api } from './api';
import { hasErrorCode } from './errorCodes';
import { retryAfterSeconds } from './semanticModelSuggestions';
import type { ColumnInfo, TableReference } from '../types';

/** Rows of one catalog page. */
export const CATALOG_PAGE_SIZE = 50;
/** Limits of one run, and of one search or "Select all" (design record, section 16). */
export const MAX_RUN_TABLES = 2000;
export const MAX_RUN_CONNECTIONS = 20;
export const MAX_SEARCH_CONNECTIONS = 20;

export type CatalogKind = 'warehouse' | 'files';
export type CatalogTableType = 'table' | 'view' | 'files';
export type CatalogReason = 'timeout' | 'permission_denied' | 'discovery_failed';

export interface CatalogConnection {
  id: string;
  name: string;
  dbType: string;
  kind: CatalogKind;
  databaseName: string | null;
  capabilities: { discovery: boolean };
  lastTestedAt: string | null;
  /** Only when every listing of the connection is in the API's memory. */
  tableCountEstimate?: number;
}

export interface CatalogDatabase {
  name: string;
  /** The database the connection is set to. A default, not a limit. */
  default?: boolean;
}

/** Whether every database the login can read was listed, or only the saved one, and why. */
export interface CatalogListing {
  status: 'complete' | 'saved_only';
  reason?: CatalogReason | 'not_supported';
}

export interface CatalogDatabases {
  databases: CatalogDatabase[];
  listing: CatalogListing;
}

export interface CatalogSchema {
  name: string;
  /** Null, with `reason`, when the schema could not be listed. */
  tableCount: number | null;
  reason?: CatalogReason;
}

export interface CatalogTable {
  connectionId: string;
  connectionName: string;
  dbType: string;
  database: string;
  schema: string;
  name: string;
  type: CatalogTableType;
  rowCountEstimate?: number;
  columnCount?: number;
  comment?: string;
}

export interface CatalogPartial {
  connectionId: string;
  reason: CatalogReason;
}

export interface CatalogTablesPage {
  items: CatalogTable[];
  total: number;
  page: number;
  pageSize: number;
  totalPages: number;
  partial: CatalogPartial[];
}

/** What `tables` and `resolve` select by. One of `q`, `database` and `schema` is required. */
export interface CatalogFilter {
  connectionIds: string[];
  database?: string;
  schema?: string;
  q?: string;
  type?: CatalogTableType;
}

export type CatalogSort = 'name' | 'rows';

export interface ResolvedTable extends TableReference {
  type: CatalogTableType;
  rowCountEstimate?: number;
  columnCount?: number;
}

function queryOf(values: Record<string, string | number | boolean | undefined>): URLSearchParams {
  const params = new URLSearchParams();
  for (const [k, v] of Object.entries(values)) if (v !== undefined && v !== '' && v !== false) params.set(k, String(v));
  return params;
}

export function listCatalogConnections(): Promise<CatalogConnection[]> {
  return api.get<CatalogConnection[]>('/catalog/connections');
}

/** An API that says nothing of the listing answered a complete one. */
export async function listCatalogDatabases(connectionId: string, refresh = false): Promise<CatalogDatabases> {
  const answer = await api.get<{ databases: CatalogDatabase[]; listing?: CatalogListing }>(`/catalog/connections/${connectionId}/tree?${queryOf({ refresh })}`);
  return { databases: answer.databases, listing: answer.listing ?? { status: 'complete' } };
}

export async function listCatalogSchemas(connectionId: string, database: string, refresh = false): Promise<CatalogSchema[]> {
  const answer = await api.get<{ schemas: CatalogSchema[] }>(`/catalog/connections/${connectionId}/tree?${queryOf({ database, refresh })}`);
  return answer.schemas;
}

export function searchCatalogTables(filter: CatalogFilter, options: { sort: CatalogSort; page: number; refresh?: boolean }): Promise<CatalogTablesPage> {
  const { connectionIds, ...rest } = filter;
  const params = queryOf({ ...rest, ...options, pageSize: CATALOG_PAGE_SIZE });
  for (const id of connectionIds) params.append('connectionIds', id);
  return api.get<CatalogTablesPage>(`/catalog/tables?${params}`);
}

/** Every table the filter matches, for "Select all". Writes nothing. */
export function resolveCatalogTables(filter: CatalogFilter): Promise<{ items: ResolvedTable[]; total: number; partial: CatalogPartial[] }> {
  return api.post('/catalog/tables/resolve', { filter });
}

export function listCatalogColumns(table: TableReference): Promise<ColumnInfo[]> {
  const { connectionId, database, schema, table: name } = table;
  return api.get<ColumnInfo[]>(`/catalog/tables/columns?${queryOf({ connectionId, database, schema, table: name })}`);
}

// ------------------------------------------------------------------ words

const DB_TYPE_LABELS: Record<string, string> = {
  postgresql: 'PostgreSQL',
  mysql: 'MySQL',
  sqlserver: 'SQL Server',
  databricks: 'Databricks',
  snowflake: 'Snowflake',
  s3: 'S3',
  azure_blob: 'Azure Blob Storage',
};

export function dbTypeLabel(dbType: string): string {
  return DB_TYPE_LABELS[dbType] ?? dbType;
}

export const TABLE_TYPE_LABELS: Record<CatalogTableType, string> = { table: 'Table', view: 'View', files: 'Files' };

/** The folder a data lake connection starts at is stored as the schema `_root`. */
export function schemaLabel(schema: string): string {
  return schema === '_root' ? 'Top folder' : schema;
}

/** Why something could not be listed. A timeout and a failure read the same to a person. */
export function catalogReasonText(reason: CatalogReason | 'no_discovery' | undefined): string {
  if (reason === 'no_discovery') return 'Knecta cannot list its tables yet';
  return reason === 'permission_denied' ? 'the connection may not read it' : 'it could not be read in time or at all';
}

/** Why only the saved database of a connection is offered. */
export function listingReasonText(reason: CatalogListing['reason']): string {
  if (reason === 'permission_denied') return 'its login may not list the others';
  if (reason === 'not_supported') return 'Knecta reads only that one on this type of connection';
  return 'the others could not be read in time or at all';
}

/** Words for a failed catalog request. */
export function catalogErrorMessage(err: unknown): string {
  if (err instanceof ApiError) {
    if (err.status === 429) {
      const s = retryAfterSeconds(err);
      return `Too many requests. Try again in ${s ? `${s} ${s === 1 ? 'second' : 'seconds'}` : 'a minute'}.`;
    }
    if (err.status === 403) return 'You do not have permission to read connections.';
    if (hasErrorCode(err, 'CATALOG_UNAVAILABLE')) {
      const reason = (err.details as { reason?: CatalogReason } | undefined)?.reason;
      return reason === 'permission_denied'
        ? "The connection's user may not read this. Ask for access in the data source, then try again."
        : 'The data source could not be read in time or at all. Check the connection, then try again.';
    }
    if (hasErrorCode(err, 'DATABASE_NOT_FOUND')) return 'The connection has no such database any more, or its user may not read it.';
    if (hasErrorCode(err, 'SOURCE_NOT_DISCOVERABLE')) return 'Knecta cannot list the tables of this type of connection yet.';
    if (hasErrorCode(err, 'SELECTION_TOO_LARGE')) return `More than ${MAX_RUN_TABLES.toLocaleString('en-US')} tables match. Narrow the search.`;
    if (err.status === 404) return 'This connection no longer exists.';
  }
  return err instanceof Error && err.message ? err.message : 'The tables could not be read';
}
