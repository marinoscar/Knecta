// The page of elements and the open element of a version live in the address
// (#1174), so a view can be reloaded and shared.
import { useCallback } from 'react';
import { useSearchParams } from 'react-router-dom';

export interface ElementPlace {
  page: number;
  /** The lineage id of the open element; null opens the first. */
  element: string | null;
}

export type SetElementPlace = (place: Partial<ElementPlace>) => void;

/** Another page opens its first element. */
export function useElementPlace(): [ElementPlace, SetElementPlace] {
  const [params, setParams] = useSearchParams();
  const page = Math.max(1, Math.floor(Number(params.get('page'))) || 1);
  const set = useCallback<SetElementPlace>(
    (place) =>
      setParams(
        (prev) => {
          const next = new URLSearchParams(prev);
          if (place.page !== undefined) {
            next.delete('element');
            if (place.page > 1) next.set('page', String(place.page));
            else next.delete('page');
          }
          if (place.element) next.set('element', place.element);
          return next;
        },
        { replace: true },
      ),
    [setParams],
  );
  return [{ page, element: params.get('element') }, set];
}
