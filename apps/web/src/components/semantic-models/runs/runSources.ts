/**
 * The connections of a run (#646): how many tables it was given in each, and
 * their names. The run names them itself; one from an older API has ids only,
 * and its names are looked up. Two databases of one connection are two
 * sources, as in the API.
 */
import type { SemanticModelRun, SemanticModelSource, TableReference } from '../../../types';

export interface RunSource {
  connectionId: string;
  database: string;
  /** Null when the run does not say which of its tables are here. */
  tables: number | null;
  /** As the run gives it; null when it was deleted or the person has no access to it. */
  connectionName?: string | null;
}

/** The name of a connection, or null when it is not known (deleted, or not open to the person). */
export type ConnectionNameOf = (connectionId: string) => string | null;

export function sourcesOfSelection(selection: Iterable<TableReference>): RunSource[] {
  const found = new Map<string, RunSource & { tables: number }>();
  for (const { connectionId, database } of selection) {
    const key = JSON.stringify([connectionId, database]);
    const source = found.get(key) ?? { connectionId, database, tables: 0 };
    source.tables += 1;
    found.set(key, source);
  }
  return [...found.values()];
}

type RunOfSources = Pick<SemanticModelRun, 'selection' | 'sources' | 'connectionId' | 'databaseName' | 'selectedTables'>;

/** An older run, and a regeneration listed without its selection, name one connection and database. */
export function sourcesOfRun(run: RunOfSources): RunSource[] {
  const named = run.sources ?? [];
  if (run.selection?.length) {
    return sourcesOfSelection(run.selection).map((s) => ({ ...s, connectionName: named.find((o) => o.connectionId === s.connectionId)?.connectionName }));
  }
  if (named.length > 0) {
    return named.map((s) => ({ connectionId: s.connectionId, database: s.databaseName ?? '', connectionName: s.connectionName, tables: named.length === 1 ? run.selectedTables.length : null }));
  }
  return [{ connectionId: run.connectionId, database: run.databaseName, tables: run.selectedTables.length }];
}

export const tablesOfRun = (run: Pick<RunOfSources, 'selection' | 'selectedTables'>): number => run.selection?.length || run.selectedTables.length;

/** The run comes from an API that does not name its connections. */
export const needsNames = (run: Pick<RunOfSources, 'sources'>): boolean => !run.sources?.length;

/** The sources of a run by the key its report names them by; those without a key or a name are left out. */
export function keyedSourcesOfRun(run: Pick<RunOfSources, 'sources'>): SemanticModelSource[] {
  const byKey = new Map<string, SemanticModelSource>();
  for (const { key, connectionName, dbType, ...s } of run.sources ?? []) {
    if (!key || !connectionName || !dbType) continue;
    // Two databases read through one source that covers the whole connection
    byKey.set(key, { ...s, key, connectionName, dbType, databaseName: byKey.has(key) ? null : s.databaseName });
  }
  return [...byKey.values()];
}

const nameIn = (source: RunSource, nameOf: ConnectionNameOf) => source.connectionName ?? nameOf(source.connectionId);

/** The connection's name, with the database when another source is of the same connection; the database when the name is not known. */
export function runSourceLabel(source: RunSource, sources: readonly RunSource[], nameOf: ConnectionNameOf): string {
  const name = nameIn(source, nameOf);
  if (!name) return source.database || 'Connection not known';
  const shared = sources.filter((s) => s.connectionId === source.connectionId).length > 1;
  return shared && source.database ? `${name} · ${source.database}` : name;
}

/** Every connection of a run in one line, for lists and subtitles. One source keeps its database. */
export function runSourcesText(sources: readonly RunSource[], nameOf: ConnectionNameOf): string {
  if (sources.length === 1) return [nameIn(sources[0], nameOf), sources[0].database].filter(Boolean).join(' · ') || 'Connection not known';
  return sources.map((s) => runSourceLabel(s, sources, nameOf)).join(', ');
}

const count = (v: number, one: string) => `${v.toLocaleString('en-US')} ${one}${v === 1 ? '' : 's'}`;

/** "11 tables in 2 connections", "11 tables in 2 databases", "11 tables". */
export function tablesText(sources: readonly RunSource[], total = sources.reduce((sum, s) => sum + (s.tables ?? 0), 0)): string {
  const tables = count(total, 'table');
  const connections = new Set(sources.map((s) => s.connectionId)).size;
  if (connections > 1) return `${tables} in ${count(connections, 'connection')}`;
  return sources.length > 1 ? `${tables} in ${count(sources.length, 'database')}` : tables;
}
