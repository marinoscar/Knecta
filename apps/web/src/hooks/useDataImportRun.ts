/**
 * Follows one import run until it ends (#818). The run in PostgreSQL is what
 * the page shows: `GET /data-imports/runs/:runId` is polled the whole time.
 * The stream starts a waiting run and adds its event log; when it drops, the
 * import goes on and the polling alone follows it.
 */
import { useCallback, useEffect, useRef, useState } from 'react';
import type { DataImportRun, DataImportRunStatus, DataImportStreamEvent } from '../types';
import { api, cancelDataImportRun, createDataImportRun, getDataImportRun, getDataImportRuns } from '../services/api';
import { hasErrorCode, hasErrorStatus } from '../services/errorCodes';
import { errorFromResponse, fetchWithSession, gotNoAnswer, isTemporaryFailure, readBody } from '../services/http';
import { usePolling } from './usePolling';

const RUN_IN_PROGRESS = 'IMPORT_RUN_IN_PROGRESS';
const RUN_NOT_LIVE = 'IMPORT_RUN_NOT_LIVE';
const RUN_ALREADY_EXECUTING = 'IMPORT_RUN_ALREADY_EXECUTING';

const LIVE: readonly DataImportRunStatus[] = ['pending', 'parsing', 'converting', 'uploading', 'connecting'];

export const isImportRunLive = (status: DataImportRunStatus): boolean => LIVE.includes(status);

/** The live run in a list of the runs of an import, newest first. */
export const liveImportRun = (runs: DataImportRun[]): DataImportRun | null => runs.find((r) => isImportRunLive(r.status)) ?? null;

export interface UseDataImportRunOptions {
  /** False for a person who may only read imports: a waiting run is then followed, never started. */
  canStart?: boolean;
  /** The run ended, or was deleted: read the import again. */
  onEnded?: () => void;
}

export interface UseDataImportRunResult {
  /** The run followed last, as last read; it stays after its end. */
  run: DataImportRun | null;
  /** The event log of this page view; empty for a run that is only polled. */
  events: DataImportStreamEvent[];
  isLive: boolean;
  /** Several polls in a row failed. The import itself has not. */
  connectionLost: boolean;
  /** Why the run is still waiting: the server refused to start it. */
  startError: string | null;
  cancelError: string | null;
  isCancelling: boolean;
  /** Creates a run and follows it, or follows the one that is already live. Rejects when there is neither. */
  start: (importId: string) => Promise<void>;
  /** Follows a run until it ends. */
  follow: (run: DataImportRun) => void;
  /** Asks again to start a waiting run after `startError`. */
  retryStart: () => void;
  cancel: () => Promise<void>;
}

/** Calls `onEvent` for each event of an SSE response, until it ends. */
async function readEvents(response: Response, onEvent: (event: DataImportStreamEvent) => void): Promise<void> {
  const reader = response.body?.getReader();
  if (!reader) return;
  const decoder = new TextDecoder();
  let buffer = '';
  for (;;) {
    const { done, value } = await readBody(() => reader.read());
    if (done) return;
    buffer += decoder.decode(value, { stream: true });
    const lines = buffer.split('\n');
    buffer = lines.pop() ?? '';
    for (const line of lines) {
      if (!line.startsWith('data: ')) continue;
      try {
        onEvent(JSON.parse(line.slice(6)) as DataImportStreamEvent);
      } catch {
        // Not JSON: the log misses a line, the polling misses nothing
      }
    }
  }
}

