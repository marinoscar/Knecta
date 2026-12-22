import { useState, useCallback, useRef } from 'react';
import type { DatabaseInfo, SchemaInfo, TableInfo } from '../types';
import {
  getConnectionDatabases,
  getConnectionSchemas,
  getConnectionTables,
} from '../services/api';

interface UseDiscoveryResult {
  databases: DatabaseInfo[];
  schemas: SchemaInfo[];
  tables: TableInfo[];
  /** True while any request of the current selection is pending. */
  isLoading: boolean;
  error: string | null;
  /** True once the schema request of the current selection has answered successfully. */
  schemasLoaded: boolean;
  /** True once every table request started for the current selection has answered (with or without an error). */
  tablesLoaded: boolean;
  fetchDatabases: (connectionId: string) => Promise<void>;
  fetchSchemas: (connectionId: string, database: string) => Promise<void>;
  fetchTables: (connectionId: string, database: string, schema: string) => Promise<void>;
  reset: () => void;
}

export function useDiscovery(): UseDiscoveryResult {
  const [databases, setDatabases] = useState<DatabaseInfo[]>([]);
  const [schemas, setSchemas] = useState<SchemaInfo[]>([]);
  const [tables, setTables] = useState<TableInfo[]>([]);
  const [isLoading, setIsLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [schemasLoaded, setSchemasLoaded] = useState(false);
  const [tablesLoaded, setTablesLoaded] = useState(false);

  // Two selections, each with its own generation and its own count of pending requests:
  // "connection" (the database list) and "database" (its schemas and their tables).
  // fetchDatabases and reset start both anew; fetchSchemas starts only the second, so a database
  // list still on its way is kept. An answer (or an error) of an older selection is ignored.
  const connectionGen = useRef(0);
  const databaseGen = useRef(0);
  const pendingConnection = useRef(0);
  const pendingDatabase = useRef(0);

  const syncLoading = useCallback(() => {
    setIsLoading(pendingConnection.current + pendingDatabase.current > 0);
  }, []);

  /** Starts a new database selection: its older requests no longer count as pending. */
  const newDatabaseSelection = useCallback(() => {
    databaseGen.current += 1;
    pendingDatabase.current = 0;
    setError(null);
    setSchemasLoaded(false);
    setTablesLoaded(false);
  }, []);

  /** Starts a new connection selection, and with it a new database selection. */
  const newConnectionSelection = useCallback(() => {
    connectionGen.current += 1;
    pendingConnection.current = 0;
    newDatabaseSelection();
  }, [newDatabaseSelection]);

  const fetchDatabases = useCallback(async (connectionId: string) => {
    newConnectionSelection();
    const generation = connectionGen.current;
    pendingConnection.current += 1;
    syncLoading();
    setSchemas([]);
    setTables([]);
    try {
      const result = await getConnectionDatabases(connectionId);
      if (generation === connectionGen.current) setDatabases(result);
    } catch (err) {
      if (generation === connectionGen.current) {
        setError(err instanceof Error ? err.message : 'Failed to fetch databases');
        setDatabases([]);
      }
    } finally {
      if (generation === connectionGen.current) {
        pendingConnection.current = Math.max(0, pendingConnection.current - 1);
        syncLoading();
      }
    }
  }, [newConnectionSelection, syncLoading]);

  const fetchSchemas = useCallback(async (connectionId: string, database: string) => {
    newDatabaseSelection();
    const generation = databaseGen.current;
    pendingDatabase.current += 1;
    syncLoading();
    // The schemas of the previous database must not be read as this one's while the request runs.
    setSchemas([]);
    setTables([]);
    try {
      const result = await getConnectionSchemas(connectionId, database);
      if (generation === databaseGen.current) {
        setSchemas(result);
        setSchemasLoaded(true);
      }
    } catch (err) {
      if (generation === databaseGen.current) {
        setError(err instanceof Error ? err.message : 'Failed to fetch schemas');
        setSchemas([]);
      }
    } finally {
      if (generation === databaseGen.current) {
        pendingDatabase.current = Math.max(0, pendingDatabase.current - 1);
        syncLoading();
      }
    }
  }, [newDatabaseSelection, syncLoading]);

  // Called once per schema, in parallel: it neither clears the error (a sibling's would be lost)
  // nor starts a new selection.
  const fetchTables = useCallback(async (connectionId: string, database: string, schema: string) => {
    const generation = databaseGen.current;
    pendingDatabase.current += 1;
    syncLoading();
    setTablesLoaded(false);
    try {
      const result = await getConnectionTables(connectionId, database, schema);
      if (generation === databaseGen.current) {
        // Replace this schema's tables, so a repeated request does not list them twice.
        setTables((prev) => [...prev.filter((t) => t.schema !== schema), ...result]);
      }
    } catch (err) {
      if (generation === databaseGen.current) {
        setError(err instanceof Error ? err.message : 'Failed to fetch tables');
      }
    } finally {
      if (generation === databaseGen.current) {
        pendingDatabase.current = Math.max(0, pendingDatabase.current - 1);
        syncLoading();
        if (pendingDatabase.current === 0) setTablesLoaded(true);
      }
    }
  }, [syncLoading]);

  const reset = useCallback(() => {
    newConnectionSelection();
    syncLoading();
    setDatabases([]);
    setSchemas([]);
    setTables([]);
  }, [newConnectionSelection, syncLoading]);

  return {
    databases,
    schemas,
    tables,
    isLoading,
    error,
    schemasLoaded,
    tablesLoaded,
    fetchDatabases,
    fetchSchemas,
    fetchTables,
    reset,
  };
}
