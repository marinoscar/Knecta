import { useState, useCallback, useRef } from 'react';
import type { Ontology, OntologiesResponse, CreateOntologyPayload } from '../types';
import { ownedPage, type OwnedBy } from '../services/ownedItems';
import {
  getOntologies,
  createOntology as createOntologyApi,
} from '../services/api';

interface OntologyListParams {
  page?: number;
  pageSize?: number;
  search?: string;
  status?: string;
  sortBy?: string;
  sortOrder?: 'asc' | 'desc';
  /** Only those of the person, or only those of others. */
  owned?: OwnedBy;
}

interface UseOntologiesResult {
  ontologies: Ontology[];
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
   * rejects (the poll while an ontology is being built or deleted).
   */
  fetchOntologies: (params?: OntologyListParams, options?: { silent?: boolean }) => Promise<void>;
  createOntology: (data: CreateOntologyPayload) => Promise<Ontology>;
  /** Put an ontology the API returned (after a PATCH or a DELETE) in place in the list. */
  replaceOntology: (updated: Ontology) => void;
}

export function useOntologies(): UseOntologiesResult {
  const [ontologies, setOntologies] = useState<Ontology[]>([]);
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
        const { owned, ...query } = params ?? {};
        const response: OntologiesResponse & { truncated?: boolean } = owned ? await ownedPage(getOntologies, query, owned) : await getOntologies(params);
        if (seq !== requestSeq.current) return;
        setOntologies(response.items);
        setTotal(response.total);
        setPage(response.page);
        setPageSize(response.pageSize);
        setTotalPages(response.totalPages);
        setTruncated(response.truncated === true);
        if (silent) setError(null);
      } catch (err) {
        if (seq !== requestSeq.current) return;
        if (silent) throw err;
        const message =
          err instanceof Error ? err.message : 'Failed to load ontologies';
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

  const replaceOntology = useCallback((updated: Ontology) => {
    setOntologies((prev) => prev.map((o) => (o.id === updated.id ? { ...o, ...updated } : o)));
  }, []);

  return {
    ontologies,
    total,
    page,
    pageSize,
    totalPages,
    truncated,
    isLoading,
    error,
    fetchOntologies,
    createOntology,
    replaceOntology,
  };
}
