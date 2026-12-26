import { Injectable, Logger } from '@nestjs/common';
import { fork, type ChildProcess } from 'child_process';
import { totalmem } from 'os';
import { extname, join } from 'path';
import { PARQUET_BATCH_SIZE } from '../common/utils/duckdb-writer';
import { createConcurrencyLimiter } from '../semantic-models/agent/utils/concurrency';
import type { SheetRange } from './data-imports.parser';
import { orAborted } from '../semantic-models/catalog/catalog-listing';
import type { CsvParseResult, ExcelParseResult, ImportFileErrorCode, RangeConfig } from './data-imports.types';
import type { ImportFileReply, ImportFileRequest, ImportFileResults, ImportSource, ReadTables } from './import-file.worker';

const FILE_ERROR_MESSAGE: Record<ImportFileErrorCode, string> = {
  file_too_complex: 'This file is too large to read. Split it into smaller files and try again.',
  file_reader_stopped: 'Reading the file stopped unexpectedly. Try again.',
  file_read_too_slow: 'Looking into this file took too long. Import it without a preview, or split it into smaller files.',
  file_unreadable: 'This file could not be read. Check that it opens in a spreadsheet program, or save it as CSV, and upload it again.',
};

/** A file that could not be read, with a code to keep. */
export class ImportFileReadError extends Error {
  constructor(readonly code: ImportFileErrorCode, message = FILE_ERROR_MESSAGE[code]) {
    super(message);
  }
}

/** The tables of a file that a reader process holds in memory. */
export interface OpenImportFile extends ReadTables {
  /** The rows of a table, in batches for `writeParquetBatches`. */
  rows(table: number): AsyncIterable<Record<string, unknown>[]>;
}

const logger = new Logger('ImportFileReader');

const MB = 1024 * 1024;
const MIN_HEAP_MB = 512;
const MAX_HEAP_MB = 4096;
/** Two readers at most, beside the heap of the API and the DuckDB sessions. */
const SHARE_OF_MEMORY = 0.35;

/** The heap of one reader, by the memory of the container (or the machine). */
export function readerHeapMb(total = totalmem(), container = process.constrainedMemory() ?? 0): number {
  const available = container > 0 ? Math.min(total, container) : total;
  return Math.min(MAX_HEAP_MB, Math.max(MIN_HEAP_MB, Math.floor((available * SHARE_OF_MEMORY) / MB)));
}

/**
 * How long a person waits for a look into a file, their turn included. The
 * proxy ends a request after 60 seconds, and storing the file comes first.
 */
const LOOK_LIMIT_MS = 40_000;

/** `look`, or `file_read_too_slow` after the limit; `signal` ends it earlier. */
async function withinLimit<T>(signal: AbortSignal | undefined, look: (signal: AbortSignal) => Promise<T>): Promise<T> {
  const limit = new AbortController();
  const timer = setTimeout(() => limit.abort(new ImportFileReadError('file_read_too_slow')), LOOK_LIMIT_MS);
  const either = signal ? AbortSignal.any([signal, limit.signal]) : limit.signal;
  try {
    return await orAborted(look(either), either);
  } finally {
    clearTimeout(timer);
  }
}

/** How long the reader of a run may work on its file, so that a very slow one does not hold up the imports behind it (#948). */
const RUN_READ_LIMIT_MS = 30 * 60_000;
const RUN_TOO_SLOW_MESSAGE =
  `Reading this file took more than ${RUN_READ_LIMIT_MS / 60_000} minutes, so the import was stopped. Split it into smaller files and import each one.`;

/**
 * Adds up the time `reader` takes to answer, and kills it with
 * `file_read_too_slow` when that is over `limitMs`. The time between two
 * questions does not count: the API is writing the rows it got.
 */
