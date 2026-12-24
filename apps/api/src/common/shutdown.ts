/**
 * What the API does before it ends on SIGTERM or SIGINT (#772). Nest's own
 * shutdown hooks stay off: they close the server, which waits for every open
 * SSE stream. No Nest import: `instrumentation.ts` loads this before anything else.
 *
 * `start:prod` runs node with `exec`: npm signals only the shell it starts, and
 * without `exec` that shell ends and node never hears of it.
 */

/** Longest wait for all the work together, well below the 10 s Docker gives a container. */
export const SHUTDOWN_TIMEOUT_MS = 3_000;

/** What a shell reports for a process that a signal ended; an exit works for process 1 too, which ignores a signal without a handler. */
const EXIT_CODES = { SIGTERM: 143, SIGINT: 130 } as const;
type StopSignal = keyof typeof EXIT_CODES;

const work: Array<() => Promise<unknown>> = [];
let sigtermExitCode: number = EXIT_CODES.SIGTERM;
let installed = false;
let stopping = false;

/**
 * Runs `task` when the process is told to stop, beside the others and once.
 * Then the process exits, also when a task failed or takes too long.
 * `exitCode` replaces that of SIGTERM.
 */
export function beforeExit(task: () => Promise<unknown>, options: { exitCode?: number } = {}): void {
  work.push(task);
  sigtermExitCode = options.exitCode ?? sigtermExitCode;
  if (installed) return;
  installed = true;
  for (const signal of Object.keys(EXIT_CODES) as StopSignal[]) process.on(signal, () => void stop(signal));
}

/** A second signal changes nothing: npm and a terminal can both send one. */
async function stop(signal: StopSignal): Promise<void> {
  if (stopping) return;
  stopping = true;
  const timeout = new Promise((resolve) => setTimeout(resolve, SHUTDOWN_TIMEOUT_MS));
  await Promise.race([Promise.allSettled(work.map(async (task) => task())), timeout]);
  process.exit(signal === 'SIGTERM' ? sigtermExitCode : EXIT_CODES[signal]);
}
