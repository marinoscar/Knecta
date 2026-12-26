/**
 * Schema drift of a model over all its sources (#647, design record 8.8):
 * each source is read from its own connection, in parallel, and compared on
 * its own, so a source that cannot be read says so and hides nothing about
 * the others. With one source the answer is that of `computeSchemaDrift`.
 *
 * A query dataset (#673) has no table: its drift is that of the tables it
 * reads and of its result columns (`query-drift.ts`). Its entries carry
 * `sourceKind: 'query'`; one that could not be read is in `inconclusiveTables`
 * with a reason, never left out.
 */
import { definitionOf } from '../elements/element-document';
import {
  CatalogDiscovery,
  CatalogReadOptions,
  CATALOG_CONCURRENCY,
  applyTableAccess,
  catalogSchemas,
  orAborted,
  readModelColumnTypes,
  readSchemaTables,
  readTableAccess,
  readTables,
} from '../catalog/catalog-listing';
import type { TableInfo } from '../../connections/drivers/driver.interface';
import { createConcurrencyLimiter } from '../agent/utils/concurrency';
import { SourceReads } from '../agent/utils/source-reads';
import type { RelationDiscovery, RelationSource } from '../sources/dataset-relation-session';
import { SourceRef, datasetTable, isQueryDataset, sourceOfDataset, tableKey } from '../sources/dataset-source';
import type { RunSchema } from '../sources/run-selection';
import { sourceOfPair } from '../sources/run-sources';
import type { OutstandingFailedTable } from './regeneration-types';
import { type FromQuery, type QueryDatasetDrift, type QueryDriftOptions, readQueryDatasetDrift } from './query-drift';
import { type CatalogRead, SchemaDrift, computeSchemaDrift } from './schema-drift';

/** Where an entry of the drift is; only with several sources, the database only when the source has several. */
export interface InSource {
  sourceKey?: string;
  database?: string;
  /** #676: the sources of a query dataset over several sources, in place of `sourceKey`. */
  sourceKeys?: string[];
}

type Lists = Pick<
  SchemaDrift,
  'schemas' | 'newTables' | 'removedTables' | 'newColumns' | 'removedColumns' | 'changedTypes' | 'inconclusiveTables'
>;
const LISTS = [
  'schemas',
  'newTables',
  'removedTables',
  'newColumns',
  'removedColumns',
  'changedTypes',
  'inconclusiveTables',
] as const satisfies readonly (keyof Lists)[];

/** `unavailable`: no read of the source answered. */
export interface SourceDriftStatus {
  key: string;
  status: 'checked' | 'partial' | 'unavailable';
  reasonCode?: string;
}

export type ModelDrift = Omit<SchemaDrift, keyof Lists> & { [K in keyof Lists]: (Lists[K][number] & InSource & Partial<FromQuery>)[] } & {
  /** One entry per source that was to be read: one with nothing to read is left out, not `checked`. Absent with one source. */
  sources?: SourceDriftStatus[];
};

/** One database of a source, and what is read in it. */
interface DriftScope<S> {
  source: S;
  database: string;
  datasets: unknown[];
  schemas: string[];
  failedTables: string[];
}

const lc = (s: string) => s.toLowerCase();

/** What to read, per source and database. A dataset whose source cannot be told is in `unknown`. Pure. */
function driftScopes<S extends SourceRef>(
  datasets: readonly unknown[],
  sources: readonly S[],
  runSchemas: readonly RunSchema[],
  failed: readonly OutstandingFailedTable[],
): { scopes: DriftScope<S>[]; unknown: unknown[] } {
  const scopes: DriftScope<S>[] = [];
  const at = (source: S, named: string | null | undefined): DriftScope<S> => {
    const database = source.databaseName || named || '';
    let scope = scopes.find((s) => s.source === source && lc(s.database) === lc(database));
    if (!scope) scopes.push((scope = { source, database, datasets: [], schemas: [], failedTables: [] }));
    return scope;
  };
  const unknown: unknown[] = [];
  for (const dataset of datasets) {
    const source = sourceOfDataset(dataset, sources);
    if (source) at(source, datasetTable(dataset, sources)?.database).datasets.push(dataset);
    else unknown.push(dataset);
  }
  for (const { connectionId, database, schema } of runSchemas) {
    // Every run of a model with one source read that source
    const source = sources.length === 1 ? sources[0] : sourceOfPair({ connectionId: connectionId ?? '', databaseName: database }, sources);
    if (source) at(source, database).schemas.push(schema);
  }
  for (const f of failed) {
    const own = scopes.filter((s) => s.source.key === (f.sourceKey ?? sources[0].key) && (!f.database || lc(f.database) === lc(s.database)));
    for (const scope of own) scope.failedTables.push(f.table);
  }
  return { scopes, unknown };
}

/** A query dataset counts as one read: compared, or not. */
const queryStatus = (q: QueryDatasetDrift): SchemaDrift['status'] => (q.checked ? 'checked' : 'inconclusive');

