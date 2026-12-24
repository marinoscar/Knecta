/**
 * Schema drift of a model over all its sources (#647, design record 8.8):
 * each source is read from its own connection, in parallel, and compared on
 * its own, so a source that cannot be read says so and hides nothing about
 * the others. With one source the answer is that of `computeSchemaDrift`.
 */
import { definitionOf } from '../elements/element-document';
import { CatalogDiscovery, CatalogReadOptions, CATALOG_CONCURRENCY, catalogSchemas, readModelColumns, readSchemaTables } from '../catalog/catalog-listing';
import { SourceReads } from '../agent/utils/source-reads';
import { SourceRef, parseDatasetSource, sourceOfDataset, tableKey } from '../sources/dataset-source';
import type { RunSchema } from '../sources/run-selection';
import { sourceOfPair } from '../sources/run-sources';
import type { OutstandingFailedTable } from './regeneration-types';
import { SchemaDrift, computeSchemaDrift } from './schema-drift';

/** Where an entry of the drift is; only with several sources, the database only when the source has several. */
export interface InSource {
  sourceKey?: string;
  database?: string;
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

export type ModelDrift = Omit<SchemaDrift, keyof Lists> & { [K in keyof Lists]: (Lists[K][number] & InSource)[] } & {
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
    if (source) at(source, parseDatasetSource(dataset, sources)?.database).datasets.push(dataset);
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

const statusOf = (drifts: readonly SchemaDrift[]): SchemaDrift['status'] => {
  if (drifts.length > 0 && drifts.every((d) => d.status === 'inconclusive')) return 'inconclusive';
  return drifts.some((d) => d.status !== 'checked') ? 'partial' : 'checked';
};

const firstReason = (drifts: readonly SchemaDrift[]): string | undefined =>
  drifts.flatMap((d) => [...d.schemas, ...d.inconclusiveTables]).find((r) => r.reasonCode)?.reasonCode;

/** Reads the catalog of each source and compares its datasets with it. Read-only, names and types only. */
export async function readModelDrift(
  discovery: CatalogDiscovery,
  doc: unknown,
  sources: readonly SourceRef[],
  runSchemas: readonly RunSchema[],
  failed: readonly OutstandingFailedTable[],
  options: CatalogReadOptions = {},
): Promise<ModelDrift> {
  const datasets: unknown[] = definitionOf(doc)?.datasets ?? [];
  const { scopes, unknown } = driftScopes(datasets, sources, runSchemas, failed);
  // Two databases of one connection share its places
  const reads = new SourceReads(CATALOG_CONCURRENCY);
  const drifts = await Promise.all(
    scopes.map(async ({ source, database, datasets: own, schemas, failedTables }) => {
      const document = { semantic_model: [{ datasets: own }] };
      const target = { connectionId: source.connectionId, databaseName: database };
      const limited: CatalogDiscovery = {
        listTables: (...args) => reads.run(source, () => discovery.listTables(...args)),
        listColumns: (...args) => reads.run(source, () => discovery.listColumns(...args)),
      };
      const schemaReads = await readSchemaTables(limited, target, catalogSchemas(document, schemas), options);
      const columns = await readModelColumns(limited, target, document, schemaReads, options);
      return computeSchemaDrift(document, { schemas: schemaReads, columns }, failedTables);
    }),
  );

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
    const ref = parseDatasetSource(dataset, sources);
    const name = (dataset as { name?: unknown } | null)?.name;
    if (ref && typeof name === 'string') merged.inconclusiveTables.push({ dataset: name, table: tableKey(ref), reasonCode: 'source_unknown' });
  }

  const status = statusOf(drifts);
  return {
    status: unknown.length === 0 ? status : drifts.length === 0 ? 'inconclusive' : status === 'checked' ? 'partial' : status,
    ...merged,
    uncheckedFields: drifts.reduce((n, d) => n + d.uncheckedFields, 0),
    counts: {
      newTables: merged.newTables.length,
      removedTables: merged.removedTables.length,
      newColumns: merged.newColumns.length,
      removedColumns: merged.removedColumns.length,
      changedTypes: merged.changedTypes.length,
    },
    ...(several ? { sources: sources.flatMap((s) => sourceStatus(s.key, drifts.filter((_, i) => scopes[i].source === s))) } : {}),
  };
}

/** Nothing when no schema of the source was to be read: it has no result, and `checked` would say that it did not change. */
function sourceStatus(key: string, drifts: readonly SchemaDrift[]): SourceDriftStatus[] {
  if (drifts.every((d) => d.schemas.length === 0)) return [];
  const status = statusOf(drifts);
  const reasonCode = firstReason(drifts);
  return [{ key, status: status === 'inconclusive' ? 'unavailable' : status, ...(status !== 'checked' && reasonCode ? { reasonCode } : {}) }];
}
