import { Injectable, Logger, Optional } from '@nestjs/common';
import { CachedDiscovery, type CatalogConnection } from '../../catalog/cached-discovery';
import { CatalogListingCache } from '../../connections/catalog-cache/catalog-listing-cache.service';
import { DiscoveryService } from '../../discovery/discovery.service';
import { PrismaService } from '../../prisma/prisma.service';
import { createConcurrencyLimiter } from '../agent/utils/concurrency';
import { CATALOG_CONCURRENCY, readSchemaTables, type CatalogReadReason } from '../catalog/catalog-listing';
import type { TableReference } from '../sources/run-selection';
import type { VocabularyTable } from './sections/match-sections';

/** Why the names of some of the schemas are not known. */
export type SchemaNamesCode = CatalogReadReason | 'timed_out';

/** The other tables of the schemas that the known tables are in. */
export interface OtherTables {
  tables: VocabularyTable[];
  /** Set when a schema could not be listed: `tables` then lacks its names. */
  code: SchemaNamesCode | null;
}

export type OtherTablesReader = Pick<SchemaTablesService, 'othersThan'>;

/** Longest wait inside a request, which goes on without the names; the listing itself then ends on its own and is kept. */
export const NAMES_WAIT_IN_REQUEST_MS = 10_000;
/** The same for a run in the background. */
export const NAMES_WAIT_IN_RUN_MS = 60_000;

const lower = (text: string) => text.toLowerCase();

/**
 * SCE.5 (#1339): what else is in the schemas of the tables of a run, by name,
 * so that the part of a data dictionary about a table nobody chose is told from
 * a general one. Listings only, through the catalog cache: no column, no value
 * and no query. Names are never logged.
 */
@Injectable()
export class SchemaTablesService {
  private readonly logger = new Logger(SchemaTablesService.name);
  private readonly cache: CatalogListingCache;

  constructor(
    private readonly prisma: PrismaService,
    private readonly discovery: DiscoveryService,
    @Optional() cache?: CatalogListingCache,
  ) {
    this.cache = cache ?? new CatalogListingCache();
  }

  /** Never throws but for an abort of `signal`. */
  async othersThan(known: readonly TableReference[], { waitMs, signal }: { waitMs: number; signal?: AbortSignal }): Promise<OtherTables> {
    const schemas = new Map(known.map(({ connectionId, database, schema }) => [JSON.stringify([lower(connectionId), database, lower(schema)]), { connectionId, database, schema }]));
    const names = new Set(known.map(({ connectionId, database, schema, table }) => JSON.stringify([lower(connectionId), database, lower(schema), lower(table)])));
    const timeout = AbortSignal.timeout(waitMs);
    const waiting = signal ? AbortSignal.any([signal, timeout]) : timeout;
    const others: OtherTables = { tables: [], code: null };
    const failed = (code: SchemaNamesCode) => void (others.code ??= code);

    const connections = await this.prisma.dataConnection
      .findMany({
        where: { id: { in: [...new Set(known.map((table) => table.connectionId))] } },
        select: { id: true, name: true, dbType: true, databaseName: true, updatedAt: true },
      })
      .catch((): CatalogConnection[] => []);
    const readers = new Map(
      connections.map((connection) => [
        lower(connection.id),
        { discovery: new CachedDiscovery(this.discovery, this.cache, connection, { signal: waiting }), limit: createConcurrencyLimiter(CATALOG_CONCURRENCY) },
      ]),
    );
    await Promise.all(
      [...schemas.values()].map(async ({ connectionId, database, schema }) => {
        const reader = readers.get(lower(connectionId));
        if (!reader) return failed('discovery_failed');
        try {
          const target = { connectionId, databaseName: database };
          const listed = await reader.limit(() => readSchemaTables(reader.discovery, target, new Map([[lower(schema), schema]]), { signal: waiting }));
          const read = listed.get(lower(schema));
          if (read?.status !== 'checked') return failed((read?.reasonCode as CatalogReadReason | undefined) ?? 'discovery_failed');
          for (const { name } of read.items) {
            if (names.has(JSON.stringify([lower(connectionId), database, lower(schema), lower(name)]))) continue;
            others.tables.push({ sourceKey: null, database: database || null, schema, table: name, columns: [], notInRun: true });
          }
        } catch (error) {
          signal?.throwIfAborted();
          failed(timeout.aborted ? 'timed_out' : 'discovery_failed');
        }
      }),
    );
    signal?.throwIfAborted();
    if (others.code) this.logger.warn(`The tables of ${schemas.size} schema(s) could not all be listed (${others.code}): sections about them count as general`);
    return others;
  }
}
