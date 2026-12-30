import { Injectable, Logger, Optional, type OnApplicationBootstrap, type OnModuleDestroy } from '@nestjs/common';
import { HttpAdapterHost } from '@nestjs/core';
import { outsideRequestBudget } from '../request-budget';
import { errorKind } from '../utils/error-kind';
import { JobClaimLostError, type JobClaim } from './job-claim';
import { JobSweep, type JobType } from './job-sweep';

/** A job that runs in this process. */
export interface JobRun<T = unknown> {
  id: string;
  /** Its end, for whoever waits for it. Never rejects: undefined when the work threw or had to stop. */
  done: Promise<T | undefined>;
}

/** A job this process holds; `run` once its work has started. */
export interface HeldJob {
  claim: JobClaim<any>;
  run?: JobRun<any>;
}

/**
 * The one place that starts work which outlives a request (epic #812, D11):
 * nothing else may (`test/architecture/background-jobs.spec.ts`). It stores
 * nothing: a job lives in the table of its own process. To run jobs in other
 * processes (#795), replace the inside of `start`.
 *
 * A process registers its type once, in a constructor. The runner then sweeps
 * for its abandoned rows and, when the process stops, gives back the ones it
 * holds (`main.ts` calls `shutdown` on a signal).
 */
@Injectable()
export class JobRunner implements OnApplicationBootstrap, OnModuleDestroy {
  private readonly logger = new Logger(JobRunner.name);
  private readonly types = new Map<string, { type: JobType<any>; held: Map<string, HeldJob> }>();
  private readonly sweeper = new JobSweep((type, id) => this.held(type).has(id));

  constructor(@Optional() private readonly host?: HttpAdapterHost) {}

  register<F extends { id: string }>(type: JobType<F>): void {
    this.sweeper.register(type);
    this.types.set(type.name, { type, held: new Map() });
  }

  /** The job types of this process, in the order they were registered. */
  registered(): JobType<any>[] {
    return [...this.types.values()].map(({ type }) => type);
  }

  /** Counts a claim as this process's until it closes. `start` does it too; call it when the work starts later. */
  hold(type: string, claim: JobClaim<any>): HeldJob {
    const { held } = this.of(type);
    const known = held.get(claim.id);
    if (known?.claim === claim) return known;
    const job: HeldJob = { claim };
    // Its close is over: nothing would take it out again, and the sweep would skip the row
    if (claim.isClosed) return job;
    held.set(claim.id, job);
    // A newer claim of this process may stand there
    claim.onClose(() => {
      if (held.get(claim.id) === job) held.delete(claim.id);
    });
    return job;
  }

  /**
   * Runs `work` outside the request and returns at once. `signal` is aborted
   * when the job is cancelled, its claim is lost or the process stops; work
   * that calls `job.prove()` before each batch stops there by itself.
   *
   * Work that returns has completed the job and work that throws has failed
   * it, unless it ended the job itself with `job.end(...)`.
   */
  start<T, C extends JobClaim<any>>(type: string, job: C, work: (job: C, signal: AbortSignal) => Promise<T>): JobRun<T> {
    const held = this.hold(type, job);
    const run: JobRun<T> = { id: job.id, done: outsideRequestBudget(() => this.execute(this.of(type).type, job, work)) };
    held.run = run;
    return run;
  }

  /**
   * Stops a job this process runs; false when it does not. The route has
   * already written the request into the row (202), where another process finds
   * it with its next sign of life.
   */
  cancel(type: string, id: string): boolean {
    const claim = this.held(type).get(id)?.claim;
    claim?.cancel();
    return claim !== undefined;
  }

  /** The jobs of a type this process holds, by id. */
  held(type: string): ReadonlyMap<string, HeldJob> {
    return this.of(type).held;
  }

  /** One round of the sweep for one type. Never throws. */
  sweep(type: string): Promise<void> {
    return this.sweeper.sweep(type);
  }

  // ─── Lifecycle ────────────────────────────────────────────────────────────

  /** A maintenance command, which has no server, sweeps nothing. */
  onApplicationBootstrap(): void {
    if (this.host && !this.host.httpAdapter) return;
    this.sweeper.start();
  }

  async onModuleDestroy(): Promise<void> {
    await this.shutdown();
  }

  /** Stops the work of this process and gives its rows back: another process takes over at once. Never throws. */
  async shutdown(): Promise<void> {
    await Promise.all([...this.types.keys()].map((type) => this.close(type)));
  }

  /**
   * The start of a drain (#1405): gives back the jobs of every type that is not
   * waited for, and starts no sweep of any type any more. `shutdown` ends the
   * rest when the drain is over. Never throws.
   */
  async beginDrain(): Promise<void> {
    await Promise.all(
      [...this.types].map(([name, { type }]) => {
        if (!type.drains) return this.close(name);
        this.sweeper.close(name);
        return undefined;
      }),
    );
  }

  /** `shutdown` for one type. Called again, it stops what a last request started since. */
  async close(name: string): Promise<void> {
    const entry = this.of(name);
    this.sweeper.close(name);
    const claims = [...entry.held.values()].map(({ claim }) => claim);
    if (claims.length === 0) return;
    // First, so that no batch starts and no late write follows the release
    claims.forEach((claim) => claim.lose());
    try {
      await entry.type.release(claims);
    } catch (error) {
      this.logger.warn(`Could not give back ${claims.length} ${entry.type.noun} (${errorKind(error)})`);
    }
  }

  private async execute<T, C extends JobClaim<any>>(
    type: JobType<any>,
    job: C,
    work: (job: C, signal: AbortSignal) => Promise<T>,
  ): Promise<T | undefined> {
    try {
      const result = await work(job, job.signal);
      await job.settle();
      return result;
    } catch (error) {
      await this.workThrew(type, job, error);
      return undefined;
    } finally {
      job.close();
    }
  }

  private async workThrew(type: JobType<any>, job: JobClaim<any>, error: unknown): Promise<void> {
    // Whatever a stopped job threw is the way it stopped
    const stop = job.stopReason ?? (error instanceof JobClaimLostError ? error : null);
    if (stop) this.logger.warn(`Stopped ${job.id} of the ${type.noun}: ${stop.message}`);
    else this.logger.error(`${job.id} of the ${type.noun} failed (${errorKind(error)})`);
    if (error instanceof JobClaimLostError || job.stopReason instanceof JobClaimLostError) return;
    try {
      await job.settle({ errorCode: type.errorCode?.(error) ?? 'internal' });
    } catch (settleError) {
      this.logger.warn(`Could not end ${job.id} of the ${type.noun} (${errorKind(settleError)})`);
    }
  }

  private of(name: string) {
    const entry = this.types.get(name);
    if (!entry) throw new Error(`The job type ${name} is not registered`);
    return entry;
  }
}
