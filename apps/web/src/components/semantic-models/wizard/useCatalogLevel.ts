/** One level of the catalog, a page at a time, filtered by the server while the person types (#1343). */
import { useState } from 'react';
import { readCatalogLevel, type CatalogDatabase, type CatalogLevelPage, type CatalogSchema } from '../../../services/catalog';
import { useDebounced } from '../tables';
import { useCatalogRequest, type CatalogRequest } from './useCatalogRequest';

/** Longer than elsewhere: the catalog takes 120 requests a minute. */
export const CATALOG_SEARCH_DELAY_MS = 500;

export interface CatalogLevel<T> extends CatalogRequest<CatalogLevelPage<T>> {
  typed: string;
  setTyped: (typed: string) => void;
  /** What `data` was filtered by; empty for the whole level. */
  q: string;
  page: number;
  setPage: (page: number) => void;
}

/** The databases of a connection, or with `database` its schemas; asks nothing without a connection. Another place starts without a filter. */
export function useCatalogLevel<T extends CatalogDatabase | CatalogSchema>(connectionId: string | null, database?: string): CatalogLevel<T> {
  const place = JSON.stringify([connectionId, database]);
  const [view, setView] = useState({ place, typed: '', q: '', page: 1 });
  const { typed } = view.place === place ? view : { typed: '' };
  const settled = useDebounced(typed.trim(), CATALOG_SEARCH_DELAY_MS);
  // An emptied box counts at once
  const q = typed.trim() ? settled : '';
  // The page is of the names listed now, so typing does not read the old ones again
  const page = view.place === place && view.q === q ? view.page : 1;
  const request = useCatalogRequest(connectionId && JSON.stringify([place, q, page]), JSON.stringify([place, q]), (signal, refresh) =>
    readCatalogLevel<T>({ connectionId: connectionId as string, database, q, page, refresh }, signal),
  );
  return {
    ...request,
    loading: request.loading || typed.trim() !== q,
    typed,
    q,
    page,
    setTyped: (next) => setView({ place, typed: next, q, page }),
    setPage: (next) => setView({ place, typed, q, page: next }),
  };
}
