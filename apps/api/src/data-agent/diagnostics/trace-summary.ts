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
}

const STREAM_FALLBACK_MARK = /\[[^\]]*\bstream_fallback=(not_streamed|stream_error)\b[^\]]*\]/;
const ATTEMPTS_MARK = /\[[^\]]*\battempts=(\d{1,3})\b[^\]]*\]/;

/**
 * The parts of model calls `deriveSignals` reads: phase, step, duration,
 * attempts, the streaming fallback and whether the call failed or timed out.
 * No prompt, reply, purpose or error text is copied.
 *
 * `timeoutMessage` gives the exact text a time-limit failure records for a
 * phase (`llmTimeoutMessage(phase, limitMs)`); a call whose error equals it
 * timed out. Without it no call is marked `timedOut`.
 */
export function summarizeTraces(
  traces: readonly TraceLike[] | null | undefined,
  options: { timeoutMessage?: (phase: string) => string | null } = {},
): DiagnosticTraceSummary[] {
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
    const timeoutText = failed ? options.timeoutMessage?.(t.phase) : null;
    out.push({
      phase: t.phase,
      ...(typeof t.stepId === 'number' ? { stepId: t.stepId } : {}),
      durationMs: typeof t.durationMs === 'number' && t.durationMs >= 0 ? t.durationMs : 0,
      ...(attempts > 1 ? { attempts } : {}),
      ...(fallback ? { streamFallback: fallback } : {}),
      ...(failed ? { failed: true } : {}),
      ...(timeoutText && t.error === timeoutText ? { timedOut: true } : {}),
    });
  }
  return out;
}
