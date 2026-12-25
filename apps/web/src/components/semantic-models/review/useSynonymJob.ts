/**
 * This person's latest bulk synonym job on a model (#827): read when the tab
 * opens, followed while it runs. The Datasets tab holds it, so the banner and
 * the dialog show the same job and closing the dialog changes nothing.
 */
import { useCallback, useEffect, useRef, useState } from 'react';
import { usePolling } from '../../../hooks/usePolling';
import { hasErrorCode } from '../../../services/errorCodes';
import {
  cancelSynonymJob,
  getLatestSynonymJob,
  getSynonymJob,
  isSynonymJobLive,
  startSynonymJob,
  type BulkSynonymsBody,
  type BulkSynonymsJob,
} from '../../../services/semanticModelBulkSynonyms';
import { readNote, writeNote, type SynonymJobNote } from './synonymJob';

export interface SynonymJobs {
  /** The latest job; null without one, or before it was read. */
  job: BulkSynonymsJob | null;
  live: boolean;
  /** Show `ConnectionNotice`. */
  failing: boolean;
  lastSuccessAt: number | null;
  note: SynonymJobNote | null;
  /** Its suggestions were saved from this browser. */
  isSaved: (jobId: string) => boolean;
  /** Reads the latest job, which another browser may have started. Rejects when it could not be read. */
  refresh: () => Promise<BulkSynonymsJob | null>;
  /** Starts a job; `joined`: one was running already, and that one is followed instead. */
  start: (body: BulkSynonymsBody) => Promise<{ jobId: string; joined: boolean }>;
  /** Asks the running job to stop. Rejects when the request failed. */
  stop: () => Promise<void>;
  /** Remembers in this browser that the job was saved from, or its banner hidden. */
  remember: (saved: boolean) => void;
}

export function useSynonymJob(modelId: string, enabled: boolean): SynonymJobs {
  const [job, setJob] = useState<BulkSynonymsJob | null>(null);
  const [note, setNote] = useState<SynonymJobNote | null>(null);
  /** Raised when another job may take the place of this one: an answer about the old one is then too late. */
  const round = useRef(0);

  const refresh = useCallback(async () => {
    const mine = ++round.current;
    const latest = await getLatestSynonymJob(modelId);
    if (mine === round.current) setJob(latest);
    return latest;
  }, [modelId]);

  useEffect(() => {
    setJob(null);
    setNote(readNote(modelId));
    // A failure says nothing here: opening the dialog reads it again
    if (enabled) refresh().catch(() => undefined);
    return () => {
      round.current += 1;
    };
  }, [modelId, enabled, refresh]);

  const check = useCallback(
    async (jobId: string) => {
      const mine = round.current;
      const next = await getSynonymJob(modelId, jobId);
      if (mine === round.current) setJob(next);
    },
    [modelId],
  );

  const jobId = job?.jobId ?? null;
  const live = job !== null && isSynonymJobLive(job);
  const { failing, lastSuccessAt } = usePolling(() => (jobId ? check(jobId) : undefined), { active: live });

  const start = useCallback(
    async (body: BulkSynonymsBody) => {
      const mine = ++round.current;
      let next: BulkSynonymsJob | null;
      let joined = false;
      try {
        next = { mode: body.mode ?? 'grounded', result: null, ...(await startSynonymJob(modelId, body)) };
      } catch (err) {
        if (!hasErrorCode(err, 'SUGGESTIONS_RUNNING')) throw err;
        const running = (err as { details?: { jobId?: string | null } }).details?.jobId;
        next = running ? await getSynonymJob(modelId, running) : await getLatestSynonymJob(modelId);
        if (!next) throw err;
        joined = true;
      }
      if (mine === round.current) {
        setJob(next);
        // A job with little to do has ended before the first poll
        if (!joined) check(next.jobId).catch(() => undefined);
      }
      return { jobId: next.jobId, joined };
    },
    [modelId, check],
  );

  const stop = useCallback(async () => {
    if (!jobId) return;
    try {
      const { progress } = await cancelSynonymJob(modelId, jobId);
      // An ended one is shown once it is read with its suggestions
      setJob((cur) => (cur?.jobId === jobId && isSynonymJobLive({ progress }) ? { ...cur, progress } : cur));
    } catch (err) {
      if (!hasErrorCode(err, 'SUGGESTIONS_NOT_RUNNING')) throw err;
    }
    await check(jobId).catch(() => undefined);
  }, [modelId, jobId, check]);

  const isSaved = useCallback((id: string) => note?.jobId === id && note.saved, [note]);

  const remember = useCallback(
    (saved: boolean) => {
      if (!jobId) return;
      // Hiding the banner later does not undo "saved"
      const next = { jobId, saved: saved || isSaved(jobId) };
      setNote(next);
      writeNote(modelId, next);
    },
    [modelId, jobId, isSaved],
  );

  return { job, live, failing, lastSuccessAt, note: note?.jobId === jobId ? note : null, isSaved, refresh, start, stop, remember };
}
