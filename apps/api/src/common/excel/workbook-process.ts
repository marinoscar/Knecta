/**
 * Writes and reads workbooks outside the API process (XL.2, #1259), each in a
 * process of its own with a bounded heap, as the import file reader does
 * (`data-imports/import-file-reader.service.ts`). At most two at a time, and at
 * most one for the work of one person.
 */
import { Injectable, Logger } from '@nestjs/common';
import { fork, type ChildProcess } from 'child_process';
import { extname, join } from 'path';
import { createConcurrencyLimiter } from '../../semantic-models/agent/utils/concurrency';
import { orAborted } from '../../semantic-models/catalog/catalog-listing';
import { outOfMemory, readerHeapMb, workerEnvironment } from '../utils/child-process';
import type { WorkbookReply, WorkbookRequest, WorkbookResults } from './workbook.worker';
import {
  MAX_FILE_BYTES,
  WorkbookError,
  type ReadWorkbook,
  type SheetSpec,
  type WorkbookErrorCode,
  type WorkbookInput,
} from './workbook.types';

const logger = new Logger('WorkbookProcess');

/** How long one process may work, not counting the wait for its turn. */
const LIMIT_MS = 60_000;

/** Compiled it is JavaScript; under jest and ts-node this file is TypeScript, and so is the worker. */
const EXTENSION = extname(__filename);
const WORKER_FILE = join(__dirname, `workbook.worker${EXTENSION}`);
const WORKER_ARGV = EXTENSION === '.ts' ? ['-r', 'ts-node/register/transpile-only'] : [];

/** Of the whole API process, however many services there are. */
const turn = createConcurrencyLimiter(2);

/** One person's work waits here, not in the line for the two processes (#1286); an entry lives while it has work. */
const owners = new Map<string, { turn: ReturnType<typeof createConcurrencyLimiter>; calls: number }>();

async function inTurnOf<T>(owner: string | undefined, work: () => Promise<T>): Promise<T> {
  if (owner === undefined) return turn(work);
  const own = owners.get(owner) ?? { turn: createConcurrencyLimiter(1), calls: 0 };
  owners.set(owner, own);
  own.calls++;
  try {
    return await own.turn(() => turn(work));
  } finally {
    if (--own.calls === 0) owners.delete(owner);
  }
}

/** The processes that work now. They end with the API. */
const running = new Set<ChildProcess>();
const killAll = () => running.forEach((child) => child.kill('SIGKILL'));

@Injectable()
export class WorkbookProcess {
  /** Not settings: only a test changes them. */
  limitMs = LIMIT_MS;
  heapMb = readerHeapMb();
  workerFile = WORKER_FILE;

  /**
   * `writeWorkbook` in a process of its own. Fails with a `WorkbookError`, or the
   * reason of `signal`. `owner`: the person the work is for.
   */
  async write(input: WorkbookInput, signal?: AbortSignal, owner?: string): Promise<Buffer> {
    const bytes = await this.run({ type: 'write', input }, signal, owner);
    return Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  }

  /** `readWorkbook` in a process of its own. Fails with a `WorkbookError`, or the reason of `signal`. */
  async read(bytes: Buffer, specs: SheetSpec[], signal?: AbortSignal, owner?: string): Promise<ReadWorkbook> {
    if (bytes.length > MAX_FILE_BYTES) throw new WorkbookError('workbook_too_large');
    return this.run({ type: 'read', bytes, specs }, signal, owner);
  }

  private run<R extends WorkbookRequest>(request: R, signal?: AbortSignal, owner?: string): Promise<WorkbookResults[R['type']]> {
    // `async`: a throw must reject, or the limiter loses the turn
    const work = inTurnOf(owner, async () => {
      signal?.throwIfAborted();
      return this.ask(request, signal);
    });
    // A caller that stops waiting for its turn does not wait for the others
    return signal ? orAborted(work, signal) : work;
  }

  /** One process, one question. It is gone when this settles. */
  private ask<R extends WorkbookRequest>(request: R, signal?: AbortSignal): Promise<WorkbookResults[R['type']]> {
    return new Promise((resolve, reject) => {
      const child = fork(this.workerFile, [], {
        env: workerEnvironment(),
        // Not the API's own flags (`--inspect`, `--max-old-space-size`)
        execArgv: [`--max-old-space-size=${this.heapMb}`, ...WORKER_ARGV],
        serialization: 'advanced',
        // An error could quote a value of the file
        stdio: ['ignore', 'ignore', 'ignore', 'ipc'],
      });
      if (running.size === 0) process.once('exit', killAll);
      running.add(child);

      let outcome: (() => void) | undefined;
      /** The first outcome counts; it is given once the process is gone. */
      const settle = (next: () => void) => {
        if (outcome) return;
        outcome = next;
        clearTimeout(timer);
        signal?.removeEventListener('abort', stop);
        child.kill('SIGKILL');
      };
      const fail = (code: WorkbookErrorCode) => settle(() => reject(new WorkbookError(code)));
      const stop = () => settle(() => reject(signal!.reason));
      const timer = setTimeout(() => fail('workbook_too_slow'), this.limitMs);
      signal?.addEventListener('abort', stop);

      const onEnd = (how: string, code: WorkbookErrorCode) => {
        if (!running.delete(child)) return;
        if (running.size === 0) process.off('exit', killAll);
        if (!outcome) {
          logger.error(`The process that works on a workbook ended (${how}): ${code}`);
          fail(code);
        }
        outcome!();
      };
      child.once('exit', (code, exitSignal) =>
        onEnd(exitSignal ?? `code ${code}`, outOfMemory(code, exitSignal) ? 'workbook_too_complex' : 'workbook_process_stopped'),
      );
      // It could not be started. Any other error is a message that did not arrive, because the process is ending
      child.on('error', (error: NodeJS.ErrnoException) => {
        if (child.pid === undefined) onEnd(error.code ?? 'not started', 'workbook_process_stopped');
      });
      child.on('message', (reply: WorkbookReply) => {
        if (reply.type === 'result') settle(() => resolve(reply.result as WorkbookResults[R['type']]));
        else fail(reply.code);
      });
      // A failure to send: the process is ending, and its end settles this
      child.send(request, () => undefined);
    });
  }
}
