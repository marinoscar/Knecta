/**
 * Let waiting requests, timers and I/O run before more synchronous work.
 * Long work on a large model awaits this between its phases (#692).
 */
export function yieldToEventLoop(): Promise<void> {
  return new Promise((resolve) => setImmediate(resolve));
}

/**
 * Synchronous work written as a generator, so one implementation serves both
 * a caller that wants the result at once (`runToEnd`) and one that must not
 * hold the main thread (`runYielding`, #712). Each `yield` is a point where
 * the work may pause; what is yielded is ignored.
 */
export type Steps<T> = Generator<void, T, void>;

/** Run the steps without a pause. */
export function runToEnd<T>(steps: Steps<T>): T {
  for (;;) {
    const step = steps.next();
    if (step.done) return step.value;
  }
}

/** Run the steps, letting other work run whenever `sliceMs` have passed since the last pause. */
export async function runYielding<T>(steps: Steps<T>, sliceMs = 25): Promise<T> {
  let since = performance.now();
  for (;;) {
    const step = steps.next();
    if (step.done) return step.value;
    if (performance.now() - since >= sliceMs) {
      await yieldToEventLoop();
      since = performance.now();
    }
  }
}
