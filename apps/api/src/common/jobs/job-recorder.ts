import type { Prisma, PrismaClient } from '@prisma/client';
import { JobCancelledError, JobClaim, JobClaimLostError, type ClaimHooks } from './job-claim';
import { isFinished, toCount, type JobOutcome, type JobStatus, type JobStep } from './job-steps';

/** At most one progress write in this time while a step runs. */
export const PROGRESS_INTERVAL_MS = 1000;
/** A lost final write would leave the job `running` until a sweep ends it as interrupted, so it is tried again. */
export const FINAL_WRITE_ATTEMPTS = 3;
const FINAL_WRITE_RETRY_MS = 500;

/** What a recorder changes of a job. Each write replaces all of it, so a failed write is repaired by the next one. */
export interface JobState {
  status: JobStatus;
  steps: JobStep[];
  finishedAt?: Date | null;
  errorCode?: string | null;
}
type KeyOf<S extends JobState> = S['steps'][number]['key'];
type CodeOf<S extends JobState> = NonNullable<S['steps'][number]['errorCode']>;

/** Written in the transaction of a job that is still held. Called once per attempt. */
export type AlongsideWrite<T> = (tx: Prisma.TransactionClient) => Promise<T>;

export interface RecorderHooks<S extends JobState> extends ClaimHooks<S> {
  /**
   * Writes the last row (null: only `alongside`), both or neither, and returns
   * what `alongside` returned. May be repeated: an earlier try can have
   * committed without an answer. Rejects with `JobClaimLostError`. Absent for a
   * job that writes its end itself, such as a deletion of its own row, and then
   * calls `close`.
   */
  end?: <T>(snapshot: S | null, alongside?: AlongsideWrite<T>) => Promise<T | undefined>;
}

/**
 * Records the steps of one job (#694, #820) and proves that this process still
 * holds it. A write that fails never fails the job: only `JobClaimLostError`,
 * after which nothing is written any more, and `JobCancelledError` are thrown
 * (and a failed write when the hooks are `strict`). A step's counts and state
 * never go back.
 */
export class JobRecorder<S extends JobState = JobState> extends JobClaim<S> {
  private pending = 0;
  private lastWriteAt = 0;
  private timer: NodeJS.Timeout | null = null;

  constructor(
    job: { id: string; token: string; since?: Date },
    protected readonly state: S,
    protected readonly hooks: RecorderHooks<S>,
  ) {
    super(job, hooks);
  }

  /** Carries the progress when it is due, so that a batch costs one write. */
  async prove(): Promise<void> {
    if (this.timer && Date.now() - this.lastWriteAt >= PROGRESS_INTERVAL_MS) return this.save();
    return super.prove();
  }

  /** A copy of what has been recorded so far. */
  snapshot(): S {
    return { ...this.state, steps: this.state.steps.map((step) => ({ ...step })) };
  }

  /** `total`, when it is known already. A resumed step that has counted keeps its own: another one could lower the percentage. */
  async stepStarted(key: KeyOf<S>, total?: number): Promise<void> {
    const step = this.openStep(key);
    if (!step || step.state !== 'waiting') return;
    step.state = 'running';
    const counted = (step.total ?? 0) > 0 && (step.done ?? 0) > 0;
    if (total !== undefined && !counted) step.total = toCount(total);
    await this.save();
  }

  /**
   * `done` is the count so far, not an increment. `total` counts only for a
   * step that started before its total was known: a total that changed later
   * could lower the percentage. Returns at once.
   */
  advance(key: KeyOf<S>, done: number, total = 0): void {
    const step = this.openStep(key);
    if (!step || step.state !== 'running') return;
    const known = (step.total ?? 0) > 0 || toCount(total) === 0;
    if (!known) step.total = toCount(total);
    const next = step.total === null ? toCount(done) : Math.min(toCount(done), step.total);
    if (known && next <= (step.done ?? -1)) return;
    step.done = next;
    this.scheduleProgress();
  }

  async stepEnded(key: KeyOf<S>, state: 'done' | 'failed', errorCode?: CodeOf<S>): Promise<void> {
    const step = this.openStep(key);
    if (!step) return;
    step.state = state;
    if (state === 'done') {
      step.total ??= step.done;
      step.done = step.total;
    }
    step.errorCode = state === 'failed' ? (errorCode ?? 'internal') : null;
    await this.save();
  }

  /** The step does not run, for this reason. It counts as finished. */
  async skip(key: KeyOf<S>, reason: CodeOf<S>): Promise<void> {
    const step = this.openStep(key);
    if (!step) return;
    step.state = 'skipped';
    step.errorCode = reason;
    await this.save();
  }

  /** True when the step still has to run or is running. */
  isOpen(key: KeyOf<S>): boolean {
    return this.openStep(key) !== null;
  }

  /** Changes the steps by the rules of the job itself; written like `advance`, at most once per second. */
  update(change: (steps: S['steps']) => S['steps']): void {
    this.state.steps = change(this.state.steps);
    this.scheduleProgress();
  }

  /** Writes what is recorded now. Rejects when the job must stop. */
  async save(): Promise<void> {
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
    const snapshot = this.snapshot();
    this.pending++;
    this.lastWriteAt = Date.now();
    const failure = await this.inTurn(async () => {
      this.lastWriteAt = Date.now();
      const result = await this.renew(snapshot);
      this.pending--;
      return result;
    });
    this.assertGoing(failure);
  }

