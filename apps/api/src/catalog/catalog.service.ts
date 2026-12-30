import {
  HttpException,
  HttpStatus,
  Injectable,
  Logger,
  NotFoundException,
  UnprocessableEntityException,
} from '@nestjs/common';
import { CatalogListingCache } from '../connections/catalog-cache/catalog-listing-cache.service';
import { supportsDiscovery } from '../connections/drivers';
import type { ColumnInfo, TableInfo } from '../connections/drivers/driver.interface';
import { OutsideLakeFolderError } from '../connections/drivers/lake-path';
import { assertCanListTables } from '../connections/source-discoverable';
import { DiscoveryService } from '../discovery/discovery.service';
import { RateLimiter } from '../oauth/rate-limiter';
import { PrismaService } from '../prisma/prisma.service';
import {
  CatalogReadReason,
  catalogUnavailable,
  matchName,
  readDatabases,
  readSchemas,
  readTableColumns,
  readTables,
  rowEstimateOf,
} from '../semantic-models/catalog/catalog-listing';
import type { CatalogRead } from '../semantic-models/regeneration/schema-drift';
import { CachedDiscovery, CatalogConnection, databasesToBrowse, databasesToRead, savedDatabase } from './cached-discovery';
import { comparatorFor } from './sort-tables';
import type {
  CatalogColumnsQuery,
  CatalogConnectionsQuery,
  CatalogTableFilter,
  CatalogTablesQuery,
  CatalogTableType,
  CatalogTreeQuery,
} from './dto/catalog.dto';
import { totalPagesOf } from '../common/utils/paging';

/** Requests per user and minute, over all catalog routes. */
export const CATALOG_RATE_LIMIT = 120;
const RATE_WINDOW_MS = 60_000;

/** Most tables `resolve` returns: the tables a run may have. */
export const CATALOG_MAX_SELECTION = 2_000;

/** Connection types whose tables are files; every other type is a warehouse. */
const FILE_DB_TYPES: ReadonlySet<string> = new Set(['s3', 'azure_blob']);

export type CatalogConnectionKind = 'warehouse' | 'files';

export interface CatalogConnectionItem {
  id: string;
  name: string;
  dbType: string;
  kind: CatalogConnectionKind;
  databaseName: string | null;
  capabilities: { discovery: boolean };
  lastTestedAt: Date | null;
  /** Only when every listing of the connection is in memory: this route reads no data source. */
  tableCountEstimate?: number;
}

export type CatalogPartialReason = CatalogReadReason | 'timeout';

/** `saved_only`: the databases could not be listed, and the answer is the saved one alone. */
export type CatalogListingStatus = { status: 'complete' } | { status: 'saved_only'; reason: CatalogPartialReason };

export interface CatalogDatabases {
  /** `default` is there, and true, on the database saved on the connection only. */
  databases: { name: string; default?: true }[];
  listing: CatalogListingStatus;
}

export interface CatalogSchemas {
  database: string;
  /** `tableCount` is null, with the reason, when the schema could not be listed (in time). */
  schemas: { name: string; tableCount: number | null; reason?: CatalogPartialReason }[];
}

export interface CatalogTableItem {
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

/** A connection whose tables are missing, or some of them. */
export interface CatalogPartial {
  connectionId: string;
  reason: CatalogPartialReason;
}

export interface CatalogTablesPage {
  items: CatalogTableItem[];
  total: number;
  page: number;
  pageSize: number;
  totalPages: number;
  partial: CatalogPartial[];
}

/** A table reference, with what a selection shows of it. */
export interface CatalogTableRef {
  connectionId: string;
  database: string;
  schema: string;
  table: string;
  type: CatalogTableType;
  rowCountEstimate?: number;
  columnCount?: number;
}

export interface ResolvedTables {
  items: CatalogTableRef[];
  total: number;
  partial: CatalogPartial[];
}

/** Reported first when the reads of a connection failed for several reasons. */
const REASON_ORDER: readonly CatalogPartialReason[] = ['timeout', 'permission_denied', 'discovery_failed'];

/**
 * #640: one catalog over all connections, for the table picker. Lists
 * databases, schemas and tables a level at a time and searches tables over
 * several connections. Catalog reads only: names, types, estimates and
 * comments, never a data value. Logs hold ids, counts, reason codes and
 * timings, never the search text.
 */
@Injectable()
export class CatalogService {
  private readonly logger = new Logger(CatalogService.name);
  readonly limiter = new RateLimiter('catalog', CATALOG_RATE_LIMIT, RATE_WINDOW_MS);

