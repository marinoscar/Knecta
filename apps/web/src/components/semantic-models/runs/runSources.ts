/**
 * The connections of a run (#646), read from the tables it was given: a run
 * carries no names, only connection ids. Two databases of one connection are
 * two sources, as in the API.
 */
import type { SemanticModelRun, TableReference } from '../../../types';

export interface RunSource {
  connectionId: string;
  database: string;
  tables: number;
}

/** The name of a connection, or null when it is not known (deleted, or the person may not read connections). */
export type ConnectionNameOf = (connectionId: string) => string | null;

export function sourcesOfSelection(selection: Iterable<TableReference>): RunSource[] {
  const found = new Map<string, RunSource>();
  for (const { connectionId, database } of selection) {
    const key = JSON.stringify([connectionId, database]);
    const source = found.get(key) ?? { connectionId, database, tables: 0 };
    source.tables += 1;
    found.set(key, source);
  }
  return [...found.values()];
}

/** An older run, and a regeneration listed without its selection, name one connection and database. */
export function sourcesOfRun(run: Pick<SemanticModelRun, 'selection' | 'connectionId' | 'databaseName' | 'selectedTables'>): RunSource[] {
  return run.selection?.length ? sourcesOfSelection(run.selection) : [{ connectionId: run.connectionId, database: run.databaseName, tables: run.selectedTables.length }];
}

/** The connection's name, with the database when another source is of the same connection; the database when the name is not known. */
export function runSourceLabel(source: RunSource, sources: readonly RunSource[], nameOf: ConnectionNameOf): string {
  const name = nameOf(source.connectionId);
  if (!name) return source.database || 'Connection not known';
  const shared = sources.filter((s) => s.connectionId === source.connectionId).length > 1;
  return shared && source.database ? `${name} · ${source.database}` : name;
}

/** Every connection of a run in one line, for lists and subtitles. One source keeps its database. */
export function runSourcesText(sources: readonly RunSource[], nameOf: ConnectionNameOf): string {
  if (sources.length === 1) return [nameOf(sources[0].connectionId), sources[0].database].filter(Boolean).join(' · ') || 'Connection not known';
  return sources.map((s) => runSourceLabel(s, sources, nameOf)).join(', ');
}

export const tablesOfSources = (sources: readonly RunSource[]) => sources.reduce((sum, s) => sum + s.tables, 0);

const count = (v: number, one: string) => `${v.toLocaleString('en-US')} ${one}${v === 1 ? '' : 's'}`;

/** "11 tables in 2 connections", "11 tables in 2 databases", "11 tables". */
export function tablesText(sources: readonly RunSource[]): string {
  const tables = count(tablesOfSources(sources), 'table');
  const connections = new Set(sources.map((s) => s.connectionId)).size;
  if (connections > 1) return `${tables} in ${count(connections, 'connection')}`;
  return sources.length > 1 ? `${tables} in ${count(sources.length, 'database')}` : tables;
}
