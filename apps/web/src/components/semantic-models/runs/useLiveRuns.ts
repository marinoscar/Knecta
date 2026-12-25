/**
 * The generation runs that work now (#822), for the list of semantic models:
 * read once when the list shows, then again and again while there is one.
 */
import { useCallback, useEffect, useRef, useState } from 'react';
import { usePolling } from '../../../hooks/usePolling';
import { listAllRuns } from '../../../services/api';
import type { SemanticModelRun } from '../../../types';

/** More than Knecta runs at once. */
const MOST = 50;

export function useLiveRuns(active: boolean, onEnded: () => void): { runs: SemanticModelRun[]; failing: boolean } {
  const [runs, setRuns] = useState<SemanticModelRun[]>([]);
  const latest = useRef({ ids: [] as string[], onEnded, active });
  latest.current.onEnded = onEnded;
  latest.current.active = active;

  const read = useCallback(async () => {
    const { items: next } = await listAllRuns({ page: 1, pageSize: MOST, status: 'executing' });
    if (!latest.current.active) return;
    const { ids } = latest.current;
    latest.current.ids = next.map((r) => r.id);
    setRuns(next);
    // Its model is new, or changed
    if (ids.some((id) => !latest.current.ids.includes(id))) latest.current.onEnded();
  }, []);

  useEffect(() => {
    // The list works without it: a run then shows once its model is saved
    if (active) read().catch(() => undefined);
    return () => {
      latest.current.active = false;
    };
  }, [active, read]);

  const { failing } = usePolling(read, { active: active && runs.length > 0 });
  return { runs, failing };
}