  /** Milliseconds: each connection of a search (and the counts of a tree level), and a single listing. */
  readonly timeLimits = { perConnection: 8_000, single: 30_000 };

  constructor(
    private readonly prisma: PrismaService,
    private readonly discovery: DiscoveryService,
    private readonly cache: CatalogListingCache,
  ) {}

  /** Counts one catalog request of the user; 429 (details.retryAfterSeconds) over 120 per minute. */
  async checkRateLimit(userId: string): Promise<void> {
    const hit = await this.limiter.hit(userId);
    if (!hit.allowed) {
      throw new HttpException(
        {
          code: 'TOO_MANY_REQUESTS',
          message: 'Too many catalog requests; try again later',
          details: { retryAfterSeconds: hit.retryAfterSeconds },
        },
        HttpStatus.TOO_MANY_REQUESTS,
      );
    }
  }

  /** `GET /api/catalog/connections`. Reads no data source. */
  async listConnections(query: CatalogConnectionsQuery): Promise<CatalogConnectionItem[]> {
    const rows = await this.prisma.dataConnection.findMany({
      select: { id: true, name: true, dbType: true, databaseName: true, lastTestedAt: true, updatedAt: true },
      orderBy: [{ name: 'asc' }, { id: 'asc' }],
    });
    // Matched here: a database LIKE would read % and _ in the text as wildcards
    const q = query.q?.toLowerCase();
    return rows
      .filter((c) => (!query.kind || kindOf(c.dbType) === query.kind) && (!q || c.name.toLowerCase().includes(q)))
      .map((c) => {
        const tables = this.discoveryOf(c).cachedTableCount();
        return {
          id: c.id,
          name: c.name,
          dbType: c.dbType,
          kind: kindOf(c.dbType),
          databaseName: c.databaseName,
          capabilities: { discovery: supportsDiscovery(c.dbType) },
          lastTestedAt: c.lastTestedAt,
          ...(tables === undefined ? {} : { tableCountEstimate: tables }),
        };
      });
  }

  /** `GET /api/catalog/connections/:id/tree`: the databases, or the schemas of one. */
  async tree(connectionId: string, query: CatalogTreeQuery): Promise<CatalogDatabases | CatalogSchemas> {
    const [connection] = await this.loadConnections([connectionId]);
    const started = Date.now();
    const asked = query.database;
    if (asked === undefined) return this.browseDatabases(connection, query.refresh);

    const { database, schemas } = await withTimeLimit(this.timeLimits.single, async (signal) => {
      const discovery = this.discoveryOf(connection, { signal, refresh: query.refresh });
      const name = await this.requireDatabase(connection, discovery, asked, signal);
      const target = { connectionId, databaseName: name };
      const read = await orTimedOut(signal, () => readSchemas(discovery, target, { signal }));
      return { database: name, schemas: itemsOf(read).map((s) => s.name) };
    });

    const target = { connectionId, databaseName: database };
    const counted = await withTimeLimit(this.timeLimits.perConnection, (signal) => {
      const discovery = this.discoveryOf(connection, { signal, refresh: query.refresh });
      return Promise.all(
        schemas.map(async (name) => {
          const read = await orTimedOut(signal, () => readTables(discovery, target, name, { signal }));
          return read.status === 'checked'
            ? { name, tableCount: read.items.length }
            : { name, tableCount: null, reason: read.reasonCode as CatalogPartialReason };
        }),
      );
    });
    this.logger.log(
      `Catalog tree of connection ${connectionId}: ${counted.length} schema(s), ` +
        `${counted.filter((s) => s.tableCount === null).length} not counted, in ${Date.now() - started} ms`,
    );
    return { database, schemas: counted };
  }

