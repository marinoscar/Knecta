/**
 * The filter buttons of a review tab, kept in the address so that a link of
 * the run report (`?check=inconclusive`, `?status=needs_review`), a reload and
 * the browser's Back open the same list. The first filter is the default and
 * is not written; an address that names none of them reads as the default.
 */
import { useCallback, useState } from 'react';
import { useSearchParams } from 'react-router-dom';

export interface AddressFilter<V extends string> {
  value: V;
  /** The param and the values that open this filter; the first value is the one written. */
  address?: { [param: string]: readonly [string, ...string[]] };
}

function filterOf<V extends string>(filters: readonly AddressFilter<V>[], params: URLSearchParams): V {
  const named = filters.find((f) => f.address && Object.entries(f.address).every(([param, values]) => values.includes(params.get(param) ?? '')));
  return (named ?? filters[0]).value;
}

/** `onChange` also runs when the address changes the filter (Back, a link): the list starts at its first page. */
export function useAddressFilter<V extends string>(filters: readonly AddressFilter<V>[], onChange: () => void): [V, (value: V) => void] {
  const [params, setParams] = useSearchParams();
  const filter = filterOf(filters, params);
  const [shown, setShown] = useState(filter);
  if (shown !== filter) {
    setShown(filter);
    onChange();
  }

  const setFilter = useCallback(
    (value: V) =>
      setParams(
        (cur) => {
          const next = new URLSearchParams(cur);
          for (const f of filters) for (const param of Object.keys(f.address ?? {})) next.delete(param);
          for (const [param, values] of Object.entries(filters.find((f) => f.value === value)?.address ?? {})) next.set(param, values[0]);
          return next;
        },
        { replace: true },
      ),
    [filters, setParams],
  );
  return [filter, setFilter];
}
