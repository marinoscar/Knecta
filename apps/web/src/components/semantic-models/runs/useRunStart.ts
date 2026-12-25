/**
 * The request that starts a pending run, `POST /semantic-models/runs/:runId/stream`
 * (#816), and when to send it again. Only one request can claim a run, so asking
 * again for the same run starts no second one.
 */
import { useCallback, useRef, useState } from 'react';
import { api } from '../../../services/api';
import { ApiError, errorFromResponse, fetchWithSession, isTemporaryFailure } from '../../../services/http';
import type { RunWithReport } from '../../../services/semanticModelRuns';

/** Shorter than the time between two polls, so each poll may ask again, but not the read right after a failure. */
const ASK_AGAIN_AFTER_MS = 2000;

export interface RunStart {
  /** Why the API refused to start the run; null when it did not. */
  refusal: string | null;
  /** The open stream, or null when there is none: ask the run what happened. */
  request: (signal?: AbortSignal) => Promise<Response | null>;
  /** `run` never started, nobody was refused, and the last request is long enough ago. */
  shouldAskAgain: (run: RunWithReport) => boolean;
}

export function useRunStart(runId: string): RunStart {
  const [refusal, setRefusal] = useState<string | null>(null);
  /** The latest at once: a poll can answer before the next render. */
  const last = useRef({ at: 0, busy: false, refused: false });

  const request = useCallback(
    async (signal?: AbortSignal) => {
      last.current = { at: Date.now(), busy: true, refused: false };
      try {
        const response = await fetchWithSession(api, `/semantic-models/runs/${runId}/stream`, { method: 'POST', signal });
        if (!response.ok) throw await errorFromResponse(response);
        return response;
      } catch (err) {
        // A 409: the run already works. A 404: the next read finds out. A failure that can pass: the polls ask again
        if (!signal?.aborted && err instanceof ApiError && !isTemporaryFailure(err) && err.code !== 'RUN_ALREADY_EXECUTING' && err.status !== 404) {
          last.current.refused = true;
          setRefusal(`The run could not be started: ${err.message}`);
        }
        return null;
      } finally {
        last.current.busy = false;
      }
    },
    [runId],
  );

  const shouldAskAgain = useCallback((run: RunWithReport) => {
    const { at, busy, refused } = last.current;
    return run.status === 'pending' && !busy && !refused && Date.now() - at >= ASK_AGAIN_AFTER_MS;
  }, []);

  return { refusal, request, shouldAskAgain };
}
