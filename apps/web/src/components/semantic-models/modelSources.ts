/**
 * The sources of a semantic model on the web (#647): which connection a
 * dataset, a failed table or a drift entry belongs to, what it is called, and
 * how a request names its table. Pure.
 *
 * With one source nothing says where a table is: every helper then gives what
 * the screens showed and sent before a model could have several.
 */
import type { SemanticModelSource, SourceChoice, TableRequest } from '../../types';
import { knectaValue, sourceTable } from './review/datasetDocument';
import { queryDatasetOf, runTableName, type QueryNamed } from './queryEntries';
import { sourceNames } from './sourceNames';

/** What the API says about where an entry is; only with several sources or databases. */
export interface TableScope {
  table: string;
  sourceKey?: string;
  database?: string;
}

export const severalSources = (sources: readonly SemanticModelSource[] | undefined): sources is readonly SemanticModelSource[] => (sources?.length ?? 0) > 1;

const lc = (s: string | null | undefined) => (s ?? '').trim().toLowerCase();

/** The connection's name; with the database when two sources of the model would read the same. */
export function sourceLabel(source: SemanticModelSource, sources: readonly SemanticModelSource[]): string {
  const alike = sources.filter((s) => s.connectionName === source.connectionName).length > 1;
  return alike ? `${source.connectionName} · ${source.databaseName ?? 'all databases'}` : source.connectionName;
}

/** The label of a key. A source added since the page loaded has only its key. */
export function keyLabel(key: string, sources: readonly SemanticModelSource[]): string {
  const source = sources.find((s) => s.key === key);
  return source ? sourceLabel(source, sources) : key;
}

/** The connection of an entry in words, or null when there is only one or it is not known. */
export function scopeLabel(entry: Omit<TableScope, 'table'>, sources: readonly SemanticModelSource[] | undefined): string | null {
  if (!severalSources(sources) || !entry.sourceKey) return null;
  const source = sources.find((s) => s.key === entry.sourceKey);
  const label = keyLabel(entry.sourceKey, sources);
  return entry.database && !source?.databaseName ? `${label} · ${entry.database}` : label;
}

/** Tells two tables of the same name apart: for React keys, selections and lookups. */
export const tableId = (entry: TableScope): string => (entry.sourceKey || entry.database ? JSON.stringify([entry.sourceKey ?? '', entry.database ?? '', entry.table]) : entry.table);

function split(table: string): { schema: string; table: string } {
  const dot = table.indexOf('.');
  return { schema: table.slice(0, dot), table: table.slice(dot + 1) };
}

/** How a regeneration names the table: by name alone in a model of one database. */
export function tableRequest(entry: TableScope, sources: readonly SemanticModelSource[] | undefined): TableRequest {
  const source = severalSources(sources) ? sources.find((s) => s.key === entry.sourceKey) : sources?.[0];
  // Only the connection form says which database of a source that covers them all
  if (entry.database && source && !source.databaseName) return { connectionId: source.connectionId, database: entry.database, ...split(entry.table) };
  return severalSources(sources) && entry.sourceKey ? { sourceKey: entry.sourceKey, ...split(entry.table) } : entry.table;
}

/**
 * How a retry names what failed (#673). A query dataset has no table and no
 * place in a catalog: it is retried by the name its run gave it,
 * `(query).<dataset>`, which the API matches against the failed list.
 */
export function failedTableRequest(entry: TableScope & QueryNamed, sources: readonly SemanticModelSource[] | undefined): TableRequest {
  const dataset = queryDatasetOf(entry);
  return dataset === null ? tableRequest(entry, sources) : entry.table;
}

export const requestId = (request: TableRequest): string => (typeof request === 'string' ? request : JSON.stringify(request));

/** "public.returns", or "public.returns (Operations Postgres)" for a table that names its source. */
export function requestLabel(request: TableRequest, sources: readonly SemanticModelSource[] | undefined): string {
  // A query dataset is named by its dataset, never by the name a run gives it
  if (typeof request === 'string') return runTableName(request);
  const own = 'sourceKey' in request ? sources?.find((s) => s.key === request.sourceKey) : sources?.find((s) => s.connectionId === request.connectionId && !s.databaseName);
  const label = own && sources ? sourceLabel(own, sources) : 'sourceKey' in request ? request.sourceKey : null;
  const where = 'database' in request ? [label, request.database].filter(Boolean).join(' · ') : label;
  return `${request.schema}.${request.table}${where ? ` (${where})` : ''}`;
}

/** The same place for the authoring routes; undefined with one source, which needs none. */
export function sourceChoice(entry: Omit<TableScope, 'table'>, sources: readonly SemanticModelSource[] | undefined): SourceChoice | undefined {
  const source = severalSources(sources) ? sources.find((s) => s.key === entry.sourceKey) : sources?.[0];
  if (entry.database && source && !source.databaseName) return { connectionId: source.connectionId, database: entry.database };
  return severalSources(sources) && entry.sourceKey ? { sourceKey: entry.sourceKey } : undefined;
}

