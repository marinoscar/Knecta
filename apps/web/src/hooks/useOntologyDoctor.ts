// The Doctor's state for one ontology: the latest diagnosis, a failed newest
// run and the live run. The ontology page reads it once for the tab's badge
// and hands it to the Doctor tab. While a run is live it is read again every
// two seconds, until the run ends or the page is left.
import { useCallback, useEffect, useRef, useState } from 'react';
import { cancelDoctorRun, doctorErrorMessage, getDoctorOverview, startDoctorRun, type DoctorOverview, type DoctorTier } from '../services/ontologyDoctor';
import { hasErrorStatus } from '../services/errorCodes';
import { usePolling } from './usePolling';

/** How often the state is read while a check-up runs. */
export const DOCTOR_POLL_MS = 2000;

export interface OntologyDoctorState {
  overview: DoctorOverview | null;
  /** The first read is under way. */
  loading: boolean;
  /** The state could not be read. */
  error: string | null;
  /** The live run cannot be followed for now: the connection is lost. */
  failing: boolean;
  /** When the live run was last read, in milliseconds; null without one. */
  lastSuccessAt: number | null;
  /** A start or a cancel was refused. */
  actionError: string | null;
  /** A start or a cancel is on its way. */
  busy: boolean;
  reload: () => Promise<void>;
  start: (tier: DoctorTier) => Promise<void>;
  cancel: () => Promise<void>;
  clearActionError: () => void;
}

export function useOntologyDoctor(ontologyId: string | undefined, active: boolean): OntologyDoctorState {
  const [overview, setOverview] = useState<DoctorOverview | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  /** Raised by every read, so a late answer (also of another ontology) is dropped. */
  const request = useRef(0);

  /** With `silent`, a failure keeps what is on screen and rejects. */
  const read = useCallback(
    async (silent: boolean) => {
      if (!ontologyId) return;
      const id = ++request.current;
      try {
        const result = await getDoctorOverview(ontologyId);
        if (id !== request.current) return;
        setOverview(result);
        setError(null);
      } catch (err) {
        if (id !== request.current) return;
        // Not there any more: nothing is left to follow, so it is told as an error.
        const gone = hasErrorStatus(err, 404);
        if (silent && !gone) throw err;
        if (gone) setOverview(null);
        setError(err instanceof Error ? err.message : 'Failed to load the diagnosis');
      } finally {
        if (id === request.current) setLoading(false);
      }
    },
    [ontologyId],
  );

  useEffect(() => {
    setOverview(null);
    setError(null);
    setActionError(null);
    setLoading(true);
    if (active) void read(false);
    return () => {
      request.current += 1;
    };
  }, [read, active]);

  const { failing, lastSuccessAt } = usePolling(() => read(true), { active: active && !!overview?.live, intervalMs: DOCTOR_POLL_MS });

  const act = async (call: () => Promise<unknown>) => {
    setBusy(true);
    setActionError(null);
    try {
      await call();
    } catch (err) {
      setActionError(doctorErrorMessage(err));
    }
    // Also after a refusal: "already running" means there is a live run to show.
    await read(true).catch(() => undefined);
    setBusy(false);
  };

  return {
    overview,
    loading,
    error,
    failing,
    lastSuccessAt,
    actionError,
    busy,
    reload: () => read(false),
    start: async (tier) => {
      if (ontologyId) await act(() => startDoctorRun(ontologyId, tier));
    },
    cancel: async () => {
      const runId = overview?.live?.runId;
      if (ontologyId && runId) await act(() => cancelDoctorRun(ontologyId, runId));
    },
    clearActionError: () => setActionError(null),
  };
}