export function useDataImportRun({ canStart = true, onEnded }: UseDataImportRunOptions = {}): UseDataImportRunResult {
  const [run, setRun] = useState<DataImportRun | null>(null);
  const [events, setEvents] = useState<DataImportStreamEvent[]>([]);
  const [isLive, setIsLive] = useState(false);
  const [startError, setStartError] = useState<string | null>(null);
  const [cancelError, setCancelError] = useState<string | null>(null);
  const [isCancelling, setIsCancelling] = useState(false);

  /** The run being followed; an answer about any other one is late and ignored. */
  const followed = useRef<string | null>(null);
  const stream = useRef<AbortController | null>(null);
  /** The server refused to start the run: do not ask again without the person. */
  const refused = useRef(false);
  const latest = useRef({ canStart, onEnded });
  latest.current = { canStart, onEnded };

  const closeStream = useCallback(() => {
    stream.current?.abort();
    stream.current = null;
  }, []);

  useEffect(
    () => () => {
      followed.current = null;
      closeStream();
    },
    [closeStream],
  );

  const end = useCallback(() => {
    followed.current = null;
    closeStream();
    setIsLive(false);
    latest.current.onEnded?.();
  }, [closeStream]);

  /** Shows what was read, and stops following a run that ended. */
  const apply = useCallback(
    (next: DataImportRun) => {
      if (followed.current !== next.id) return;
      setRun(next);
      if (next.status !== 'pending') setStartError(null);
      if (!isImportRunLive(next.status)) end();
    },
    [end],
  );

  /** Rejects when the run could not be read. */
  const read = useCallback(
    async (runId: string): Promise<DataImportRun | null> => {
      try {
        const next = await getDataImportRun(runId);
        apply(next);
        return next;
      } catch (err) {
        if (!hasErrorStatus(err, 404)) throw err;
        // Deleted; a newer run of the import does that
        if (followed.current === runId) {
          setRun(null);
          end();
        }
        return null;
      }
    },
    [apply, end],
  );

  const openStream = useCallback(
    async (runId: string) => {
      closeStream();
      const controller = new AbortController();
      stream.current = controller;
      refused.current = false;
      setStartError(null);
      const isCurrent = () => stream.current === controller;
      try {
        const response = await fetchWithSession(api, `/data-imports/runs/${runId}/stream`, {
          method: 'POST',
          signal: controller.signal,
          body: JSON.stringify({}),
        });
        if (!response.ok) throw await errorFromResponse(response);
        await readEvents(response, (event) => {
          if (isCurrent()) setEvents((prev) => [...prev, event]);
        });
      } catch (err) {
        // A connection that broke off is no answer about the run; a refusal is
        if (isCurrent() && !isTemporaryFailure(err)) {
          refused.current = true;
          if (!hasErrorCode(err, RUN_ALREADY_EXECUTING)) setStartError(err instanceof Error ? err.message : 'The import could not be started.');
        }
      }
      if (!isCurrent()) return;
      stream.current = null;
      // At once, so the end shows without waiting for a poll; a failure is left to the polling
      await read(runId).catch(() => undefined);
    },
    [closeStream, read],
  );

  const poll = async () => {
    const runId = followed.current;
    if (!runId) return;
    const next = await read(runId);
    // The request that starts the run may never have arrived
    if (next?.status === 'pending' && followed.current === runId && latest.current.canStart && !stream.current && !refused.current) {
      void openStream(runId);
    }
  };
  const { failing } = usePolling(poll, { active: isLive });

  const follow = useCallback(
    (next: DataImportRun) => {
      if (followed.current === next.id) return;
      closeStream();
      refused.current = false;
      setRun(next);
      setEvents([]);
      setStartError(null);
      setCancelError(null);
      const live = isImportRunLive(next.status);
      followed.current = live ? next.id : null;
      setIsLive(live);
      if (next.status === 'pending' && latest.current.canStart) void openStream(next.id);
    },
    [closeStream, openStream],
  );

  const start = useCallback(
    async (importId: string) => {
      let created: DataImportRun | null = null;
      try {
        created = await createDataImportRun(importId);
      } catch (err) {
        // With no answer the run may have been created all the same
        if (!hasErrorCode(err, RUN_IN_PROGRESS) && !gotNoAnswer(err)) throw err;
        const runs = await getDataImportRuns(importId).catch(() => null);
        created = runs && liveImportRun(runs.items);
        if (!created) throw err;
      }
      follow(created);
    },
    [follow],
  );

  const retryStart = useCallback(() => {
    if (followed.current) void openStream(followed.current);
  }, [openStream]);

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

  return { run, events, isLive, connectionLost: failing, startError, cancelError, isCancelling, start, follow, retryStart, cancel };
}
