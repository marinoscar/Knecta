/**
 * The connections and the databases of those that are opened, asked for only
 * once; a failed list can be asked again.
 */
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  catalogErrorMessage,
  listCatalogConnections,
  listCatalogDatabases,
  type CatalogConnection,
  type CatalogDatabase,
  type CatalogListing,
} from '../../../services/catalog';

/** The databases of a connection; `listing` says when only the saved one could be listed. */
export type DatabaseLevel = { status: 'loading' } | { status: 'ready'; items: CatalogDatabase[]; listing: CatalogListing } | { status: 'error'; message: string };

/** The key of a database. A connection's key is its id. */
export const databaseKey = (connectionId: string, database: string) => JSON.stringify([connectionId, database]);

export interface CatalogTree {
  connections: CatalogConnection[];
  status: 'loading' | 'ready' | 'error';
  error: string | null;
  /** Reads the connections again and returns them. The databases already read stay. */
  reload: () => Promise<CatalogConnection[]>;
  /** By connection id. */
  databases: Record<string, DatabaseLevel>;
  /** Reads the databases of a connection, unless they were read. */
  open: (connectionId: string) => void;
  /** Reads them again, past the API's memory. */
  retry: (connectionId: string) => void;
}

export function useCatalogTree(): CatalogTree {
  const [connections, setConnections] = useState<CatalogConnection[]>([]);
  const [status, setStatus] = useState<CatalogTree['status']>('loading');
  const [error, setError] = useState<string | null>(null);
  const [listed, setDatabases] = useState<CatalogTree['databases']>({});
  /** Connections whose databases were asked for: a second opening asks nothing. */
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

  const load = useCallback(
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

  const open = useCallback((id: string) => void load(id), [load]);
  const retry = useCallback(
    (id: string) => {
      asked.current.delete(id);
      void load(id, true);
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

  return { connections, status, error, reload, databases, open, retry };
}
