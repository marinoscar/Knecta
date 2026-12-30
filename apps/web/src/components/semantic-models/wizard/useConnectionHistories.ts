/** What is known of the query history of the connections in the step "Connections" (#1349). Nothing here holds a person up. */
import { useCallback, useEffect, useRef, useState } from 'react';
import { getQueryHistory, saveQueryHistory, type ConnectionQueryHistory } from '../../../services/connectionQueryHistory';
import { hasErrorStatus } from '../../../services/errorCodes';

/** Data sources asked at the same time. */
const AT_ONCE = 4;

export type HistoryState =
  | { status: 'loading' }
  | { status: 'ready'; history: ConnectionQueryHistory }
  /** Nobody answered, Knecta included. */
  | { status: 'failed' }
  /** An API before query history. */
  | { status: 'none' };

export interface ConnectionHistories {
  stateOf: (connectionId: string) => HistoryState | undefined;
  reload: (connectionId: string) => void;
  /** Switches it on for the connection itself, for every model; rejects when that was not possible. */
  switchOn: (connectionId: string) => Promise<void>;
}

/** Asks once about each id, in order; one that leaves the list keeps its answer. */
export function useConnectionHistories(ids: readonly string[]): ConnectionHistories {
  const [states, setStates] = useState<Readonly<Record<string, HistoryState>>>({});
  const queue = useRef({ asked: new Set<string>(), waiting: [] as string[], active: 0, live: true });

  const pump = useCallback(() => {
    const q = queue.current;
    while (q.live && q.active < AT_ONCE && q.waiting.length > 0) {
      const id = q.waiting.shift() as string;
      q.active += 1;
      void getQueryHistory(id)
        .then((history): HistoryState => ({ status: 'ready', history }))
        .catch((err: unknown): HistoryState => ({ status: hasErrorStatus(err, 404) ? 'none' : 'failed' }))
        .then((state) => {
          q.active -= 1;
          if (!q.live) return;
          setStates((s) => ({ ...s, [id]: state }));
          pump();
        });
    }
  }, []);

  useEffect(() => {
    const q = queue.current;
    q.live = true;
    pump();
    return () => {
      q.live = false;
    };
  }, [pump]);

  const key = ids.join('\n');
  useEffect(() => {
    const q = queue.current;
    const added = key.split('\n').filter((id) => id && !q.asked.has(id));
    if (added.length === 0) return;
    added.forEach((id) => q.asked.add(id));
    q.waiting.push(...added);
    setStates((s) => ({ ...s, ...Object.fromEntries(added.map((id) => [id, { status: 'loading' } as const])) }));
    pump();
  }, [key, pump]);

  const reload = useCallback(
    (id: string) => {
      setStates((s) => ({ ...s, [id]: { status: 'loading' } }));
      queue.current.waiting.push(id);
      pump();
    },
    [pump],
  );

  const switchOn = async (id: string) => {
    const state = states[id];
    if (state?.status !== 'ready' || state.history.excludeLogins === null) return;
    const { days, excludeLogins } = state.history;
    // The answer has the counts, which come only while it is on
    const history = await saveQueryHistory(id, { enabled: true, days, excludeLogins });
    if (queue.current.live) setStates((s) => ({ ...s, [id]: { status: 'ready', history } }));
  };

  return { stateOf: (id) => states[id], reload, switchOn };
}
