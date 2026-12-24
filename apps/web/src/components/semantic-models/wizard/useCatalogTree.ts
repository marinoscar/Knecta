/**
 * The connections and, one level at a time, their databases and schemas. A
 * level is asked for when its node is opened, and only once; a failed one can
 * be asked again.
 */
import { useCallback, useEffect, useRef, useState } from 'react';
import {
  catalogErrorMessage,
  listCatalogConnections,
  listCatalogDatabases,
  listCatalogSchemas,
  type CatalogConnection,
  type CatalogSchema,
} from '../../../services/catalog';

export type Level<T> = { status: 'loading' } | { status: 'ready'; items: T[] } | { status: 'error'; message: string };

/** The key of a database node. A connection's key is its id. */
export const databaseKey = (connectionId: string, database: string) => JSON.stringify([connectionId, database]);

export interface CatalogTree {
  connections: CatalogConnection[];
  status: 'loading' | 'ready' | 'error';
  error: string | null;
  /** Reads the connections again and returns them. The levels already read stay. */
  reload: () => Promise<CatalogConnection[]>;
  databases: Record<string, Level<string>>;
  schemas: Record<string, Level<CatalogSchema>>;
  /** Keys of the open connections and databases. */
  expanded: ReadonlySet<string>;
  open: (connectionId: string, database?: string) => void;
  close: (connectionId: string, database?: string) => void;
  /** Reads a level again, past the API's memory. */
  retry: (connectionId: string, database?: string) => void;
  /** The tables of a database or connection, when every schema of it is counted. */
  tableCount: (connection: CatalogConnection, database?: string) => number | undefined;
  /** The one database of a connection: the one it is set to, or the only one listed. */
  onlyDatabase: (connection: CatalogConnection) => string | undefined;
}

export function useCatalogTree(): CatalogTree {
  const [connections, setConnections] = useState<CatalogConnection[]>([]);
  const [status, setStatus] = useState<CatalogTree['status']>('loading');
  const [error, setError] = useState<string | null>(null);
  const [databases, setDatabases] = useState<CatalogTree['databases']>({});
  const [schemas, setSchemas] = useState<CatalogTree['schemas']>({});
  const [expanded, setExpanded] = useState<ReadonlySet<string>>(new Set());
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
        const items = await listCatalogDatabases(id, refresh);
        setDatabases((s) => ({ ...s, [id]: { status: 'ready', items } }));
        // Nothing to choose between: go on to its schemas
        if (items.length === 1) {
          setExpanded((s) => new Set(s).add(databaseKey(id, items[0])));
          void loadSchemas(id, items[0], refresh);
        }
      } catch (err) {
        asked.current.delete(id);
        setDatabases((s) => ({ ...s, [id]: { status: 'error', message: catalogErrorMessage(err) } }));
      }
    },
    [loadSchemas],
  );

  const load = useCallback(
    (id: string, database?: string, refresh?: boolean) => void (database === undefined ? loadDatabases(id, refresh) : loadSchemas(id, database, refresh)),
    [loadDatabases, loadSchemas],
  );

  const open = useCallback(
    (id: string, database?: string) => {
      setExpanded((s) => new Set(s).add(database === undefined ? id : databaseKey(id, database)));
      load(id, database);
    },
    [load],
  );
  const close = useCallback((id: string, database?: string) => {
    setExpanded((s) => {
      const next = new Set(s);
      next.delete(database === undefined ? id : databaseKey(id, database));
      return next;
    });
  }, []);
  const retry = useCallback(
    (id: string, database?: string) => {
      asked.current.delete(database === undefined ? id : databaseKey(id, database));
      load(id, database, true);
    },
    [load],
  );

  const databaseCount = (id: string, database: string): number | undefined => {
    const level = schemas[databaseKey(id, database)];
    if (level?.status !== 'ready' || level.items.some((s) => s.tableCount === null)) return undefined;
    return level.items.reduce((sum, s) => sum + (s.tableCount ?? 0), 0);
  };
  const tableCount: CatalogTree['tableCount'] = (connection, database) => {
    if (database !== undefined) return databaseCount(connection.id, database);
    const level = databases[connection.id];
    if (level?.status === 'ready') {
      const counts = level.items.map((d) => databaseCount(connection.id, d));
      if (counts.every((c) => c !== undefined)) return counts.reduce<number>((sum, c) => sum + (c ?? 0), 0);
    }
    return connection.tableCountEstimate;
  };
  const onlyDatabase: CatalogTree['onlyDatabase'] = (connection) => {
    const level = databases[connection.id];
    if (level?.status === 'ready') return level.items.length === 1 ? level.items[0] : undefined;
    return connection.databaseName ?? undefined;
  };

  return { connections, status, error, reload, databases, schemas, expanded, open, close, retry, tableCount, onlyDatabase };
}
