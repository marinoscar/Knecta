import { useState, useCallback, useRef } from 'react';
import type { SemanticModel, SemanticModelsResponse } from '../types';
import { ownedPage, type OwnedBy } from '../services/ownedItems';
import {
  getSemanticModels,
  exportSemanticModelYaml,
} from '../services/api';

interface SemanticModelListParams {
  page?: number;
  pageSize?: number;
  search?: string;
  status?: string;
  connectionId?: string;
  sortBy?: string;
  sortOrder?: 'asc' | 'desc';
  /** Only those of the person, or only those of others. */
  owned?: OwnedBy;
}

interface UseSemanticModelsResult {
  models: SemanticModel[];
  total: number;
  page: number;
  pageSize: number;
  totalPages: number;
  /** With `owned`: there are more items than were searched. */
  truncated: boolean;
  isLoading: boolean;
  error: string | null;
  /**
   * Loads a page of the list. With `silent`, the rows stay on screen: no
   * loading state, and a failure keeps the list and the error as they are and
   * rejects (the poll while a model is being deleted).
   */
  fetchModels: (params?: SemanticModelListParams, options?: { silent?: boolean }) => Promise<void>;
  /** Put a model the API returned (after a DELETE) in place in the list. */
  replaceModel: (updated: SemanticModel) => void;
  exportYaml: (id: string) => Promise<string>;
}

export function useSemanticModels(): UseSemanticModelsResult {
  const [models, setModels] = useState<SemanticModel[]>([]);
  const [total, setTotal] = useState(0);
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(20);
  const [totalPages, setTotalPages] = useState(0);
  const [truncated, setTruncated] = useState(false);
  const [isLoading, setIsLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // Only the answer to the latest request is applied: a slow silent refresh
  // never overwrites the page or filter the user moved to meanwhile.
  const requestSeq = useRef(0);
  // The loading state follows the latest request that is not silent.
  const loadingSeq = useRef(0);

  const fetchModels = useCallback(async (params?: SemanticModelListParams, options?: { silent?: boolean }) => {
    const silent = options?.silent === true;
    const seq = ++requestSeq.current;
    const loadSeq = silent ? 0 : ++loadingSeq.current;
    if (!silent) {
      setIsLoading(true);
      setError(null);
    }
    try {
      const { owned, ...query } = params ?? {};
      const response: SemanticModelsResponse & { truncated?: boolean } = owned ? await ownedPage(getSemanticModels, query, owned) : await getSemanticModels(params);
      if (seq !== requestSeq.current) return;
      setModels(response.items);
      setTotal(response.total);
      setPage(response.page);
      setPageSize(response.pageSize);
      setTotalPages(response.totalPages);
      setTruncated(response.truncated === true);
      if (silent) setError(null);
    } catch (err) {
      if (seq !== requestSeq.current) return;
      if (silent) throw err;
      setError(err instanceof Error ? err.message : 'Failed to load semantic models');
      setModels([]);
    } finally {
      if (!silent && loadSeq === loadingSeq.current) setIsLoading(false);
    }
  }, []);

  const replaceModel = useCallback((updated: SemanticModel) => {
    setModels((prev) => prev.map((m) => (m.id === updated.id ? { ...m, ...updated } : m)));
  }, []);

  const exportYaml = useCallback(async (id: string) => {
    try {
      const result = await exportSemanticModelYaml(id);
      return result.yaml;
    } catch (err) {
      const message =
        err instanceof Error ? err.message : 'Failed to export YAML';
      setError(message);
      throw err;
    }
  }, []);

  return {
    models,
    total,
    page,
    pageSize,
    totalPages,
    truncated,
    isLoading,
    error,
    fetchModels,
    replaceModel,
    exportYaml,
  };
}
