// The period, filters, order and page of the Data gaps tab live in the address,
// so coming back from the concept drawer shows the same list.
import { useCallback, useMemo } from 'react';
import { useSearchParams } from 'react-router-dom';

import { DATA_GAP_SORTS, type DataGapKind, type DataGapsFilters, type DataGapSort } from '../../../types/dataGaps';
import { addDays, dayRangeInstants, useDisplayTimeZone, zonedDateKey } from '../../../ui';

export const PERIODS = ['30', '90', '365'] as const;
export type GapsPeriod = (typeof PERIODS)[number];
export const KIND_LABELS: Record<DataGapKind, string> = { concept: 'Concept', attribute: 'Attribute', relationship: 'Relationship' };

export interface DataGapsAddress {
  period: GapsPeriod;
  domain: string;
  kind: DataGapKind | '';
  sort: DataGapSort;
  page: number;
  /** What the API is asked for; stable while the address and the day stay the same. */
  filters: DataGapsFilters;
  /** Change filters; goes back to the first page. */
  setFilters: (values: Partial<Record<'period' | 'domain' | 'kind' | 'sort', string>>) => void;
  setPage: (page: number) => void;
}

const DEFAULTS: Record<string, string> = { period: '30', sort: 'questions' };

export function useDataGapsAddress(): DataGapsAddress {
  const [params, setParams] = useSearchParams();
  const zone = useDisplayTimeZone();
  const today = zonedDateKey(new Date(), zone)!;

  const oneOf = <T extends string>(name: string, values: readonly T[]) => values.find((v) => v === params.get(name));
  const period = oneOf('period', PERIODS) ?? '30';
  const sort = oneOf('sort', DATA_GAP_SORTS) ?? 'questions';
  const kind = oneOf('kind', Object.keys(KIND_LABELS) as DataGapKind[]) ?? '';
  const domain = params.get('domain') ?? '';
  const page = Math.max(1, Math.floor(Number(params.get('page'))) || 1);

  const change = useCallback(
    (values: Record<string, string>) =>
      setParams(
        (prev) => {
          const next = new URLSearchParams(prev);
          for (const [name, value] of Object.entries(values)) {
            if (value && value !== DEFAULTS[name]) next.set(name, value);
            else next.delete(name);
          }
          return next;
        },
        { replace: true },
      ),
    [setParams],
  );
  const setFilters = useCallback((values: object) => change({ page: '', ...values }), [change]);
  const setPage = useCallback((next: number) => change({ page: next > 1 ? String(next) : '' }), [change]);

  const filters = useMemo<DataGapsFilters>(
    () => ({
      // Whole days of the person's zone, today included.
      from: dayRangeInstants({ from: addDays(today, 1 - Number(period)) }, zone).from,
      domain: domain || undefined,
      kind: kind || undefined,
      sort,
    }),
    [period, domain, kind, sort, today, zone],
  );
  return { period, domain, kind, sort, page, filters, setFilters, setPage };
}
