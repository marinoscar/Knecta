/**
 * Reads files outside the API process (SCE.3, #1337), each in a process of its
 * own, as `common/excel/workbook-process.ts` does: with a bounded heap, a time
 * limit, and a limit of the memory it holds in all, because what a PDF unpacks
 * is not on the heap. At most two at a time, and at most one for the files of
 * one person.
 */
import { Injectable, Logger } from '@nestjs/common';
import { fork, type ChildProcess } from 'child_process';
import { writeFileSync } from 'fs';
import { readFile } from 'fs/promises';
import { extname, join } from 'path';
import { orAborted } from '../../semantic-models/catalog/catalog-listing';
import { readerHeapMb, workerEnvironment } from '../utils/child-process';
import { ProcessTurns } from '../utils/process-turns';
import { DocumentReadError, type DocumentReadCode, type ReadDocument } from './document.types';
import type { DocumentReply, DocumentRequest } from './document.worker';

const logger = new Logger('DocumentProcess');

/** How long one process may work, not counting the wait for its turn. */
const LIMIT_MS = 120_000;
const MAX_HEAP_MB = 1024;
/** What a process may hold beside its heap: the file, and what a page unpacks to. */
const BESIDE_HEAP_MB = 512;
const MEMORY_LOOK_MS = 250;

/** Compiled it is JavaScript; under jest and ts-node this file is TypeScript, and so is the worker. */
const EXTENSION = extname(__filename);
const WORKER_FILE = join(__dirname, `document.worker${EXTENSION}`);
const WORKER_ARGV = EXTENSION === '.ts' ? ['-r', 'ts-node/register/transpile-only'] : [];

/** Of the whole API process, however many services there are. */
const turns = new ProcessTurns(2);

/** The processes that work now. They end with the API. */
const running = new Set<ChildProcess>();
const killAll = () => running.forEach((child) => child.kill('SIGKILL'));

/** The memory a process holds, in MB; null where the system does not say (not Linux), or once it is gone. */
async function memoryMb(pid: number): Promise<number | null> {
  const status = await readFile(`/proc/${pid}/status`, 'utf8').catch(() => '');
  const kb = /^VmRSS:\s+(\d+) kB$/m.exec(status)?.[1];
  return kb === undefined ? null : Number(kb) / 1024;
}

/** When the container runs out of memory, the kernel is to end this process and not the API. */
function preferToKill(pid: number): void {
  try {
    writeFileSync(`/proc/${pid}/oom_score_adj`, '1000');
  } catch {
    // Not on Linux
  }
}

export interface ReadDocumentOptions {
  signal?: AbortSignal;
  /** The person the file is read for. */
  owner?: string;
  /** Its turn has come. */
  onStart?: () => void;
  /** A page of a PDF was read. */
  onPage?: (page: number, pages: number) => void;
}

@Injectable()
export class DocumentProcess {
  /** Not settings: only a test changes them. */
  limitMs = LIMIT_MS;
  heapMb = Math.min(MAX_HEAP_MB, readerHeapMb());
  memoryMb = this.heapMb + BESIDE_HEAP_MB;
  workerFile = WORKER_FILE;

  /** The text of the file at `request.path`. Fails with a `DocumentReadError`, or the reason of `signal`. */
  read(request: DocumentRequest, options: ReadDocumentOptions = {}): Promise<ReadDocument> {
    const { signal, owner, onStart } = options;
    // `async`: a throw must reject, or the limiter loses the turn
    const work = turns.run(owner, async () => {
      signal?.throwIfAborted();
      onStart?.();
      return this.ask(request, options);
    });
    // A caller that stops waiting for its turn does not wait for the others
    return orAborted(work, signal);
  }

  /** One process, one file. It is gone when this settles. */
  private ask(request: DocumentRequest, { signal, onPage }: ReadDocumentOptions): Promise<ReadDocument> {
    return new Promise((resolve, reject) => {
      const child = fork(this.workerFile, [], {
        env: workerEnvironment(),
        // Not the API's own flags (`--inspect`, `--max-old-space-size`). It can only read: no write, process, thread or native code
        execArgv: [`--max-old-space-size=${this.heapMb}`, '--permission', '--allow-fs-read=*', ...WORKER_ARGV],
        serialization: 'advanced',
        // An error could quote the file
        stdio: ['ignore', 'ignore', 'ignore', 'ipc'],
      });
      if (running.size === 0) process.once('exit', killAll);
      running.add(child);
      if (child.pid !== undefined) preferToKill(child.pid);

      let outcome: (() => void) | undefined;
      /** The first outcome counts; it is given once the process is gone. */
      const settle = (next: () => void) => {
        if (outcome) return;
        outcome = next;
        clearTimeout(timer);
        clearInterval(look);
        signal?.removeEventListener('abort', stop);
        child.kill('SIGKILL');
      };
      const fail = (code: DocumentReadCode, pages?: number | null) => settle(() => reject(new DocumentReadError(code, pages)));
      const stop = () => settle(() => reject(signal!.reason));
      const timer = setTimeout(() => fail('READ_TOO_SLOW'), this.limitMs);
      const look = setInterval(async () => {
        const held = child.pid === undefined ? null : await memoryMb(child.pid);
        if (held === null || held <= this.memoryMb || outcome) return;
        logger.error(`The process that reads a file held more than ${this.memoryMb} MB and was ended`);
        fail('READER_STOPPED');
      }, MEMORY_LOOK_MS);
      signal?.addEventListener('abort', stop);

      const onEnd = (how: string) => {
        if (!running.delete(child)) return;
        if (running.size === 0) process.off('exit', killAll);
        if (!outcome) {
          logger.error(`The process that reads a file ended (${how})`);
          fail('READER_STOPPED');
        }
        outcome!();
      };
      child.once('exit', (code, exitSignal) => onEnd(exitSignal ?? `code ${code}`));
      // It could not be started. Any other error is a message that did not arrive, because the process is ending
      child.on('error', (error: NodeJS.ErrnoException) => {
        if (child.pid === undefined) onEnd(error.code ?? 'not started');
      });
      child.on('message', (reply: DocumentReply) => {
        if (reply.type === 'page') {
          if (!outcome) onPage?.(reply.page, reply.pages);
        } else if (reply.type === 'result') settle(() => resolve(reply.result));
        else fail(reply.code, reply.pages);
      });
      // A failure to send: the process is ending, and its end settles this
      child.send(request, () => undefined);
    });
  }
}
