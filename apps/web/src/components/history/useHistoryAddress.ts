// The filters and the page of a history list live in the address (#1173), so a
// view can be reloaded and shared.
import { useCallback, useMemo } from 'react';
import { useSearchParams } from 'react-router-dom';

import { HISTORY_MAX_QUERY, HISTORY_TYPES, type HistoryQuery, type HistoryType } from '../../services/changeHistory';
import { addDays, dayRangeInstants, useDisplayTimeZone, zonedDateKey } from '../../ui';

export const PERIOD_LABELS = { '30': 'Last 30 days', '90': 'Last 90 days', '365': 'Last 365 days', all: 'All time' } as const;
export type HistoryPeriod = keyof typeof PERIOD_LABELS;
export const DEFAULT_PERIOD: HistoryPeriod = '90';

export interface HistoryFilterValues {
  person: string;
  type: HistoryType | '';
  period: HistoryPeriod;
  /** Part of the name of an element. */
  element: string;
}

/** Their names in the address; those of the pages that hold a history are left alone. */
const PARAM = { person: 'who', type: 'change', period: 'period', element: 'find' } as const satisfies Record<keyof HistoryFilterValues, string>;

export interface HistoryAddress {
  filters: HistoryFilterValues;
  page: number;
  /** What the API is asked for; stable while the address and the day stay the same. */
  query: HistoryQuery;
  /** Change filters; goes back to the first page. */
  setFilters: (values: Partial<HistoryFilterValues>) => void;
  clearFilters: () => void;
  setPage: (page: number) => void;
}

export function useHistoryAddress(): HistoryAddress {
  const [params, setParams] = useSearchParams();
  const zone = useDisplayTimeZone();
  const today = zonedDateKey(new Date(), zone)!;

  const person = params.get(PARAM.person) ?? '';
  const askedType = params.get(PARAM.type) as HistoryType;
  const type = HISTORY_TYPES.includes(askedType) ? askedType : '';
  const askedPeriod = params.get(PARAM.period) ?? '';
  const period = askedPeriod in PERIOD_LABELS ? (askedPeriod as HistoryPeriod) : DEFAULT_PERIOD;
  const element = (params.get(PARAM.element) ?? '').trim().slice(0, HISTORY_MAX_QUERY);
  const page = Math.max(1, Math.floor(Number(params.get('page'))) || 1);

  const change = useCallback(
    (values: Record<string, string | null>) =>
      setParams(
        (prev) => {
          const next = new URLSearchParams(prev);
          for (const [key, value] of Object.entries(values)) {
            if (value) next.set(key, value);
            else next.delete(key);
          }
          return next;
        },
        { replace: true },
      ),
    [setParams],
  );
  const setFilters = useCallback(
    (values: Partial<HistoryFilterValues>) => {
      const named = Object.entries(values).map(([key, value]) => [PARAM[key as keyof HistoryFilterValues], value === DEFAULT_PERIOD ? null : value]);
      change({ page: null, ...Object.fromEntries(named) });
    },
    [change],
  );
  const clearFilters = useCallback(() => change({ page: null, ...Object.fromEntries(Object.values(PARAM).map((key) => [key, null])) }), [change]);
  const setPage = useCallback((next: number) => change({ page: next > 1 ? String(next) : null }), [change]);

  const filters = useMemo(() => ({ person, type, period, element }) as HistoryFilterValues, [person, type, period, element]);
  const query = useMemo<HistoryQuery>(
    () => ({
      page,
      userId: person || undefined,
      type: type || undefined,
      // Whole days of the person's zone, today included.
      from: period === 'all' ? undefined : dayRangeInstants({ from: addDays(today, 1 - Number(period)) }, zone).from,
      q: element || undefined,
    }),
    [page, person, type, period, element, today, zone],
  );
  return { filters, page, query, setFilters, clearFilters, setPage };
}
