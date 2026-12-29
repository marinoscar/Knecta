/**
 * The size of a context draft against the model's window (#643). It asks
 * `POST /semantic-models/context/measure` when typing rests, one request at a
 * time, and never blocks when it cannot know.
 */
import { useCallback, useEffect, useRef, useState } from 'react';
import { ApiError } from '../../../services/api';
import { contextSizeMessage, measureContext, retryAfterSeconds, type ContextMeasure, type ContextPartInput } from '../../../services/semanticModelSuggestions';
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

/** The size of a context, with what the web knows of it. */
export interface SizedContext extends ContextMeasure {
  /** The typed text, in tokens: every step reads all of it, also of a large context (#1339). */
  notesTokens: number;
}

export interface ContextSize {
  /** `empty`: nothing written. `failed`: not known, `error` says why. */
  status: 'empty' | 'measuring' | 'measured' | 'failed';
  /** The last answer; while `measuring` it is about an earlier text. */
  measure: SizedContext | null;
  error: string | null;
}

export interface ContextMeter extends ContextSize {
  /** What every call must read is larger than one call may read. */
  over: boolean;
  /** Measures what is written now, and answers once it is known (or cannot be). */
  settle: () => Promise<ContextSize>;
  /** Asks again after a failure. */
  retry: () => Promise<void>;
}

const isEmpty = (draft: ContextDraft) => {
  const { parts, readCharacters } = draft.measurable();
  return parts.length === 0 && readCharacters === 0;
};

const EMPTY: ContextSize = { status: 'empty', measure: null, error: null };

/**
 * Names the parts a 400 is about by their titles, as the list of files does: its
 * paths (`parts.2.text`) count the parts sent. Null when it is about something else.
 */
function partProblems(err: ApiError, parts: readonly ContextPartInput[]): string | null {
  const fields = (err.details as { fields?: unknown } | undefined)?.fields;
  if (err.code !== 'BAD_REQUEST' || !Array.isArray(fields)) return null;
  const named = new Map<string, Set<string>>();
  for (const field of fields as { path?: unknown; message?: unknown }[]) {
    const part = parts[Number(/^parts\.(\d+)\./.exec(String(field?.path))?.[1])];
    if (!part || typeof field.message !== 'string') return null;
    const name = part.title || (part.kind !== 'text' ? 'File without a name' : 'Text without a name');
    named.set(field.message, (named.get(field.message) ?? new Set()).add(name));
  }
  return [...named].map(([message, names]) => `${[...names].join(', ')}: ${message}`).join(' ') || null;
}

function measureErrorMessage(err: unknown, parts: readonly ContextPartInput[]): string {
  const size = contextSizeMessage(err);
  if (size) return size;
  if (err instanceof ApiError) {
    if (err.status === 429) return 'Too many size checks in a short time. The size is checked again in a moment.';
    if (err.status === 400) {
      const problems = partProblems(err, parts);
      return problems ? `${problems} Saving will be refused until this is corrected.` : `The size of the context could not be checked. ${err.message}`;
    }
  }
  return 'The size of the context could not be checked. You can go on: the run checks it before it starts.';
}

/** `semanticModel.context.wholeShare` as the API ships it, for an API that does not answer `limits`. */
const WHOLE_SHARE = 0.25;

/**
 * Adds the files the API read: their length is known, and their text is never
 * sent back only to be counted. The same estimate as the API's.
 */
export function withReadFiles(measure: ContextMeasure, readCharacters: number): ContextMeasure {
  if (readCharacters === 0) return measure;
  const { modelWindowTokens: window, perRunCalls, mode, limits } = measure;
  const wholeTokens = limits?.wholeTokens ?? (window === null ? null : window * WHOLE_SHARE);
  const characters = measure.characters + readCharacters;
  const tokensEstimate = Math.ceil(characters / 4);
  return {
    ...measure,
    characters,
    tokensEstimate,
    share: window === null ? null : tokensEstimate / window,
    fitsOneCall: window !== null && tokensEstimate > window ? false : measure.fitsOneCall,
    // Of a large context a call reads no more than its room for it
    perRunTokensEstimate: perRunCalls === null ? null : perRunCalls * Math.min(tokensEstimate, limits?.callTokens ?? tokensEstimate),
    ...(mode === 'whole' && { mode: wholeTokens === null ? null : tokensEstimate > wholeTokens ? ('selected' as const) : mode }),
  };
}

/** A large context is read in parts, but the notes go whole into every call: the API refuses them over `callTokens` of a window it knows. */
export const areNotesOver = ({ mode, modelWindowTokens: window, notesTokens, limits }: SizedContext) =>
  limits ? limits.windowKnown && notesTokens > limits.callTokens : mode === 'selected' && window !== null && notesTokens > window;

/** Over the room of an assumed window: they may not fit, and nothing is refused before the model is asked. */
export const mayNotesBeOver = ({ notesTokens, limits }: SizedContext) => limits?.windowKnown === false && notesTokens > limits.callTokens;

export const isOver = ({ measure }: ContextSize) => measure !== null && (measure.limits || measure.mode === 'selected' ? areNotesOver(measure) : measure.fitsOneCall === false);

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
    const { parts, readCharacters } = d.measurable();
    const settle = (next: ContextSize) => {
      settled.current = { key, size: next };
      if (alive.current) setSize(key === keyNow() ? next : { ...next, status: 'measuring', error: null });
    };
    if (parts.length === 0 && readCharacters === 0) {
      settle(EMPTY);
      return Promise.resolve();
    }
    setSize((v) => ({ status: 'measuring', measure: v.measure, error: null }));
    inFlight.current = measureContext({ parts, ...(s ?? {}) })
      .then((answer) => {
        const typed = parts.reduce((sum, p) => sum + (p.kind === 'text' ? p.text.length : 0), 0);
        const measure: SizedContext = { ...withReadFiles(answer, readCharacters), notesTokens: Math.ceil(typed / 4) };
        inFlight.current = null;
        d.measured = { key, measure };
        settle({ status: 'measured', measure, error: null });
      })
      .catch((err: unknown) => {
        inFlight.current = null;
        settle({ status: 'failed', measure: null, error: measureErrorMessage(err, parts) });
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
      if (quiet > 0 && !isEmpty(draft)) {
        setSize((v) => (v.status === 'empty' ? { ...v, status: 'measuring' } : v));
        clearTimeout(timer.current);
        timer.current = setTimeout(measureRested, quiet);
        return;
      }
      void measureNow();
    };
    let asked = draft.version();
    const schedule = () => {
      // The progress of a file is no change of the text
      if (draft.version() === asked) return;
      asked = draft.version();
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
