/**
 * The live catalog of the tables a semantic model uses: the one listing behind
 * the drift route (SMQ.16), the Ontology Doctor's `CatalogReader` (OD.4,
 * #572), the tables a dataset can be added from (SMA.3, #621) and
 * `/api/catalog` (#640). Read-only discovery calls (table and column names and types), never a
 * query on warehouse data and never a value. A read that fails is
 * `inconclusive` with a reason code, so a caller cannot take it for "nothing
 * changed"; the error text itself is not kept.
 *
 * Plain functions over `DiscoveryService`, so that `semantic-models` and
 * `ontologies` share them without a module cycle.
 */
import { ServiceUnavailableException } from '@nestjs/common';
import type { ColumnInfo, DatabaseInfo, SchemaInfo, TableInfo } from '../../connections/drivers/driver.interface';
import { definitionOf } from '../elements/element-document';
import { parseDatasetSource, tableKey } from '../sources/dataset-source';
import type { CatalogRead } from '../regeneration/schema-drift';
import { createConcurrencyLimiter } from '../agent/utils/concurrency';

/** Catalog reads in flight at a time, per listing. */
export const CATALOG_CONCURRENCY = 4;

/** Why one schema or table could not be read. */
export type CatalogReadReason = 'permission_denied' | 'discovery_failed';

/** The discovery calls behind browsing a data source (`DiscoveryService`). */
export interface CatalogBrowser extends CatalogDiscovery {
  listDatabases(connectionId: string): Promise<{ data: DatabaseInfo[] }>;
  listSchemas(connectionId: string, database: string): Promise<{ data: SchemaInfo[] }>;
}

/** The two discovery calls the listing of a model needs (`DiscoveryService`). */
export interface CatalogDiscovery {
  listTables(connectionId: string, database: string, schema: string): Promise<{ data: TableInfo[] }>;
  listColumns(connectionId: string, database: string, schema: string, table: string): Promise<{ data: ColumnInfo[] }>;
}

export interface CatalogTarget {
  connectionId: string;
  databaseName: string;
}

export interface CatalogReadOptions {
  /** Aborted: no new read starts and the call rejects with the signal's reason. */
  signal?: AbortSignal;
  /** Called for each read that failed, with the error's class name only. */
  onReadFailed?: (errorName: string, reason: CatalogReadReason) => void;
}

type Obj = Record<string, any>;
const isObj = (v: unknown): v is Obj => typeof v === 'object' && v !== null && !Array.isArray(v);

const datasetsOf = (doc: unknown): Obj[] => {
  const datasets = definitionOf(doc)?.datasets;
  return Array.isArray(datasets) ? datasets.filter(isObj) : [];
};

/**
 * The schemas to list: those of the model's datasets, then those its runs
 * selected. Lower-case name to the stored letter case, which the catalog needs.
 * Datasets in `notRead` are in another source and add nothing.
 */
export function catalogSchemas(
  doc: unknown,
  selectedSchemas: Iterable<string> = [],
  notRead?: ReadonlySet<string>,
): Map<string, string> {
  const schemas = new Map<string, string>();
  const add = (schema: string) => {
    if (!schemas.has(schema.toLowerCase())) schemas.set(schema.toLowerCase(), schema);
  };
  for (const ds of datasetsOf(doc)) {
    const s = notRead?.has(ds.name) ? null : parseDatasetSource(ds);
    if (s) add(s.schema);
  }
  for (const s of selectedSchemas) add(s);
  return schemas;
}

/** The model's tables: `schema.table` in lower case to the stored letter case. */
export function modelSources(doc: unknown, notRead?: ReadonlySet<string>): Map<string, { schema: string; table: string }> {
  const sources = new Map<string, { schema: string; table: string }>();
  for (const ds of datasetsOf(doc)) {
    const s = notRead?.has(ds.name) ? null : parseDatasetSource(ds);
    if (s) sources.set(tableKey(s), { schema: s.schema, table: s.table });
  }
  return sources;
}

/**
 * Settles with `promise`, or rejects as soon as the signal aborts. A discovery
 * call cannot be cancelled, so one in flight ends on its own time limit.
 */
export function orAborted<T>(promise: Promise<T>, signal?: AbortSignal): Promise<T> {
  if (!signal) return promise;
  return new Promise<T>((resolve, reject) => {
    const onAbort = () => reject(signal.reason);
    if (signal.aborted) onAbort();
    else signal.addEventListener('abort', onAbort, { once: true });
    promise.then(resolve, reject).finally(() => signal.removeEventListener('abort', onAbort));
  });
}

