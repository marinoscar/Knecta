/**
 * The size of a context draft against the model's window (#643). It asks
 * `POST /semantic-models/context/measure` when typing rests, one request at a
 * time, and never blocks when it cannot know.
 */
import { useCallback, useEffect, useRef, useState } from 'react';
import { ApiError } from '../../../services/api';
import { contextSizeMessage, measureContext, retryAfterSeconds, type ContextMeasure } from '../../../services/semanticModelSuggestions';
import type { ContextDraft } from './contextDraft';

/** Typing rests this long before the context is sent to be measured; a large one waits longer. */
export const MEASURE_DELAY_MS = 800;
const LARGE_MEASURE_DELAY_MS = 2000;
const LARGE_CHARACTERS = 200_000;
/** After a 429 that does not say how long. */
const DEFAULT_RETRY_SECONDS = 30;

/** The tables of the run to be started, for the per-run figures. */
export interface MeasureScope {
  tables: number;
  columns: number;
}

export interface ContextSize {
  /** `empty`: nothing written. `failed`: not known, `error` says why. */
  status: 'empty' | 'measuring' | 'measured' | 'failed';
  /** The last answer; while `measuring` it is about an earlier text. */
  measure: ContextMeasure | null;
  error: string | null;
}

export interface ContextMeter extends ContextSize {
  /** The context alone is larger than a model of the run reads in one call. */
  over: boolean;
  /** Measures what is written now, and answers once it is known (or cannot be). */
  settle: () => Promise<ContextSize>;
  /** Asks again after a failure. */
  retry: () => Promise<void>;
}

const EMPTY: ContextSize = { status: 'empty', measure: null, error: null };

function measureErrorMessage(err: unknown): string {
  const size = contextSizeMessage(err);
  if (size) return size;
  if (err instanceof ApiError) {
    if (err.status === 429) return 'Too many size checks in a short time. The size is checked again in a moment.';
    if (err.status === 400) return 'The context holds a character that cannot be stored (a NUL, or half of a character pair). Saving will be refused until it is removed.';
  }
  return 'The size of the context could not be checked. You can go on: the run checks it before it starts.';
}

export const isOver = (size: ContextSize) => size.measure?.fitsOneCall === false;

export function useContextMeasure(draft: ContextDraft, scope?: MeasureScope): ContextMeter {
  const scopeKey = scope ? `${scope.tables}/${scope.columns}` : '';
  const current = useRef({ draft, scope, scopeKey });
  current.current = { draft, scope, scopeKey };
  const keyNow = useCallback(() => `${current.current.draft.id}:${current.current.draft.version()}:${current.current.scopeKey}`, []);

  const known = draft.measured?.key === keyNow() ? draft.measured.measure : null;
  const [size, setSize] = useState<ContextSize>(known ? { status: 'measured', measure: known, error: null } : EMPTY);
  // What the last answer, good or bad, was about
  const settled = useRef<{ key: string; size: ContextSize } | null>(known ? { key: keyNow(), size } : null);
  const inFlight = useRef<Promise<void> | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout>>();
  const alive = useRef(true);

  const measureNow = useCallback((): Promise<void> => {
    if (inFlight.current) return inFlight.current;
    clearTimeout(timer.current);
    const { draft: d, scope: s } = current.current;
    const key = keyNow();
    const parts = d.parts();
    const settle = (next: ContextSize) => {
      settled.current = { key, size: next };
      if (alive.current) setSize(key === keyNow() ? next : { ...next, status: 'measuring', error: null });
    };
    if (parts.length === 0) {
      settle(EMPTY);
      return Promise.resolve();
    }
    setSize((v) => ({ status: 'measuring', measure: v.measure, error: null }));
    inFlight.current = measureContext({ parts, ...(s ?? {}) })
      .then((measure) => {
        inFlight.current = null;
        d.measured = { key, measure };
        settle({ status: 'measured', measure, error: null });
      })
      .catch((err: unknown) => {
        inFlight.current = null;
        settle({ status: 'failed', measure: null, error: measureErrorMessage(err) });
        if (err instanceof ApiError && err.status === 429) {
          const wait = (retryAfterSeconds(err) ?? DEFAULT_RETRY_SECONDS) * 1000;
          d.quietUntil = Date.now() + wait;
          clearTimeout(timer.current);
          if (alive.current) timer.current = setTimeout(() => void measureNow(), wait);
        }
      });
    return inFlight.current;
  }, [keyNow]);

  /** Until the answer is about what is written now. */
  const settle = useCallback(async (): Promise<ContextSize> => {
    while (settled.current?.key !== keyNow()) await measureNow();
    return settled.current.size;
  }, [keyNow, measureNow]);

  useEffect(() => {
    alive.current = true;
    const measureRested = (): void => {
      if (!alive.current || settled.current?.key === keyNow()) return;
      if (inFlight.current) {
        void inFlight.current.then(measureRested);
        return;
      }
      // An empty context sends nothing, so it need not wait
      const quiet = (draft.quietUntil ?? 0) - Date.now();
      if (quiet > 0 && draft.parts().length > 0) {
        setSize((v) => (v.status === 'empty' ? { ...v, status: 'measuring' } : v));
        clearTimeout(timer.current);
        timer.current = setTimeout(measureRested, quiet);
        return;
      }
      void measureNow();
    };
    const schedule = () => {
      clearTimeout(timer.current);
      // The same object while it stays "measuring", so a key stroke renders nothing
      setSize((v) => (v.status === 'measuring' ? v : { status: 'measuring', measure: v.measure, error: null }));
      const wait = draft.text().length > LARGE_CHARACTERS ? LARGE_MEASURE_DELAY_MS : MEASURE_DELAY_MS;
      timer.current = setTimeout(measureRested, wait);
    };
    measureRested();
    const unsubscribe = draft.subscribe(schedule);
    return () => {
      alive.current = false;
      clearTimeout(timer.current);
      unsubscribe();
    };
  }, [draft, scopeKey, keyNow, measureNow]);

  return { ...size, over: isOver(size), settle, retry: measureNow };
}
