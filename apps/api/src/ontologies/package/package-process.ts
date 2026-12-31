/**
 * Reads an uploaded package outside the API process (OSL.11), in a process of
 * its own with a bounded heap and a time limit, as documents are
 * (`common/structured-files/`). One at a time, and at most one for the work of
 * one person. It logs nothing.
 */
import { Injectable } from '@nestjs/common';
import { fork, type ChildProcess } from 'child_process';
import { extname, join } from 'path';
import { outOfMemory, readerHeapMb, workerEnvironment } from '../../common/utils/child-process';
import { ProcessTurns } from '../../common/utils/process-turns';
import { orAborted } from '../../semantic-models/catalog/catalog-listing';
import { PackageReadError, type PackageContent, type PackageReadCode } from './package-read';
import type { PackageReply } from './package.worker';

const LIMIT_MS = 60_000;

/** Compiled it is JavaScript; under jest and ts-node this file is TypeScript, and so is the worker. */
const EXTENSION = extname(__filename);
const WORKER_FILE = join(__dirname, `package.worker${EXTENSION}`);
const WORKER_ARGV = EXTENSION === '.ts' ? ['-r', 'ts-node/register/transpile-only'] : [];

const turns = new ProcessTurns(1);
const running = new Set<ChildProcess>();
const killAll = () => running.forEach((child) => child.kill('SIGKILL'));

@Injectable()
export class PackageProcess {
  /** The content of the file. Fails with a `PackageReadError`, or the reason of `signal`. */
  read(file: Buffer, signal?: AbortSignal, owner?: string): Promise<PackageContent> {
    const work = turns.run(owner, async () => {
      signal?.throwIfAborted();
      return this.ask(file, signal);
    });
    return signal ? orAborted(work, signal) : work;
  }

  private ask(file: Buffer, signal?: AbortSignal): Promise<PackageContent> {
    return new Promise((resolve, reject) => {
      const child = fork(WORKER_FILE, [], {
        env: workerEnvironment(),
        execArgv: [`--max-old-space-size=${readerHeapMb()}`, ...WORKER_ARGV],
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
      const fail = (code: PackageReadCode) => settle(() => reject(new PackageReadError(code)));
      const stop = () => settle(() => reject(signal!.reason));
      const timer = setTimeout(() => fail('PACKAGE_READ_TOO_SLOW'), LIMIT_MS);
      signal?.addEventListener('abort', stop);

      const onEnd = (code: PackageReadCode) => {
        if (!running.delete(child)) return;
        if (running.size === 0) process.off('exit', killAll);
        if (!outcome) fail(code);
        outcome!();
      };
      child.once('exit', (code, exitSignal) => onEnd(outOfMemory(code, exitSignal) ? 'PACKAGE_TOO_COMPLEX' : 'PACKAGE_READER_STOPPED'));
      child.on('error', () => {
        if (child.pid === undefined) onEnd('PACKAGE_READER_STOPPED');
      });
      child.on('message', (reply: PackageReply) => {
        if (reply.type === 'result') settle(() => resolve(reply.content));
        else fail(reply.code);
      });
      child.send({ file }, () => undefined);
    });
  }
}
