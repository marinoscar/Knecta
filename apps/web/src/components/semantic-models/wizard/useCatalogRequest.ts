import { useCallback, useEffect, useRef, useState } from 'react';
import { catalogErrorMessage } from '../../../services/catalog';

export interface CatalogRequest<T> {
  /** The last answer of this group; while `loading` it may be of another page. */
  data: T | null;
  loading: boolean;
  error: string | null;
  /** Asks again, past the API's memory. */
  refresh: () => void;
}

interface Answer<T> {
  key: string | null;
  group: string;
  data: T | null;
  error: string | null;
  done: boolean;
}

/**
 * One read of the catalog, asked again when `key` changes; nothing for a null
 * key. A read that a newer one overtook is cancelled and never shown. An answer
 * stays on screen while another of the same `group` is on its way (the next page of a list).
 */
export function useCatalogRequest<T>(
  key: string | null,
  group: string,
  load: (signal: AbortSignal, refresh: boolean) => Promise<T>,
  messageOf: (err: unknown) => string = catalogErrorMessage,
): CatalogRequest<T> {
  const [answer, setAnswer] = useState<Answer<T>>({ key: null, group: '', data: null, error: null, done: true });
  const [attempt, setAttempt] = useState(0);
  const fresh = useRef(false);
  const latest = useRef({ load, messageOf });
  latest.current = { load, messageOf };

  useEffect(() => {
    if (key === null) return;
    const control = new AbortController();
    const refresh = fresh.current;
    fresh.current = false;
    setAnswer((a) => ({ key, group, data: a.group === group ? a.data : null, error: null, done: false }));
    latest.current.load(control.signal, refresh).then(
      (data) => {
        if (!control.signal.aborted) setAnswer({ key, group, data, error: null, done: true });
      },
      (err) => {
        if (!control.signal.aborted) setAnswer({ key, group, data: null, error: latest.current.messageOf(err), done: true });
      },
    );
    return () => control.abort();
  }, [key, group, attempt]);

  const refresh = useCallback(() => {
    fresh.current = true;
    setAttempt((v) => v + 1);
  }, []);

  if (key === null) return { data: null, loading: false, error: null, refresh };
  return { data: answer.group === group ? answer.data : null, loading: answer.key !== key || !answer.done, error: answer.key === key ? answer.error : null, refresh };
}
