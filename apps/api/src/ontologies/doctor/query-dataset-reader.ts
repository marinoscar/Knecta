/**
 * QDS.9 (#675; docs/research/datasets-from-a-query.md, section 15): what a
 * check-up reads about the datasets whose source is a query. For each one, in
 * this order:
 *
 * 1. The stored query against the read-only rules, in code, by the one decider
 *    of dataset queries (`prepareDatasetRelation`). A query the rules refuse
 *    reaches no warehouse: nothing below runs for it.
 * 2. The tables it reads, by the catalog listing of their schemas.
 * 3. A run of zero rows in a read-only session, which gives the result columns
 *    or the class of the failure.
 *
 * Reads only. Nothing here returns, logs or keeps the query text or a
 * warehouse message: names, types, codes and counts.
 */
import type { QueryColumn, TableAccess, TableInfo } from '../../connections/drivers/driver.interface';
import { classifyThrownDryRunError, classifyWarehouseError, type WarehouseFailure } from '../../connections/drivers/warehouse-error';
import { createConcurrencyLimiter } from '../../semantic-models/agent/utils/concurrency';
import { orAborted } from '../../semantic-models/catalog/catalog-listing';
import { definitionOf } from '../../semantic-models/elements/element-document';
import {
  isQueryFault,
  prepareDatasetRelation,
  relationFailureCode,
  withDatasetRelation,
  type PreparedRelation,
  type RelationDiscovery,
  type RelationSource,
} from '../../semantic-models/sources/dataset-relation-session';
import { isQueryDataset } from '../../semantic-models/sources/dataset-source';

/** Time limit of one statement over a dataset query, in ms. */
export const QUERY_DRY_RUN_TIMEOUT_MS = 30_000;

/** The discovery calls the reader makes (`DiscoveryService`). */
export interface QueryDatasetDiscovery extends RelationDiscovery {
  listTables(connectionId: string, database: string, schema: string): Promise<{ data: TableInfo[] }>;
  listTableAccess(connectionId: string, database: string, tables: readonly { schema: string; table: string }[]): Promise<TableAccess[] | null>;
}

/** Why the stored query is not run. `rules`: the codes of the rules that refuse it, never its text. */
export interface QueryRulesRefusal {
  /**
   * `not_read_only`: a rule of the read-only decider refuses it.
   * `unreadable`: it cannot be parsed, so nothing can be said about it.
   * `several_sources`, `source_unresolved`, `unsupported_engine`: no check can read it yet.
   */
  kind: 'not_read_only' | 'unreadable' | 'several_sources' | 'source_unresolved' | 'unsupported_engine';
  rules: string[];
}

export type QueryDryRun =
  | { status: 'ok'; columns: QueryColumn[] }
  /** The warehouse refuses the statement itself. */
  | { status: 'failed'; reason: string; engineCode?: string }
  /** It could not run, which says nothing about the query. */
  | { status: 'inconclusive'; reason: string; engineCode?: string }
  /** Nothing was sent: the rules refuse it, or it is over the limit of the check-up. */
  | { status: 'not_run' };

/** What was read about one query dataset. */
export interface QueryDatasetRead {
  dataset: string;
  /** The source the query reads; null when that cannot be told. */
  sourceKey: string | null;
  refusal: QueryRulesRefusal | null;
  /** The tables the query reads, `schema.table` as it names them. */
  reads: string[];
  /** Those the catalog no longer has. */
  missingTables: string[];
  /** False when the engine cannot tell a table that is gone from one the login may not see. */
  existenceConfirmed: boolean;
  dryRun: QueryDryRun;
}

export interface QueryDatasetReads {
  datasets: QueryDatasetRead[];
  /** Query datasets left out because the model has more than `maxQueryDatasets`. */
  overLimit: number;
}

export interface QueryDatasetReadInput {
  /** The stored document; never changed. */
  model: unknown;
  sources: readonly RelationSource[];
  /** `ontologyDoctor.quick.maxQueryDatasets`. */
  max: number;
  /** `ontologyDoctor.full.concurrency`. */
  concurrency: number;
  /** Sources whose connection the catalog read found down: nothing is tried there. */
  unavailable: ReadonlyMap<string, string>;
  signal: AbortSignal;
  /** Told the class name of an error, never its message. */
  onReadFailed?: (dataset: string, errorName: string, reasonCode: string) => void;
}

type Obj = Record<string, unknown>;
const isObj = (v: unknown): v is Obj => typeof v === 'object' && v !== null && !Array.isArray(v);
const lc = (s: string) => s.trim().toLowerCase();

/** The query datasets of a model, in document order. */
export function queryDatasetsOf(model: unknown, sources: readonly RelationSource[]): (Obj & { name: string })[] {
  const datasets: unknown = definitionOf(model)?.datasets;
  return (Array.isArray(datasets) ? datasets : []).filter(
    (d): d is Obj & { name: string } => isObj(d) && typeof d.name === 'string' && d.name !== '' && isQueryDataset(d, sources),
  );
}

