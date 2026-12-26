// The figures of a usage page. A new period or filter keeps the old figures,
// dimmed by the page, until the new ones arrive; a late answer is dropped.
import { useCallback, useEffect, useState } from 'react';
import { getMyUsage, getUsageSummary } from '../../services/aiUsage';
import type { MyUsage, UsageFigures, UsageFilters, UsageSummary } from '../../types/aiUsage';

export interface UsageSummaryState<T extends UsageFigures = UsageSummary> {
  summary: T | null;
  /** Whatever the request rejected with; null when it did not. */
  error: unknown;
  loading: boolean;
  reload: () => void;
}

function useFigures<T extends UsageFigures>(request: (filters: UsageFilters) => Promise<T>, filters: UsageFilters | null): UsageSummaryState<T> {
  const [summary, setSummary] = useState<T | null>(null);
  const [error, setError] = useState<unknown>(null);
  const [loading, setLoading] = useState(true);
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    setError(null);
    if (!filters) {
      setSummary(null);
      setLoading(false);
      return;
    }
    let cancelled = false;
    setLoading(true);
    request(filters)
      .then((res) => {
        if (!cancelled) setSummary(res);
      })
      .catch((err) => {
        if (cancelled) return;
        setSummary(null);
        setError(err ?? new Error());
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [request, filters, attempt]);

  return { summary, error, loading, reload: useCallback(() => setAttempt((n) => n + 1), []) };
}

/** `filters` null asks for nothing (a period the API would refuse). Memoise it. */
export const useUsageSummary = (filters: UsageFilters | null): UsageSummaryState => useFigures(getUsageSummary, filters);

/** The signed-in person's own figures. Memoise `period`. */
export const useMyUsage = (period: Pick<UsageFilters, 'from' | 'to'>): UsageSummaryState<MyUsage> => useFigures(getMyUsage, period);

export const usageErrorText = (error: unknown): string | null =>
  error === null ? null : error instanceof Error && error.message ? error.message : 'Failed to load the usage';
