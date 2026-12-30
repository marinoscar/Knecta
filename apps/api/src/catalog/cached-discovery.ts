import type {
  ColumnInfo,
  DatabaseInfo,
  SchemaInfo,
  SchemaTableCounts,
  TableInfo,
  TableSearch,
  TableSearchResult,
} from '../connections/drivers/driver.interface';
import type { CatalogCacheReadOptions, CatalogListingCache, CatalogListingRef } from '../connections/catalog-cache/catalog-listing-cache.service';
import { CatalogBrowser, matchName } from '../semantic-models/catalog/catalog-listing';

/** A comment is shown as a hint; a longer one is cut, which also bounds the cache. */
const MAX_COMMENT_LENGTH = 300;

export interface CatalogConnection {
  id: string;
  name: string;
  dbType: string;
  databaseName: string | null;
  updatedAt: Date;
}

/**
 * The discovery calls of one connection for one request, read through the
 * catalog cache. The listing functions of `catalog-listing.ts` take it in the
 * place of `DiscoveryService`.
 */
export class CachedDiscovery implements CatalogBrowser {
  constructor(
    private readonly discovery: CatalogBrowser,
    private readonly cache: CatalogListingCache,
    private readonly connection: CatalogConnection,
    private readonly options: Pick<CatalogCacheReadOptions, 'signal' | 'refresh' | 'notBefore'> = {},
  ) {}

  async listDatabases(): Promise<{ data: DatabaseInfo[] }> {
    return this.read(['databases'], () => this.discovery.listDatabases(this.connection.id));
  }

  async listSchemas(_connectionId: string, database: string): Promise<{ data: SchemaInfo[] }> {
    return this.read(['schemas', database], () => this.discovery.listSchemas(this.connection.id, database));
  }

  async listTables(_connectionId: string, database: string, schema: string): Promise<{ data: TableInfo[] }> {
    return this.read(['tables', database, schema], async () => ({
      data: tidyTables((await this.discovery.listTables(this.connection.id, database, schema)).data),
    }));
  }

  /** Whether the engine behind it can be asked for a search; the caller knows whether the type of connection has one. */
  get searches(): boolean {
    return this.discovery.searchTables !== undefined;
  }

  /** One chunk of a search. Its text is part of the key, which stays in memory and is not logged. */
  async searchTables(_connectionId: string, search: TableSearch): Promise<{ data: TableSearchResult }> {
    const { q, names, database, schema, types, limit, after } = search;
    const path = ['search', JSON.stringify([q?.toLowerCase(), database, schema, types, limit, after, names])];
    const { data } = await this.read(
      path,
      async () => {
        const found = (await this.discovery.searchTables!(this.connection.id, search)).data;
        return { data: [{ ...found, items: found.items.map(withShortComment) }] };
      },
      { namesIn: ([found]) => (found as TableSearchResult).items.length },
    );
    return { data: data[0] };
  }

  /** The tables per schema of a database; null when the engine counts nothing at once. */
  async countTables(_connectionId: string, database: string): Promise<{ data: SchemaTableCounts | null }> {
    if (!this.discovery.countTables) return { data: null };
    const { data } = await this.read<SchemaTableCounts | null>(
      ['counts', database],
      async () => ({ data: [(await this.discovery.countTables!(this.connection.id, database)).data] }),
      { namesIn: ([counts]) => (counts as SchemaTableCounts | null)?.schemas?.length ?? 1 },
    );
    return { data: data[0] };
  }

  /** Not kept: a preview shows the columns of now. */
  async listColumns(_connectionId: string, database: string, schema: string, table: string): Promise<{ data: ColumnInfo[] }> {
    return this.read(
      ['columns', database, schema, table],
      () => this.discovery.listColumns(this.connection.id, database, schema, table),
      { store: false },
    );
  }

