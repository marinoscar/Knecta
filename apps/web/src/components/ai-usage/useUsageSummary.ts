// The figures of a usage page. A new period or filter keeps the old figures,
// dimmed by the page, until the new ones arrive; a late answer is dropped.
import { useCallback, useEffect, useState } from 'react';
import { getUsageSummary } from '../../services/aiUsage';
import type { UsageFilters, UsageSummary } from '../../types/aiUsage';

export interface UsageSummaryState {
  summary: UsageSummary | null;
  /** Whatever the request rejected with; null when it did not. */
  error: unknown;
  loading: boolean;
  reload: () => void;
}

/** `filters` null asks for nothing (a period the API would refuse). Memoise it. */
export function useUsageSummary(filters: UsageFilters | null): UsageSummaryState {
  const [summary, setSummary] = useState<UsageSummary | null>(null);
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
    getUsageSummary(filters)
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
  }, [filters, attempt]);

  return { summary, error, loading, reload: useCallback(() => setAttempt((n) => n + 1), []) };
}

export const usageErrorText = (error: unknown): string | null =>
  error === null ? null : error instanceof Error && error.message ? error.message : 'Failed to load the usage';