  /** `GET /api/catalog/tables`. */
  async listTables(query: CatalogTablesQuery): Promise<CatalogTablesPage> {
    const { tables, partial } = await this.findTables(query, query.refresh);
    const start = (query.page - 1) * query.pageSize;
    return {
      items: tables.sort(comparatorFor(query.sort)).slice(start, start + query.pageSize),
      total: tables.length,
      page: query.page,
      pageSize: query.pageSize,
      totalPages: totalPagesOf(tables.length, query.pageSize),
      partial,
    };
  }

  /** `POST /api/catalog/tables/resolve`: every table the filter matches; 422 above `CATALOG_MAX_SELECTION`. */
  async resolveTables(filter: CatalogTableFilter): Promise<ResolvedTables> {
    const { tables, partial } = await this.findTables(filter);
    if (tables.length > CATALOG_MAX_SELECTION) {
      throw new UnprocessableEntityException({
        code: 'SELECTION_TOO_LARGE',
        message: `The filter matches ${tables.length} tables; at most ${CATALOG_MAX_SELECTION} can be selected. Narrow the search.`,
        details: { total: tables.length, max: CATALOG_MAX_SELECTION },
      });
    }
    return {
      items: tables.sort(comparatorFor('name')).map((t) => ({
        connectionId: t.connectionId,
        database: t.database,
        schema: t.schema,
        table: t.name,
        type: t.type,
        ...(t.rowCountEstimate === undefined ? {} : { rowCountEstimate: t.rowCountEstimate }),
        ...(t.columnCount === undefined ? {} : { columnCount: t.columnCount }),
      })),
      total: tables.length,
      partial,
    };
  }

  /** `GET /api/catalog/tables/columns`. */
  async listColumns(query: CatalogColumnsQuery): Promise<ColumnInfo[]> {
    const [connection] = await this.loadConnections([query.connectionId]);
    const started = Date.now();
    let outside = false;
    const read = await withTimeLimit(this.timeLimits.single, async (signal) => {
      const discovery = this.discoveryOf(connection, { signal });
      const databaseName = await this.requireDatabase(connection, discovery, query.database, signal);
      return orTimedOut(signal, () =>
        readTableColumns(
          discovery,
          { connectionId: connection.id, databaseName },
          { schema: query.schema, table: query.table },
          { signal, onReadFailed: (name) => (outside = name === OutsideLakeFolderError.name) },
        ),
      );
    });
    if (outside) throw new NotFoundException('This connection does not read that table');
    const columns = itemsOf(read);
    this.logger.log(`Catalog columns of connection ${connection.id}: ${columns.length} column(s) in ${Date.now() - started} ms`);
    return columns;
  }

  // ----------------------------------------
  // Internals
  // ----------------------------------------

  /** The connections in the order asked: 404 when one is unknown, 422 when one cannot list tables. */
  private async loadConnections(ids: string[]): Promise<CatalogConnection[]> {
    const rows = await this.prisma.dataConnection.findMany({
      where: { id: { in: ids } },
      select: { id: true, name: true, dbType: true, databaseName: true, updatedAt: true },
    });
    const byId = new Map(rows.map((r) => [r.id, r]));
    const connections = ids.map((id) => {
      const connection = byId.get(id.toLowerCase());
      if (!connection) throw new NotFoundException(`Connection with ID ${id} not found`);
      return connection;
    });
    connections.forEach(assertCanListTables);
    return connections;
  }

  private discoveryOf(connection: CatalogConnection, options: { signal?: AbortSignal; refresh?: boolean } = {}): CachedDiscovery {
    return new CachedDiscovery(this.discovery, this.cache, connection, options);
  }

  /** Every database the login can read, with the saved one marked; the saved one alone when they cannot be listed. */
  private async browseDatabases(connection: CatalogConnection, refresh: boolean): Promise<CatalogDatabases> {
    const started = Date.now();
    const read = await withTimeLimit(this.timeLimits.single, (signal) =>
      this.listedDatabases(connection, this.discoveryOf(connection, { signal, refresh }), signal),
    );
    const saved = savedDatabase(connection, read.status === 'checked' ? read.items : []);
    const names = read.status !== 'checked' && saved !== undefined ? [saved] : databasesToBrowse(connection, itemsOf(read));
    const listing: CatalogListingStatus =
      read.status === 'checked' ? { status: 'complete' } : { status: 'saved_only', reason: read.reasonCode as CatalogPartialReason };
    this.logger.log(
      `Catalog tree of connection ${connection.id}: ${names.length} database(s)` +
        `${listing.status === 'saved_only' ? `, the saved one only (${listing.reason})` : ''} in ${Date.now() - started} ms`,
    );
    return { databases: names.map((name) => (name === saved ? { name, default: true as const } : { name })), listing };
  }

