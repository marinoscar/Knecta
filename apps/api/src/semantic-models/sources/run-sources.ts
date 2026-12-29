/**
 * The sources a generation run reads (#644): which connection and database
 * each table of the run, and each dataset, belongs to.
 *
 * A run over one source says nothing about it: its document, prompts and
 * report are those of a model with one connection. With several, every table,
 * profile and dataset names its source by key.
 */
import { ConflictException } from '@nestjs/common';
import type { Prisma } from '@prisma/client';
import { definitionOf } from '../elements/element-document';
import { warehouseEngineName } from '../agent/metrics/warehouse-engine';
import { datasetQueryReads } from './dataset-query';
import { CROSS_SOURCE_ENGINE_TYPE, datasetQueryDialect, isCrossSourceQueryDataset } from './dataset-relation';
import {
  SourceRef,
  SourceScope,
  TableRef,
  datasetTable,
  isQueryDataset,
  parseDatasetSource,
  setQuerySources,
  setSourceKey,
  sourceOfDataset,
  statedSourceKey,
  statedSourceKeys,
} from './dataset-source';
import { TableReference, sourcesOfSelection } from './run-selection';
import { sourceKeyFor } from './source-key';
import { SourcePair, readModelSources } from './source-rows';

export interface RunSource extends SourceRef {
  /** Null when the connection no longer exists. */
  dbType: string | null;
}

/** A table of the run, with the database to read it in. */
export interface RunTable extends TableRef {
  sourceKey: string;
  database: string;
  /**
   * Set for a query dataset a regeneration describes again (#673): the name of
   * the dataset. It is no table: `schema` is `QUERY_TABLE_SCHEMA`, `table` the
   * dataset name, and it is never in the stored selection of a run.
   */
  queryDataset?: string;
}

/** The schema part of the name a run shows for a query dataset: `(query).<dataset>`. No catalog has it. */
export const QUERY_TABLE_SCHEMA = '(query)';

/** `(query).<dataset>`: a query dataset as progress, events and the run report name it. */
export const queryTableName = (dataset: string): string => `${QUERY_TABLE_SCHEMA}.${dataset}`;

/**
 * The query datasets a regeneration describes again, as tables of the run.
 * `document` is the stored model. A dataset that is gone, or is no query
 * dataset, is left out; one whose source cannot be told is read in the first
 * source and fails there with its reason. Pure.
 */
export function queryRunTables(names: readonly string[], document: unknown, sources: readonly RunSource[]): RunTable[] {
  const datasets: unknown[] = definitionOf(document)?.datasets ?? [];
  return names.flatMap((name) => {
    const dataset = datasets.find((d) => (d as { name?: unknown } | null)?.name === name);
    if (!dataset || parseDatasetSource(dataset, sources).kind !== 'query' || sources.length === 0) return [];
    const at = connectionOfDataset(dataset, sources);
    return [{ sourceKey: at?.sourceKey ?? sources[0].key, database: at?.database ?? '', schema: QUERY_TABLE_SCHEMA, table: name, queryDataset: name }];
  });
}

export interface RunScope {
  /** The sources of the model the run stores: those it has, then the new ones. */
  sources: RunSource[];
  /** Those the model does not have yet: they are stored with the document. */
  added: RunSource[];
  /** The tables of the run, in the order they were asked for. */
  tables: RunTable[];
}

/** `schema.table`, as progress, events and the run report show a table. */
export const runTableName = (t: Pick<TableRef, 'schema' | 'table'>): string => `${t.schema}.${t.table}`;

const sameId = (a: string, b: string) => a.toLowerCase() === b.toLowerCase();

/** The source that reads a database of a connection: the one of exactly that database, else the one of the whole connection. */
export function sourceOfPair<T extends SourcePair>(pair: SourcePair, sources: readonly T[]): T | undefined {
  const own = sources.filter((s) => sameId(s.connectionId, pair.connectionId));
  return own.find((s) => (s.databaseName || null) === (pair.databaseName || null)) ?? own.find((s) => !s.databaseName);
}

/** The scope of a run. `modelSources` are those of the model a regeneration runs on. Pure. */
export function runScope(
  selection: readonly TableReference[],
  connections: readonly { id: string; name: string; dbType: string }[],
  modelSources: readonly RunSource[] = [],
): RunScope {
  const connectionOf = (id: string) => connections.find((c) => sameId(c.id, id));
  const sources: RunSource[] = [...modelSources];
  const taken = new Set(sources.map((s) => s.key));
  for (const { connectionId, databaseName } of sourcesOfSelection(selection)) {
    if (sourceOfPair({ connectionId, databaseName }, sources)) continue;
    const connection = connectionOf(connectionId);
    const key = sourceKeyFor(connection?.name ?? '', databaseName || null, taken);
    taken.add(key);
    sources.push({ key, connectionId, databaseName: databaseName || null, dbType: connection?.dbType ?? null });
  }
  return {
    sources,
    added: sources.slice(modelSources.length),
    tables: selection.map(({ connectionId, database, schema, table }) => ({
      sourceKey: sourceOfPair({ connectionId, databaseName: database }, sources)!.key,
      database,
      schema,
      table,
    })),
  };
}

