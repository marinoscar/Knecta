import { Injectable, Logger } from '@nestjs/common';
import { totalmem } from 'os';
import { extname, join } from 'path';
import { setFlagsFromString } from 'v8';
import { Worker, type TransferListItem } from 'worker_threads';
import { PARQUET_BATCH_SIZE } from '../common/utils/duckdb-writer';
import { errorKind } from '../common/utils/error-kind';
import { createConcurrencyLimiter } from '../semantic-models/agent/utils/concurrency';
import type { SheetRange } from './data-imports.parser';
import type { CsvParseResult, ExcelParseResult, RangeConfig } from './data-imports.types';
import type { ImportFileReply, ImportFileRequest, ImportFileResults, ImportSource, ReadTable } from './import-file.worker';

/** The worker thread died: what the file needs is more than it may use, or it crashed. The API goes on. */
export class ImportFileReadError extends Error {
  constructor(readonly code: 'file_too_complex' | 'file_reader_stopped') {
    super(
      code === 'file_too_complex'
        ? 'This file needs more memory than Knecta may use to read it. Split it into smaller files and try again.'
        : 'Reading the file stopped unexpectedly. Try again.',
    );
  }
}

/** The tables of a file that a worker holds in memory. */
export interface OpenImportFile {
  tables: ReadTable[];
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

/** Compiled it is JavaScript; under jest and ts-node this file is TypeScript, and so is the worker. */
const EXTENSION = extname(__filename);
const WORKER_FILE = join(__dirname, `import-file.worker${EXTENSION}`);
const WORKER_ARGV = EXTENSION === '.ts' ? ['-r', 'ts-node/register/transpile-only'] : [];

/**
 * Reads import files outside the event loop (#823), in a worker thread per
 * file with a bounded heap. One reader for runs and one for previews at a time:
 * others wait, so that several large files do not add up, and a long import
 * does not hold up an upload.
 */
@Injectable()
export class ImportFileReader {
  private readonly previews = createConcurrencyLimiter(1);
  private readonly runs = createConcurrencyLimiter(1);

  /** The structure of an uploaded file. Takes `buffer` over: it is empty afterwards. */
  preview(buffer: Buffer, fileType: 'csv' | 'excel'): Promise<CsvParseResult | ExcelParseResult> {
    return this.previews(() => withThread(undefined, (thread) => thread.ask({ type: 'preview', bytes: transferable(buffer), fileType })));
  }

  /** The first rows of a sheet or of a range of it. Takes the bytes over, like `preview`. */
  previewRange(
    readBytes: () => Promise<Buffer>,
    options: { sheetName: string; range?: RangeConfig; hasHeader?: boolean; limit?: number },
  ): Promise<SheetRange> {
    return this.previews(async () => {
      const bytes = transferable(await readBytes());
      return withThread(undefined, (thread) => thread.ask({ type: 'range', bytes, ...options }));
    });
  }

  /**
   * Reads all tables of an import, and keeps them for `use`. The thread ends
   * with it, or at once when `signal` is aborted.
   */
  read<T>(
    readBytes: () => Promise<Buffer>,
    source: ImportSource,
    options: { signal: AbortSignal; onSheet: (done: number, total: number) => void },
    use: (file: OpenImportFile) => Promise<T>,
  ): Promise<T> {
    return this.runs(async () => {
      options.signal.throwIfAborted();
      const bytes = transferable(await readBytes());
      return withThread(options.signal, async (thread) => {
        const tables = await thread.ask({ type: 'load', bytes, source }, options.onSheet);
        return use({
          tables,
          async *rows(table) {
            for (let from = 0; from < tables[table].rowCount; from += PARQUET_BATCH_SIZE) {
              yield await thread.ask({ type: 'rows', table, from, count: PARQUET_BATCH_SIZE });
            }
          },
        });
      });
    });
  }
}

/** The bytes alone in their memory, so that it can move to the worker. A small buffer shares its memory with others. */
function transferable(buffer: Buffer): Uint8Array {
  const alone = buffer.buffer instanceof ArrayBuffer && buffer.byteLength === buffer.buffer.byteLength;
  return alone ? new Uint8Array(buffer.buffer) : new Uint8Array(buffer);
}

async function withThread<T>(signal: AbortSignal | undefined, work: (thread: ReaderThread) => Promise<T>): Promise<T> {
  const thread = new ReaderThread();
  // Whoever waits for the thread stops waiting, which ends it below
  const stop = () => thread.fail(signal!.reason);
  signal?.addEventListener('abort', stop);
  try {
    signal?.throwIfAborted();
    return await work(thread);
  } finally {
    signal?.removeEventListener('abort', stop);
    await thread.terminate();
  }
}

type Answer<R extends ImportFileRequest> = ImportFileResults[R['type']];

/** One worker thread; it is asked one thing at a time. */
class ReaderThread {
  private readonly worker: Worker;
  private waiting?: { resolve: (value: any) => void; reject: (error: unknown) => void; onSheet?: (done: number, total: number) => void };
  private ended?: Error;

  constructor() {
    // The heap flag of the process (NODE_OPTIONS in compose) would replace the
    // limit below. The heap of the API is set already: this changes nothing for it
    setFlagsFromString('--max-old-space-size=0');
    this.worker = new Worker(WORKER_FILE, {
      execArgv: WORKER_ARGV,
      // It needs none of the API's settings and secrets
      env: {},
      resourceLimits: { maxOldGenerationSizeMb: readerHeapMb() },
    });
    this.worker.on('message', (message: ImportFileReply) => {
      if (message.type === 'sheet') return this.waiting?.onSheet?.(message.done, message.total);
      const waiting = this.waiting;
      this.waiting = undefined;
      if (message.type === 'result') waiting?.resolve(message.result);
      else waiting?.reject(new Error(message.message));
    });
    this.worker.on('error', (error: NodeJS.ErrnoException) => {
      logger.error(`The thread that reads an import file died (${error.code ?? errorKind(error)})`);
      this.fail(new ImportFileReadError(error.code === 'ERR_WORKER_OUT_OF_MEMORY' ? 'file_too_complex' : 'file_reader_stopped'));
    });
    this.worker.on('exit', () => this.fail(new ImportFileReadError('file_reader_stopped')));
  }

  ask<R extends ImportFileRequest>(request: R, onSheet?: (done: number, total: number) => void): Promise<Answer<R>> {
    return new Promise((resolve, reject) => {
      if (this.ended) return reject(this.ended);
      this.waiting = { resolve, reject, onSheet };
      const move: TransferListItem[] = 'bytes' in request ? [request.bytes.buffer as ArrayBuffer] : [];
      this.worker.postMessage(request, move);
    });
  }

  /** It answers nothing any more. */
  fail(error: Error): void {
    this.ended ??= error;
    this.waiting?.reject(this.ended);
    this.waiting = undefined;
  }

  /** Stops it at once, also inside a long read. */
  async terminate(): Promise<void> {
    this.fail(new ImportFileReadError('file_reader_stopped'));
    await this.worker.terminate();
  }
}
