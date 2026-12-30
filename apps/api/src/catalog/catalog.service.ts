import {
  HttpException,
  HttpStatus,
  Injectable,
  Logger,
  NotFoundException,
  Optional,
  UnprocessableEntityException,
} from '@nestjs/common';
import type { PersonActor } from '../access/access-actor';
import { itemNotFound } from '../access/access-items';
import { AccessService } from '../access/access.service';
import { CatalogListingCache, type CatalogCacheReadOptions } from '../connections/catalog-cache/catalog-listing-cache.service';
import { supportsDiscovery, tableSearchReach } from '../connections/drivers';
import type { ColumnInfo, TableInfo, TableSearch } from '../connections/drivers/driver.interface';
import { classifyWarehouseError, isWarehouseTimeout, NoWarehouseError, UnityCatalogRequiredError } from '../connections/drivers/warehouse-error';
import { OutsideLakeFolderError } from '../connections/drivers/lake-path';
import { assertCanListTables } from '../connections/source-discoverable';
import { DiscoveryService } from '../discovery/discovery.service';
import { RateLimiter } from '../oauth/rate-limiter';
import { PrismaService } from '../prisma/prisma.service';
import {
  CatalogReadReason,
  catalogReadFailed,
  matchName,
  readDatabases,
  readSchemas,
  readTableColumns,
  readTables,
  rowEstimateOf,
} from '../semantic-models/catalog/catalog-listing';
import type { CatalogRead } from '../semantic-models/regeneration/schema-drift';
import { CachedDiscovery, CatalogConnection, databasesToBrowse, databasesToRead, savedDatabase, storesNamesInOneCase } from './cached-discovery';
import { comparatorFor } from './sort-tables';
import { mergeStreams, TableStream, totalOf, type TableChunk } from './table-stream';
import {
  CATALOG_PAGE_SIZE,
  type CatalogColumnsQuery,
  type CatalogConnectionsQuery,
  type CatalogTableFilter,
  type CatalogTablesQuery,
  type CatalogTableType,
  type CatalogTreeQuery,
} from './dto/catalog.dto';
import { totalPagesOf } from '../common/utils/paging';

/** Requests per user and minute, over all catalog routes. */
export const CATALOG_RATE_LIMIT = 120;
const RATE_WINDOW_MS = 60_000;

/** Most tables `resolve` returns: the tables a run may have. */
export const CATALOG_MAX_SELECTION = 2_000;

/**
 * Tables one statement of a search brings: enough for ten pages, then twice as
 * many each time, so that a page far down does not take many statements.
 */
const SEARCH_CHUNK = 500;
const MAX_SEARCH_CHUNK = 4_000;

/** Tables read to sort a search by rows: an order the data source does not give. */
const MAX_SORTED_BY_ROWS = 10_000;

/** Tables read of a database (or an account) that have one of some names. */
const MAX_NAMED = 10_000;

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
  /** Only when all its tables were counted or listed and that is in memory: this route reads no data source. */
  tableCountEstimate?: number;
}

export type CatalogPartialReason = CatalogReadReason | 'timeout';

/** `saved_only`: the databases could not be listed, and the answer is the saved one alone. */
export type CatalogListingStatus = { status: 'complete' } | { status: 'saved_only'; reason: CatalogPartialReason };

/** One page of a level of the tree. */
interface CatalogLevel<T> {
  items: T[];
  total: number;
  page: number;
  pageSize: number;
  totalPages: number;
}

/** `default` is there, and true, on the database saved on the connection only. */
export interface CatalogDatabaseEntry {
  name: string;
  default?: true;
}

/** `tableCount` is null, with the reason, when the tables could not be counted (in time). */
export interface CatalogSchemaEntry {
  name: string;
  tableCount: number | null;
  reason?: CatalogPartialReason;
}

export interface CatalogDatabases extends CatalogLevel<CatalogDatabaseEntry> {
  /** The older name of `items`. */
  databases: CatalogDatabaseEntry[];
  listing: CatalogListingStatus;
  readAt?: string;
}

export interface CatalogSchemas extends CatalogLevel<CatalogSchemaEntry> {
  database: string;
  /** The older name of `items`. */
  schemas: CatalogSchemaEntry[];
  readAt?: string;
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
  /** `too_many_matches`: the data source gave only some of them, or there are too many to sort by rows. */
  reason: CatalogPartialReason | 'too_many_matches';
}

