import { UnprocessableEntityException } from '@nestjs/common';
import type { SourcePair } from './source-rows';

/** Accident limits of one run, not design limits (decision 4 of the design record). */
export const MAX_RUN_TABLES = 2000;
export const MAX_RUN_CONNECTIONS = 20;

/** A table of a run (`semantic_model_runs.selection`), names as the catalog gives them. */
export interface TableReference {
  connectionId: string;
  database: string;
  schema: string;
  table: string;
}

/** The body of a run before #638: one connection and database, tables as `schema.table`. */
export interface LegacySelection {
  connectionId: string;
  databaseName: string;
  selectedTables: string[];
}

/** `schema.table`, split at its first dot (a table name may hold more). */
function splitTable(name: string): { schema: string; table: string } {
  const dot = name.indexOf('.');
  return dot < 0 ? { schema: '', table: name } : { schema: name.slice(0, dot), table: name.slice(dot + 1) };
}

export function selectionOfLegacyBody(body: LegacySelection): TableReference[] {
  return body.selectedTables.map((name) => ({
    connectionId: body.connectionId,
    database: body.databaseName,
    ...splitTable(name),
  }));
}

/**
 * The selection as it is stored: each table once, connection ids in lower case
 * (PostgreSQL writes UUIDs so, and `selectionNames` compares text).
 */
export const normalizeSelection = (selection: readonly TableReference[]): TableReference[] => tablesOnce(selection, (reference) => reference);

/** What the wizard added a table of a draft with (#1343); absent: the person picked it alone. */
export const SELECTED_VIA = ['schema', 'search', 'documents'] as const;

/** A table of a draft (`semantic_model_drafts.selection`). `via` and `q` are not part of a run, and `q` is never logged. */
export interface DraftTable extends TableReference {
  via?: (typeof SELECTED_VIA)[number];
  /** The search text, with `via` `search`. */
  q?: string;
}

/** `normalizeSelection` for a draft: a table keeps how it was added first. */
export const normalizeDraftSelection = (selection: readonly DraftTable[]): DraftTable[] =>
  tablesOnce(selection, (reference, { via, q }) => ({ ...reference, ...(via ? { via } : {}), ...(via === 'search' && q ? { q } : {}) }));

function tablesOnce<T extends TableReference>(selection: readonly T[], entry: (reference: TableReference, table: T) => T): T[] {
  const byKey = new Map<string, T>();
  for (const selected of selection) {
    const { connectionId, database, schema, table } = selected;
    const reference = { connectionId: connectionId.toLowerCase(), database, schema, table };
    const key = JSON.stringify(Object.values(reference));
    if (!byKey.has(key)) byKey.set(key, entry(reference, selected));
  }
  return [...byKey.values()];
}

/** The sources of a selection, in the order they first appear. Two databases of one connection are two sources. */
export function sourcesOfSelection(selection: readonly TableReference[]): SourcePair[] {
  const byKey = new Map<string, SourcePair>();
  for (const { connectionId, database } of selection) {
    const key = JSON.stringify([connectionId, database]);
    if (!byKey.has(key)) byKey.set(key, { connectionId, databaseName: database });
  }
  return [...byKey.values()];
}

/** 422 `SELECTION_TOO_LARGE` over a limit of one run. `chosen`: connections a draft has without a table yet. */
export function assertSelectionSize(selection: readonly TableReference[], chosen: readonly string[] = []): void {
  const refuse = (limit: 'tables' | 'connections', max: number) => {
    throw new UnprocessableEntityException({
      code: 'SELECTION_TOO_LARGE',
      message: `A run takes at most ${max.toLocaleString('en-US')} ${limit}`,
      details: { limit, max },
    });
  };
  if (selection.length > MAX_RUN_TABLES) refuse('tables', MAX_RUN_TABLES);
  if (new Set([...chosen, ...selection.map((t) => t.connectionId)]).size > MAX_RUN_CONNECTIONS) refuse('connections', MAX_RUN_CONNECTIONS);
}

/** The columns of a run that hold its selection: `selection`, and the deprecated ones that legacy readers use. */
export function runSelectionColumns(selection: readonly TableReference[]) {
  const [first] = sourcesOfSelection(selection);
  return {
    connectionId: first.connectionId,
    databaseName: first.databaseName,
    selectedSchemas: [...new Set(selection.map((t) => t.schema))],
    selectedTables: selection.map((t) => `${t.schema}.${t.table}`),
    selection: selection.map((t) => ({ ...t })),
  };
}

/** For a `semanticModelRun` filter: the runs whose `selection` names the connection. No foreign key covers these. */
export function selectionNames(connectionId: string) {
  return { selection: { array_contains: [{ connectionId: connectionId.toLowerCase() }] } };
}

export interface StoredRun {
  selection?: unknown;
  connectionId: string | null;
  databaseName: string | null;
  selectedTables: string[] | null;
}

/** The selection of a stored run; for a run without one (older, or a regeneration) it is built from the deprecated columns. */
export function selectionOfRun(run: StoredRun): TableReference[] {
  if (Array.isArray(run.selection)) return run.selection as TableReference[];
  if (!run.connectionId) return [];
  return selectionOfLegacyBody({
    connectionId: run.connectionId,
    databaseName: run.databaseName ?? '',
    selectedTables: run.selectedTables ?? [],
  });
}

/**
 * The connections and databases a stored run reads, in the order its tables
 * name them. A run that recorded no table names those of its deprecated columns.
 */
export function sourcesOfRun(run: StoredRun): SourcePair[] {
  const sources = sourcesOfSelection(selectionOfRun(run)).map((s) => ({ ...s, databaseName: s.databaseName || null }));
  if (sources.length > 0 || !run.connectionId) return sources;
  return [{ connectionId: run.connectionId, databaseName: run.databaseName || null }];
}

/** A schema a run read; `connectionId` is null for an old run whose connection is gone. */
export interface RunSchema {
  connectionId: string | null;
  database: string;
  schema: string;
}

/** The schemas a stored run was over; an older run states them beside its connection and database. */
export function schemasOfRun(run: Omit<StoredRun, 'selectedTables'> & { selectedSchemas: string[] | null }): RunSchema[] {
  if (Array.isArray(run.selection)) return run.selection as TableReference[];
  return (run.selectedSchemas ?? []).map((schema) => ({ connectionId: run.connectionId, database: run.databaseName ?? '', schema }));
}
