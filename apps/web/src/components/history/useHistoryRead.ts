// One read of the history pages (#1174): what is shown stays while the next
// answer of the same thing is read.
import { useCallback, useEffect, useState } from 'react';

export interface HistoryRead<T> {
  data: T | null;
  loading: boolean;
  /** The error as thrown: the pages tell its code. */
  error: unknown;
  reload: () => void;
  /** Changes what is shown without reading again. */
  patch: (change: (data: T) => T) => void;
}

/** `read` must be stable; null reads nothing. Another `of` never shows the answer of the last one; another `reloadKey` reads again behind it. */
export function useHistoryRead<T>(of: string, read: (() => Promise<T>) | null, reloadKey?: number): HistoryRead<T> {
  const [state, setState] = useState<{ of: string; data: T | null; loading: boolean; error: unknown }>({ of, data: null, loading: read !== null, error: null });
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    let cancelled = false;
    setState((s) => ({ of, data: s.of === of ? s.data : null, loading: read !== null, error: null }));
    read?.()
      .then((data) => {
        if (!cancelled) setState({ of, data, loading: false, error: null });
      })
      .catch((error: unknown) => {
        if (!cancelled) setState((s) => ({ ...s, loading: false, error: error ?? new Error() }));
      });
    return () => {
      cancelled = true;
    };
  }, [of, read, reloadKey, attempt]);

  const reload = useCallback(() => setAttempt((n) => n + 1), []);
  const patch = useCallback((change: (data: T) => T) => setState((s) => (s.data ? { ...s, data: change(s.data) } : s)), []);
  const own = state.of === of;
  return { data: own ? state.data : null, loading: own ? state.loading : read !== null, error: own ? state.error : null, reload, patch };
}
