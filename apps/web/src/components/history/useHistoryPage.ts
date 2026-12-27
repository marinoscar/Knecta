// One page of a history list (#1173). It keeps what is shown while the next
// answer is read.
import { useCallback, useEffect, useState } from 'react';

import { listHistory, listHistoryAuthors, type HistoryPage, type HistoryPerson, type HistoryQuery, type HistorySubject } from '../../services/changeHistory';

export interface HistoryPageRead {
  data: HistoryPage | null;
  loading: boolean;
  error: string | null;
  reload: () => void;
}

/** `query` must be stable. Another `reloadKey` (the version now) reads again. */
export function useHistoryPage({ layer, id }: HistorySubject, query: HistoryQuery, reloadKey?: unknown): HistoryPageRead {
  const [state, setState] = useState<Omit<HistoryPageRead, 'reload'>>({ data: null, loading: true, error: null });
  const [attempt, setAttempt] = useState(0);

  // Never the versions of another subject while the new ones are read.
  useEffect(() => setState({ data: null, loading: true, error: null }), [layer, id]);

  useEffect(() => {
    let cancelled = false;
    setState((s) => ({ ...s, loading: true, error: null }));
    listHistory({ layer, id }, query)
      .then((data) => {
        if (!cancelled) setState({ data, loading: false, error: null });
      })
      .catch((err: unknown) => {
        if (!cancelled) setState((s) => ({ ...s, loading: false, error: err instanceof Error && err.message ? err.message : 'Failed to load the history' }));
      });
    return () => {
      cancelled = true;
    };
  }, [layer, id, query, reloadKey, attempt]);

  return { ...state, reload: useCallback(() => setAttempt((n) => n + 1), []) };
}

/** The people to filter by; empty until they are read, and when they cannot be. */
export function useHistoryAuthors({ layer, id }: HistorySubject, reloadKey?: unknown): HistoryPerson[] {
  const [authors, setAuthors] = useState<HistoryPerson[]>([]);
  useEffect(() => {
    let cancelled = false;
    listHistoryAuthors({ layer, id })
      .then(({ items }) => {
        if (!cancelled) setAuthors(items);
      })
      .catch(() => {
        // The list works without this filter's names.
        if (!cancelled) setAuthors([]);
      });
    return () => {
      cancelled = true;
    };
  }, [layer, id, reloadKey]);
  return authors;
}
