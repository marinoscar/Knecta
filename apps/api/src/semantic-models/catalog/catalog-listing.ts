/**
 * The live catalog of the tables a semantic model uses: the one listing behind
 * the drift route (SMQ.16) and the Ontology Doctor's `CatalogReader` (OD.4,
 * #572). Read-only discovery calls (table and column names and types), never a
 * query on warehouse data and never a value. A read that fails is
 * `inconclusive` with a reason code, so a caller cannot take it for "nothing
 * changed"; the error text itself is not kept.
 *
 * Plain functions over `DiscoveryService`, so that `semantic-models` and
 * `ontologies` share them without a module cycle.
 */
import type { ColumnInfo, TableInfo } from '../../connections/drivers/driver.interface';
import { definitionOf } from '../elements/element-document';
import { splitSource } from '../regeneration/regeneration-types';
import { modelTables } from '../regeneration/schema-drift';
import type { CatalogRead } from '../regeneration/schema-drift';
import { createConcurrencyLimiter } from '../agent/utils/concurrency';

/** Catalog reads in flight at a time, per listing. */
export const CATALOG_CONCURRENCY = 4;

/** Why one schema or table could not be read. */
export type CatalogReadReason = 'permission_denied' | 'discovery_failed';

/** The two discovery calls the listing needs (`DiscoveryService`). */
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
 */
export function catalogSchemas(doc: unknown, selectedSchemas: Iterable<string> = []): Map<string, string> {
  const schemas = new Map<string, string>();
  const add = (schema: string) => {
    if (!schemas.has(schema.toLowerCase())) schemas.set(schema.toLowerCase(), schema);
  };
  for (const ds of datasetsOf(doc)) {
    const s = splitSource(ds.source);
    if (s) add(s.schema);
  }
  for (const s of selectedSchemas) add(s);
  return schemas;
}

/** The model's tables: `schema.table` in lower case to the stored letter case. */
export function modelSources(doc: unknown): Map<string, { schema: string; table: string }> {
  const sources = new Map<string, { schema: string; table: string }>();
  for (const ds of datasetsOf(doc)) {
    const s = splitSource(ds.source);
    if (s) sources.set(`${s.schema}.${s.table}`.toLowerCase(), s);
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
        out.set(key, await readCatalog(() => discovery.listTables(target.connectionId, target.databaseName, schema), options));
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
): Promise<Map<string, CatalogRead<ColumnInfo>>> {
  const sources = modelSources(doc);
  const limit = createConcurrencyLimiter(CATALOG_CONCURRENCY);
  const out = new Map<string, CatalogRead<ColumnInfo>>();
  await Promise.all(
    [...new Set(modelTables(doc).map((t) => t.table))].map((table) =>
      limit(async () => {
        const s = sources.get(table);
        if (!s || isTableMissing(schemaReads, table)) return;
        out.set(table, await readTableColumns(discovery, target, s, options));
      }),
    ),
  );
  return out;
}

/** True when the schema was listed and the table (`schema.table`, lower case) is not in it. */
export function isTableMissing(schemaReads: ReadonlyMap<string, CatalogRead<TableInfo>>, table: string): boolean {
  const schema = table.split('.')[0];
  const read = schemaReads.get(schema);
  return read?.status === 'checked' && !read.items.some((t) => `${schema}.${t.name}`.toLowerCase() === table);
}
