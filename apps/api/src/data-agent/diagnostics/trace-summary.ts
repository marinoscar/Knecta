import type { DiagnosticTraceSummary } from './types';

/** What a collected trace (or a stored `llm_traces` row) offers. */
export interface TraceLike {
  phase: string;
  stepId?: number | null;
  durationMs?: number | null;
  /** Requests made for the call when more than one (collected traces). */
  attempts?: number | null;
  streamFallback?: string | null;
  /** The stored purpose: a row carries `[stream_fallback=... attempts=N]` (`tracePurposeForRow`). */
  purpose?: string | null;
  error?: string | null;
  /** Collected traces: why the last attempt was stopped, when the call failed on it (DA6.2). */
  timeout?: string | null;
  /** Collected traces: attempts stopped because the reply went on with blank text only (DA6.2). */
  degenerateOutput?: number | null;
}

const STREAM_FALLBACK_MARK = /\[[^\]]*\bstream_fallback=(not_streamed|stream_error)\b[^\]]*\]/;
const ATTEMPTS_MARK = /\[[^\]]*\battempts=(\d{1,3})\b[^\]]*\]/;
/** The marks `tracePurposeForRow` appends. */
const PURPOSE_MARKS = / \[[^\]]*\]$/;
/** A reply of the SQL Builder that was valid and sent back by a check: not a call asked again for its form. */
const SENT_BACK = /_(?:join_check|requirements|placeholder|parts)_retry$/;

/**
 * The parts of model calls `deriveSignals` reads: phase, step, duration,
 * attempts, the streaming fallback, whether the call failed or was stopped,
 * and whether it is a node's second try. No prompt, reply, purpose or error
 * text is copied. A stored row does not say that its call was stopped; the
 * run's `llm_timeout` activity events do.
 */
export function summarizeTraces(traces: readonly TraceLike[] | null | undefined): DiagnosticTraceSummary[] {
  const out: DiagnosticTraceSummary[] = [];
  for (const t of traces ?? []) {
    if (!t || typeof t.phase !== 'string') continue;
    const purpose = typeof t.purpose === 'string' ? t.purpose : '';
    const fallback =
      t.streamFallback === 'not_streamed' || t.streamFallback === 'stream_error'
        ? t.streamFallback
        : (STREAM_FALLBACK_MARK.exec(purpose)?.[1] as 'not_streamed' | 'stream_error' | undefined);
    const attempts =
      typeof t.attempts === 'number' && t.attempts > 1
        ? t.attempts
        : Number(ATTEMPTS_MARK.exec(purpose)?.[1] ?? 0);
    const failed = typeof t.error === 'string' && t.error.length > 0;
    const plainPurpose = purpose.replace(PURPOSE_MARKS, '');
    out.push({
      phase: t.phase,
      ...(typeof t.stepId === 'number' ? { stepId: t.stepId } : {}),
      durationMs: typeof t.durationMs === 'number' && t.durationMs >= 0 ? t.durationMs : 0,
      ...(attempts > 1 ? { attempts } : {}),
      ...(fallback ? { streamFallback: fallback } : {}),
      ...(failed ? { failed: true } : {}),
      ...(t.timeout ? { timedOut: true } : {}),
      ...(typeof t.degenerateOutput === 'number' && t.degenerateOutput > 0 ? { degenerateOutput: t.degenerateOutput } : {}),
      ...(plainPurpose.endsWith('_retry') && !SENT_BACK.test(plainPurpose) ? { invalidOutputRetry: true } : {}),
    });
  }
  return out;
}
