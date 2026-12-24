/**
 * Let waiting requests, timers and I/O run before more synchronous work.
 * Long work on a large model awaits this between its phases (#692).
 */
export function yieldToEventLoop(): Promise<void> {
  return new Promise((resolve) => setImmediate(resolve));
}