  /** The databases as the driver lists them: those the login can read. */
  private async listedDatabases(connection: CatalogConnection, discovery: CachedDiscovery, signal: AbortSignal): Promise<CatalogRead<string>> {
    const listed = await orTimedOut(signal, () => readDatabases(discovery, connection.id, { signal }));
    return listed.status === 'checked' ? { status: 'checked', items: listed.items.map((d) => d.name) } : listed;
  }

  /** What a search that names no database reads. Only Snowflake is asked for the listing when the connection has one saved (`databasesToRead`). */
  private async databasesToSearch(connection: CatalogConnection, discovery: CachedDiscovery, signal: AbortSignal): Promise<CatalogRead<string>> {
    const read: CatalogRead<string> =
      !connection.databaseName || connection.dbType === 'snowflake'
        ? await this.listedDatabases(connection, discovery, signal)
        : { status: 'checked', items: [] };
    const databases = databasesToRead(connection, read.status === 'checked' ? read.items : undefined);
    return databases ? { status: 'checked', items: databases } : read;
  }

  /**
   * The database a request names, in its stored letter case: any the login can
   * read, saved or not (#892). No item: there is none of that name. The saved
   * one is accepted without the listing, so it is read also when the databases
   * cannot be listed.
   */
  private async databaseNamed(
    connection: CatalogConnection,
    discovery: CachedDiscovery,
    asked: string,
    signal: AbortSignal,
  ): Promise<CatalogRead<string>> {
    if (connection.dbType !== 'snowflake' && connection.databaseName === asked) return { status: 'checked', items: [asked] };
    const read = await this.listedDatabases(connection, discovery, signal);
    const saved = savedDatabase(connection);
    const known = read.status === 'checked' ? databasesToBrowse(connection, read.items) : saved === undefined ? [] : [saved];
    const name = matchName(known, asked);
    if (name !== undefined) return { status: 'checked', items: [name] };
    return read.status === 'checked' ? { status: 'checked', items: [] } : read;
  }

  /** `databaseNamed`, or 404 `DATABASE_NOT_FOUND`; 503 when the databases could not be listed. */
  private async requireDatabase(connection: CatalogConnection, discovery: CachedDiscovery, asked: string, signal: AbortSignal): Promise<string> {
    const [name] = itemsOf(await this.databaseNamed(connection, discovery, asked, signal));
    if (name === undefined) throw databaseNotFound();
    return name;
  }

  /**
   * Every match over the connections, unsorted, each connection within its own
   * time limit. 404 `DATABASE_NOT_FOUND` when a database is named and none of
   * the connections has it: one that has it, or could not say, is enough for a result.
   */
  private async findTables(filter: CatalogTableFilter, refresh = false): Promise<{ tables: CatalogTableItem[]; partial: CatalogPartial[] }> {
    const connections = await this.loadConnections(filter.connectionIds);
    const started = Date.now();
    const results = await Promise.all(
      connections
        .filter((c) => !filter.type || (filter.type === 'files') === (kindOf(c.dbType) === 'files'))
        .map(async (connection) => ({
          connectionId: connection.id,
          ...(await withTimeLimit(this.timeLimits.perConnection, (signal) => this.findInConnection(connection, filter, signal, refresh))),
        })),
    );
    if (results.length > 0 && results.every((r) => r.noSuchDatabase)) throw databaseNotFound();
    const tables = results.flatMap((r) => r.tables);
    const partial = results.flatMap(({ connectionId, reasons }) => {
      const reason = REASON_ORDER.find((r) => reasons.has(r));
      return reason ? [{ connectionId, reason }] : [];
    });
    this.logger.log(`Catalog search over ${connections.length} connection(s): ${tables.length} table(s) in ${Date.now() - started} ms`);
    for (const p of partial) this.logger.warn(`Catalog search: connection ${p.connectionId} not read in full (${p.reason})`);
    return { tables, partial };
  }