const statusOf = (drifts: readonly SchemaDrift[], queries: readonly QueryDatasetDrift[] = []): SchemaDrift['status'] => {
  const all = [...drifts.map((d) => d.status), ...queries.map(queryStatus)];
  if (all.length > 0 && all.every((status) => status === 'inconclusive')) return 'inconclusive';
  return all.some((status) => status !== 'checked') ? 'partial' : 'checked';
};

/** How the query datasets of a model are read. Absent: they are reported as not checked. */
export interface QueryDriftReads {
  discovery: RelationDiscovery;
  /** The sources of the model with their engines. */
  sources: readonly RelationSource[];
  /** `semanticModel.queryDatasets.testTimeoutSeconds`, in milliseconds. */
  statementTimeoutMs: number;
  /** Called for each query that could not be read, with the error's class name and the reason code only. */
  onReadFailed?: (errorName: string, reasonCode: string) => void;
}

export interface ModelDriftOptions extends CatalogReadOptions {
  queryDatasets?: QueryDriftReads;
}

/** Reason code of a query dataset when the caller gave no way to read it. */
export const QUERY_NOT_READ = 'query_not_read';

const firstReason = (drifts: readonly SchemaDrift[]): string | undefined =>
  drifts.flatMap((d) => [...d.schemas, ...d.inconclusiveTables]).find((r) => r.reasonCode)?.reasonCode;

/** Reads the catalog of each source and compares its datasets with it. Read-only, names and types only. */
export async function readModelDrift(
  discovery: CatalogDiscovery,
  doc: unknown,
  sources: readonly SourceRef[],
  runSchemas: readonly RunSchema[],
  failed: readonly OutstandingFailedTable[],
  options: ModelDriftOptions = {},
): Promise<ModelDrift> {
  const all: unknown[] = definitionOf(doc)?.datasets ?? [];
  // A query dataset has no table to look up: it is read through its query
  const queryDatasets = all.filter((dataset) => isQueryDataset(dataset, sources));
  const datasets = all.filter((dataset) => !queryDatasets.includes(dataset));
  const { scopes, unknown } = driftScopes(datasets, sources, runSchemas, failed);
  // Two databases of one connection share its places
  const reads = new SourceReads(CATALOG_CONCURRENCY);
  const queryReads = readQueryDatasets(queryDatasets, discovery, reads, options);
  const drifts = await Promise.all(
    scopes.map(async ({ source, database, datasets: own, schemas, failedTables }) => {
      const document = { semantic_model: [{ datasets: own }] };
      const target = { connectionId: source.connectionId, databaseName: database };
      const limited: CatalogDiscovery = {
        listTables: (...args) => reads.run(source, () => discovery.listTables(...args)),
        listColumns: (...args) => reads.run(source, () => discovery.listColumns(...args)),
        ...(discovery.listColumnsOfTables
          ? { listColumnsOfTables: (...args) => reads.run(source, () => discovery.listColumnsOfTables!(...args)) }
          : {}),
        ...(discovery.listSchemas ? { listSchemas: (...args) => reads.run(source, () => discovery.listSchemas!(...args)) } : {}),
        ...(discovery.listTableAccess ? { listTableAccess: (...args) => reads.run(source, () => discovery.listTableAccess!(...args)) } : {}),
      };
      const schemaReads = await readSchemaTables(limited, target, catalogSchemas(document, schemas), options);
      const columns = await readModelColumnTypes(limited, target, document, schemaReads, options);
      // The listing holds only what the login may see: what exists says which is not gone (#1135)
      const access = await readTableAccess(limited, target, document, options);
      const hiddenColumns = applyTableAccess(access === 'failed' ? null : access, target, schemaReads, columns);
      return computeSchemaDrift(document, { schemas: schemaReads, columns, hiddenColumns, existenceUnknown: access === 'failed' }, failedTables);
    }),
  );
  const queries = await queryReads;

  const several = sources.length > 1;
  const inSeveralDatabases = (source: SourceRef) => scopes.filter((s) => s.source === source).length > 1;
  const located = (i: number): InSource => ({
    ...(several ? { sourceKey: scopes[i].source.key } : {}),
    ...(inSeveralDatabases(scopes[i].source) || (several && !scopes[i].source.databaseName) ? { database: scopes[i].database } : {}),
  });
  const merged = Object.fromEntries(
    LISTS.map((list) => [list, drifts.flatMap((d, i) => (d[list] as object[]).map((entry) => ({ ...located(i), ...entry })))]),
  ) as unknown as Pick<ModelDrift, keyof Lists>;
  for (const dataset of unknown) {
    const ref = datasetTable(dataset, sources);
    const name = (dataset as { name?: unknown } | null)?.name;
    if (ref && typeof name === 'string') merged.inconclusiveTables.push({ dataset: name, table: tableKey(ref), reasonCode: 'source_unknown' });
  }

  for (const q of queries) {
    const at: InSource & FromQuery = {
      ...(several && q.sourceKey ? { sourceKey: q.sourceKey } : {}),
      ...(q.sourceKeys ? { sourceKeys: q.sourceKeys } : {}),
      sourceKind: 'query',
    };
    for (const list of ['removedTables', 'newColumns', 'removedColumns', 'changedTypes'] as const) {
      (merged[list] as object[]).push(...q[list].map((entry) => ({ ...at, ...entry })));
    }
    // Not compared: said with its reason, so that it never reads as "no drift"
    // (#676: with the table of a query over several sources that the reason is about, and its source)
    if (!q.checked) {
      merged.inconclusiveTables.push({
        ...at,
        ...(q.input ? { sourceKey: q.input.sourceKey } : {}),
        dataset: q.dataset,
        table: q.input?.table ?? '',
        ...(q.input?.column ? { column: q.input.column } : {}),
        reasonCode: q.reasonCode ?? QUERY_NOT_READ,
      });
    }
  }

  const status = statusOf(drifts, queries);
  return {
    status:
      unknown.length === 0 ? status : drifts.length + queries.length === 0 ? 'inconclusive' : status === 'checked' ? 'partial' : status,
    ...merged,
    uncheckedFields: drifts.reduce((n, d) => n + d.uncheckedFields, 0) + queries.reduce((n, q) => n + q.uncheckedFields, 0),
    counts: {
      newTables: merged.newTables.length,
      removedTables: merged.removedTables.length,
      newColumns: merged.newColumns.length,
      removedColumns: merged.removedColumns.length,
      changedTypes: merged.changedTypes.length,
    },
    ...(several
      ? {
          sources: sources.flatMap((s) =>
            sourceStatus(
              s.key,
              drifts.filter((_, i) => scopes[i].source === s),
              queries.filter((q) => q.sourceKey === s.key || q.sourceKeys?.includes(s.key)),
            ),
          ),
        }
      : {}),
  };
}