/** Reads what `runScope` needs. `semanticModelId`: the model a regeneration runs on. */
export async function loadRunScope(
  db: Pick<Prisma.TransactionClient, 'dataConnection' | 'semanticModelSource'>,
  selection: readonly TableReference[],
  semanticModelId?: string | null,
): Promise<RunScope> {
  const modelSources = semanticModelId ? await readModelSources(db, semanticModelId) : [];
  // A regeneration of query datasets only names no table: it reads the sources of its model (#673)
  if (selection.length === 0 && modelSources.length === 0) {
    throw new ConflictException({ code: 'MODEL_SOURCE_MISSING', message: 'The run has no connection to read from' });
  }
  const connections = await db.dataConnection.findMany({
    where: { id: { in: [...new Set(selection.map((t) => t.connectionId))] } },
    select: { id: true, name: true, dbType: true },
  });
  return runScope(selection, connections, modelSources);
}

// ─── Inside a run ────────────────────────────────────────────────────────────

/** Only with several sources does anything name its own. */
export const severalSources = (sources: readonly RunSource[]): boolean => sources.length > 1;

/** One source that covers every database of its connection: a table says which database it is in. */
const isWholeConnection = (sources: readonly RunSource[]) => sources.length === 1 && !sources[0].databaseName;

/** What a profile or a foreign key of a table states about where it is; nothing in a run over one database. */
export function statedScope(table: Pick<RunTable, 'sourceKey' | 'database'>, sources: readonly RunSource[]): SourceScope {
  if (severalSources(sources)) return { sourceKey: table.sourceKey, database: table.database };
  return isWholeConnection(sources) && table.database ? { database: table.database } : {};
}

/** The `sourceKey` of an event, a log line or a report entry; nothing with one source. */
export function namedSource(key: string | null | undefined, sources: readonly RunSource[]): { sourceKey?: string } {
  return severalSources(sources) && key ? { sourceKey: key } : {};
}

/** What a failed table states, so that it can be tried again where it is. */
export const failedTableScope = (table: Pick<RunTable, 'sourceKey' | 'database'>, sources: readonly RunSource[]): SourceScope => ({
  ...namedSource(table.sourceKey, sources),
  ...(sources.find((s) => s.key === table.sourceKey)?.databaseName ? {} : { database: table.database }),
});

/** Where the table of a profile is among those of the run. */
export const tableOfProfile = (profile: SourceScope & { table: string }, tables: readonly RunTable[]): number =>
  tables.findIndex(
    (t) =>
      runTableName(t) === profile.table &&
      (!profile.sourceKey || t.sourceKey === profile.sourceKey) &&
      (!profile.database || t.database === profile.database),
  );

/** The database a profile was read in. */
export const databaseOfProfile = (profile: SourceScope, sources: readonly RunSource[]): string =>
  profile.database ?? sources[0]?.databaseName ?? '';

/** The source something names; the only one when there is one. */
export function sourceAt(at: SourceScope | undefined, sources: readonly RunSource[]): RunSource | undefined {
  return severalSources(sources) ? sources.find((s) => s.key === at?.sourceKey) : sources[0];
}

export interface RunConnection {
  sourceKey: string;
  connectionId: string;
  database: string;
}

/** Where SQL about a dataset of the run is run; null when the dataset does not tell. */
export function connectionOfDataset(dataset: unknown, sources: readonly RunSource[]): RunConnection | null {
  const source = sourceOfDataset(dataset, sources);
  if (!source) return null;
  const database = source.databaseName ?? datasetTable(dataset, sources)?.database ?? databaseOfQuery(dataset, source, sources) ?? '';
  return { sourceKey: source.key, connectionId: source.connectionId, database };
}

/**
 * The database a query dataset is read in when its source covers every
 * database of the connection: the one its tables name, when they name one and
 * the same. Null for a table dataset, and when the query does not tell.
 */
function databaseOfQuery(dataset: unknown, source: RunSource, sources: readonly RunSource[]): string | null {
  const parsed = parseDatasetSource(dataset, sources);
  const dialect = datasetQueryDialect(source.dbType);
  if (parsed.kind !== 'query' || !dialect) return null;
  const reads = datasetQueryReads(parsed.sql, dialect, sources, { sourceKeys: [source.key], maxQueryLength: Number.MAX_SAFE_INTEGER });
  const databases = new Set(reads.map((read) => read.database?.toLowerCase() ?? ''));
  return databases.size === 1 && reads[0].database ? reads[0].database : null;
}

/** The engine of a dataset's connection, for a dialect only: null when it is not known. */
export function engineOfDataset(dataset: unknown, sources: readonly RunSource[]): string | null {
  return sourceOfDataset(dataset, sources)?.dbType ?? null;
}

