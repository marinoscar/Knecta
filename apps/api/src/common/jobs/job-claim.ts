import type { Prisma } from '@prisma/client';
import { WriteRefusedError } from '../utils/write-refused-error';
import { ago, CLAIM_STALE_MS, HEARTBEAT_INTERVAL_MS } from './job-timing';

/** The job is another worker's now, or was given back or ended by a sweep: stop, and write nothing more. */
export class JobClaimLostError extends WriteRefusedError {
  constructor() {
    super('The job was stopped: this process no longer holds it');
  }
}

/** A person asked the job to stop. It is still this worker's, which ends it as `cancelled`. */
export class JobCancelledError extends WriteRefusedError {
  constructor() {
    super('The job was cancelled');
  }
}

/** The rows nobody works on: given back by a shutdown, or without a sign of life. */
export const abandoned = () => ({
  status: 'running' as const,
  OR: [{ claimToken: null }, { heartbeatAt: { lt: ago(CLAIM_STALE_MS) } }],
});

/** `true`: held. `false`: the claim is lost. `cancel`: held, and somebody asked the job to stop. */
export type HoldResult = boolean | 'cancel';

/** The writes of a claim. `W` is what a sign of life can carry: the progress of the job. */
export interface ClaimHooks<W = undefined> {
  /** Gives a sign of life, only while the row has the token of the claim. */
  hold: (change?: W) => Promise<HoldResult>;
  /** `hold` inside a transaction of the job: until it ends, nobody can take the job away. */
  holdIn?: (tx: Prisma.TransactionClient) => Promise<boolean>;
  /** A write with a change failed. The job goes on. */
  onWriteError?: (error: unknown) => void;
  /** This process works on the job no more: it ended, or its claim is lost. */
  onClosed?: () => void;
  /** A database that cannot be reached is an error for whoever awaits a proof or a step. Without it the job goes on for `CLAIM_STALE_MS`, when another process may have it. */
  strict?: boolean;
  /** How often the sign of life is given; `HEARTBEAT_INTERVAL_MS` without it. */
  everyMs?: number;
}

/**
 * The proof that this process holds a job (#772): a token in its row, renewed
 * every `HEARTBEAT_INTERVAL_MS` (or `everyMs`) until the job ends, the claim is lost or
 * `close`. Whoever takes the job away replaces or clears the token, so every
 * write that is conditional on it fails afterwards.
 *
 * Writes run one after the other, so a slow one never overtakes a newer one.
 */
export class JobClaim<W = undefined> {
  readonly id: string;
  readonly token: string;
  protected lost = false;
  protected closed = false;
  private readonly controller = new AbortController();
  private readonly closeListeners: (() => void)[] = [];
  private readonly heartbeat: NodeJS.Timeout;
  private chain: Promise<unknown> = Promise.resolve();
  /** Why the work must stop; null while it may go on. */
  private reason: JobClaimLostError | JobCancelledError | null = null;
  /** Of the last sign of life the database confirmed; the claim is the first. */
  private confirmedAt: number;

  constructor(
    job: { id: string; token: string; /** When the row was claimed. */ since?: Date },
    protected readonly hooks: ClaimHooks<W>,
  ) {
    this.id = job.id;
    this.token = job.token;
    this.confirmedAt = (job.since ?? new Date()).getTime();
    this.heartbeat = setInterval(() => void this.isHeld(), hooks.everyMs ?? HEARTBEAT_INTERVAL_MS);
    this.heartbeat.unref?.();
  }

  /** Aborted when the job is cancelled, its claim is lost or the process stops. Hand it to whatever takes long. */
  get signal(): AbortSignal {
    return this.controller.signal;
  }

  /** This process works on the job no more. */
  get isClosed(): boolean {
    return this.closed;
  }

  /** Why the work must stop; null while it may go on. */
  get stopReason(): JobClaimLostError | JobCancelledError | null {
    return this.reason;
  }

  /**
   * Asks the database whether this process may go on with the job, and gives a
   * sign of life. A database that cannot be reached is no answer: the job goes
   * on while no other process can take it for abandoned.
   */
  async isHeld(): Promise<boolean> {
    if (!this.closed) await this.inTurn(() => this.renew());
    return this.reason === null;
  }

  /** Before each batch and step: rejects with the reason when the job must stop. */
  async prove(): Promise<void> {
    const failure = this.closed ? undefined : await this.inTurn(() => this.renew());
    this.assertGoing(failure);
  }

  /**
   * `prove` for a transaction that writes rows: they commit while the job is
   * held, or not at all. No grace here: `tx` reaches the database or fails.
   */
  async proveIn(tx: Prisma.TransactionClient): Promise<void> {
    if (this.reason) throw this.reason;
    if (!(await this.hooks.holdIn?.(tx))) throw new JobClaimLostError();
  }

  /** Gives no more signs of life. For a job that ended or that an error cut short. */
  close(): void {
    if (this.closed) return;
    this.closed = true;
    this.clearTimers();
    this.hooks.onClosed?.();
    for (const listener of this.closeListeners) listener();
  }

  /** The person's request reached this process: the work stops at its next proof, or at once where it watches `signal`. */
  cancel(): void {
    if (this.reason || this.closed) return;
    this.reason = new JobCancelledError();
    this.controller.abort(this.reason);
  }

  /** The job is no longer this process's. The runner calls it when the process stops, before it gives the row back. */
  lose(): void {
    this.lost = true;
    if (!(this.reason instanceof JobClaimLostError)) this.reason = new JobClaimLostError();
    this.controller.abort(this.reason);
    this.close();
  }

  /** What the runner does when the work is over and nobody ended the job; `failure`: what the work threw. A plain claim has no end to write. */
  async settle(_failure?: { errorCode: string }): Promise<void> {}

  onClose(listener: () => void): void {
    this.closeListeners.push(listener);
  }

  protected assertGoing(failure?: { error: unknown }): void {
    if (this.reason) throw this.reason;
    if (failure && this.hooks.strict) throw failure.error;
  }

  /** Runs `work` after the writes before it, whether they succeeded or not. */
  protected inTurn<T>(work: () => Promise<T>): Promise<T> {
    const result = this.chain.then(work);
    this.chain = result.catch(() => undefined);
    return result;
  }

  /** Never rejects: a write that failed is returned. */
  protected async renew(change?: W): Promise<{ error: unknown } | undefined> {
    if (this.lost) return undefined;
    const at = Date.now();
    try {
      const held = await this.hooks.hold(change);
      if (held === false) this.lose();
      else this.confirmedAt = at;
      if (held === 'cancel') this.cancel();
      return undefined;
    } catch (error) {
      if (change !== undefined) this.hooks.onWriteError?.(error);
      if (!this.hooks.strict && Date.now() - this.confirmedAt >= CLAIM_STALE_MS) this.lose();
      return { error };
    }
  }

  protected clearTimers(): void {
    clearInterval(this.heartbeat);
  }
}
