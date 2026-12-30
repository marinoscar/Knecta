import { useState, useCallback } from 'react';
import type {
  DataConnection,
  ConnectionsResponse,
  UpdateConnectionPayload,
  TestConnectionPayload,
  ConnectionTestResult,
} from '../types';
import {
  ApiError,
  getConnections as getConnectionsApi,
  updateConnection as updateConnectionApi,
  deleteConnection as deleteConnectionApi,
  testNewConnection as testNewConnectionApi,
  testExistingConnection as testExistingConnectionApi,
} from '../services/api';

interface UseConnectionsResult {
  connections: DataConnection[];
  total: number;
  page: number;
  pageSize: number;
  totalPages: number;
  /** Whether you can create a connection now, as the API says; false until the first load. */
  canCreate: boolean;
  isLoading: boolean;
  error: string | null;
  fetchConnections: (params?: {
    page?: number;
    pageSize?: number;
    search?: string;
    dbType?: string;
    sortBy?: string;
    sortOrder?: 'asc' | 'desc';
  }) => Promise<void>;
  updateConnection: (id: string, data: UpdateConnectionPayload) => Promise<void>;
  deleteConnection: (id: string) => Promise<void>;
  testConnection: (id: string) => Promise<ConnectionTestResult>;
  testNewConnection: (data: TestConnectionPayload) => Promise<ConnectionTestResult>;
}

export function useConnections(): UseConnectionsResult {
  const [connections, setConnections] = useState<DataConnection[]>([]);
  const [total, setTotal] = useState(0);
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(20);
  const [totalPages, setTotalPages] = useState(0);
  const [canCreate, setCanCreate] = useState(false);
  const [isLoading, setIsLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const fetchConnections = useCallback(
    async (params?: {
      page?: number;
      pageSize?: number;
      search?: string;
      dbType?: string;
      sortBy?: string;
      sortOrder?: 'asc' | 'desc';
    }) => {
      setIsLoading(true);
      setError(null);
      try {
        const response: ConnectionsResponse = await getConnectionsApi(params);
        setConnections(response.items);
        setTotal(response.total);
        setPage(response.page);
        setPageSize(response.pageSize);
        setTotalPages(response.totalPages);
        setCanCreate(response.canCreate === true);
      } catch (err) {
        const message =
          err instanceof Error ? err.message : 'Failed to load connections';
        setError(message);
        setConnections([]);
      } finally {
        setIsLoading(false);
      }
    },
    [],
  );

  const updateConnection = useCallback(
    async (id: string, data: UpdateConnectionPayload) => {
      setError(null);
      try {
        await updateConnectionApi(id, data);
        // Refresh the list
        await fetchConnections({ page, pageSize });
      } catch (err) {
        // The form explains these at its fields; they are not a failure of the list.
        if (err instanceof ApiError && (err.code === 'CONNECTION_PASSWORD_REQUIRED' || err.code === 'CONNECTION_CREATION_RESTRICTED')) throw err;
        const message =
          err instanceof Error ? err.message : 'Failed to update connection';
        setError(message);
        throw err;
      }
    },
    [fetchConnections, page, pageSize],
  );

  const deleteConnection = useCallback(
    async (id: string) => {
      setError(null);
      try {
        await deleteConnectionApi(id);
        // Refresh the list
        await fetchConnections({ page, pageSize });
      } catch (err) {
        // In use: the page explains it in a dialog; it is not a failure of the list.
        if (err instanceof ApiError && err.code === 'CONNECTION_IN_USE') throw err;
        const message =
          err instanceof Error ? err.message : 'Failed to delete connection';
        setError(message);
        throw err;
      }
    },
    [fetchConnections, page, pageSize],
  );

  const testConnection = useCallback(async (id: string) => {
    setError(null);
    try {
      const result = await testExistingConnectionApi(id);
      return result;
    } catch (err) {
      const message =
        err instanceof Error ? err.message : 'Failed to test connection';
      setError(message);
      throw err;
    }
  }, []);

  const testNewConnection = useCallback(
    async (data: TestConnectionPayload) => {
      setError(null);
      try {
        const result = await testNewConnectionApi(data);
        return result;
      } catch (err) {
        const message =
          err instanceof Error ? err.message : 'Failed to test connection';
        setError(message);
        throw err;
      }
    },
    [],
  );

  return {
    connections,
    total,
    page,
    pageSize,
    totalPages,
    canCreate,
    isLoading,
    error,
    fetchConnections,
    updateConnection,
    deleteConnection,
    testConnection,
    testNewConnection,
  };
}