/** Each query dataset through its query, a few at a time per connection. Never rejects but when the read was cancelled. */
function readQueryDatasets(
  datasets: readonly unknown[],
  discovery: CatalogDiscovery,
  reads: SourceReads,
  options: ModelDriftOptions,
): Promise<QueryDatasetDrift[]> {
  const how = options.queryDatasets;
  if (!how) {
    return Promise.resolve(
      datasets.map((dataset) => ({
        dataset: String((dataset as { name?: unknown } | null)?.name ?? ''),
        checked: false,
        reasonCode: QUERY_NOT_READ,
        removedTables: [],
        newColumns: [],
        removedColumns: [],
        changedTypes: [],
        uncheckedFields: 0,
      })),
    );
  }
  // Two queries over one schema list it once
  const listings = new Map<string, Promise<CatalogRead<TableInfo>>>();
  const listTables = (source: RelationSource, database: string, schema: string): Promise<CatalogRead<TableInfo>> => {
    const key = [source.connectionId, database, schema].join('\u0000').toLowerCase();
    let listing = listings.get(key);
    if (!listing) {
      const limited = { listTables: (...args: Parameters<CatalogDiscovery['listTables']>) => reads.run(source, () => discovery.listTables(...args)) };
      listings.set(key, (listing = readTables(limited, { connectionId: source.connectionId, databaseName: database }, schema, options)));
    }
    return listing;
  };
  const existingTables: QueryDriftOptions['existingTables'] = async (source, database, tables) => {
    if (!discovery.listTableAccess) return [];
    try {
      const rows = await orAborted(reads.run(source, () => discovery.listTableAccess!(source.connectionId, database, tables)), options.signal);
      return rows ?? [];
    } catch (error) {
      options.signal?.throwIfAborted();
      options.onReadFailed?.((error as Error)?.name ?? 'Error', 'discovery_failed');
      return null;
    }
  };
  // Each query holds a session while it is read: a few at a time, apart from the listings
  const limit = createConcurrencyLimiter(CATALOG_CONCURRENCY);
  return Promise.all(
    datasets.map((dataset) =>
      limit(() =>
        readQueryDatasetDrift(dataset, {
          discovery: how.discovery,
          sources: how.sources,
          statementTimeoutMs: how.statementTimeoutMs,
          listTables,
          existingTables,
          onReadFailed: how.onReadFailed,
        }),
      ),
    ),
  );
}

/** Nothing when no schema of the source was to be read: it has no result, and `checked` would say that it did not change. */
function sourceStatus(key: string, drifts: readonly SchemaDrift[], queries: readonly QueryDatasetDrift[]): SourceDriftStatus[] {
  const read = drifts.filter((d) => d.schemas.length > 0);
  if (read.length === 0 && queries.length === 0) return [];
  const status = statusOf(read.length > 0 ? drifts : [], queries);
  const reasonCode = firstReason(drifts) ?? queries.find((q) => !q.checked)?.reasonCode;
  return [{ key, status: status === 'inconclusive' ? 'unavailable' : status, ...(status !== 'checked' && reasonCode ? { reasonCode } : {}) }];
}
