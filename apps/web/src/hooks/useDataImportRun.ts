/**
 * Follows one import run until it ends (#823). The run starts on the server
 * when it is created; the page only asks `GET /data-imports/runs/:runId` again.
 */
import { useCallback, useEffect, useRef, useState } from 'react';
import type { DataImportRun, DataImportRunStatus } from '../types';
import { cancelDataImportRun, createDataImportRun, getDataImport, getDataImportRun } from '../services/api';
import { hasErrorCode, hasErrorStatus } from '../services/errorCodes';
import { gotNoAnswer } from '../services/http';
import { usePolling } from './usePolling';

const RUN_IN_PROGRESS = 'IMPORT_RUN_IN_PROGRESS';
const RUN_NOT_LIVE = 'IMPORT_RUN_NOT_LIVE';

const LIVE: readonly DataImportRunStatus[] = ['pending', 'parsing', 'converting', 'uploading', 'connecting'];

export interface UseDataImportRunOptions {
  /** The run ended, or was deleted: read the import again. */
  onEnded?: () => void;
}

export interface UseDataImportRunResult {
  /** The run followed last, as last read; it stays after its end. */
  run: DataImportRun | null;
  isLive: boolean;
  /** Several polls in a row failed. The import itself has not. */
  connectionLost: boolean;
  /** When `run` was last read, while it is live. */
  lastSuccessAt: number | null;
  /** The request to create a run is on its way. */
  isStarting: boolean;
  cancelError: string | null;
  isCancelling: boolean;
  /** Creates a run and follows it, or follows the one that is already live. Rejects when there is neither. */
  start: (importId: string) => Promise<void>;
  /** Shows a run, and follows it until it ends. */
  follow: (run: DataImportRun) => void;
  cancel: () => Promise<void>;
}

export function useDataImportRun({ onEnded }: UseDataImportRunOptions = {}): UseDataImportRunResult {
  const [run, setRun] = useState<DataImportRun | null>(null);
  const [isLive, setIsLive] = useState(false);
  const [isStarting, setIsStarting] = useState(false);
  const [cancelError, setCancelError] = useState<string | null>(null);
  const [isCancelling, setIsCancelling] = useState(false);

  /** The live run being followed; an answer about any other one is late and ignored. */
  const followed = useRef<string | null>(null);
  const latestOnEnded = useRef(onEnded);
  latestOnEnded.current = onEnded;

  useEffect(
    () => () => {
      followed.current = null;
    },
    [],
  );

  const end = useCallback(() => {
    followed.current = null;
    setIsLive(false);
    latestOnEnded.current?.();
  }, []);

  /** Shows what was read, and stops following a run that ended. */
  const apply = useCallback(
    (next: DataImportRun) => {
      if (followed.current !== next.id) return;
      setRun(next);
      if (!LIVE.includes(next.status)) end();
    },
    [end],
  );

  /** Rejects when the run could not be read. */
  const read = useCallback(
    async (runId: string) => {
      try {
        apply(await getDataImportRun(runId));
      } catch (err) {
        if (!hasErrorStatus(err, 404)) throw err;
        // Deleted; a newer run of the import does that
        if (followed.current === runId) {
          setRun(null);
          end();
        }
      }
    },
    [apply, end],
  );

  const { failing, lastSuccessAt } = usePolling(() => (followed.current ? read(followed.current) : undefined), { active: isLive });

  const follow = useCallback((next: DataImportRun) => {
    const live = LIVE.includes(next.status);
    // An ended run read late never replaces the live one
    if (followed.current === next.id || (followed.current && !live)) return;
    followed.current = live ? next.id : null;
    setRun(next);
    setCancelError(null);
    setIsLive(live);
  }, []);

  const start = useCallback(
    async (importId: string) => {
      setIsStarting(true);
      try {
        follow(await createDataImportRun(importId));
      } catch (err) {
        // With no answer the run may have been created all the same
        if (!hasErrorCode(err, RUN_IN_PROGRESS) && !gotNoAnswer(err)) throw err;
        const live = await getDataImport(importId).then(
          (dataImport) => dataImport.liveRun,
          () => null,
        );
        if (!live) throw err;
        follow(live);
      } finally {
        setIsStarting(false);
      }
    },
    [follow],
  );

  const cancel = useCallback(async () => {
    const runId = followed.current;
    if (!runId) return;
    setIsCancelling(true);
    setCancelError(null);
    try {
      apply(await cancelDataImportRun(runId));
    } catch (err) {
      // It ended before the click: show how
      if (hasErrorCode(err, RUN_NOT_LIVE)) await read(runId).catch(() => undefined);
      else setCancelError(err instanceof Error ? err.message : 'The import could not be cancelled.');
    } finally {
      setIsCancelling(false);
    }
  }, [apply, read]);

  return { run, isLive, connectionLost: failing, lastSuccessAt, isStarting, cancelError, isCancelling, start, follow, cancel };
}
