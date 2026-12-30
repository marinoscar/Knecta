/**
 * The catalog over all connections (#640): browse and search tables for the
 * table picker. Names, types, estimates and comments, never a data value.
 */
import { ApiError, api } from './api';
import { catalogFailureMessage } from './catalogFailure';
import { accessSentence, hasErrorCode } from './errorCodes';
import { retryAfterSeconds } from './semanticModelSuggestions';
import type { ColumnInfo, TableReference } from '../types';

/** Tables of one page of a search. */
export const CATALOG_PAGE_SIZE = 25;
/** Databases or schemas of one page of a list. */
export const LEVEL_PAGE_SIZE = 50;
/** Limits of one run; also of one search and of one "Select all" (design record, section 16). */
export const MAX_RUN_TABLES = 2000;
export const MAX_RUN_CONNECTIONS = 20;

export type CatalogKind = 'warehouse' | 'files';
export type CatalogTableType = 'table' | 'view' | 'files';
/**
 * `too_many_matches`: the data source gives only so many. `no_warehouse`: it
 * needs one running, to count only (a schema's `reason`) or also to list and
 * search. `unity_catalog_required`: Databricks tables outside Unity Catalog.
 */
export type CatalogReason = 'timeout' | 'permission_denied' | 'discovery_failed' | 'too_many_matches' | 'no_warehouse' | 'unity_catalog_required';

