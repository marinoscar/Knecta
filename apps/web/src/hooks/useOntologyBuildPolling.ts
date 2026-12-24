// An ontology is built in the background after `POST /api/ontologies` answers
// (issue #535): while one is `creating`, the screen showing it asks the API
// again every few seconds until it is `ready` or `failed`.
import { useEffect, useRef } from 'react';

/** How often a screen that shows a `creating` ontology asks the API again. */
export const ONTOLOGY_BUILD_POLL_MS = 3000;

/** The same while all it shows is a deletion that stopped: another person may continue it. */
export const STOPPED_DELETION_POLL_MS = 15_000;

/**
 * Calls `refresh` every `intervalMs` while `active` is true, and stops when it
 * turns false or the component unmounts. The next call is scheduled only after
 * the previous one settled, so slow answers never overlap. `refresh` should be
 * a silent re-fetch: it must not show a loading state or throw.
 */
export function useOntologyBuildPolling(
  active: boolean,
  refresh: () => void | Promise<void>,
  intervalMs: number = ONTOLOGY_BUILD_POLL_MS,
): void {
  // The latest `refresh` without restarting the timer on every render.
  const refreshRef = useRef(refresh);
  refreshRef.current = refresh;

  useEffect(() => {
    if (!active) return undefined;

    let cancelled = false;
    let timer: ReturnType<typeof setTimeout> | undefined;

    const schedule = () => {
      timer = setTimeout(() => {
        void Promise.resolve()
          .then(() => refreshRef.current())
          .catch(() => undefined)
          .then(() => {
            if (!cancelled) schedule();
          });
      }, intervalMs);
    };
    schedule();

    return () => {
      cancelled = true;
      if (timer !== undefined) clearTimeout(timer);
    };
  }, [active, intervalMs]);
}
