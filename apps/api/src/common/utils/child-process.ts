/**
 * What the processes that read or write untrusted files share: the import file
 * reader (`data-imports/`) and the workbook process (`common/excel/`).
 */
import { totalmem } from 'os';

const MB = 1024 * 1024;
const MIN_HEAP_MB = 512;
const MAX_HEAP_MB = 4096;
/** Two processes at most, beside the heap of the API and the DuckDB sessions. */
const SHARE_OF_MEMORY = 0.35;

/** The heap of one process, by the memory of the container (or the machine). */
export function readerHeapMb(total = totalmem(), container = process.constrainedMemory() ?? 0): number {
  const available = container > 0 ? Math.min(total, container) : total;
  return Math.min(MAX_HEAP_MB, Math.max(MIN_HEAP_MB, Math.floor((available * SHARE_OF_MEMORY) / MB)));
}

/** All such a process sees of the API's environment: no secret, and no `NODE_OPTIONS`, whose heap limit is the API's. */
const WORKER_ENVIRONMENT = ['TZ', 'LD_LIBRARY_PATH'];

export const workerEnvironment = (): Record<string, string> =>
  Object.fromEntries(
    WORKER_ENVIRONMENT.flatMap((name) => (process.env[name] === undefined ? [] : [[name, process.env[name] as string]])),
  );

/** Out of memory: V8 aborts, and the kernel kills. A SIGKILL of our own has its reason already. */
export const outOfMemory = (code: number | null, signal: NodeJS.Signals | null) =>
  signal === 'SIGABRT' || signal === 'SIGKILL' || code === 134 || code === 137;