function refusalOf(reasonCode: string, rules: string[]): QueryRulesRefusal {
  switch (reasonCode) {
    case 'multi_source_not_supported':
      return { kind: 'several_sources', rules };
    case 'source_unresolved':
      return { kind: 'source_unresolved', rules };
    case 'engine_not_supported':
      return { kind: 'unsupported_engine', rules };
    default:
      // A statement that does not parse cannot be judged; every other rule is a verdict
      return { kind: rules.length > 0 && rules.every((r) => r === 'not_parsed') ? 'unreadable' : 'not_read_only', rules };
  }
}

const engineCodeOf = (failure: WarehouseFailure): { engineCode?: string } => (failure.engineCode ? { engineCode: String(failure.engineCode) } : {});

export async function readQueryDatasets(discovery: QueryDatasetDiscovery, input: QueryDatasetReadInput): Promise<QueryDatasetReads> {
  const { signal } = input;
  const all = queryDatasetsOf(input.model, input.sources);
  const selected = all.slice(0, Math.max(0, input.max));
  const allDatasets: unknown[] = definitionOf(input.model)?.datasets ?? [];
  const limit = createConcurrencyLimiter(Math.max(1, input.concurrency));

  // One listing per schema of a connection, shared by the datasets that read it
  const listings = new Map<string, Promise<Set<string> | null>>();
  const listed = (prepared: PreparedRelation, database: string, schema: string): Promise<Set<string> | null> => {
    const key = JSON.stringify([prepared.source.connectionId, lc(database), lc(schema)]);
    let listing = listings.get(key);
    if (!listing) {
      listing = orAborted(discovery.listTables(prepared.source.connectionId, database, schema), signal).then(
        (res) => new Set((res.data ?? []).map((t) => lc(t.name))),
        () => {
          signal.throwIfAborted();
          return null;
        },
      );
      listings.set(key, listing);
    }
    return listing;
  };

  const readOne = async (dataset: Obj & { name: string }): Promise<QueryDatasetRead> => {
    signal.throwIfAborted();
    const out: QueryDatasetRead = { dataset: dataset.name, sourceKey: null, refusal: null, reads: [], missingTables: [], existenceConfirmed: false, dryRun: { status: 'not_run' } };

    // 1. The rules, before any connection
    const prepared = prepareDatasetRelation(dataset, input.sources, { datasets: allDatasets });
    if (!prepared.ok) return { ...out, refusal: refusalOf(prepared.reasonCode, prepared.problemCodes) };
    out.sourceKey = prepared.source.key;
    out.reads = prepared.reads.map((r) => `${r.schema}.${r.table}`);

    const down = input.unavailable.get(prepared.source.key);
    if (down !== undefined) return { ...out, dryRun: { status: 'inconclusive', reason: 'connection_unavailable' } };

    // 2. The tables it reads
    const database = (read: { database: string | null }) => read.database ?? prepared.database ?? '';
    let access: TableAccess[] | null = null;
    try {
      access = await orAborted(discovery.listTableAccess(prepared.source.connectionId, prepared.database ?? '', prepared.reads), signal);
    } catch (error) {
      signal.throwIfAborted();
      input.onReadFailed?.(dataset.name, (error as Error)?.name ?? 'Error', 'access_not_read');
    }
    const exists = access && new Set(access.map((row) => `${lc(row.schema)}.${lc(row.table)}`));
    out.existenceConfirmed = exists !== null;
    for (const read of prepared.reads) {
      const name = `${read.schema}.${read.table}`;
      // Exists, whatever the login may see of it
      if (exists?.has(lc(name))) continue;
      const listing = await listed(prepared, database(read), read.schema);
      if (listing?.has(lc(read.table))) continue;
      // Not listed and not known to exist; an unreadable listing alone proves nothing
      if (listing || exists) out.missingTables.push(name);
    }

    // 3. The run of zero rows, also when a table is gone: the warehouse then says how the query fails
    try {
      const columns = await orAborted(
        withDatasetRelation(discovery, prepared, { statementTimeoutMs: QUERY_DRY_RUN_TIMEOUT_MS }, (session) => session.columns()),
        signal,
      );
      out.dryRun = { status: 'ok', columns };
    } catch (error) {
      signal.throwIfAborted();
      const reason = relationFailureCode(error);
      const failure = reason === 'connection_unavailable' ? classifyThrownDryRunError(error) : classifyWarehouseError(error);
      input.onReadFailed?.(dataset.name, (error as Error)?.name ?? 'Error', reason);
      out.dryRun = { status: isQueryFault(reason) ? 'failed' : 'inconclusive', reason, ...engineCodeOf(failure) };
    }
    return out;
  };

  const datasets = await Promise.all(selected.map((dataset) => limit(() => readOne(dataset))));
  signal.throwIfAborted();
  return { datasets, overLimit: all.length - selected.length };
}
