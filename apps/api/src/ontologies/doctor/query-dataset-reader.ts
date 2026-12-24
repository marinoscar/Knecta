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
  relationFailureInput,
  withDatasetRelation,
  type PreparedRelation,
  type RelationDiscovery,
  type RelationSource,
} from '../../semantic-models/sources/dataset-relation-session';
import { isQueryDataset } from '../../semantic-models/sources/dataset-source';

/** Longest time limit of one statement over a dataset query, in ms; less when the check-up has less time left. */
export const QUERY_DRY_RUN_TIMEOUT_MS = 30_000;
/** With less time than this left, a statement is not started: it could only time out. */
export const MIN_STATEMENT_MS = 1_000;
/** How long after the end of its time a statement is waited for, so that the warehouse's own limit is what ends it. */
const BUDGET_GRACE_MS = 2_000;

/** Not run: the check-up had no time left for it. Says nothing about the query. */
export const TIME_LIMIT = 'time_limit';

/** The limit of the next statement, or null when there is no time left to start one. */
export function statementLimitMs(deadlineAt: number | undefined, now = Date.now()): number | null {
  if (deadlineAt === undefined) return QUERY_DRY_RUN_TIMEOUT_MS;
  const left = deadlineAt - now;
  return left < MIN_STATEMENT_MS ? null : Math.min(QUERY_DRY_RUN_TIMEOUT_MS, Math.floor(left));
}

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
   * `source_unresolved`, `unsupported_engine`: no check can read it. `several_sources` is left for a
   * reader that cannot open the connections of a query over several (#676); this one can.
   */
  kind: 'not_read_only' | 'unreadable' | 'several_sources' | 'source_unresolved' | 'unsupported_engine';
  rules: string[];
}

export type QueryDryRun =
  | { status: 'ok'; columns: QueryColumn[] }
  /** The warehouse refuses the statement itself. `input`: the table of a query over several sources where it fails. */
  | { status: 'failed'; reason: string; engineCode?: string; input?: { sourceKey: string; table: string; column?: string } }
  /**
   * It could not run, which says nothing about the query. `input`: the table of a query over
   * several sources that the reason is about (#676), by its source key and name, with its column
   * when the reason is about one (`input_type_not_supported`).
   */
  | { status: 'inconclusive'; reason: string; engineCode?: string; input?: { sourceKey: string; table: string; column?: string } }
  /** Nothing was sent: the rules refuse it, or it is over the limit of the check-up. */
  | { status: 'not_run' };

/** What was read about one query dataset. */
export interface QueryDatasetRead {
  dataset: string;
  /** The source the query reads; null when that cannot be told, and for a query over several (#676). */
  sourceKey: string | null;
  /** #676: the sources of a query over several, in the order it reads them; absent for a query over one. */
  sourceKeys?: string[];
  /** #676: the source of each of `reads`, in the same order; absent for a query over one. */
  readSources?: string[];
  /** #676: the source of each of `missingTables`, in the same order; absent for a query over one. */
  missingSources?: string[];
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
  /**
   * When the reading has to be done, in ms since the epoch: what is left of the check-up's own time
   * limit. A statement gets no more time than is left, and a dataset whose turn comes after it is
   * not run (`time_limit`), so a query that hangs never ends the check-up. Absent: no limit but
   * that of each statement.
   */
  deadlineAt?: number;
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

  // The time of this reading: a read that is still out when it ends is given up, and the check-up goes on
  const budget = new AbortController();
  const timer = input.deadlineAt === undefined ? null : setTimeout(() => budget.abort(new Error(TIME_LIMIT)), Math.max(0, input.deadlineAt + BUDGET_GRACE_MS - Date.now()));
  timer?.unref?.();
  const within = AbortSignal.any([signal, budget.signal]);