  /** The matches of one connection. A listing that fails leaves the others in; its reason is kept. */
  private async findInConnection(
    connection: CatalogConnection,
    filter: CatalogTableFilter,
    signal: AbortSignal,
    refresh: boolean,
  ): Promise<{ tables: CatalogTableItem[]; reasons: Set<CatalogPartialReason>; noSuchDatabase: boolean }> {
    const discovery = this.discoveryOf(connection, { signal, refresh });
    const reasons = new Set<CatalogPartialReason>();
    const itemsOrNone = <T>(read: CatalogRead<T>): T[] => {
      if (read.status === 'checked') return read.items;
      reasons.add(read.reasonCode as CatalogPartialReason);
      return [];
    };
    const q = filter.q?.toLowerCase();

    const read =
      filter.database === undefined
        ? await this.databasesToSearch(connection, discovery, signal)
        : await this.databaseNamed(connection, discovery, filter.database, signal);
    const databases = itemsOrNone(read);
    const noSuchDatabase = filter.database !== undefined && read.status === 'checked' && databases.length === 0;
    const perDatabase = await Promise.all(
      databases.map(async (databaseName) => {
        const target = { connectionId: connection.id, databaseName };
        const schemas = itemsOrNone(await orTimedOut(signal, () => readSchemas(discovery, target, { signal }))).map((s) => s.name);
        const perSchema = await Promise.all(
          wanted(schemas, filter.schema).map(async (schema) =>
            itemsOrNone(await orTimedOut(signal, () => readTables(discovery, target, schema, { signal })))
              .filter((t) => (!q || t.name.toLowerCase().includes(q)) && (!filter.type || typeOf(connection, t) === filter.type))
              .map((t) => toItem(connection, databaseName, schema, t)),
          ),
        );
        return perSchema.flat();
      }),
    );
    return { tables: perDatabase.flat(), reasons, noSuchDatabase };
  }
}

function kindOf(dbType: string): CatalogConnectionKind {
  return FILE_DB_TYPES.has(dbType) ? 'files' : 'warehouse';
}

function typeOf(connection: CatalogConnection, table: TableInfo): CatalogTableType {
  if (kindOf(connection.dbType) === 'files') return 'files';
  return table.type === 'VIEW' ? 'view' : 'table';
}

function toItem(connection: CatalogConnection, database: string, schema: string, t: TableInfo): CatalogTableItem {
  return {
    connectionId: connection.id,
    connectionName: connection.name,
    dbType: connection.dbType,
    database,
    schema,
    name: t.name,
    type: typeOf(connection, t),
    ...rowEstimateOf(t),
    ...(t.columnCount === undefined ? {} : { columnCount: t.columnCount }),
    ...(t.comment === undefined ? {} : { comment: t.comment }),
  };
}

/** Every name, or only the one asked for; none when it is not there, which is no failure in a search. */
function wanted(names: string[], asked: string | undefined): string[] {
  if (asked === undefined) return names;
  const name = matchName(names, asked);
  return name === undefined ? [] : [name];
}

function databaseNotFound(): NotFoundException {
  return new NotFoundException({
    code: 'DATABASE_NOT_FOUND',
    message: 'The connection has no such database, or its login may not read it',
  });
}

/** The items of a read; 503 `CATALOG_UNAVAILABLE` when it failed. */
function itemsOf<T>(read: CatalogRead<T>): T[] {
  if (read.status !== 'checked') throw catalogUnavailable(read.reasonCode);
  return read.items;
}

/** Runs `fn` with a signal that aborts after `ms`. */
async function withTimeLimit<T>(ms: number, fn: (signal: AbortSignal) => Promise<T>): Promise<T> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), ms);
  try {
    return await fn(controller.signal);
  } finally {
    clearTimeout(timer);
  }
}

/** A read the time limit ended is `inconclusive` with reason `timeout`, as any other read that failed. */
async function orTimedOut<T>(signal: AbortSignal, read: () => Promise<CatalogRead<T>>): Promise<CatalogRead<T>> {
  try {
    return await read();
  } catch (error) {
    if (signal.aborted) return { status: 'inconclusive', reasonCode: 'timeout' };
    throw error;
  }
}
