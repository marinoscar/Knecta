import { AsyncLocalStorage } from 'async_hooks';

/**
 * The research sub-question the current async context runs (DA4.11; moved
 * here in DA5.1 so the tracer can read it without importing the research
 * stage). `research/budget.ts` re-exports these helpers.
 */
const subQuestionContext = new AsyncLocalStorage<{ subQuestionId: string }>();

/** Runs `fn` with `subQuestionId` as the current sub-question (read by `tagSubQuestionEvents`). */
export function runInSubQuestion<T>(subQuestionId: string, fn: () => Promise<T>): Promise<T> {
  return subQuestionContext.run({ subQuestionId }, fn);
}

/** The sub-question the current async context runs, or null. */
export function currentSubQuestionId(): string | null {
  return subQuestionContext.getStore()?.subQuestionId ?? null;
}

/** Runs `fn` synchronously as part of a sub-question (an event emitted outside its sub-run, DA5.1). */
export function runInSubQuestionSync<T>(subQuestionId: string, fn: () => T): T {
  return subQuestionContext.run({ subQuestionId }, fn);
}
