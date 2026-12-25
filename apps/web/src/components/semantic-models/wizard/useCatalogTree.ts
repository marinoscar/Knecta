/**
 * The connections and, one level at a time, their databases and schemas. A
 * level is asked for when it is opened, and only once; a failed one can
 * be asked again.
 */
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  catalogErrorMessage,
  listCatalogConnections,
  listCatalogDatabases,
  listCatalogSchemas,
  type CatalogConnection,
  type CatalogDatabase,
  type CatalogListing,
  type CatalogSchema,
} from '../../../services/catalog';

export type Level<T> = { status: 'loading' } | { status: 'ready'; items: T[] } | { status: 'error'; message: string };
/** The databases of a connection; `listing` says when only the saved one could be listed. */
export type DatabaseLevel = Exclude<Level<CatalogDatabase>, { status: 'ready' }> | { status: 'ready'; items: CatalogDatabase[]; listing: CatalogListing };

/** The key of a database. A connection's key is its id. */
export const databaseKey = (connectionId: string, database: string) => JSON.stringify([connectionId, database]);

export interface CatalogTree {
  connections: CatalogConnection[];
  status: 'loading' | 'ready' | 'error';
  error: string | null;
  /** Reads the connections again and returns them. The levels already read stay. */
  reload: () => Promise<CatalogConnection[]>;
  /** By connection id. */
  databases: Record<string, DatabaseLevel>;
  /** By `databaseKey`. */
  schemas: Record<string, Level<CatalogSchema>>;
  /** Reads the databases of a connection, or the schemas of a database, unless they were read. */
  open: (connectionId: string, database?: string) => void;
  /** Reads a level again, past the API's memory. */
  retry: (connectionId: string, database?: string) => void;
}

export function useCatalogTree(): CatalogTree {
  const [connections, setConnections] = useState<CatalogConnection[]>([]);
  const [status, setStatus] = useState<CatalogTree['status']>('loading');
  const [error, setError] = useState<string | null>(null);
  const [listed, setDatabases] = useState<CatalogTree['databases']>({});
  const [schemas, setSchemas] = useState<CatalogTree['schemas']>({});
  /** Levels asked for: a second opening asks nothing. */
  const asked = useRef(new Set<string>());
  const listSeq = useRef(0);

  const reload = useCallback(async () => {
    const mine = ++listSeq.current;
    setError(null);
    try {
      const items = await listCatalogConnections();
      if (mine === listSeq.current) {
        setConnections(items);
        setStatus('ready');
      }
      return items;
    } catch (err) {
      if (mine === listSeq.current) {
        setError(catalogErrorMessage(err));
        setStatus((s) => (s === 'ready' ? s : 'error'));
      }
      return [];
    }
  }, []);
  useEffect(() => {
    void reload();
  }, [reload]);

  const loadSchemas = useCallback(async (id: string, database: string, refresh = false) => {
    const key = databaseKey(id, database);
    if (asked.current.has(key)) return;
    asked.current.add(key);
    setSchemas((s) => ({ ...s, [key]: { status: 'loading' } }));
    try {
      const items = await listCatalogSchemas(id, database, refresh);
      setSchemas((s) => ({ ...s, [key]: { status: 'ready', items } }));
    } catch (err) {
      asked.current.delete(key);
      setSchemas((s) => ({ ...s, [key]: { status: 'error', message: catalogErrorMessage(err) } }));
    }
  }, []);

  const loadDatabases = useCallback(
    async (id: string, refresh = false) => {
      if (asked.current.has(id)) return;
      asked.current.add(id);
      setDatabases((s) => ({ ...s, [id]: { status: 'loading' } }));
      try {
        const { databases: items, listing } = await listCatalogDatabases(id, refresh);
        setDatabases((s) => ({ ...s, [id]: { status: 'ready', items, listing } }));
      } catch (err) {
        asked.current.delete(id);
        setDatabases((s) => ({ ...s, [id]: { status: 'error', message: catalogErrorMessage(err) } }));
      }
    },
    [],
  );

  const load = useCallback(
    (id: string, database?: string, refresh?: boolean) => void (database === undefined ? loadDatabases(id, refresh) : loadSchemas(id, database, refresh)),
    [loadDatabases, loadSchemas],
  );

  const open = useCallback((id: string, database?: string) => load(id, database), [load]);
  const retry = useCallback(
    (id: string, database?: string) => {
      asked.current.delete(database === undefined ? id : databaseKey(id, database));
      load(id, database, true);
    },
    [load],
  );

  // An API that does not say which database is the default: the one the connection is set to
  const databases = useMemo(
    () =>
      Object.fromEntries(
        Object.entries(listed).map(([id, level]): [string, DatabaseLevel] => {
          const saved = connections.find((c) => c.id === id)?.databaseName;
          if (level.status !== 'ready' || !saved || level.items.some((d) => d.default)) return [id, level];
          return [id, { ...level, items: level.items.map((d) => (d.name === saved ? { ...d, default: true } : d)) }];
        }),
      ),
    [listed, connections],
  );

  return { connections, status, error, reload, databases, schemas, open, retry };
}
