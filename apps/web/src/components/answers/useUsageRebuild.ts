// The latest usage rebuild of an ontology (QU.8, #1059): read when the ontology
// is chosen, whoever started it, and followed while it runs.
import { useCallback, useEffect, useRef, useState } from 'react';

import { usePolling } from '../../hooks/usePolling';
import { cancelUsageRebuild, getUsageRebuild, startUsageRebuild } from '../../services/answers';
import { hasErrorCode, hasErrorStatus } from '../../services/errorCodes';
import type { UsageRebuild } from '../../types/answers';
import { isJobLive } from '../../types/jobProgress';
import { REBUILD_TEXT } from './rebuildText';

export interface UsageRebuilds {
  /** Null without one, or before it was read. */
  job: UsageRebuild | null;
  live: boolean;
  loading: boolean;
  /** The first read, the start or the cancel failed. */
  error: string | null;
  /** A start or a cancel is on its way. */
  busy: boolean;
  /** Show `ConnectionNotice`. */
  failing: boolean;
  lastSuccessAt: number | null;
  start: () => Promise<void>;
  cancel: () => Promise<void>;
  /** Read the latest one again. */
  reload: () => void;
}

/** The routes are off, or the ontology is gone: "no such rebuild" has a code, which `getUsageRebuild` reads as null. */
const isOff = (err: unknown) => hasErrorStatus(err, 404);
const messageOf = (err: unknown, fallback: string) => (isOff(err) ? REBUILD_TEXT.off : err instanceof Error && err.message ? err.message : fallback);

/** `ontologyId` null: none is chosen, or the routes are off. */
export function useUsageRebuild(ontologyId: string | null): UsageRebuilds {
  const [job, setJob] = useState<UsageRebuild | null>(null);
  const [loading, setLoading] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [attempt, setAttempt] = useState(0);
  /** Raised when another job may take the place of this one: an answer about the old one is then too late. */
  const round = useRef(0);

  useEffect(() => {
    setJob(null);
    setError(null);
    setBusy(false);
    setLoading(ontologyId !== null);
    const mine = ++round.current;
    if (ontologyId !== null) {
      getUsageRebuild(ontologyId)
        .then((latest) => mine === round.current && setJob(latest))
        .catch((err) => mine === round.current && setError(messageOf(err, 'The last rebuild could not be read')))
        .finally(() => mine === round.current && setLoading(false));
    }
    return () => {
      round.current += 1;
    };
  }, [ontologyId, attempt]);

  const live = job !== null && isJobLive(job.progress);
  const jobId = job?.jobId;
  const { failing, lastSuccessAt } = usePolling(
    async () => {
      if (ontologyId === null || jobId === undefined) return;
      const mine = round.current;
      try {
        const next = await getUsageRebuild(ontologyId, jobId);
        if (mine === round.current) setJob(next);
      } catch (err) {
        if (!isOff(err)) throw err;
        // Nothing left to follow: without a job the polling stops.
        if (mine === round.current) {
          setJob(null);
          setError(messageOf(err, ''));
        }
      }
    },
    { active: live },
  );

  /** Runs one request; its answer replaces the job unless the ontology changed meanwhile. */
  const change = useCallback(async (request: () => Promise<UsageRebuild | null>, fallback: string) => {
    const mine = ++round.current;
    setBusy(true);
    setError(null);
    try {
      const next = await request();
      if (mine === round.current) setJob(next);
    } catch (err) {
      if (mine !== round.current) return;
      if (isOff(err)) setJob(null);
      setError(messageOf(err, fallback));
    } finally {
      if (mine === round.current) setBusy(false);
    }
  }, []);

  const start = async () => {
    if (ontologyId === null) return;
    await change(async () => {
      try {
        return await startUsageRebuild(ontologyId);
      } catch (err) {
        // Someone else started one: that one is followed.
        const running = hasErrorCode(err, 'USAGE_REBUILD_RUNNING') ? await getUsageRebuild(ontologyId) : null;
        if (!running) throw err;
        return running;
      }
    }, 'The rebuild could not be started');
  };

  const cancel = async () => {
    if (ontologyId === null || jobId === undefined) return;
    await change(async () => {
      try {
        return await cancelUsageRebuild(ontologyId, jobId);
      } catch (err) {
        if (!hasErrorCode(err, 'USAGE_REBUILD_NOT_RUNNING')) throw err;
        return getUsageRebuild(ontologyId, jobId);
      }
    }, 'The rebuild could not be cancelled');
  };

  return { job, live, loading, error, busy, failing, lastSuccessAt, start, cancel, reload: useCallback(() => setAttempt((n) => n + 1), []) };
}
