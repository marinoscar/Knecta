import { useCallback, useEffect, useRef, useState } from 'react';
import { getHomeSummary } from '../services/api';
import type { HomeSummary } from '../types';

export interface UseHomeSummaryResult {
  /** The last summary that loaded; kept through a failed refresh. */
  summary: HomeSummary | null;
  isLoading: boolean;
  /** The request failed as a whole (a failed section is in `summary.sectionErrors`). */
  error: string | null;
  refresh: () => Promise<void>;
}

/** Everything home shows, in one request (`GET /api/home/summary`, epic #397). */
export function useHomeSummary(): UseHomeSummaryResult {
  const [summary, setSummary] = useState<HomeSummary | null>(null);
  const [isLoading, setIsLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const mounted = useRef(true);

  const refresh = useCallback(async () => {
    setIsLoading(true);
    setError(null);
    try {
      const next = await getHomeSummary();
      if (mounted.current) setSummary(next);
    } catch (err) {
      if (mounted.current) setError(err instanceof Error && err.message ? err.message : 'Home could not be loaded.');
    } finally {
      if (mounted.current) setIsLoading(false);
    }
  }, []);

  useEffect(() => {
    mounted.current = true;
    void refresh();
    return () => {
      mounted.current = false;
    };
  }, [refresh]);

  return { summary, isLoading, error, refresh };
}