function limitedAnswers(reader: ReaderProcess, limitMs: number) {
  let left = limitMs;
  return async <T>(answer: Promise<T>): Promise<T> => {
    const askedAt = performance.now();
    const timer = setTimeout(() => reader.kill(new ImportFileReadError('file_read_too_slow', RUN_TOO_SLOW_MESSAGE)), Math.max(0, left));
    try {
      return await answer;
    } finally {
      clearTimeout(timer);
      left -= performance.now() - askedAt;
    }
  };
}

/** Compiled it is JavaScript; under jest and ts-node this file is TypeScript, and so is the worker. */
const EXTENSION = extname(__filename);
const WORKER_FILE = join(__dirname, `import-file.worker${EXTENSION}`);
const WORKER_ARGV = EXTENSION === '.ts' ? ['-r', 'ts-node/register/transpile-only'] : [];

/** All a reader sees of the API's environment: no secret, and no `NODE_OPTIONS`, whose heap limit is the API's. */
const WORKER_ENVIRONMENT = ['TZ', 'LD_LIBRARY_PATH'];

/**
 * Reads import files outside the API process (#823), each in a process of its
 * own with a bounded heap. A worker thread is not enough: when one large
 * allocation fails there, V8 ends the whole process.
 *
 * One reader for runs and one for previews at a time: others wait, so that
 * several large files do not add up, and a long import does not hold up an
 * upload. An upload and a preview take 40 seconds at most, their turn included;
 * the reader of a run works 30 minutes at most, not counting its turn.
 */
@Injectable()
export class ImportFileReader {
  private readonly previews = createConcurrencyLimiter(1);
  private readonly runs = createConcurrencyLimiter(1);
  /** Not a setting: only a test changes it. */
  runReadLimitMs = RUN_READ_LIMIT_MS;

  /** The structure of the file at `path`. */
  preview(path: string, fileType: 'csv' | 'excel', signal?: AbortSignal): Promise<CsvParseResult | ExcelParseResult> {
    return withinLimit(signal, (within) =>
      this.previews(() => withReader(within, (reader) => reader.ask({ type: 'preview', path, fileType }))),
    );
  }

  /** The first rows of a sheet or of a range of it. `source` gives the path of the file once it is its turn. */
  previewRange(
    source: () => Promise<string>,
    options: { sheetName: string; range?: RangeConfig; hasHeader?: boolean; limit?: number },
    signal?: AbortSignal,
  ): Promise<SheetRange> {
    return withinLimit(signal, (within) =>
      this.previews(async () => {
        within.throwIfAborted();
        const path = await source();
        return withReader(within, (reader) => reader.ask({ type: 'range', path, ...options }));
      }),
    );
  }

  /**
   * Reads all tables of an import, and keeps them for `use`. The process ends
   * with it, or at once when `signal` is aborted or the reader worked too long.
   */
  read<T>(
    file: () => Promise<string>,
    source: ImportSource,
    options: { signal: AbortSignal; onSheet: (done: number, total: number) => void },
    use: (file: OpenImportFile) => Promise<T>,
  ): Promise<T> {
    return this.runs(async () => {
      options.signal.throwIfAborted();
      const path = await file();
      return withReader(options.signal, async (reader) => {
        const limited = limitedAnswers(reader, this.runReadLimitMs);
        const { tables, sheetsWithoutData } = await limited(reader.ask({ type: 'load', path, source }, options.onSheet));
        return use({
          tables,
          sheetsWithoutData,
          // The next batch is asked for once the one before is written, so none pile up on the channel
          async *rows(table) {
            for (let from = 0; from < tables[table].rowCount; from += PARQUET_BATCH_SIZE) {
              yield await limited(reader.ask({ type: 'rows', table, from, count: PARQUET_BATCH_SIZE }));
            }
          },
        });
      });
    });
  }
}

async function withReader<T>(signal: AbortSignal | undefined, work: (reader: ReaderProcess) => Promise<T>): Promise<T> {
  signal?.throwIfAborted();
  const reader = new ReaderProcess();
  // Whoever waits for the reader stops waiting, and it is gone at once, also when `work` goes on for a moment
  const stop = () => reader.kill(signal!.reason);
  signal?.addEventListener('abort', stop);
  try {
    return await work(reader);
  } finally {
    signal?.removeEventListener('abort', stop);
    await reader.close();
  }
}