export interface CatalogConnection {
  id: string;
  name: string;
  dbType: string;
  kind: CatalogKind;
  databaseName: string | null;
  capabilities: { discovery: boolean };
  lastTestedAt: string | null;
  /** Only when all its tables were counted or listed and that is in the API's memory. */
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
  /** Null, with `reason`, when its tables could not be counted. */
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
  /** Null while the number of matches is not known: `hasMore` then says whether there is another page. */
  total: number | null;
  totalIsExact?: boolean;
  page: number;
  pageSize: number;
  totalPages: number | null;
  hasMore?: boolean;
  partial: CatalogPartial[];
  /** What was searched on each connection: all its databases, the one asked for, or only the saved one. */
  scope?: { connectionId: string; searched: 'account' | 'database' | 'saved_database' }[];
  /** Only for a refresh: when the tables were read again. */
  readAt?: string;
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

/** Entries the API gives of a level of the tree at once. */
const TREE_PAGE_SIZE = 100;

interface TreePage {
  items?: CatalogDatabase[];
  /** What an older API calls `items`; it answers every entry at once. */
  databases?: CatalogDatabase[];
  totalPages?: number;
  listing?: CatalogListing;
  readAt?: string;
}

/**
 * When each connection was last read again (`readAt` of the answer to a
 * refresh). Sent with what is asked next: another server of the API may still
 * hold an older listing.
 */
const readAgainAt = new Map<string, string>();

function readAgain(connectionIds: readonly string[], readAt: string | undefined): void {
  // An older API does not say it; of two refreshes, the later one counts
  if (readAt) for (const id of connectionIds) if (readAt > (readAgainAt.get(id) ?? '')) readAgainAt.set(id, readAt);
}

/** The latest of the connections asked about; ISO instants sort as text. */
const notBefore = (connectionIds: readonly string[]): string | undefined =>
  connectionIds.flatMap((id) => readAgainAt.get(id) ?? []).sort().pop();

/**
 * Every database of a connection, on all its pages. Past the API's memory for
 * the first page is past it for all. An API that says nothing of the listing
 * answered a complete one.
 */
export async function listCatalogDatabases(connectionId: string, refresh = false): Promise<CatalogDatabases> {
  const read = (page: number) =>
    api.get<TreePage>(
      `/catalog/connections/${connectionId}/tree?${queryOf({ page, pageSize: TREE_PAGE_SIZE, refresh: refresh && page === 1, notBefore: notBefore([connectionId]) })}`,
    );
  const first = await read(1);
  readAgain([connectionId], first.readAt);
  const others = await Promise.all(Array.from({ length: (first.totalPages ?? 1) - 1 }, (_, i) => read(i + 2)));
  return { databases: [first, ...others].flatMap((p) => p.items ?? p.databases ?? []), listing: first.listing ?? { status: 'complete' } };
}

/** One page of the databases of a connection, or of the schemas of one of them: what a list shows that filters as the person types. */
export interface CatalogLevelPage<T> {
  items: T[];
  total: number;
  page: number;
  totalPages: number;
  /** Of the databases only. */
  listing?: CatalogListing;
}

export interface CatalogLevelRequest {
  connectionId: string;
  /** Its schemas; without one, the databases of the connection. */
  database?: string;
  /** Text in the name. */
  q?: string;
  page: number;
  refresh?: boolean;
}

export async function readCatalogLevel<T extends CatalogDatabase | CatalogSchema>({ connectionId, ...rest }: CatalogLevelRequest, signal?: AbortSignal): Promise<CatalogLevelPage<T>> {
  const params = queryOf({ ...rest, pageSize: LEVEL_PAGE_SIZE, notBefore: notBefore([connectionId]) });
  const level = await api.get<CatalogLevelPage<T> & { readAt?: string }>(`/catalog/connections/${connectionId}/tree?${params}`, { signal });
  readAgain([connectionId], level.readAt);
  return level;
}

export async function searchCatalogTables(
  filter: CatalogFilter,
  options: { sort: CatalogSort; page: number; refresh?: boolean },
  signal?: AbortSignal,
): Promise<CatalogTablesPage> {
  const { connectionIds, ...rest } = filter;
  const params = queryOf({ ...rest, ...options, pageSize: CATALOG_PAGE_SIZE, notBefore: notBefore(connectionIds) });
  for (const id of connectionIds) params.append('connectionIds', id);
  const page = await api.get<CatalogTablesPage>(`/catalog/tables?${params}`, { signal });
  readAgain(connectionIds, page.readAt);
  return page;
}

/** Every table the filter matches, for "Select all". Writes nothing. */
export function resolveCatalogTables(filter: CatalogFilter): Promise<{ items: ResolvedTable[]; total: number; partial: CatalogPartial[] }> {
  const since = notBefore(filter.connectionIds);
  return api.post(`/catalog/tables/resolve${since ? `?${queryOf({ notBefore: since })}` : ''}`, { filter });
}

export function listCatalogColumns(table: TableReference): Promise<ColumnInfo[]> {
  const { connectionId, database, schema, table: name } = table;
  return api.get<ColumnInfo[]>(`/catalog/tables/columns?${queryOf({ connectionId, database, schema, table: name })}`);
}

/** How often people queried a table, from the query history of its connection (#1349). Counts only. */
export interface CatalogTableUsage {
  database: string;
  schema: string;
  table: string;
  queries: number;
  people: number;
}

export interface CatalogUsage {
  /** Any other than `ok` comes with no tables: the picker then says nothing of use. */
  status: 'ok' | 'off' | 'needs_permission' | 'not_supported' | 'unavailable';
  days: number;
  /** The most queried first, at most 5,000. */
  tables: CatalogTableUsage[];
  truncated: boolean;
}

/** The tables of a connection that people query. Without `days` those of the connection's own setting. The API takes 10 a minute. */
export function getCatalogUsage(connectionId: string, days?: number): Promise<CatalogUsage> {
  return api.get<CatalogUsage>(`/catalog/usage?${queryOf({ connectionId, days })}`);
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
  if (reason === 'too_many_matches') return 'too many tables match, so type more of the name';
  if (reason === 'no_warehouse') return 'its SQL warehouse is not running or did not answer, so start it or wait a few minutes, then try again';
  if (reason === 'unity_catalog_required') return 'Knecta reads Databricks tables only from Unity Catalog, and these are not in it, so choose tables that are';
  return reason === 'permission_denied' ? 'the connection may not read it' : 'it could not be read in time or at all';
}

/** Why only the saved database of a connection is offered. */
export function listingReasonText(reason: CatalogListing['reason']): string {
  if (reason === 'permission_denied') return 'its login may not list the others';
  if (reason === 'no_warehouse') return 'the SQL warehouse is not running or did not answer, so start it or wait a few minutes, then try again';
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
    if (err.status === 403) return accessSentence(err.code) ?? 'You do not have permission to read connections.';
    const failure = catalogFailureMessage(err);
    if (failure) return failure;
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
