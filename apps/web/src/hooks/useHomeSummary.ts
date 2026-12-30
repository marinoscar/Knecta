import { useCallback, useEffect, useRef, useState } from 'react';
import { useMyId } from '../components/access/useItemAccess';
import { loadHomeSummary } from '../services/homeSummary';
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
  const userId = useMyId();

  const load = useCallback(async (join: boolean) => {
    setIsLoading(true);
    setError(null);
    try {
      const next = await loadHomeSummary(userId, { join });
      if (mounted.current) setSummary(next);
    } catch (err) {
      if (mounted.current) setError(err instanceof Error && err.message ? err.message : 'Home could not be loaded.');
    } finally {
      if (mounted.current) setIsLoading(false);
    }
  }, [userId]);
  const refresh = useCallback(() => load(false), [load]);

  useEffect(() => {
    mounted.current = true;
    void load(true);
    return () => {
      mounted.current = false;
    };
  }, [load]);

  return { summary, isLoading, error, refresh };
}