/** The readers of this process. They end with it: one inside a long read does not see that the API is gone. */
const running = new Set<ChildProcess>();
const killAll = () => running.forEach((child) => child.kill('SIGKILL'));

/** Out of memory: V8 aborts, and the kernel kills. A SIGKILL of our own has its reason already. */
const outOfMemory = (code: number | null, signal: NodeJS.Signals | null) =>
  signal === 'SIGABRT' || signal === 'SIGKILL' || code === 134 || code === 137;

type Answer<R extends ImportFileRequest> = ImportFileResults[R['type']];

/** One reader process; it is asked one thing at a time. */
class ReaderProcess {
  private readonly child: ChildProcess;
  /** Resolves once the operating system has released the process. */
  private readonly gone: Promise<void>;
  private waiting?: { resolve: (value: any) => void; reject: (error: unknown) => void; onSheet?: (done: number, total: number) => void };
  /** Why it answers nothing any more. */
  private ended?: Error;

  constructor() {
    this.child = fork(WORKER_FILE, [], {
      env: Object.fromEntries(WORKER_ENVIRONMENT.flatMap((name) => (process.env[name] === undefined ? [] : [[name, process.env[name]]]))),
      // Not the API's own flags (`--inspect`, `--max-old-space-size`)
      execArgv: [`--max-old-space-size=${readerHeapMb()}`, ...WORKER_ARGV],
      // Keeps the dates of a sheet, which JSON does not
      serialization: 'advanced',
      // An error could quote a value of the file
      stdio: ['ignore', 'ignore', 'ignore', 'ipc'],
    });
    if (running.size === 0) process.once('exit', killAll);
    running.add(this.child);

    this.gone = new Promise((resolve) => {
      const onEnd = (how: string, code: ImportFileErrorCode) => {
        running.delete(this.child);
        if (running.size === 0) process.off('exit', killAll);
        if (!this.ended) logger.error(`The process that reads an import file ended (${how}): ${code}`);
        this.fail(new ImportFileReadError(code));
        resolve();
      };
      this.child.once('exit', (code, signal) =>
        onEnd(signal ?? `code ${code}`, outOfMemory(code, signal) ? 'file_too_complex' : 'file_reader_stopped'),
      );
      // It could not be started. Any other error is a message that did not arrive, because the process is ending
      this.child.on('error', (error: NodeJS.ErrnoException) => {
        if (this.child.pid === undefined) onEnd(error.code ?? 'not started', 'file_reader_stopped');
      });
    });
    this.child.on('message', (message: ImportFileReply) => {
      if (message.type === 'sheet') return this.waiting?.onSheet?.(message.done, message.total);
      const waiting = this.waiting;
      this.waiting = undefined;
      if (message.type === 'result') waiting?.resolve(message.result);
      else waiting?.reject(new Error(message.message));
    });
  }

  ask<R extends ImportFileRequest>(request: R, onSheet?: (done: number, total: number) => void): Promise<Answer<R>> {
    return new Promise((resolve, reject) => {
      if (this.ended) return reject(this.ended);
      this.waiting = { resolve, reject, onSheet };
      // A failure to send: the process is ending, and its end rejects this
      this.child.send(request, () => undefined);
    });
  }

  /** Ends the process now, also inside a long read, for `reason`. */
  kill(reason: Error): void {
    this.fail(reason);
    this.child.kill('SIGKILL');
  }

  /** Ends the process and waits until it is gone. */
  async close(): Promise<void> {
    this.kill(new ImportFileReadError('file_reader_stopped'));
    await this.gone;
  }

  private fail(error: Error): void {
    this.ended ??= error;
    this.waiting?.reject(this.ended);
    this.waiting = undefined;
  }
}