/** The databases of a run, for a name or a description. */
/**
 * The SQL engine the formulas over a dataset are written for: that of its
 * source, or DuckDB for a dataset whose query reads several sources (#676),
 * which is where a statement over it runs. Null when it cannot be told.
 */
export function formulaEngineOfDataset(dataset: unknown, sources: readonly RunSource[]): string | null {
  return isCrossSourceQueryDataset(dataset, sources) ? CROSS_SOURCE_ENGINE_TYPE : engineOfDataset(dataset, sources);
}

export function databasesLabel(sources: readonly RunSource[]): string {
  return [...new Set(sources.map((s) => s.databaseName ?? '').filter(Boolean))].join(', ');
}

/** The name of a model that got none. */
export const fallbackModelName = (sources: readonly RunSource[]): string => `Model for ${databasesLabel(sources)}`;

/** A source as prompts name it: its key and SQL engine. Undefined with one source, whose prompts do not name it. */
export function promptConnection(key: string | null | undefined, sources: readonly RunSource[]): string | undefined {
  if (!severalSources(sources)) return undefined;
  const source = sources.find((s) => s.key === key);
  if (!source) return undefined;
  const engine = warehouseEngineName(source.dbType);
  return engine ? `${source.key} (${engine})` : source.key;
}

/**
 * Where a dataset is read, as prompts of a model with several sources name it:
 * the key and engine of its source, or, for a dataset whose query reads several
 * sources (#676), the engine that runs it and the sources it reads. `stated`
 * limits a table dataset to the `source_key` it states (a run, whose datasets
 * all state one). Undefined with one source, or when the source is not known.
 */
export function promptConnectionOfDataset(dataset: unknown, sources: readonly RunSource[], options: { stated?: boolean } = {}): string | undefined {
  if (!severalSources(sources)) return undefined;
  if (isCrossSourceQueryDataset(dataset, sources)) {
    const parsed = parseDatasetSource(dataset, sources);
    const keys = parsed.kind === 'query' ? parsed.sourceKeys : [];
    return `query over ${keys.join(', ')} (${warehouseEngineName(CROSS_SOURCE_ENGINE_TYPE)})`;
  }
  return promptConnection(options.stated ? statedSourceKey(dataset) : sourceOfDataset(dataset, sources)?.key, sources);
}

// ─── The document ────────────────────────────────────────────────────────────

/**
 * The key a dataset has to state before its model gets another source; null
 * when it states it already, or when its source cannot be told. A dataset from
 * a query states it as `source_keys` (#1325). In a model with one source every
 * dataset is read there, whatever key it states: one that names no source of
 * the model would else belong to none, or to a new source that gets that key.
 */
function keyToState(dataset: unknown, modelSources: readonly SourceRef[]): string | null {
  if (typeof dataset !== 'object' || dataset === null) return null;
  const isQuery = isQueryDataset(dataset, modelSources);
  const key = statedSourceKey(dataset);
  const stated = isQuery ? statedSourceKeys(dataset) : key === null ? [] : [key];
  if (modelSources.length === 1) {
    // A query over several sources names them all; which are missing is told where it is read
    return stated.length > 1 || stated[0] === modelSources[0].key ? null : modelSources[0].key;
  }
  return stated.length > 0 ? null : (sourceOfDataset(dataset, modelSources)?.key ?? null);
}

function stateKey(dataset: object, key: string, modelSources: readonly SourceRef[]): void {
  if (isQueryDataset(dataset, modelSources)) setQuerySources(dataset, [key]);
  else setSourceKey(dataset, key);
}

/**
 * A model gets a second source: every dataset that does not name its own takes
 * the key of the one it has. `modelSources` are the sources before that.
 * Returns the same document when nothing is written. Pure.
 */
export function withSourceKeys<T>(document: T, modelSources: readonly SourceRef[]): T {
  const datasets = definitionOf(document)?.datasets;
  if (!Array.isArray(datasets) || !datasets.some((d) => keyToState(d, modelSources) !== null)) return document;
  const copy = JSON.parse(JSON.stringify(document)) as T;
  for (const d of definitionOf(copy)!.datasets) {
    const key = keyToState(d, modelSources);
    if (key !== null) stateKey(d, key, modelSources);
  }
  return copy;
}

/**
 * The same for the proposals of rejected datasets, which are not in the
 * document: accepting one later puts back a dataset that names its source.
 */
export async function keyRejectedDatasets(
  db: Pick<Prisma.TransactionClient, 'semanticModelElement'>,
  semanticModelId: string,
  modelSources: readonly SourceRef[],
): Promise<void> {
  const rows = await db.semanticModelElement.findMany({ where: { semanticModelId, kind: 'dataset' }, select: { id: true, proposal: true } });
  for (const { id, proposal } of rows) {
    const fragment = (proposal as { fragment?: unknown } | null)?.fragment;
    const key = keyToState(fragment, modelSources);
    if (key === null) continue;
    stateKey(fragment as object, key, modelSources);
    await db.semanticModelElement.update({ where: { id }, data: { proposal: proposal as Prisma.InputJsonValue } });
  }
}
