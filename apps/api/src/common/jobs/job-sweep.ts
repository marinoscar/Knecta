import { Logger } from '@nestjs/common';
import { errorKind } from '../utils/error-kind';
import type { JobClaim } from './job-claim';
import { ABANDONED_CHECK_INTERVAL_MS } from './job-timing';
import type { MyJobsReader } from './my-jobs';

/** One kind of job, registered once with the `JobRunner`. `F`: what a round needs to know of an abandoned row. */
export interface JobType<F extends { id: string } = { id: string }> {
  /** Unique. */
  name: string;
  /** For log lines, in the plural: "data import runs". */
  noun: string;
  /**
   * The rows nobody works on: `abandoned()` of `job-claim.ts`, or the job's own
   * condition. A generator when a second look comes after the first is dealt with.
   */
  findAbandoned(): Promise<F[]> | AsyncGenerator<F>;
  /** Work that can be repeated goes on; other work is ended with the code `interrupted`. */
  onAbandoned: 'interrupt' | 'resume';
  /**
   * Does it to one row, by a write that repeats the condition: one of several
   * processes wins. False when another was faster or the row gave a sign of
   * life. `resume` may wait for the job: the rest of its rows come after it.
   */
  recover(found: F): Promise<boolean>;
  /** The process stops: clears the claim tokens, so that the next process finds the rows at once. */
  release(claims: readonly JobClaim<any>[]): Promise<unknown>;
  /** After each round, with the rows it recovered. Without it, they are logged. */
  swept?(recovered: F[]): Promise<void> | void;
  /** The code of a job whose work threw. Without it, `internal`. */
  errorCode?(error: unknown): string;
  /** A round of its own for this type, more often than the shared one. */
  sweepEveryMs?: number;
  /** When the process drains before it stops (#1405), its jobs are not given back at the signal but waited for. */
  drains?: boolean;
  /** Lists a person's own jobs in `GET /api/jobs/mine`. Without it, the type is not listed. */
  mine?: MyJobsReader;
}

interface SweptType {
  type: JobType<any>;
  sweeping: boolean;
  closed: boolean;
  timer?: NodeJS.Timeout;
}

/**
 * Looks for jobs whose process died, for every type with one timer: now and
 * every `ABANDONED_CHECK_INTERVAL_MS`, because after a quick restart the last
 * sign of life is still recent, and another API process can die while this one
 * runs. The types do not wait for each other. Logs hold ids and error classes only.
 */
export class JobSweep {
  private readonly logger = new Logger(JobSweep.name);
  private readonly types = new Map<string, SweptType>();
  private timer?: NodeJS.Timeout;

  /** `isHeld`: this process works on the job, so it is not abandoned, also when its heartbeat is late. */
  constructor(private readonly isHeld: (type: string, id: string) => boolean) {}

  register(type: JobType<any>): void {
    if (this.types.has(type.name)) throw new Error(`The job type ${type.name} is registered twice`);
    this.types.set(type.name, { type, sweeping: false, closed: false });
  }

  /** The first call starts it. Nobody waits for the first round. */
  start(): void {
    if (this.timer) return;
    const round = () => this.types.forEach(({ type }, name) => type.sweepEveryMs ?? void this.sweep(name));
    this.timer = setInterval(round, ABANDONED_CHECK_INTERVAL_MS);
    this.timer.unref();
    round();
    for (const [name, entry] of this.types) {
      const every = entry.type.sweepEveryMs;
      if (!every || entry.closed) continue;
      entry.timer = setInterval(() => void this.sweep(name), every);
      entry.timer.unref();
      void this.sweep(name);
    }
  }

  /** The process stops working on this type. */
  close(name: string): void {
    const entry = this.types.get(name);
    if (entry) {
      entry.closed = true;
      clearInterval(entry.timer);
    }
    if ([...this.types.values()].every(({ closed }) => closed)) clearInterval(this.timer);
  }

  /** One round for one type, one at a time. Never throws. */
  async sweep(name: string): Promise<void> {
    const entry = this.types.get(name);
    if (!entry || entry.sweeping || entry.closed) return;
    const { type } = entry;
    entry.sweeping = true;
    try {
      const recovered: { id: string }[] = [];
      const rows = type.findAbandoned();
      for await (const found of Symbol.asyncIterator in rows ? rows : ((await rows) ?? [])) {
        if (entry.closed) return;
        if (!this.isHeld(name, found.id) && (await this.recover(type, found))) recovered.push(found);
      }
      if (type.swept) await type.swept(recovered);
      else if (recovered.length > 0) {
        const what = type.onAbandoned === 'resume' ? 'Went on with' : 'Ended';
        this.logger.warn(`${what} ${recovered.length} ${type.noun} whose process stopped (${recovered.map(({ id }) => id).join(', ')})`);
      }
    } catch (error) {
      this.logger.error(`Could not look for interrupted ${type.noun} (${errorKind(error)})`);
    } finally {
      entry.sweeping = false;
    }
  }

  /** A row that cannot be recovered now does not keep the others waiting: the next round tries it again. */
  private async recover(type: JobType<any>, found: { id: string }): Promise<boolean> {
    try {
      return await type.recover(found);
    } catch (error) {
      this.logger.warn(`Could not ${type.onAbandoned} ${found.id} of the ${type.noun} (${errorKind(error)})`);
      return false;
    }
  }
}
