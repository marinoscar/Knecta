/**
 * Whether a generation run is live, and how it ends (#816). Only the run as
 * the API reads it decides; the stream of its log can ask for a read sooner.
 * The end is told once, whoever sees it first: a poll, or the person's Stop.
 */
import { useCallback, useEffect, useRef, useState } from 'react';
import { useCanOpenLlmProviders } from '../../../hooks/useCanOpenLlmProviders';
import { usePolling } from '../../../hooks/usePolling';
import { hasErrorStatus } from '../../../services/errorCodes';
import { getRun, isRunLive, type RunWithReport } from '../../../services/semanticModelRuns';
import { leftBehindText } from '../../../utils/leftBehind';
import { runDurationMs } from './runReport';
import { runErrorText } from './runText';

/** How often the run is read while it runs. */
export const RUN_POLL_MS = 3000;
export const RUN_DELETED_TEXT = 'This run was deleted while it was open here.';
const NOT_SAVED_TEXT = 'The generated model failed validation and was not saved';

export interface RunEnd {
  /** `gone`: the run was deleted, so how it ended is not known. */
  outcome: 'completed' | 'failed' | 'cancelled' | 'gone';
  semanticModelId: string | null;
  /** Why it did not complete. */
  message: string | null;
  failedTables: string[];
  durationMs: number;
  /** The ended run; null when it was deleted. */
  run: RunWithReport | null;
}

/** Why a run failed: the sentence of its code, else what an older API said. */
function failureOf(run: RunWithReport, canOpenProviders: boolean): string {
  const code = run.progress?.errorCode;
  return code ? runErrorText(code, canOpenProviders) : (leftBehindText(run.report?.outcome) ?? (run.errorMessage || NOT_SAVED_TEXT));
}

/** How `run` ended; null while the API does not say that it did. */
export function endOfRun(run: RunWithReport, canOpenProviders = false): RunEnd | null {
  const { status } = run;
  if (status !== 'completed' && status !== 'failed' && status !== 'cancelled') return null;
  return {
    outcome: status,
    semanticModelId: run.semanticModelId ?? null,
    message: status === 'failed' ? failureOf(run, canOpenProviders) : null,
    failedTables: run.progress?.failedTables ?? (run.report?.datasets?.failed ?? []).map((f) => f.table),
    durationMs: runDurationMs(run) ?? 0,
    run,
  };
}

const GONE: RunEnd = { outcome: 'gone', semanticModelId: null, message: RUN_DELETED_TEXT, failedTables: [], durationMs: 0, run: null };

export interface FollowRunOptions {
  /** The run as it was read before; one that has ended is not followed, and its end is not told again. */
  initial?: RunWithReport | null;
  intervalMs?: number;
  /** Every live run that was read. */
  onRun?: (run: RunWithReport) => void;
  /** Once, when the run ends. */
  onEnded?: (end: RunEnd) => void;
}

export interface FollowedRun {
  /** The run as last read; null before the first answer. */
  run: RunWithReport | null;
  end: RunEnd | null;
  /** Show `ConnectionNotice`. */
  failing: boolean;
  /** When `run` was read, in milliseconds. */
  lastSuccessAt: number | null;
  /** Reads the run now. Never rejects: the next poll tries again. */
  check: () => Promise<void>;
  /** A run read elsewhere, such as the answer of a cancel. */
  take: (run: RunWithReport) => void;
}

/** One run for the life of the component: give it `key={runId}`. */
export function useFollowRun(runId: string, { initial = null, intervalMs = RUN_POLL_MS, onRun, onEnded }: FollowRunOptions = {}): FollowedRun {
  const canOpenProviders = useCanOpenLlmProviders();
  const [run, setRun] = useState(initial);
  const [end, setEnd] = useState<RunEnd | null>(() => (initial ? endOfRun(initial, canOpenProviders) : null));
  /** The run ended, or the view was left: whatever arrives now is too late. */
  const over = useRef(end !== null);
  const endedAtStart = useRef(end !== null);
  const callbacks = useRef({ onRun, onEnded });
  callbacks.current = { onRun, onEnded };

  useEffect(() => {
    over.current = endedAtStart.current;
    return () => {
      over.current = true;
    };
  }, []);

  const finish = useCallback((e: RunEnd) => {
    if (over.current) return;
    over.current = true;
    setEnd(e);
    callbacks.current.onEnded?.(e);
  }, []);

  const take = useCallback(
    (next: RunWithReport) => {
      if (over.current) return;
      setRun(next);
      const e = endOfRun(next, canOpenProviders);
      if (e) finish(e);
      else if (isRunLive(next.status)) callbacks.current.onRun?.(next);
    },
    [finish, canOpenProviders],
  );

  const read = useCallback(async () => {
    if (over.current) return;
    try {
      take(await getRun(runId));
    } catch (err) {
      if (!hasErrorStatus(err, 404)) throw err;
      finish(GONE);
    }
  }, [runId, take, finish]);

  const { failing, lastSuccessAt } = usePolling(read, { active: end === null, intervalMs });
  const check = useCallback(() => read().catch(() => undefined), [read]);
  return { run, end, failing, lastSuccessAt, check, take };
}