export interface DatasetPlace {
  source: SemanticModelSource;
  /** As the dataset names it, else that of the source. */
  database: string | null;
}

/**
 * The source of a dataset, by the rule of the API (`sources/dataset-source.ts`):
 * the `source_key` it states, else the one source that covers the database its
 * `source` names. Null when that cannot be told; nothing is guessed.
 */
export function placeOfDataset(dataset: unknown, sources: readonly SemanticModelSource[] | undefined): DatasetPlace | null {
  if (!sources || sources.length === 0) return null;
  const names = sourceNames((dataset as { source?: unknown } | null)?.source);
  const named = names?.length === 3 ? names[0] : null;
  const at = (source: SemanticModelSource | undefined): DatasetPlace | null => (source ? { source, database: source.databaseName ?? named } : null);
  if (sources.length === 1) return at(sources[0]);
  const key = knectaValue(dataset, 'source_key');
  if (typeof key === 'string' && key.trim() !== '') return at(sources.find((s) => s.key === key));
  // #672: a query over one source belongs to it; over several, to none of them alone
  if (knectaValue(dataset, 'source_kind') === 'query') {
    const keys = knectaValue(dataset, 'source_keys');
    return Array.isArray(keys) && keys.length === 1 ? at(sources.find((s) => s.key === keys[0])) : null;
  }
  if (!named) return null;
  const exact = sources.filter((s) => s.databaseName !== null && lc(s.databaseName) === lc(named));
  const matches = exact.length > 0 ? exact : sources.filter((s) => !s.databaseName);
  return matches.length === 1 ? at(matches[0]) : null;
}

/**
 * #676: the sources of a dataset whose query reads two or more connections,
 * in the order the dataset states them. Empty for every other dataset; a key
 * the model no longer has is left out.
 */
export function sourcesOfCrossQuery(dataset: unknown, sources: readonly SemanticModelSource[] | undefined): SemanticModelSource[] {
  if (!severalSources(sources) || knectaValue(dataset, 'source_kind') !== 'query') return [];
  const keys = knectaValue(dataset, 'source_keys');
  if (!Array.isArray(keys) || keys.length < 2) return [];
  return keys.flatMap((key) => sources.find((s) => s.key === key) ?? []);
}

/** The keys of the sources a dataset is on: one for a table or a query on one connection, several for a query over several; empty when not known. */
export function sourceKeysOfDataset(dataset: unknown, sources: readonly SemanticModelSource[] | undefined): string[] {
  const cross = sourcesOfCrossQuery(dataset, sources);
  if (cross.length > 0) return cross.map((s) => s.key);
  const place = placeOfDataset(dataset, sources);
  return place ? [place.source.key] : [];
}

/** The connection of a dataset in words for a model with several; null with one. A query over several connections names each: "Warehouse + Operations". */
export function datasetSourceLabel(dataset: unknown, sources: readonly SemanticModelSource[] | undefined): string | null {
  if (!severalSources(sources) || !dataset) return null;
  const cross = sourcesOfCrossQuery(dataset, sources);
  if (cross.length > 0) return cross.map((s) => sourceLabel(s, sources)).join(' + ');
  const place = placeOfDataset(dataset, sources);
  return place ? sourceLabel(place.source, sources) : 'Not known';
}

type Obj = Record<string, unknown>;

const datasetsOf = (document: unknown): Obj[] => {
  const models = (document as { semantic_model?: { datasets?: unknown }[] } | null)?.semantic_model;
  const datasets = Array.isArray(models) ? models[0]?.datasets : null;
  return Array.isArray(datasets) ? datasets : [];
};

/** The databases that the datasets of a source are in, each once. */
export function databasesOfSource(document: unknown, key: string, sources: readonly SemanticModelSource[] | undefined): string[] {
  const names = datasetsOf(document).flatMap((d) => {
    const place = placeOfDataset(d, sources);
    return place?.source.key === key && place.database ? [place.database] : [];
  });
  return names.filter((name, i) => names.findIndex((other) => lc(other) === lc(name)) === i);
}

/** Whether the dataset is of this table, on the same source and database. */
function isDatasetOf(dataset: Obj, entry: TableScope, sources: readonly SemanticModelSource[]): boolean {
  const own = sourceTable(dataset);
  const place = placeOfDataset(dataset, sources);
  return (
    own !== null &&
    lc(`${own.schema}.${own.table}`) === lc(entry.table) &&
    place?.source.key === entry.sourceKey &&
    (!entry.database || lc(place?.database) === lc(entry.database))
  );
}

/** The name of the dataset of a table in a model with several sources; null when the model has none. */
export function datasetOfTable(document: unknown, entry: TableScope, sources: readonly SemanticModelSource[]): string | null {
  const found = datasetsOf(document).find((d) => isDatasetOf(d, entry, sources));
  return typeof found?.name === 'string' ? found.name : null;
}
