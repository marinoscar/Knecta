import { JobClaimLostError } from './job-claim';

/** Waits between the three tries of a step that failed for a passing reason. */
export const RETRY_WAITS_MS = [2_000, 8_000] as const;

export interface StepRetry {
  /** Whether another try can help. */
  isPassing: (error: unknown) => boolean;
  /** What the step has done so far. */
  done: () => number;
  wait: (ms: number) => Promise<void>;
  onRetry: (error: unknown) => void;
}

/**
 * Three tries for a passing failure, with growing waits. A try that got
 * something done starts the count again: a long step may meet several of them.
 */
export async function withRetries<T>({ isPassing, done, wait, onRetry }: StepRetry, work: () => Promise<T>): Promise<T> {
  let failures = 0;
  for (;;) {
    const before = done();
    try {
      return await work();
    } catch (error) {
      if (error instanceof JobClaimLostError || !isPassing(error)) throw error;
      failures = done() > before ? 1 : failures + 1;
      if (failures > RETRY_WAITS_MS.length) throw error;
      onRetry(error);
      await wait(RETRY_WAITS_MS[failures - 1]);
    }
  }
}