/** One catalog read: its items, or `inconclusive` with a reason code when it fails. */
export async function readCatalog<T>(fn: () => Promise<{ data: T[] }>, options: CatalogReadOptions): Promise<CatalogRead<T>> {
  options.signal?.throwIfAborted();
  try {
    const res = await orAborted(fn(), options.signal);
    return { status: 'checked', items: res.data ?? [] };
  } catch (err) {
    // A cancelled read is not a finding about the warehouse
    options.signal?.throwIfAborted();
    const reasonCode: CatalogReadReason = /permission|denied|not authorized/i.test((err as Error)?.message ?? '')
      ? 'permission_denied'
      : 'discovery_failed';
    options.onReadFailed?.((err as Error)?.name ?? 'Error', reasonCode);
    return { status: 'inconclusive', reasonCode };
  }
}

/** The databases the login may read. */
export function readDatabases(
  discovery: Pick<CatalogBrowser, 'listDatabases'>,
  connectionId: string,
  options: CatalogReadOptions = {},
): Promise<CatalogRead<DatabaseInfo>> {
  return readCatalog(() => discovery.listDatabases(connectionId), options);
}

/** The schemas of the target's database. */
export function readSchemas(
  discovery: Pick<CatalogBrowser, 'listSchemas'>,
  target: CatalogTarget,
  options: CatalogReadOptions = {},
): Promise<CatalogRead<SchemaInfo>> {
  return readCatalog(() => discovery.listSchemas(target.connectionId, target.databaseName), options);
}

/** The tables and views of one schema, in its stored letter case. */
export function readTables(
  discovery: Pick<CatalogDiscovery, 'listTables'>,
  target: CatalogTarget,
  schema: string,
  options: CatalogReadOptions = {},
): Promise<CatalogRead<TableInfo>> {
  return readCatalog(() => discovery.listTables(target.connectionId, target.databaseName, schema), options);
}

/** The name as asked for, else the first one equal to it without letter case. */
export function matchName(names: readonly string[], asked: string): string | undefined {
  return names.find((n) => n === asked) ?? names.find((n) => n.toLowerCase() === asked.toLowerCase());
}

/** The estimate as a property to spread; none when the engine does not know (a negative number is not an estimate). */
export function rowEstimateOf(table: TableInfo): { rowCountEstimate?: number } {
  const estimate = table.rowCountEstimate;
  return typeof estimate === 'number' && estimate >= 0 ? { rowCountEstimate: estimate } : {};
}

/** 503 `CATALOG_UNAVAILABLE`: the source could not be read. The driver's text is not passed on. */
export function catalogUnavailable(reason: string): ServiceUnavailableException {
  return new ServiceUnavailableException({
    code: 'CATALOG_UNAVAILABLE',
    message: 'The catalog of the data source could not be read',
    details: { reason },
  });
}

/** The tables of each schema, keyed by the schema in lower case. */
export async function readSchemaTables(
  discovery: CatalogDiscovery,
  target: CatalogTarget,
  schemas: ReadonlyMap<string, string>,
  options: CatalogReadOptions = {},
): Promise<Map<string, CatalogRead<TableInfo>>> {
  const limit = createConcurrencyLimiter(CATALOG_CONCURRENCY);
  const out = new Map<string, CatalogRead<TableInfo>>();
  await Promise.all(
    [...schemas.entries()].map(([key, schema]) =>
      limit(async () => {
        out.set(key, await readTables(discovery, target, schema, options));
      }),
    ),
  );
  return out;
}

/** The columns of one table; `schema` and `table` in their stored letter case. */
export function readTableColumns(
  discovery: CatalogDiscovery,
  target: CatalogTarget,
  source: { schema: string; table: string },
  options: CatalogReadOptions = {},
): Promise<CatalogRead<ColumnInfo>> {
  return readCatalog(() => discovery.listColumns(target.connectionId, target.databaseName, source.schema, source.table), options);
}

/**
 * The columns of every table the model uses, keyed by `schema.table` in lower
 * case. A table its schema listing says is gone is not read.
 */
export async function readModelColumns(
  discovery: CatalogDiscovery,
  target: CatalogTarget,
  doc: unknown,
  schemaReads: ReadonlyMap<string, CatalogRead<TableInfo>>,
  options: CatalogReadOptions = {},
  notRead?: ReadonlySet<string>,
): Promise<Map<string, CatalogRead<ColumnInfo>>> {
  const limit = createConcurrencyLimiter(CATALOG_CONCURRENCY);
  const out = new Map<string, CatalogRead<ColumnInfo>>();
  await Promise.all(
    [...modelSources(doc, notRead)].map(([table, s]) =>
      limit(async () => {
        if (isTableMissing(schemaReads, s)) return;
        out.set(table, await readTableColumns(discovery, target, s, options));
      }),
    ),
  );
  return out;
}

/** True when the schema was listed and the table is not in it. Letter case is ignored. */
export function isTableMissing(
  schemaReads: ReadonlyMap<string, CatalogRead<TableInfo>>,
  { schema, table }: { schema: string; table: string },
): boolean {
  const read = schemaReads.get(schema.toLowerCase());
  return read?.status === 'checked' && !read.items.some((t) => t.name.toLowerCase() === table.toLowerCase());
}
