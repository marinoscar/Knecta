/**
 * The order and the "No source beyond names" filter of a review tab (#1350),
 * kept in the address so that a link and a reload show the same list:
 * `?sort=name` and `?source=names_only`. Review order is the default and is
 * not written.
 */
import { useCallback, useMemo } from 'react';
import { useSearchParams } from 'react-router-dom';
import type { ElementQuery, ElementSort } from '../../../services/semanticModelElements';

export interface ReviewOrder {
  sort: ElementSort;
  namesOnly: boolean;
  setSort: (sort: ElementSort) => void;
  setNamesOnly: (on: boolean) => void;
  /** What the list asks the API for; the same object until the choice changes. */
  query: Pick<ElementQuery, 'sort' | 'source'>;
}

/** `sourceParam`: its own name for a second list on the same screen. */
export function useReviewOrder(onChange: () => void, sourceParam = 'source'): ReviewOrder {
  const [params, setParams] = useSearchParams();
  const sort: ElementSort = params.get('sort') === 'name' ? 'name' : 'review';
  const namesOnly = params.get(sourceParam) === 'names_only';

  const set = useCallback(
    (key: string, value: string | null) => {
      onChange();
      setParams(
        (cur) => {
          const next = new URLSearchParams(cur);
          if (value) next.set(key, value);
          else next.delete(key);
          return next;
        },
        { replace: true },
      );
    },
    [onChange, setParams],
  );

  const query = useMemo<ReviewOrder['query']>(() => ({ sort, ...(namesOnly ? { source: 'names_only' as const } : {}) }), [sort, namesOnly]);
  return {
    sort,
    namesOnly,
    query,
    setSort: (value) => set('sort', value === 'name' ? 'name' : null),
    setNamesOnly: (on) => set(sourceParam, on ? 'names_only' : null),
  };
}
