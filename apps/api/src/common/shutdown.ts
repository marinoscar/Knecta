/**
 * What the API does before it ends on SIGTERM or SIGINT (#772). Nest's own
 * shutdown hooks stay off: they close the server, which waits for every open
 * SSE stream. No Nest import: `instrumentation.ts` loads this before anything else.
 *
 * With `SHUTDOWN_DRAIN_SECONDS` above 0 the process first waits, still serving
 * requests, for the answers it is writing (#1405). Without it, it does not.
 *
 * `start:prod` runs node with `exec`: npm signals only the shell it starts, and
 * without `exec` that shell ends and node never hears of it.
 */

/** Longest wait for all the work together, well below the 10 s Docker gives a container. */
export const SHUTDOWN_TIMEOUT_MS = 3_000;
/** A drain waits at least this long, so that a load balancer notices that `/ready` answers 503. */
export const MIN_DRAIN_MS = 10_000;
/** How often a drain looks whether the answers are written. */
export const DRAIN_POLL_MS = 250;

/** What a shell reports for a process that a signal ended; an exit works for process 1 too, which ignores a signal without a handler. */
const EXIT_CODES = { SIGTERM: 143, SIGINT: 130 } as const;
type StopSignal = keyof typeof EXIT_CODES;

export interface Drain {
  /** Longest wait; `drainLimitMs()`, above 0. Below `MIN_DRAIN_MS` it counts as that. */
  limitMs: number;
  /** Runs at the signal, beside the wait: whatever is not waited for is given back now. */
  atSignal: () => Promise<unknown>;
  /** How many things are still waited for. */
  pending: () => Promise<number>;
  log?: (message: string) => void;
}

const work: Array<() => Promise<unknown>> = [];
let drain: Drain | undefined;
let sigtermExitCode: number = EXIT_CODES.SIGTERM;
let installed = false;
let stopping = false;
let draining = false;

/** True from the stop signal on: nothing that starts by itself starts any more. */
export const isStopping = (): boolean => stopping;
/** True while the process drains: `/health/ready` answers 503. */
export const isDraining = (): boolean => draining;

/** `SHUTDOWN_DRAIN_SECONDS` in milliseconds; 0 when unset or not a whole number above 0. */
export function drainLimitMs(value: string | undefined = process.env.SHUTDOWN_DRAIN_SECONDS): number {
  const seconds = /^\d+$/.test(value?.trim() ?? '') ? Number(value) : 0;
  // A day: far above any answer, and safe for a timer
  return Math.min(seconds, 86_400) * 1000;
}

/**
 * Runs `task` when the process is told to stop, beside the others and once;
 * after the drain, when there is one. Then the process exits, also when a task
 * failed or takes too long. `exitCode` replaces that of SIGTERM.
 */
export function beforeExit(task: () => Promise<unknown>, options: { exitCode?: number } = {}): void {
  work.push(task);
  sigtermExitCode = options.exitCode ?? sigtermExitCode;
  install();
}

/** Makes the process wait, when it is told to stop, before it runs the tasks of `beforeExit`. */
export function drainBeforeExit(options: Drain): void {
  drain = options;
  install();
}

function install(): void {
  if (installed) return;
  installed = true;
  for (const signal of Object.keys(EXIT_CODES) as StopSignal[]) process.on(signal, () => void stop(signal));
}

/** A second signal changes nothing: npm and a terminal can both send one. */
async function stop(signal: StopSignal): Promise<void> {
  if (stopping) return;
  stopping = true;
  if (drain) await waitFor(drain);
  const timeout = new Promise((resolve) => setTimeout(resolve, SHUTDOWN_TIMEOUT_MS));
  await Promise.race([Promise.allSettled(work.map(async (task) => task())), timeout]);
  process.exit(signal === 'SIGTERM' ? sigtermExitCode : EXIT_CODES[signal]);
}

/** Until nothing is pending, at least `MIN_DRAIN_MS` and at most the limit. Never rejects. */
async function waitFor({ limitMs, atSignal, pending, log }: Drain): Promise<void> {
  draining = true;
  const started = Date.now();
  const limit = Math.max(limitMs, MIN_DRAIN_MS);
  log?.(`Stopping: waiting up to ${limit / 1000} s for the answers being written`);
  const giveBack = async (): Promise<void> => {
    try {
      await atSignal();
    } catch {
      log?.('Could not give back the background work at the signal');
    }
  };

  let over = false;
  let timer: NodeJS.Timeout | undefined;
  const deadline = new Promise<false>((resolve) => (timer = setTimeout(() => resolve(false), limit)));
  const quiet = async (): Promise<true> => {
    // Twice in a row: what ran after an answer (its audit row) gets a moment too
    let none = 0;
    while (!over) {
      await new Promise((resolve) => setTimeout(resolve, DRAIN_POLL_MS));
      if (Date.now() - started < MIN_DRAIN_MS - DRAIN_POLL_MS) continue;
      none = (await pending().catch(() => 1)) === 0 ? none + 1 : 0;
      if (none >= 2) break;
    }
    return true;
  };
  const all = async (): Promise<true> => {
    await Promise.all([giveBack(), quiet()]);
    return true;
  };
  const written = await Promise.race([all(), deadline]);
  over = true;
  clearTimeout(timer);
  const seconds = Math.round((Date.now() - started) / 1000);
  log?.(written ? `No answer is being written any more, after ${seconds} s` : `The limit is reached after ${seconds} s: ending what still runs`);
}
