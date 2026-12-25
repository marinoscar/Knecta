import { useCallback, useEffect, useRef, useState } from 'react';
import { catalogErrorMessage, searchCatalogTables, type CatalogFilter, type CatalogSort, type CatalogTablesPage } from '../../../services/catalog';

export interface TableSearch {
  /** The last answer; while `loading` it may still be the previous one. */
  data: CatalogTablesPage | null;
  /** What `data` answers. */
  filter: CatalogFilter | null;
  loading: boolean;
  error: string | null;
  /** Asks again, past the API's memory. */
  refresh: () => void;
}

/** One page of the tables a filter matches; asks nothing for a null filter. An answer that a newer request overtook is dropped. */
export function useTableSearch(filter: CatalogFilter | null, sort: CatalogSort, page: number): TableSearch {
  const [state, setState] = useState<Omit<TableSearch, 'refresh'>>({ data: null, filter: null, loading: false, error: null });
  const seq = useRef(0);
  // The content decides: a filter built again on each render asks once
  const request = filter && JSON.stringify({ filter, sort, page });

  const run = useCallback(
    async (refresh: boolean) => {
      const mine = ++seq.current;
      if (!request) {
        setState({ data: null, filter: null, loading: false, error: null });
        return;
      }
      setState((s) => ({ ...s, loading: true, error: null }));
      const asked = JSON.parse(request) as { filter: CatalogFilter; sort: CatalogSort; page: number };
      try {
        const data = await searchCatalogTables(asked.filter, { sort: asked.sort, page: asked.page, refresh });
        if (mine === seq.current) setState({ data, filter: asked.filter, loading: false, error: null });
      } catch (err) {
        if (mine === seq.current) setState({ data: null, filter: null, loading: false, error: catalogErrorMessage(err) });
      }
    },
    [request],
  );
  useEffect(() => {
    void run(false);
    return () => {
      seq.current += 1;
    };
  }, [run]);

  return { ...state, refresh: () => void run(true) };
}