  // One listing per schema of a connection, shared by the datasets that read it
  const listings = new Map<string, Promise<Set<string> | null>>();
  const listed = (prepared: PreparedRelation, database: string, schema: string): Promise<Set<string> | null> => {
    const key = JSON.stringify([prepared.source.connectionId, lc(database), lc(schema)]);
    let listing = listings.get(key);
    if (!listing) {
      listing = orAborted(discovery.listTables(prepared.source.connectionId, database, schema), within).then(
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
    // A query over several sources (#676) is read too: each table on its own connection, with no row
    const prepared = prepareDatasetRelation(dataset, input.sources, { datasets: allDatasets, crossSource: true });
    if (!prepared.ok) return { ...out, refusal: refusalOf(prepared.reasonCode, prepared.problemCodes) };
    const across = prepared.crossSource !== undefined;
    /** The sources it reads, each with the tables read there. */
    const places = new Map<string, { source: RelationSource; reads: typeof prepared.reads }>();
    for (const read of prepared.reads) {
      const source = across ? input.sources.find((s) => s.key === read.sourceKey) : prepared.source;
      if (!source) continue;
      const place = places.get(source.key) ?? { source, reads: [] };
      place.reads.push(read);
      places.set(source.key, place);
    }
    out.reads = prepared.reads.map((r) => `${r.schema}.${r.table}`);
    if (across) {
      out.sourceKeys = [...places.keys()];
      out.readSources = prepared.reads.map((r) => r.sourceKey ?? '');
      out.missingSources = [];
    } else out.sourceKey = prepared.source.key;

    const down = [...places.keys()].find((key) => input.unavailable.has(key));
    if (down !== undefined) {
      const lost = places.get(down)!.reads[0];
      return { ...out, dryRun: { status: 'inconclusive', reason: 'connection_unavailable', ...(across && lost ? { input: { sourceKey: down, table: `${lost.schema}.${lost.table}` } } : {}) } };
    }

    // 2. The tables it reads, each source on its own connection
    let confirmed = true;
    for (const { source, reads } of places.values()) {
      const at = { ...prepared, source };
      const own = across ? (source.databaseName ?? reads.find((r) => r.database)?.database ?? '') : (prepared.database ?? '');
      const database = (read: { database: string | null }) => read.database ?? own;
      let access: TableAccess[] | null = null;
      try {
        access = await orAborted(discovery.listTableAccess(source.connectionId, own, reads), within);
      } catch (error) {
        signal.throwIfAborted();
        input.onReadFailed?.(dataset.name, (error as Error)?.name ?? 'Error', budget.signal.aborted ? TIME_LIMIT : 'access_not_read');
      }
      const exists = access && new Set(access.map((row) => `${lc(row.schema)}.${lc(row.table)}`));
      confirmed &&= exists !== null;
      for (const read of reads) {
        const name = `${read.schema}.${read.table}`;
        // Exists, whatever the login may see of it
        if (exists?.has(lc(name))) continue;
        const listing = await listed(at, database(read), read.schema);
        if (listing?.has(lc(read.table))) continue;
        // Not listed and not known to exist; an unreadable listing alone proves nothing
        if (listing || exists) {
          out.missingTables.push(name);
          out.missingSources?.push(source.key);
        }
      }
    }
    out.existenceConfirmed = confirmed;

    // 3. The run of zero rows, also when a table is gone: the warehouse then says how the query fails
    const statementTimeoutMs = budget.signal.aborted ? null : statementLimitMs(input.deadlineAt);
    if (statementTimeoutMs === null) {
      // Its turn came when the time of the check-up was spent: not run, so not judged
      input.onReadFailed?.(dataset.name, 'TimeLimit', TIME_LIMIT);
      return { ...out, dryRun: { status: 'inconclusive', reason: TIME_LIMIT } };
    }
    // Where it failed decides what it says: before the session is open no statement was judged
    let opened = false;
    try {
      const columns = await orAborted(
        withDatasetRelation(
          discovery,
          prepared,
          // Over several sources: no row of any table is read, and the whole reading ends with the check-up's time
          { statementTimeoutMs, onOpened: () => (opened = true), ...(across ? { rows: 'none' as const, signal: within, deadlineAt: input.deadlineAt } : {}) },
          (session) => session.columns(),
        ),
        within,
      );
      out.dryRun = { status: 'ok', columns };
    } catch (error) {
      signal.throwIfAborted();
      if (budget.signal.aborted) {
        // Still out after its own limit and the time of the check-up: given up
        input.onReadFailed?.(dataset.name, 'TimeLimit', 'timeout');
        return { ...out, dryRun: { status: 'inconclusive', reason: 'timeout' } };
      }
      const code = relationFailureCode(error, !opened);
      // A session that did not open judged nothing, whatever its error looks like
      // (a failed read of a query over several sources carries its own code, which is exact wherever it failed)
      const reason = !across && !opened && isQueryFault(code) ? 'connection_unavailable' : code;
      const failure = !opened || reason === 'connection_unavailable' ? classifyThrownDryRunError(error) : classifyWarehouseError(error);
      input.onReadFailed?.(dataset.name, (error as Error)?.name ?? 'Error', reason);
      // Of a query over several sources: the table the failure is about, and never a code of DuckDB as the warehouse's
      const at = across ? relationFailureInput(error) : undefined;
      out.dryRun = { status: isQueryFault(reason) ? 'failed' : 'inconclusive', reason, ...(across ? {} : engineCodeOf(failure)), ...(at ? { input: at } : {}) };
    }
    return out;
  };

  try {
    const datasets = await Promise.all(selected.map((dataset) => limit(() => readOne(dataset))));
    signal.throwIfAborted();
    return { datasets, overLimit: all.length - selected.length };
  } finally {
    if (timer) clearTimeout(timer);
  }
}
