// The one way the web app follows work that runs in the background (epic
// #812, D3 and D6): ask the API again until the work ends. A failed poll is
// never the end of the work, so it only slows the next one down.
import { useCallback, useEffect, useRef, useState } from 'react';

/** How often a screen asks again while something runs. */
export const POLL_MS = 3000;
/** The longest wait after failures, unless the interval itself is longer. */
export const POLL_MAX_WAIT_MS = 15_000;
/** Failures in a row after which the screen says that the connection is lost. */
export const POLL_FAILING_AFTER = 3;

export interface PollingOptions {
  /** Something runs. False stops the polling and clears `failing`. */
  active: boolean;
  intervalMs?: number;
}

export interface PollingState {
  /** The last three polls or more failed: show `ConnectionNotice`. */
  failing: boolean;
  /**
   * When what is on screen was last read, in milliseconds: the last poll that
   * worked, or the start of the polling before that. Null while not active.
   */
  lastSuccessAt: number | null;
}

const IDLE: PollingState = { failing: false, lastSuccessAt: null };

/**
 * Calls `fn` every `intervalMs` while `active`, the next call only after the
 * one before it settled. `fn` keeps what is on screen and **rejects** when the
 * poll failed: the wait then doubles, up to 15 seconds, until one works. It
 * should handle a 404 itself and resolve when "not found" means finished; one
 * that it lets through counts as a failure like any other.
 *
 * Nothing is asked while the tab is hidden, and once at once when it shows again.
 */
export function usePolling(fn: () => unknown, { active, intervalMs = POLL_MS }: PollingOptions): PollingState {
  const [state, setState] = useState<PollingState>(IDLE);
  // The latest values, so a new `fn` on each render does not restart the timer.
  const latest = useRef({ fn, intervalMs });
  latest.current = { fn, intervalMs };

  const started = useRef(false);
  /** Raised when polling stops, so an answer that arrives later is not counted. */
  const round = useRef(0);
  const inFlight = useRef(false);
  /** The tab showed again during a call: ask once more as soon as it settles. */
  const due = useRef(false);
  const failures = useRef(0);
  const timer = useRef<ReturnType<typeof setTimeout>>();

  const call = useCallback(async () => {
    if (inFlight.current) return;
    clearTimeout(timer.current);
    inFlight.current = true;
    const mine = round.current;
    let worked = true;
    try {
      await latest.current.fn();
    } catch {
      worked = false;
    }
    inFlight.current = false;
    if (mine === round.current) {
      failures.current = worked ? 0 : failures.current + 1;
      if (worked) setState({ failing: false, lastSuccessAt: Date.now() });
      else if (failures.current === POLL_FAILING_AFTER) setState((s) => ({ ...s, failing: true }));
    }
    if (due.current) {
      due.current = false;
      void call();
    } else planRef.current();
  }, []);

  /** Sets the timer of the next call, in place of the one that is set. */
  const plan = useCallback(() => {
    clearTimeout(timer.current);
    if (!started.current || inFlight.current || document.hidden) return;
    const interval = latest.current.intervalMs;
    const wait = Math.min(interval * 2 ** failures.current, Math.max(interval, POLL_MAX_WAIT_MS));
    timer.current = setTimeout(() => void call(), wait);
  }, [call]);
  const planRef = useRef(plan);

  useEffect(() => {
    if (!active) return undefined;
    started.current = true;
    failures.current = 0;
    setState({ failing: false, lastSuccessAt: Date.now() });
    const onVisibility = () => {
      due.current = !document.hidden && inFlight.current;
      if (document.hidden) clearTimeout(timer.current);
      else void call();
    };
    document.addEventListener('visibilitychange', onVisibility);
    return () => {
      started.current = false;
      due.current = false;
      round.current += 1;
      clearTimeout(timer.current);
      document.removeEventListener('visibilitychange', onVisibility);
      setState(IDLE);
    };
  }, [active, call]);

  // After the effect above, so it also sets the first timer; a new interval replaces the wait.
  useEffect(() => {
    if (active) plan();
  }, [active, intervalMs, plan]);

  return state;
}