/** What a search read of a connection: every database its login can read, the one asked for, or only the saved one. */
export type CatalogScope = 'account' | 'database' | 'saved_database';

export interface CatalogTablesPage {
  items: CatalogTableItem[];
  /** Null when the search was not read to its end; with `partial`, the number of tables that could be read. */
  total: number | null;
  totalIsExact: boolean;
  page: number;
  pageSize: number;
  totalPages: number | null;
  hasMore: boolean;
  partial: CatalogPartial[];
  scope: { connectionId: string; searched: CatalogScope }[];
  /** With `refresh`: when it was read again, for `notBefore` of what follows. */
  readAt?: string;
}

/** How old a listing in memory may be for one request. */
type ListingAge = Pick<CatalogCacheReadOptions, 'refresh' | 'notBefore'>;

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
const REASON_ORDER: readonly CatalogPartial['reason'][] = [
  'timeout',
  'permission_denied',
  'no_warehouse',
  'unity_catalog_required',
  'discovery_failed',
  'too_many_matches',
];

/** What a search looks for; `names` is only for callers inside Knecta. */
type SearchFilter = CatalogTableFilter & Pick<TableSearch, 'names'>;

/** How much a search reads at a time. */
interface SearchReads {
  /** Tables of the nth statement. */
  limit: (statement: number) => number;
  /** Read one statement and no more; what comes after it is `too_many_matches`. */
  once?: boolean;
}

/** A search on one connection: its streams, and what they learn while they are read. */
interface ConnectionSearch {
  connectionId: string;
  streams: TableStream[];
  reasons: Set<CatalogPartial['reason']>;
  searched: CatalogScope;
  noSuchDatabase: boolean;
}

/**
 * #640: one catalog over all connections, for the table picker. Lists
 * databases, schemas and tables a level at a time and searches tables over
 * several connections. Where the engine can, it runs the search and the count
 * itself (#1342); Knecta keeps answers in memory only. Catalog reads only:
 * names, types, estimates and comments, never a data value. Logs hold ids,
 * counts, reason codes and timings, never the search text.
 */
@Injectable()
export class CatalogService {
  private readonly logger = new Logger(CatalogService.name);
  private readonly access: AccessService;
  readonly limiter = new RateLimiter('catalog', CATALOG_RATE_LIMIT, RATE_WINDOW_MS);

  /** Milliseconds: a search, whose connections are read side by side (and the counts of a tree level), and a single listing. */
  readonly timeLimits = { perConnection: 15_000, single: 30_000 };

  constructor(
    private readonly prisma: PrismaService,
    private readonly discovery: DiscoveryService,
    private readonly cache: CatalogListingCache,
    @Optional() access?: AccessService,
  ) {
    this.access = access ?? new AccessService(prisma);
  }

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

