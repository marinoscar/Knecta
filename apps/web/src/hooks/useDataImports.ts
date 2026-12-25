import { useState, useCallback, useRef } from 'react';
import type { DataImport, DataImportsResponse } from '../types';
import { getDataImports, deleteDataImport } from '../services/api';

interface ImportListParams {
  page?: number;
  pageSize?: number;
  search?: string;
  status?: string;
  sortBy?: string;
  sortOrder?: 'asc' | 'desc';
}

interface UseDataImportsResult {
  imports: DataImport[];
  total: number;
  page: number;
  pageSize: number;
  totalPages: number;
  isLoading: boolean;
  error: string | null;
  /**
   * Loads a page of the list. With `silent`, the rows stay on screen: no
   * loading state, and a failure changes nothing and rejects (the poll while
   * an import runs).
   */
  fetchImports: (params?: ImportListParams, options?: { silent?: boolean }) => Promise<void>;
  deleteImport: (id: string) => Promise<void>;
}

export function useDataImports(): UseDataImportsResult {
  const [imports, setImports] = useState<DataImport[]>([]);
  const [total, setTotal] = useState(0);
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(20);
  const [totalPages, setTotalPages] = useState(0);
  const [isLoading, setIsLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // Only the answer to the latest request is applied: a slow silent refresh
  // never overwrites the page or filter the user moved to meanwhile.
  const requestSeq = useRef(0);
  // The loading state follows the latest non-silent request only.
  const loadingSeq = useRef(0);

  const fetchImports = useCallback(async (params?: ImportListParams, options?: { silent?: boolean }) => {
    const silent = options?.silent === true;
    const seq = ++requestSeq.current;
    const loadSeq = silent ? 0 : ++loadingSeq.current;
    if (!silent) {
      setIsLoading(true);
      setError(null);
    }
    try {
      const response: DataImportsResponse = await getDataImports(params);
      if (seq !== requestSeq.current) return;
      setImports(response.items);
      setTotal(response.total);
      setPage(response.page);
      setPageSize(response.pageSize);
      setTotalPages(response.totalPages);
      if (silent) setError(null);
    } catch (err) {
      if (seq !== requestSeq.current) return;
      if (silent) throw err;
      setError(err instanceof Error ? err.message : 'Failed to load imports');
      setImports([]);
    } finally {
      if (!silent && loadSeq === loadingSeq.current) setIsLoading(false);
    }
  }, []);

  const deleteImportFn = useCallback(
    async (id: string) => {
      setError(null);
      try {
        await deleteDataImport(id);
        // Refresh the list after deletion
        await fetchImports({ page, pageSize });
      } catch (err) {
        const message = err instanceof Error ? err.message : 'Failed to delete import';
        setError(message);
        throw err;
      }
    },
    [fetchImports, page, pageSize],
  );

  return {
    imports,
    total,
    page,
    pageSize,
    totalPages,
    isLoading,
    error,
    fetchImports,
    deleteImport: deleteImportFn,
  };
}
