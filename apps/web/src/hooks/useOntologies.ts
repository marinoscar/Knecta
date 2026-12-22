import { useState, useCallback, useRef } from 'react';
import type { Ontology, OntologiesResponse, CreateOntologyPayload } from '../types';
import {
  getOntologies,
  createOntology as createOntologyApi,
  deleteOntology as deleteOntologyApi,
} from '../services/api';

interface OntologyListParams {
  page?: number;
  pageSize?: number;
  search?: string;
  status?: string;
  sortBy?: string;
  sortOrder?: 'asc' | 'desc';
}

interface UseOntologiesResult {
  ontologies: Ontology[];
  total: number;
  page: number;
  pageSize: number;
  totalPages: number;
  isLoading: boolean;
  error: string | null;
  /**
   * Loads a page of the list. With `silent`, the rows stay on screen: no
   * loading state, and a failure keeps the list and the error as they are
   * (the refresh used while an ontology is being built).
   */
  fetchOntologies: (params?: OntologyListParams, options?: { silent?: boolean }) => Promise<void>;
  createOntology: (data: CreateOntologyPayload) => Promise<Ontology>;
  deleteOntology: (id: string) => Promise<void>;
  /** Put an ontology the API returned (after a PATCH) in place in the list. */
  replaceOntology: (updated: Ontology) => void;
}

export function useOntologies(): UseOntologiesResult {
  const [ontologies, setOntologies] = useState<Ontology[]>([]);
  const [total, setTotal] = useState(0);
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(20);
  const [totalPages, setTotalPages] = useState(0);
  const [isLoading, setIsLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // Only the answer to the latest request is applied: a slow silent refresh
  // never overwrites the page or filter the user moved to meanwhile.
  const requestSeq = useRef(0);
  // The loading state follows the latest non-silent request only, so a silent
  // refresh that overtakes it cannot leave the progress bar on.
  const loadingSeq = useRef(0);

  const fetchOntologies = useCallback(
    async (params?: OntologyListParams, options?: { silent?: boolean }) => {
      const silent = options?.silent === true;
      const seq = ++requestSeq.current;
      const loadSeq = silent ? 0 : ++loadingSeq.current;
      if (!silent) {
        setIsLoading(true);
        setError(null);
      }
      try {
        const response: OntologiesResponse = await getOntologies(params);
        if (seq !== requestSeq.current) return;
        setOntologies(response.items);
        setTotal(response.total);
        setPage(response.page);
        setPageSize(response.pageSize);
        setTotalPages(response.totalPages);
        if (silent) setError(null);
      } catch (err) {
        if (silent || seq !== requestSeq.current) return;
        const message =
          err instanceof Error ? err.message : 'Failed to fetch ontologies';
        setError(message);
        setOntologies([]);
      } finally {
        if (!silent && loadSeq === loadingSeq.current) setIsLoading(false);
      }
    },
    [],
  );

  const createOntology = useCallback(
    async (data: CreateOntologyPayload) => {
      setError(null);
      try {
        const ontology = await createOntologyApi(data);
        // Refresh the list
        await fetchOntologies({ page, pageSize });
        return ontology;
      } catch (err) {
        const message =
          err instanceof Error ? err.message : 'Failed to create ontology';
        setError(message);
        throw err;
      }
    },
    [fetchOntologies, page, pageSize],
  );

  const deleteOntology = useCallback(
    async (id: string) => {
      setError(null);
      try {
        await deleteOntologyApi(id);
        // Refresh the list
        await fetchOntologies({ page, pageSize });
      } catch (err) {
        const message =
          err instanceof Error ? err.message : 'Failed to delete ontology';
        setError(message);
        throw err;
      }
    },
    [fetchOntologies, page, pageSize],
  );

  const replaceOntology = useCallback((updated: Ontology) => {
    setOntologies((prev) => prev.map((o) => (o.id === updated.id ? { ...o, ...updated } : o)));
  }, []);

  return {
    ontologies,
    total,
    page,
    pageSize,
    totalPages,
    isLoading,
    error,
    fetchOntologies,
    createOntology,
    deleteOntology,
    replaceOntology,
  };
}