  /**
   * Ends the job, once. A step still running failed, with `errorCode` or
   * `internal`; of a cancelled job it waits, with the counts it reached. A job
   * with a step that neither finished nor was skipped is never `completed`.
   *
   * `alongside` is what must become true together with the end: in one
   * transaction, so nobody reads one without the other. Returns its result, or
   * undefined when the transaction failed each time; the caller then writes it
   * alone (`writeAlone`).
   */
  async end<T = void>(
    outcome: JobOutcome,
    options: { errorCode?: CodeOf<S>; set?: Partial<S>; alongside?: AlongsideWrite<T> } = {},
  ): Promise<T | undefined> {
    const state: JobState = this.state;
    if (state.status !== 'running') return undefined;
    const { errorCode, set, alongside } = options;
    for (const step of state.steps) {
      if (step.state !== 'running') continue;
      if (outcome === 'cancelled') step.state = 'waiting';
      else Object.assign(step, { state: 'failed', errorCode: errorCode ?? 'internal' });
    }
    state.status = outcome === 'completed' && !state.steps.every(isFinished) ? 'partial' : outcome;
    state.finishedAt = new Date();
    if (errorCode) state.errorCode = errorCode;
    Object.assign(state, set);
    this.clearTimers();
    try {
      return await this.inTurn(() => this.writeEnd(this.snapshot(), alongside));
    } finally {
      this.close();
    }
  }

  /** A write alone, while this process holds the job or has ended it. Rejects when it fails. */
  async writeAlone<T>(write: AlongsideWrite<T>): Promise<T | undefined> {
    return this.hooks.end?.(null, write);
  }

  /** Work that returned has completed the job, unless it was cancelled before its last step; work that threw has failed it. */
  async settle(failure?: { errorCode: string }): Promise<void> {
    if (this.closed || !this.hooks.end || this.state.status !== 'running') return;
    const finished = !failure && this.state.steps.every(isFinished);
    if (this.stopReason instanceof JobCancelledError && !finished) await this.end('cancelled');
    else if (failure) await this.end('failed', { errorCode: failure.errorCode as CodeOf<S> });
    else await this.end('completed');
  }

  protected clearTimers(): void {
    super.clearTimers();
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
  }

  /** The step while it can still change. */
  private openStep(key: string): JobStep | null {
    if (this.state.status !== 'running') return null;
    const step = this.state.steps.find((s) => s.key === key);
    return step && (step.state === 'waiting' || step.state === 'running') ? step : null;
  }

  private scheduleProgress(): void {
    if (this.timer || this.closed) return;
    const wait = this.lastWriteAt + PROGRESS_INTERVAL_MS - Date.now();
    if (wait <= 0 && this.pending === 0) {
      // A job that must stop is found again by whoever awaits the next step or batch
      void this.save().catch(() => undefined);
      return;
    }
    // The newest value is written when the time is up, also when no further advance comes
    this.timer = setTimeout(() => {
      this.timer = null;
      this.scheduleProgress();
    }, wait > 0 ? wait : PROGRESS_INTERVAL_MS);
    this.timer.unref?.();
  }

  private async writeEnd<T>(snapshot: S, alongside?: AlongsideWrite<T>): Promise<T | undefined> {
    for (let attempt = 1; attempt <= FINAL_WRITE_ATTEMPTS; attempt++) {
      if (this.lost) throw new JobClaimLostError();
      try {
        return await this.hooks.end?.(snapshot, alongside);
      } catch (error) {
        if (error instanceof JobClaimLostError) {
          this.lose();
          throw error;
        }
        this.hooks.onWriteError?.(error);
        if (attempt < FINAL_WRITE_ATTEMPTS) await new Promise((resolve) => setTimeout(resolve, FINAL_WRITE_RETRY_MS));
      }
    }
    return undefined;
  }
}

/** What a write of a held job is conditional on, beside its id. */
export interface HeldWhere {
  claimToken: string;
  status?: 'running';
}

/**
 * The hooks of a job with its own row in PostgreSQL: columns `status`,
 * `claimToken` and `heartbeatAt`, and whatever `toRow` writes.
 */
export function rowHooks<S extends JobState, D extends object>(row: {
  prisma: PrismaClient;
  token: string;
  /** `updateMany` of the row of this job: `where` goes beside its id. */
  update: (client: Prisma.TransactionClient, where: HeldWhere, data: D | { heartbeatAt: Date }) => Promise<{ count: number }>;
  /** The columns of a snapshot, `heartbeatAt` included. */
  toRow: (snapshot: S) => D;
  /** Whether somebody asked the job to stop: reads the flag of its row. */
  isCancelRequested?: () => Promise<boolean>;
  /** First in the last transaction: locks what the job is about. May throw `JobClaimLostError`. */
  lock?: (tx: Prisma.TransactionClient) => Promise<void>;
  transaction?: { maxWait: number; timeout: number };
}): Required<Pick<RecorderHooks<S>, 'hold' | 'holdIn' | 'end'>> {
  const { prisma, token: claimToken, update, toRow } = row;
  const hold = async (client: Prisma.TransactionClient, snapshot?: S) => {
    const data = snapshot ? toRow(snapshot) : { heartbeatAt: new Date() };
    return (await update(client, { claimToken, status: 'running' }, data)).count > 0;
  };
  return {
    hold: async (snapshot) => {
      if (!(await hold(prisma, snapshot))) return false;
      return (await row.isCancelRequested?.()) ? 'cancel' : true;
    },
    holdIn: (tx) => hold(tx),
    /**
     * The token alone is the condition, not the status: it stays in the row this
     * worker ended, so a repeated write whose first commit was not confirmed
     * writes the same again. Whoever takes a job away replaces or clears it.
     */
    end: <T>(snapshot: S | null, alongside?: AlongsideWrite<T>) =>
      prisma.$transaction(async (tx) => {
        await row.lock?.(tx);
        const { count } = await update(tx, { claimToken }, snapshot ? toRow(snapshot) : { heartbeatAt: new Date() });
        if (count === 0) throw new JobClaimLostError();
        return alongside?.(tx);
      }, row.transaction),
  };
}
