import { useCallback, useEffect, useRef, useState } from 'react';
import { getMyBudget } from '../services/aiUsage';
import type { TokenBudget } from '../types/aiUsage';

/** Read this long after the reset, so that the new day has begun on the server too. */
const RESET_SLACK_MS = 1000;
/** Still `reached` although the reset has passed: this clock is ahead of the server's. */
const CLOCK_AHEAD_MS = 60_000;

export interface AiBudget {
  /** Null while it is not known: not read yet, or it could not be read. Nothing is shown or switched off then. */
  budget: TokenBudget | null;
  reached: boolean;
  /** Reads it again: an answer ended. */
  refresh: () => void;
  /** Knecta refused work with `TOKEN_BUDGET_EXCEEDED`; `details` are the error's. */
  refused: (details: unknown) => void;
}

/** The budget a refusal states, or null when it does not say, or is of a day that has passed. */
function fromRefusal(details: unknown): TokenBudget | null {
  const { limit, used, resetsAt } = (details ?? {}) as { limit?: unknown; used?: unknown; resetsAt?: unknown };
  if (typeof limit !== 'number' || typeof resetsAt !== 'string' || !(Date.parse(resetsAt) > Date.now())) return null;
  return { limit, source: 'default', used: typeof used === 'number' ? used : limit, remaining: 0, resetsAt, warnAtPercent: 100, state: 'reached' };
}

/**
 * The signed-in person's daily AI budget (#998): read when the page opens,
 * when it asks for it, and once when the count starts again. It is not polled.
 */
export function useAiBudget({ enabled = true }: { enabled?: boolean } = {}): AiBudget {
  const [budget, setBudget] = useState<TokenBudget | null>(null);
  const turn = useRef(0);
  /** What is shown comes from a refusal: a read that fails does not take it away. */
  const stated = useRef(false);

  const refresh = useCallback(() => {
    if (!enabled) return;
    const mine = ++turn.current;
    void Promise.resolve().then(getMyBudget).then(
      (now) => {
        if (mine !== turn.current) return;
        stated.current = false;
        setBudget(now ?? null);
      },
      () => {
        if (mine === turn.current && !stated.current) setBudget(null);
      },
    );
  }, [enabled]);

  const refused = useCallback(
    (details: unknown) => {
      const said = fromRefusal(details);
      if (said) {
        stated.current = true;
        setBudget(said);
      }
      refresh();
    },
    [refresh],
  );

  useEffect(() => {
    refresh();
    return () => {
      turn.current += 1;
      stated.current = false;
      setBudget(null);
    };
  }, [refresh]);

  useEffect(() => {
    if (!budget || budget.state === 'none') return undefined;
    const left = Date.parse(budget.resetsAt) - Date.now();
    if (Number.isNaN(left) || (left <= 0 && budget.state !== 'reached')) return undefined;
    const timer = setTimeout(
      () => {
        stated.current = false;
        refresh();
      },
      left > 0 ? left + RESET_SLACK_MS : CLOCK_AHEAD_MS,
    );
    return () => clearTimeout(timer);
  }, [budget, refresh]);

  return { budget, reached: budget?.state === 'reached', refresh, refused };
}