  /** The tables of the connection when all of them were counted or listed and that is in memory; reads nothing. */
  cachedTableCount(): number | undefined {
    const listed = this.cache.peek<DatabaseInfo>(this.ref(['databases']))?.map((d) => d.name);
    const databases = databasesToRead(this.connection, listed);
    if (!databases) return undefined;
    let count = 0;
    for (const database of databases) {
      const counted = this.cache.peek<SchemaTableCounts | null>(this.ref(['counts', database]))?.[0]?.schemas;
      if (counted) {
        count += counted.reduce((sum, { tables }) => sum + tables, 0);
        continue;
      }
      const schemas = this.cache.peek<SchemaInfo>(this.ref(['schemas', database]));
      if (!schemas) return undefined;
      for (const { name: schema } of schemas) {
        const tables = this.cache.peek<TableInfo>(this.ref(['tables', database, schema]));
        if (!tables) return undefined;
        count += tables.length;
      }
    }
    return count;
  }

  private async read<T>(
    path: string[],
    load: () => Promise<{ data: T[] }>,
    keep: Pick<CatalogCacheReadOptions, 'store' | 'namesIn'> = {},
  ): Promise<{ data: T[] }> {
    const items = await this.cache.read(this.ref(path), async () => (await load()).data ?? [], { ...this.options, ...keep });
    return { data: items as T[] };
  }

  private ref(path: string[]): CatalogListingRef {
    return { connectionId: this.connection.id, version: this.connection.updatedAt.getTime(), path };
  }
}

/** The engines that store every name in one letter case, Snowflake in upper and Databricks in lower, and are asked for it exactly. */
const ONE_CASE_NAMES: ReadonlySet<string> = new Set(['snowflake', 'databricks']);

/** Whether a name a person typed has to be looked up in the listing for its stored letter case. */
export function storesNamesInOneCase(dbType: string): boolean {
  return ONE_CASE_NAMES.has(dbType);
}

/**
 * The database saved on the connection. Where the engine stores names in one
 * letter case it takes that of the listing; elsewhere `Shop` and `shop` are two databases.
 */
export function savedDatabase(connection: CatalogConnection, listed: readonly string[] = []): string | undefined {
  const saved = connection.databaseName;
  if (!saved) return undefined;
  return storesNamesInOneCase(connection.dbType) ? (matchName(listed, saved) ?? saved) : saved;
}

/**
 * The databases a search that names none reads, and `tableCountEstimate`
 * counts: the saved one, else every one listed (undefined when they are not
 * known). A search over many connections must not read every database of each.
 */
export function databasesToRead(connection: CatalogConnection, listed: string[] | undefined): string[] | undefined {
  const saved = savedDatabase(connection, listed);
  return saved === undefined ? listed : [saved];
}

/** The databases a person may browse (#892): every one listed, in that order, and the saved one also when it is not listed. */
export function databasesToBrowse(connection: CatalogConnection, listed: readonly string[]): string[] {
  const saved = savedDatabase(connection, listed);
  if (saved === undefined || listed.includes(saved)) return [...listed];
  const after = listed.findIndex((name) => name > saved);
  return after < 0 ? [...listed, saved] : [...listed.slice(0, after), saved, ...listed.slice(after)];
}

/**
 * One table per name (a data lake can hold `orders.parquet` next to a folder
 * `orders`, and a reference could not tell them apart), with short comments.
 */
function tidyTables(tables: TableInfo[]): TableInfo[] {
  const byName = new Map<string, TableInfo>();
  for (const t of tables) {
    if (byName.has(t.name)) continue;
    byName.set(t.name, withShortComment(t));
  }
  return [...byName.values()];
}

function withShortComment(table: TableInfo): TableInfo {
  const long = table.comment !== undefined && table.comment.length > MAX_COMMENT_LENGTH;
  return long ? { ...table, comment: `${table.comment!.slice(0, MAX_COMMENT_LENGTH - 1)}…` } : table;
}
