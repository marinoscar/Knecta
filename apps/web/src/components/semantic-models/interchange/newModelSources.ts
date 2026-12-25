/**
 * Which connection and database each source of a document is, for a new
 * model from a file (#958). The API says what to ask: 422
 * `IMPORT_SOURCE_UNMAPPED` lists every source name of the document that has no
 * connection yet, and the datasets that name none. Pure.
 */
import { ApiError } from '../../../services/api';
import type { CatalogConnection } from '../../../services/catalog';
import type { NewModelImportBody, NewModelSourceTarget } from '../../../services/semanticModelInterchange';
import type { DatabaseLevel } from '../wizard/useCatalogTree';
import { parseDocument } from './importSources';

/** The name of the question for datasets that state neither a source key nor a database. */
export const UNNAMED = '';

export interface SourceName {
  /** The source key or database as the document writes it; `UNNAMED` for datasets that name none. */
  name: string;
  databases: string[];
  datasets: string[];
}

const lc = (s: string) => s.trim().toLowerCase();

/** What to ask, from the error of a request; null for any other error. */
export function askedSources(err: unknown): SourceName[] | null {
  if (!(err instanceof ApiError) || err.code !== 'IMPORT_SOURCE_UNMAPPED') return null;
  const { names = [], unnamed = [] } = (err.details ?? {}) as { names?: SourceName[]; unnamed?: string[] };
  const asked = [...names, ...(unnamed.length > 0 ? [{ name: UNNAMED, databases: [], datasets: unnamed }] : [])];
  return asked.length > 0 ? asked : null;
}

/** The same source with all its databases, so that it keeps them. */
export const withDatabases = (asked: readonly SourceName[], { name, databases }: { name: string; databases: string[] }): SourceName[] =>
  asked.map((s) => (lc(s.name) === lc(name) ? { ...s, databases } : s));

/** What was asked before stays, so that an answer can be changed. */
export function mergeAsked(before: readonly SourceName[], next: readonly SourceName[]): SourceName[] {
  const again = new Set(next.map((s) => lc(s.name)));
  return [...before.filter((s) => !again.has(lc(s.name))), ...next];
}

/** A connection's name as a source key: the rule of the API (`sources/source-key.ts`). */
export function connectionSlug(name: string): string {
  const slug = name
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+/, '');
  return slug.slice(0, 40).replace(/-+$/, '') || 'source';
}

/** The one connection a source is likely to be: named like its key, else set to its database. Null when none or several are. */
export function likelyConnection(source: SourceName, connections: readonly CatalogConnection[]): string | null {
  if (source.name === UNNAMED) return null;
  const named = connections.filter((c) => connectionSlug(c.name) === lc(source.name));
  if (named.length === 1) return named[0].id;
  const [database] = source.databases;
  if (source.databases.length !== 1) return null;
  const saved = connections.filter((c) => c.databaseName && lc(c.databaseName) === lc(database));
  return saved.length === 1 ? saved[0].id : null;
}

/** A source over several databases keeps them: one could not stand for all. */
export const keepsDatabases = (source: SourceName) => source.databases.length > 1;

/** The database of the document when the connection has it, else the one the connection is set to. */
export function likelyDatabase(source: SourceName, level: DatabaseLevel | undefined): string | null {
  if (level?.status !== 'ready') return null;
  const [wanted] = source.databases;
  const same = wanted === undefined ? undefined : (level.items.find((d) => d.name === wanted) ?? level.items.find((d) => lc(d.name) === lc(wanted)));
  return (same ?? level.items.find((d) => d.default) ?? (level.items.length === 1 ? level.items[0] : undefined))?.name ?? null;
}

export interface SourceAnswer {
  source: SourceName;
  connectionId: string | null;
  /** Null while it is not chosen, and for a source that keeps the databases of the document. */
  database: string | null;
  /** There is no database to choose: the ones of the document stay. */
  keeps: boolean;
}

export const isAnswered = (a: SourceAnswer) => a.connectionId !== null && (a.keeps || a.database !== null);

/**
 * The answer of each source: what the person chose, else what is likely. A
 * source for which the document states no database (one that only queries name,
 * or the datasets that name none) goes where the other sources of its
 * connection go: another database, or none, would be a second source.
 */
export function resolveAnswers(
  asked: readonly SourceName[],
  chosen: { connections: ReadonlyMap<string, string>; databases: ReadonlyMap<string, string> },
  usable: readonly CatalogConnection[],
  levels: Readonly<Record<string, DatabaseLevel | undefined>>,
): SourceAnswer[] {
  const first = asked.map((source): SourceAnswer => {
    const id = chosen.connections.get(source.name);
    const connectionId = id && usable.some((c) => c.id === id) ? id : likelyConnection(source, usable);
    const keeps = keepsDatabases(source);
    const database = !connectionId || keeps ? null : (chosen.databases.get(source.name) ?? likelyDatabase(source, levels[connectionId]));
    return { source, connectionId, database, keeps };
  });
  return first.map((a) => {
    if (a.source.databases.length > 0 || !a.connectionId || chosen.databases.has(a.source.name)) return a;
    const others = first.filter((o) => o.connectionId === a.connectionId && o.source.databases.length > 0);
    if (others.length === 0) return a;
    const databases = new Set(others.filter((o) => !o.keeps).map((o) => o.database));
    if (databases.size === 0) return { ...a, database: null, keeps: true };
    // Several: only the person knows which
    return { ...a, database: databases.size === 1 ? [...databases][0] : null };
  });
}

/** The source of a 422 `SOURCE_SEVERAL_DATABASES`: it was given one database for several. Null for any other error. */
export function severalDatabases(err: unknown): { name: string; databases: string[] } | null {
  if (!(err instanceof ApiError) || err.code !== 'SOURCE_SEVERAL_DATABASES') return null;
  const { name, databases } = (err.details ?? {}) as { name?: unknown; databases?: unknown };
  return typeof name === 'string' && Array.isArray(databases) ? { name, databases } : null;
}

/** The answers as a request carries them. */
export function answersForRequest(answers: readonly SourceAnswer[]): Pick<NewModelImportBody, 'sourceMap' | 'defaultSource'> {
  const given = answers.filter(isAnswered).map((a) => [a.source.name, { connectionId: a.connectionId as string, database: a.database }] as [string, NewModelSourceTarget]);
  const named = given.filter(([name]) => name !== UNNAMED);
  const unnamed = given.find(([name]) => name === UNNAMED);
  return { ...(named.length > 0 ? { sourceMap: Object.fromEntries(named) } : {}), ...(unnamed ? { defaultSource: unnamed[1] } : {}) };
}

/** The longest name of a model. */
export const MAX_MODEL_NAME = 255;

/** A name to start from: the one inside the document, else that of its file. Only a prefill, so a text that cannot be read gives ''. */
export function modelNameFrom(text: string, fileName: string | null): string {
  const document = text.trim() ? (parseDocument(text, /\.json$/i.test(fileName ?? '') ? 'json' : 'yaml') as { name?: unknown; semantic_model?: unknown } | null) : null;
  const first = Array.isArray(document?.semantic_model) ? (document.semantic_model[0] as { name?: unknown } | null) : document;
  const inside = typeof first?.name === 'string' ? first.name.trim() : '';
  return (inside || (fileName ?? '').replace(/\.(ya?ml|json)$/i, '').trim()).slice(0, MAX_MODEL_NAME);
}
