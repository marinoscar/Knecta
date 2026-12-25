import { AsyncLocalStorage } from 'async_hooks';
import { setMaxListeners } from 'events';
import { GatewayTimeoutException } from '@nestjs/common';

/**
 * The time budget of a request that waits for a warehouse or a model (#828).
 *
 * The proxy cuts a request off after `PROXY_LIMIT_MS` with an answer that says
 * nothing. A budgeted route (`@RequestBudget()`) ends before that by itself:
 * at the budget it answers 504 `REQUEST_TIMED_OUT`, its statements are
 * cancelled on the warehouse, and its writes are refused.
 *
 * The rule for writes: a 504 is never sent while a write goes on unseen. Every
 * write of a budgeted route goes through `commitWithinBudget`. It does not
 * start once the budget has ended (the 504 is out and says nothing was
 * changed), and once it has started no 504 is sent: the route answers with
 * what it saved.
 *
 * The budget follows the request through `AsyncLocalStorage`, so the drivers,
 * the session pool and the model calls find it without a parameter. Work that
 * serves more than this request (a shared catalog read, a pooled session being
 * opened, a projection refresh) runs `outsideRequestBudget`.
 */
export const REQUEST_BUDGET_MS = 50_000;

/** `proxy_read_timeout` of `/api` in infra/nginx/nginx.conf and infra/deploy/knecta.conf. */
export const PROXY_LIMIT_MS = 65_000;

/** What a write that started within the budget has at most, counted from the start of the request: the answer still passes the proxy. */
const WRITE_LIMIT_MS = PROXY_LIMIT_MS - 3_000;

/** Longest time limit of one statement in a blocking route: it ends, and says why, before the budget does. */
export const BLOCKING_STATEMENT_TIMEOUT_SECONDS = 45;

export const REQUEST_TIMED_OUT = 'REQUEST_TIMED_OUT';

export class RequestTimedOutException extends GatewayTimeoutException {
  constructor() {
    super({
      code: REQUEST_TIMED_OUT,
      message: 'The request took too long and was stopped. Nothing was changed. Try again, with less at once if you can.',
    });
  }
}

interface Budget {
  startedAt: number;
  endsAt: number;
  /** Aborted when the budget ends; the reason is a `RequestTimedOutException`. */
  readonly controller: AbortController;
  /** Writes that are running or done: from the first one on, no 504 is sent. */
  commits: number;
  /** The handler is done. What it left running in the background has no budget. */
  settled: boolean;
  end: () => void;
}

const storage = new AsyncLocalStorage<Budget>();

function current(): Budget | undefined {
  const budget = storage.getStore();
  return budget && !budget.settled ? budget : undefined;
}

/**
 * Runs a request handler with a budget: its result, or a
 * `RequestTimedOutException` as soon as the budget ends without a write. The
 * handler then still unwinds in the background, where its statements are
 * cancelled and its writes refused; how it ends is of no interest any more.
 */
export function runWithRequestBudget<T>(limitMs: number, handler: () => Promise<T>): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const controller = new AbortController();
    // One listener per open session and model call: many are no leak
    setMaxListeners(0, controller.signal);
    const startedAt = Date.now();
    const budget: Budget = {
      startedAt,
      endsAt: startedAt + limitMs,
      controller,
      commits: 0,
      settled: false,
      end: () => {
        if (budget.settled || budget.commits > 0 || controller.signal.aborted) return;
        const timedOut = new RequestTimedOutException();
        // Before the abort, whose consequences also reject the handler
        reject(timedOut);
        controller.abort(timedOut);
      },
    };
    const timer = setTimeout(budget.end, limitMs);
    storage.run(budget, async () => handler()).then(resolve, reject).finally(() => {
      budget.settled = true;
      clearTimeout(timer);
    });
  });
}

/** Runs work that serves more than the request, or outlives it: the end of the budget does not touch it. */
export function outsideRequestBudget<T>(work: () => T): T {
  return storage.exit(work);
}

/** The signal that aborts when the budget of the running request ends; undefined without a budget. */
export function requestBudgetSignal(): AbortSignal | undefined {
  return current()?.controller.signal;
}

/** Throws the 504 when the budget of the running request has ended, so that nothing new is started. */
export function throwIfBudgetEnded(): void {
  requestBudgetSignal()?.throwIfAborted();
}

/**
 * Calls `stop` when the budget of the running request ends. The function given
 * back takes it off again; undefined without a budget, when nothing is registered.
 */
export function onBudgetEnd(stop: () => void): (() => void) | undefined {
  const signal = requestBudgetSignal();
  if (!signal) return undefined;
  if (signal.aborted) {
    stop();
    return undefined;
  }
  signal.addEventListener('abort', stop, { once: true });
  return () => signal.removeEventListener('abort', stop);
}

/**
 * A write of the running request. Refused with the 504 once the budget has
 * ended. From its start on the request is answered with its own result,
 * however long it takes; a write that throws was rolled back and no longer counts.
 */
export async function commitWithinBudget<T>(write: () => Promise<T>): Promise<T> {
  const budget = current();
  if (!budget) return write();
  if (Date.now() >= budget.endsAt && budget.commits === 0) budget.end();
  budget.controller.signal.throwIfAborted();
  budget.commits++;
  try {
    return await write();
  } catch (error) {
    budget.commits--;
    if (Date.now() >= budget.endsAt) budget.end();
    throw error;
  }
}

/**
 * The limits of a write transaction: the given ones, shortened in a budgeted
 * request so that a write that takes too long is rolled back, and says so,
 * before the proxy gives up on it.
 */
export function transactionLimits(limits: { maxWait: number; timeout: number }): { maxWait: number; timeout: number } {
  const budget = current();
  if (!budget) return limits;
  const left = Math.max(4_000, budget.startedAt + WRITE_LIMIT_MS - Date.now());
  const maxWait = Math.min(limits.maxWait, Math.floor(left / 4));
  return { maxWait, timeout: Math.min(limits.timeout, left - maxWait) };
}

/**
 * Waits for work that goes on without the request (started
 * `outsideRequestBudget`) at most until the budget ends, or `reserveMs` before
 * that for a request that still has something to do.
 */
export async function waitWithinBudget(work: Promise<unknown>, reserveMs = 0): Promise<void> {
  const budget = current();
  if (!budget) {
    await work;
    return;
  }
  let timer: NodeJS.Timeout | undefined;
  const over = new Promise<void>((resolve) => {
    timer = setTimeout(resolve, Math.max(0, budget.endsAt - reserveMs - Date.now()));
  });
  try {
    await Promise.race([work, over]);
  } finally {
    clearTimeout(timer);
    work.catch(() => undefined); // it can still fail when nobody waits any more
  }
}

/**
 * The time limit of one statement: the setting in the background, at most
 * `BLOCKING_STATEMENT_TIMEOUT_SECONDS` in a budgeted request.
 */
export function statementTimeoutSeconds(setting: number): number {
  return current() ? Math.min(setting, BLOCKING_STATEMENT_TIMEOUT_SECONDS) : setting;
}

/**
 * The extra argument of a model call (`llm.invoke(messages, ...budgetCallOptions())`):
 * the signal that stops it with the request, and nothing in the background.
 * Throws the 504 when the budget has ended.
 */
export function budgetCallOptions(): [] | [{ signal: AbortSignal }] {
  throwIfBudgetEnded();
  const signal = requestBudgetSignal();
  return signal ? [{ signal }] : [];
}
