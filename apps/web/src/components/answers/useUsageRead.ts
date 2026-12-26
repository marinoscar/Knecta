// One read of the question usage routes (epic #1051): its data, loading and
// error. A 404 means that question usage or Answers was turned off, or that the
// ontology is gone, so the caller leaves the tab.
import { useCallback, useEffect, useRef, useState } from 'react';

import { ApiError } from '../../services/http';

export interface UsageRead<T> {
  /** Null while there is nothing to show; with `keep`, the last answer while the next is read. */
  data: T | null;
  loading: boolean;
  error: string | null;
  /** Read again, from nothing. */
  reload: () => void;
  /** Read again and keep what is shown until the answer comes. */
  refresh: () => void;
}

/** `read` must be stable (`useCallback`): a new one is a new read. */
export function useUsageRead<T>(read: () => Promise<T>, onMissing: () => void, { keep = false }: { keep?: boolean } = {}): UsageRead<T> {
  const [result, setResult] = useState<{ read: () => Promise<T>; data: T | null; error: string | null } | null>(null);
  const [attempt, setAttempt] = useState(0);
  const missing = useRef(onMissing);
  missing.current = onMissing;
  useEffect(() => {
    let cancelled = false;
    read()
      .then((data) => {
        if (!cancelled) setResult({ read, data, error: null });
      })
      .catch((err) => {
        if (cancelled) return;
        if (err instanceof ApiError && err.status === 404) missing.current();
        else setResult({ read, data: null, error: err instanceof Error && err.message ? err.message : 'Failed to load the figures' });
      });
    return () => {
      cancelled = true;
    };
  }, [read, attempt]);
  const refresh = useCallback(() => setAttempt((n) => n + 1), []);
  const reload = useCallback(() => {
    setResult(null);
    refresh();
  }, [refresh]);
  const current = result?.read === read;
  return { data: result && (current || keep) ? result.data : null, loading: !current, error: current ? result.error : null, reload, refresh };
}
