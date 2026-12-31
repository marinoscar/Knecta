/**
 * Reads uploaded YAML or JSON documents outside the API process (OSL.8), in a
 * process of its own with a bounded heap and a time limit, as workbooks are
 * (`common/excel/workbook-process.ts`). At most two at a time, and at most one
 * for the work of one person. It logs nothing: a message could quote the file.
 */
import { Injectable } from '@nestjs/common';
import { fork, type ChildProcess } from 'child_process';
import { extname, join } from 'path';
import { orAborted } from '../../semantic-models/catalog/catalog-listing';
import { outOfMemory, readerHeapMb, workerEnvironment } from '../utils/child-process';
import { ProcessTurns } from '../utils/process-turns';
import type { StructuredReply } from './structured-file.worker';

export class StructuredFileError extends Error {
  constructor(readonly code: 'document_unreadable' | 'document_too_complex' | 'document_process_stopped' | 'document_too_slow') {
    super(`The documents could not be read: ${code}`);
    this.name = 'StructuredFileError';
  }
}

const LIMIT_MS = 60_000;

/** Compiled it is JavaScript; under jest and ts-node this file is TypeScript, and so is the worker. */
const EXTENSION = extname(__filename);
const WORKER_FILE = join(__dirname, `structured-file.worker${EXTENSION}`);
const WORKER_ARGV = EXTENSION === '.ts' ? ['-r', 'ts-node/register/transpile-only'] : [];

const turns = new ProcessTurns(2);
const running = new Set<ChildProcess>();
const killAll = () => running.forEach((child) => child.kill('SIGKILL'));

@Injectable()
export class StructuredFileProcess {
  /** Not settings: only a test changes them. */
  limitMs = LIMIT_MS;
  heapMb = readerHeapMb();

  /**
   * The parsed documents, in the order of the files. Fails with a
   * `StructuredFileError`, or the reason of `signal`. `formats` reads each file
   * strictly: `json` as JSON, `yaml` without turning a text into a date.
   */
  read(files: Buffer[], signal?: AbortSignal, owner?: string, formats?: ('yaml' | 'json')[]): Promise<unknown[]> {
    const work = turns.run(owner, async () => {
      signal?.throwIfAborted();
      return this.ask(files, signal, formats);
    });
    return signal ? orAborted(work, signal) : work;
  }

  private ask(files: Buffer[], signal?: AbortSignal, formats?: ('yaml' | 'json')[]): Promise<unknown[]> {
    return new Promise((resolve, reject) => {
      const child = fork(WORKER_FILE, [], {
        env: workerEnvironment(),
        execArgv: [`--max-old-space-size=${this.heapMb}`, ...WORKER_ARGV],
        serialization: 'advanced',
        stdio: ['ignore', 'ignore', 'ignore', 'ipc'],
      });
      if (running.size === 0) process.once('exit', killAll);
      running.add(child);

      let outcome: (() => void) | undefined;
      const settle = (next: () => void) => {
        if (outcome) return;
        outcome = next;
        clearTimeout(timer);
        signal?.removeEventListener('abort', stop);
        child.kill('SIGKILL');
      };
      const fail = (code: StructuredFileError['code']) => settle(() => reject(new StructuredFileError(code)));
      const stop = () => settle(() => reject(signal!.reason));
      const timer = setTimeout(() => fail('document_too_slow'), this.limitMs);
      signal?.addEventListener('abort', stop);

      const onEnd = (code: StructuredFileError['code']) => {
        if (!running.delete(child)) return;
        if (running.size === 0) process.off('exit', killAll);
        if (!outcome) fail(code);
        outcome!();
      };
      child.once('exit', (code, exitSignal) => onEnd(outOfMemory(code, exitSignal) ? 'document_too_complex' : 'document_process_stopped'));
      child.on('error', () => {
        if (child.pid === undefined) onEnd('document_process_stopped');
      });
      child.on('message', (reply: StructuredReply) => {
        if (reply.type === 'result') settle(() => resolve(reply.documents));
        else fail(reply.code);
      });
      child.send({ files, formats }, () => undefined);
    });
  }
}