  /** `GET /api/catalog/connections`: those the person has access to. Reads no data source. */
  async listConnections(query: CatalogConnectionsQuery, person: PersonActor): Promise<CatalogConnectionItem[]> {
    const rows = await this.prisma.dataConnection.findMany({
      where: this.access.where(person, 'connection'),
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
  async tree(
    connectionId: string,
    query: Partial<CatalogTreeQuery> & Pick<CatalogTreeQuery, 'refresh'>,
    person: PersonActor,
  ): Promise<CatalogDatabases | CatalogSchemas> {
    const [connection] = await this.loadConnections([connectionId], person);
    const started = Date.now();
    const asked = query.database;
    const { age, readAt } = ageOf(query);
    if (asked === undefined) return { ...(await this.browseDatabases(connection, query, age)), ...readAt };

    const { database, schemas } = await withTimeLimit(this.timeLimits.single, async (signal) => {
      const discovery = this.discoveryOf(connection, { signal, ...age });
      const name = await this.requireDatabase(connection, discovery, asked, signal);
      const target = { connectionId, databaseName: name };
      const read = await orTimedOut(signal, () => readSchemas(discovery, target, { signal }));
      return { database: name, schemas: itemsOf(connection, read).map((s) => s.name) };
    });

    const { items: names, ...page } = levelOf(schemas, (name) => name, query);
    const counted = await withTimeLimit(this.timeLimits.perConnection, (signal) =>
      this.countSchemas(connection, database, names, signal, age),
    );
    this.logger.log(
      `Catalog tree of connection ${connectionId}: ${counted.length} schema(s), ` +
        `${counted.filter((s) => s.tableCount === null).length} not counted, in ${Date.now() - started} ms`,
    );
    return { database, items: counted, ...page, schemas: counted, ...readAt };
  }

  /** `GET /api/catalog/tables`. */
  async listTables(query: CatalogTablesQuery, person: PersonActor): Promise<CatalogTablesPage> {
    const { page, pageSize, sort } = query;
    const { age, readAt } = ageOf(query);
    const start = (page - 1) * pageSize;
    const byRows = sort === 'rows';
    const reads: SearchReads = byRows
      ? { limit: () => MAX_SORTED_BY_ROWS, once: true }
      : { limit: (statement) => Math.min(SEARCH_CHUNK * 2 ** statement, MAX_SEARCH_CHUNK) };
    // One table more than the page, which tells whether there is another page
    const { tables, total, partial, scope } = await this.findTables(query, person, reads, byRows ? [0, Infinity] : [start, start + pageSize + 1], age);
    const items = byRows ? tables.sort(comparatorFor('rows')).slice(start, start + pageSize + 1) : tables;
    return {
      items: items.slice(0, pageSize),
      total,
      totalIsExact: total !== null && partial.length === 0,
      page,
      pageSize,
      totalPages: total === null ? null : totalPagesOf(total, pageSize),
      hasMore: items.length > pageSize,
      partial,
      scope,
      ...readAt,
    };
  }

  /** `POST /api/catalog/tables/resolve`: every table the filter matches; 422 above `CATALOG_MAX_SELECTION`. */
  async resolveTables(filter: CatalogTableFilter, person: PersonActor, query: { notBefore?: string } = {}): Promise<ResolvedTables> {
    const enough = CATALOG_MAX_SELECTION + 1;
    const { tables, total, partial } = await this.findTables(filter, person, { limit: () => enough }, [0, enough], ageOf(query).age);
    if (tables.length > CATALOG_MAX_SELECTION) {
      // What was not read in full (a cut search, a failed connection) gives only a lower bound, which is no total
      const matches = partial.length === 0 ? total : null;
      throw new UnprocessableEntityException({
        code: 'SELECTION_TOO_LARGE',
        message: `The filter matches ${matches ?? `more than ${CATALOG_MAX_SELECTION}`} tables; at most ${CATALOG_MAX_SELECTION} can be selected. Narrow the search.`,
        details: { total: matches, max: CATALOG_MAX_SELECTION },
      });
    }
    return {
      items: tables.map((t) => ({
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

  /**
   * The tables of the connections that have exactly one of the names, without
   * letter case (#1343): one search on each, where `listTables` searches. In no
   * particular order. The names are never logged.
   */
  async tablesNamed(connectionIds: string[], names: readonly string[], person: PersonActor): Promise<{ tables: CatalogTableItem[]; partial: CatalogPartial[] }> {
    const { streams, partial } = await this.search({ connectionIds, names }, person, { limit: () => MAX_NAMED, once: true }, Infinity);
    const tables: CatalogTableItem[] = [];
    for (const stream of streams) {
      for (let table = stream.peek(); table; table = stream.peek()) {
        tables.push(table);
        stream.shift();
      }
    }
    return { tables, partial };
  }

  /** `GET /api/catalog/tables/columns`. */
  async listColumns(query: CatalogColumnsQuery, person: PersonActor): Promise<ColumnInfo[]> {
    const [connection] = await this.loadConnections([query.connectionId], person);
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
    const columns = itemsOf(connection, read);
    this.logger.log(`Catalog columns of connection ${connection.id}: ${columns.length} column(s) in ${Date.now() - started} ms`);
    return columns;
  }

  // ----------------------------------------
  // Internals
  // ----------------------------------------

  /**
   * The connections in the order asked: 404 when the person has no access to
   * one or it is unknown, 422 when one cannot list tables. The one place where
   * this service takes a connection by id: nothing of it, the listings in
   * memory included, is read before.
   */
  private async loadConnections(ids: string[], person: PersonActor): Promise<CatalogConnection[]> {
    const rows = await this.prisma.dataConnection.findMany({
      where: { AND: [{ id: { in: ids } }, this.access.where(person, 'connection')] },
      select: { id: true, name: true, dbType: true, databaseName: true, updatedAt: true },
    });
    const byId = new Map(rows.map((r) => [r.id, r]));
    const connections = ids.map((id) => {
      const connection = byId.get(id.toLowerCase());
      if (!connection) throw itemNotFound('connection', id);
      return connection;
    });
    connections.forEach(assertCanListTables);
    return connections;
  }

  private discoveryOf(connection: CatalogConnection, options: ListingAge & { signal?: AbortSignal } = {}): CachedDiscovery {
    return new CachedDiscovery(this.discovery, this.cache, connection, options);
  }

  /** Every database the login can read, with the saved one marked; the saved one alone when they cannot be listed. */
  private async browseDatabases(connection: CatalogConnection, query: LevelQuery, age: ListingAge): Promise<CatalogDatabases> {
    const started = Date.now();
    const read = await withTimeLimit(this.timeLimits.single, (signal) =>
      this.listedDatabases(connection, this.discoveryOf(connection, { signal, ...age }), signal),
    );
    const saved = savedDatabase(connection, read.status === 'checked' ? read.items : []);
    const names = read.status !== 'checked' && saved !== undefined && read.reasonCode !== 'unity_catalog_required' ? [saved] : databasesToBrowse(connection, itemsOf(connection, read));
    const listing: CatalogListingStatus =
      read.status === 'checked' ? { status: 'complete' } : { status: 'saved_only', reason: read.reasonCode as CatalogPartialReason };
    this.logger.log(
      `Catalog tree of connection ${connection.id}: ${names.length} database(s)` +
        `${listing.status === 'saved_only' ? `, the saved one only (${listing.reason})` : ''} in ${Date.now() - started} ms`,
    );
    const entries = names.map((name) => (name === saved ? { name, default: true as const } : { name }));
    const level = levelOf(entries, (d) => d.name, query);
    return { ...level, databases: level.items, listing };
  }

  /** The number of tables of the schemas named: all at once where the engine counts them, else schema by schema. */
  private async countSchemas(
    connection: CatalogConnection,
    database: string,
    schemas: string[],
    signal: AbortSignal,
    age: ListingAge,
  ): Promise<CatalogSchemaEntry[]> {
    const discovery = this.discoveryOf(connection, { signal, ...age });
    try {
      const counts = (await discovery.countTables(connection.id, database)).data;
      if (counts?.schemas) {
        const tables = new Map(counts.schemas.map((s) => [s.schema, s.tables]));
        return schemas.map((name) => ({ name, tableCount: tables.get(name) ?? 0 }));
      }
      if (counts) return schemas.map((name) => ({ name, tableCount: null, reason: counts.reason }));
    } catch (error) {
      const reason = signal.aborted ? 'timeout' : failureReason(error);
      if (signal.aborted || !isRefusal(error)) return schemas.map((name) => ({ name, tableCount: null, reason }));
      this.logger.warn(`Catalog tree: connection ${connection.id} counts schema by schema, its catalog could not be counted (${reason})`);
    }
    const target = { connectionId: connection.id, databaseName: database };
    return Promise.all(
      schemas.map(async (name) => {
        const read = await orTimedOut(signal, () => readTables(discovery, target, name, { signal }));
        return read.status === 'checked'
          ? { name, tableCount: read.items.length }
          : { name, tableCount: null, reason: read.reasonCode as CatalogPartialReason };
      }),
    );
  }

  /** The databases as the driver lists them: those the login can read. */
  private async listedDatabases(connection: CatalogConnection, discovery: CachedDiscovery, signal: AbortSignal): Promise<CatalogRead<string>> {
    const listed = await orTimedOut(signal, () => readDatabases(discovery, connection.id, { signal }));
    return listed.status === 'checked' ? { status: 'checked', items: listed.items.map((d) => d.name) } : listed;
  }

  /**
   * What a search that names no database reads when one search does not reach
   * the whole account. Only an engine with one letter case is asked for the listing when the
   * connection has one saved (`databasesToRead`).
   */
  private async databasesToSearch(connection: CatalogConnection, discovery: CachedDiscovery, signal: AbortSignal): Promise<CatalogRead<string>> {
    const read: CatalogRead<string> =
      !connection.databaseName || storesNamesInOneCase(connection.dbType)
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
    if (!storesNamesInOneCase(connection.dbType) && connection.databaseName === asked) return { status: 'checked', items: [asked] };
    const read = await this.listedDatabases(connection, discovery, signal);
    const saved = savedDatabase(connection);
    const known = read.status === 'checked' ? databasesToBrowse(connection, read.items) : saved === undefined ? [] : [saved];
    const name = matchName(known, asked);
    if (name !== undefined) return { status: 'checked', items: [name] };
    return read.status === 'checked' ? { status: 'checked', items: [] } : read;
  }

  /** `databaseNamed`, or 404 `DATABASE_NOT_FOUND`; 503 when the databases could not be listed. */
  private async requireDatabase(connection: CatalogConnection, discovery: CachedDiscovery, asked: string, signal: AbortSignal): Promise<string> {
    const [name] = itemsOf(connection, await this.databaseNamed(connection, discovery, asked, signal));
    if (name === undefined) throw databaseNotFound();
    return name;
  }

  /**
   * The matches number `window[0]` to `window[1]` (not included) over the
   * connections, by name, with the number of all of them when it is known.
   */
  private async findTables(
    filter: CatalogTableFilter,
    person: PersonActor,
    reads: SearchReads,
    window: [from: number, to: number],
    age: ListingAge,
  ): Promise<{ tables: CatalogTableItem[] } & Pick<CatalogTablesPage, 'total' | 'partial' | 'scope'>> {
    const { streams, partial, scope } = await this.search(filter, person, reads, window[1], age);
    return { tables: mergeStreams(streams, comparatorFor('name'), ...window), total: totalOf(streams), partial, scope };
  }

  /**
   * The streams of a search, each read to `readTo` tables. The connections are
   * read side by side within one time limit. 404 `DATABASE_NOT_FOUND` when a
   * database is named and none of the connections has it: one that has it, or
   * could not say, is enough for a result.
   */
  private async search(
    filter: SearchFilter,
    person: PersonActor,
    reads: SearchReads,
    readTo: number,
    age: ListingAge = {},
  ): Promise<{ streams: TableStream[] } & Pick<CatalogTablesPage, 'partial' | 'scope'>> {
    const connections = await this.loadConnections(filter.connectionIds, person);
    const started = Date.now();
    const searches = await withTimeLimit(this.timeLimits.perConnection, (signal) =>
      Promise.all(
        connections
          .filter((c) => !filter.type || (filter.type === 'files') === (kindOf(c.dbType) === 'files'))
          .map(async (connection) => {
            const search = await this.openSearch(connection, filter, reads, signal, age);
            // Here, not while merging: a connection that hangs must not use up the time of the others
            await Promise.all(search.streams.map((s) => s.readTo(readTo)));
            return search;
          }),
      ),
    );
    const streams = searches.flatMap((s) => s.streams);
    if (searches.length > 0 && searches.every((s) => s.noSuchDatabase)) throw databaseNotFound();
    const partial = searches.flatMap(({ connectionId, reasons }) => {
      const reason = REASON_ORDER.find((r) => reasons.has(r));
      return reason ? [{ connectionId, reason }] : [];
    });
    this.logger.log(`Catalog search over ${connections.length} connection(s): ${streams.reduce((n, s) => n + s.read, 0)} table(s) read in ${Date.now() - started} ms`);
    for (const p of partial) this.logger.warn(`Catalog search: connection ${p.connectionId} not read in full (${p.reason})`);
    return {
      streams,
      partial,
      scope: searches.map(({ connectionId, searched }) => ({ connectionId, searched })),
    };
  }

  /** A search on one connection, with a stream per database it reads, or one for the whole account. No table is read yet. */
  private async openSearch(
    connection: CatalogConnection,
    filter: SearchFilter,
    reads: SearchReads,
    signal: AbortSignal,
    age: ListingAge,
  ): Promise<ConnectionSearch> {
    const discovery = this.discoveryOf(connection, { signal, ...age });
    const reach = discovery.searches ? tableSearchReach(connection.dbType) : undefined;
    const search: ConnectionSearch = {
      connectionId: connection.id,
      streams: [],
      reasons: new Set(),
      searched: filter.database !== undefined ? 'database' : connection.databaseName ? 'saved_database' : 'account',
      noSuchDatabase: false,
    };
    /** The databases a listing or a search per database reads. */
    const databases = async (): Promise<string[]> => {
      const read =
        filter.database === undefined
          ? await this.databasesToSearch(connection, discovery, signal)
          : await this.databaseNamed(connection, discovery, filter.database, signal);
      if (read.status === 'checked') return read.items;
      search.reasons.add(read.reasonCode as CatalogPartialReason);
      return [];
    };
    const listed = async (names: string[]): Promise<TableChunk> => {
      const tables = await Promise.all(names.map((name) => this.listDatabaseTables(connection, discovery, name, filter, search.reasons, signal)));
      return { items: tables.flat().sort(comparatorFor('name')), last: true };
    };

    if (reach === 'account' && filter.database === undefined) {
      const saved = search.searched;
      search.searched = 'account';
      const fallBack = async () => {
        search.searched = saved;
        return listed(await databases());
      };
      search.streams = [this.searchStream(connection, discovery, undefined, filter, reads, search.reasons, signal, fallBack)];
      return search;
    }
    const names = await databases();
    search.noSuchDatabase = filter.database !== undefined && names.length === 0 && search.reasons.size === 0;
    search.streams = names.map((name) =>
      reach
        ? this.searchStream(connection, discovery, name, filter, reads, search.reasons, signal, () => listed([name]))
        : new TableStream(() => listed([name])),
    );
    return search;
  }

  /**
   * What the engine's own search finds, a statement at a time. When it refuses
   * the first one, for any reason but a lost connection or the time limit,
   * `fallBack` lists the schemas instead.
   */
  private searchStream(
    connection: CatalogConnection,
    discovery: CachedDiscovery,
    database: string | undefined,
    filter: SearchFilter,
    reads: SearchReads,
    reasons: ConnectionSearch['reasons'],
    signal: AbortSignal,
    fallBack: () => Promise<TableChunk>,
  ): TableStream {
    let statement = 0;
    let read = 0;
    let after: string | undefined;
    // The driver does not search the name of a database it is given: here it is one of several, whose name may match
    const named = database !== undefined && this.matchesDatabase(connection, database, filter);
    return new TableStream(async () => {
      try {
        const { data: found } = await discovery.searchTables(connection.id, {
          q: named ? undefined : filter.q,
          names: filter.names,
          database,
          schema: filter.schema,
          types: filter.type === undefined ? undefined : [filter.type === 'view' ? 'VIEW' : 'TABLE'],
          limit: reads.limit(statement),
          after,
        });
        statement += 1;
        read += found.items.length;
        after = found.next ?? undefined;
        const cut = found.truncated !== undefined || (reads.once === true && found.next !== null);
        if (cut) reasons.add('too_many_matches');
        return {
          items: found.items.map((t) => toItem(connection, t.database, t.schema, t)),
          last: found.next === null || reads.once === true,
          // Tables that cannot be reached are not counted: no page shows them
          total: cut ? undefined : found.total,
        };
      } catch (error) {
        const reason = signal.aborted ? 'timeout' : failureReason(error);
        if (signal.aborted || statement > 0 || !isRefusal(error)) {
          reasons.add(reason);
          return { items: [], last: true, total: read };
        }
        this.logger.warn(`Catalog search: connection ${connection.id} is listed schema by schema, its catalog could not be searched (${reason})`);
        return fallBack();
      }
    });
  }

  /** Whether every table of a database is a match: it is one of several searched, and its name holds the text. */
  private matchesDatabase(connection: CatalogConnection, database: string, { q, database: asked }: CatalogTableFilter): boolean {
    return q !== undefined && asked === undefined && !connection.databaseName && database.toLowerCase().includes(q.toLowerCase());
  }

  /** The matches of one database, listed schema by schema. A listing that fails leaves the others in; its reason is kept. */
  private async listDatabaseTables(
    connection: CatalogConnection,
    discovery: CachedDiscovery,
    databaseName: string,
    filter: SearchFilter,
    reasons: ConnectionSearch['reasons'],
    signal: AbortSignal,
  ): Promise<CatalogTableItem[]> {
    const itemsOrNone = <T>(read: CatalogRead<T>): T[] => {
      if (read.status === 'checked') return read.items;
      reasons.add(read.reasonCode as CatalogPartialReason);
      return [];
    };
    const q = filter.q?.toLowerCase();
    const names = filter.names && new Set(filter.names.map((name) => name.toLowerCase()));
    const holds = (name: string) => (!q || name.toLowerCase().includes(q)) && (!names || names.has(name.toLowerCase()));
    const target = { connectionId: connection.id, databaseName };
    // A name the search is limited to is not searched: every table in it would match (`TableSearch`)
    const wholeDatabase = this.matchesDatabase(connection, databaseName, filter);
    const schemas = itemsOrNone(await orTimedOut(signal, () => readSchemas(discovery, target, { signal }))).map((s) => s.name);
    const perSchema = await Promise.all(
      wanted(schemas, filter.schema).map(async (schema) => {
        const whole = wholeDatabase || (filter.schema === undefined && !names && holds(schema));
        return itemsOrNone(await orTimedOut(signal, () => readTables(discovery, target, schema, { signal })))
          .filter((t) => (whole || holds(t.name)) && (!filter.type || typeOf(connection, t) === filter.type))
          .map((t) => toItem(connection, databaseName, schema, t));
      }),
    );
    return perSchema.flat();
  }
}

type LevelQuery = Partial<Pick<CatalogTreeQuery, 'q' | 'page' | 'pageSize'>>;

/**
 * A refresh reads again what was read before now, and answers that instant:
 * the pages and searches that follow send it back as `notBefore`, so that a
 * server that did not see the refresh does not answer from an older listing
 * (#1430). An instant in the future counts as now.
 */
function ageOf({ refresh, notBefore }: { refresh?: boolean; notBefore?: string }): { age: ListingAge; readAt?: { readAt: string } } {
  const now = Date.now();
  if (refresh) return { age: { refresh: true, notBefore: now }, readAt: { readAt: new Date(now).toISOString() } };
  return { age: notBefore === undefined ? {} : { notBefore: Math.min(Date.parse(notBefore), now) } };
}

/** The page of a level's entries whose name holds the text asked for. */
function levelOf<T>(entries: T[], nameOf: (entry: T) => string, { q, page = 1, pageSize = CATALOG_PAGE_SIZE }: LevelQuery): CatalogLevel<T> {
  const text = q?.toLowerCase();
  const matches = text ? entries.filter((e) => nameOf(e).toLowerCase().includes(text)) : entries;
  const start = (page - 1) * pageSize;
  return {
    items: matches.slice(start, start + pageSize),
    total: matches.length,
    page,
    pageSize,
    totalPages: totalPagesOf(matches.length, pageSize),
  };
}

/** Why a catalog statement failed; its text is not kept. */
function failureReason(error: unknown): CatalogPartialReason {
  // Before the timeout: a warehouse that does not run is often found out by a connection that times out
  if (error instanceof NoWarehouseError) return 'no_warehouse';
  if (isWarehouseTimeout(error)) return 'timeout';
  if (error instanceof UnityCatalogRequiredError) return 'unity_catalog_required';
  return classifyWarehouseError(error).class === 'permission' ? 'permission_denied' : 'discovery_failed';
}

/** Whether the engine would not run the statement, as opposed to not being reached or not answering in time. No other statement runs without a warehouse or a catalog. */
function isRefusal(error: unknown): boolean {
  if (error instanceof NoWarehouseError || error instanceof UnityCatalogRequiredError) return false;
  return !isWarehouseTimeout(error) && classifyWarehouseError(error).class !== 'connection';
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

/** The items of a read; 503 `CATALOG_UNAVAILABLE` when it failed, 422 `SOURCE_NOT_DISCOVERABLE` without a catalog Knecta reads. */
function itemsOf<T>(connection: CatalogConnection, read: CatalogRead<T>): T[] {
  if (read.status !== 'checked') throw catalogReadFailed(connection.id, read.reasonCode);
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
