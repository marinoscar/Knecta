import type { Prisma } from '@prisma/client';
import { WriteRefusedError } from '../../common/utils/write-refused-error';
import { CLAIM_STALE_MS, HEARTBEAT_INTERVAL_MS } from '../worker-claim';
import type { BuildErrorCode, BuildSkipCode } from './build-error-code';
import {
  initialSteps,
  isFinished,
  toCount,
  type BuildKind,
  type BuildOutcome,
  type BuildReport,
  type BuildStatus,
  type BuildStep,
  type BuildStepKey,
} from './build-steps';

/** At most one progress write in this time while a step runs. */
export const PROGRESS_INTERVAL_MS = 1000;
/** A lost final write would leave the build `running` until a sweep ends it as interrupted, so it is tried again. */
export const FINAL_WRITE_ATTEMPTS = 3;
const FINAL_WRITE_RETRY_MS = 500;

/** The build is another worker's now, or was given back or ended by a sweep: stop, and write nothing more. */
export class BuildClaimLostError extends WriteRefusedError {
  constructor() {
    super('The ontology build was stopped: this process no longer holds it');
  }
}

/** The whole row: each write replaces it, so a failed write is repaired by the next one. */
export interface BuildSnapshot {
  ontologyId: string;
  /** Proves in every write that the build is still this worker's. It stays in the row when the build ends. */
  claimToken: string;
  kind: BuildKind;
  status: BuildStatus;
  steps: BuildStep[];
  report: BuildReport | null;
  startedByUserId: string | null;
  startedAt: Date;
  finishedAt: Date | null;
}

/** What is written of the ontology in the transaction of a build that is still held. Called once per attempt. */
export type AlongsideWrite<T> = (tx: Prisma.TransactionClient) => Promise<T>;

export interface BuildRecorderHooks {
  /** Gives a sign of life while the build is held, with `snapshot` also its progress. False: the claim is lost. */
  hold: (snapshot?: BuildSnapshot) => Promise<boolean>;
  /** `hold` inside a transaction of the build: until it ends, nobody can take the build away. */
  holdIn: (tx: Prisma.TransactionClient) => Promise<boolean>;
  /**
   * Writes the last row (null: only `alongside`), both or neither, and returns
   * what `alongside` returned. May be repeated: an earlier try can have
   * committed without an answer. Rejects with `BuildClaimLostError`.
   */
  end: <T>(snapshot: BuildSnapshot | null, alongside?: AlongsideWrite<T>) => Promise<T | undefined>;
  /** A write failed. The build goes on. */
  onWriteError: (error: unknown) => void;
  /** This process works on the build no more: it ended, or its claim is lost. */
  onClosed?: () => void;
}

/**
 * Records the progress of one build (OB.4, #694) and proves that this process
 * still holds it (#772). Created by `OntologyBuildService`. A write that fails
 * never fails a build; the only error is `BuildClaimLostError`, after which
 * nothing is written any more. Writes run one after the other, so a slow one
 * never overtakes a newer one, and a step's counts and state never go back.
 *
 * It gives a sign of life until the build ends, its claim is lost or `close`.
 */
export class OntologyBuildRecorder {
  private chain: Promise<unknown> = Promise.resolve();
  private pending = 0;
  private lastWriteAt = 0;
  private timer: NodeJS.Timeout | null = null;
  private readonly heartbeat: NodeJS.Timeout;
  /** Of the last sign of life the database confirmed; the claim is the first. */
  private confirmedAt: number;
  private lost = false;
  private closed = false;

  constructor(
    private readonly state: BuildSnapshot,
    private readonly hooks: BuildRecorderHooks,
  ) {
    this.confirmedAt = state.startedAt.getTime();
    this.heartbeat = setInterval(() => void this.isHeld(), HEARTBEAT_INTERVAL_MS);
    this.heartbeat.unref?.();
  }

  /** A recorder that stores nothing, for a service built without the build table. */
  static unrecorded(ontologyId: string, kind: BuildKind, client: Prisma.TransactionClient): OntologyBuildRecorder {
    return new OntologyBuildRecorder(
      {
        ontologyId,
        claimToken: '',
        kind,
        status: 'running',
        steps: initialSteps(),
        report: null,
        startedByUserId: null,
        startedAt: new Date(),
        finishedAt: null,
      },
      { hold: async () => true, holdIn: async () => true, end: async (_snapshot, alongside) => alongside?.(client), onWriteError: () => undefined },
    );
  }

  /** A copy of what has been recorded so far. */
  snapshot(): BuildSnapshot {
    return { ...this.state, steps: this.state.steps.map((step) => ({ ...step })) };
  }

  /**
   * Asks the database whether this process still holds the build, and gives a
   * sign of life. A database that cannot be reached is no answer: the build
   * goes on while no other process can take it for abandoned.
   */
  async isHeld(): Promise<boolean> {
    if (!this.closed) await this.inTurn(() => this.hold());
    return !this.lost;
  }

  /** Before each batch and step: rejects with `BuildClaimLostError` when the claim is lost. */
  async prove(): Promise<void> {
    if (!(await this.isHeld())) throw new BuildClaimLostError();
  }

  /**
   * `prove` for a transaction that writes rows: they commit while the build is
   * held, or not at all. No grace here: `tx` reaches the database or fails. The
   * caller has locked the ontology, which every claim locks first.
   */
  async proveIn(tx: Prisma.TransactionClient): Promise<void> {
    if (this.lost || !(await this.hooks.holdIn(tx))) throw new BuildClaimLostError();
  }

  /** Gives no more signs of life. For a build that ended or that an error cut short. */
  close(): void {
    if (this.closed) return;
    this.closed = true;
    this.clearTimers();
    this.hooks.onClosed?.();
  }

  async stepStarted(key: BuildStepKey, total: number): Promise<void> {
    const step = this.openStep(key);
    if (!step || step.state !== 'waiting') return;
    step.state = 'running';
    step.total = toCount(total);
    await this.enqueue();
  }

  /**
   * `done` is the count so far, not an increment. `total` counts only for a
   * step that started before its total was known (0): a total that changed
   * later could lower the percentage. Returns at once.
   */
  advance(key: BuildStepKey, done: number, total = 0): void {
    const step = this.openStep(key);
    if (!step || step.state !== 'running') return;
    const known = step.total > 0 || toCount(total) === 0;
    if (!known) step.total = toCount(total);
    const next = Math.min(toCount(done), step.total);
    if (known && next <= step.done) return;
    step.done = next;
    this.scheduleProgress();
  }

  async stepEnded(key: BuildStepKey, state: 'done' | 'failed', errorCode?: BuildErrorCode): Promise<void> {
    const step = this.openStep(key);
    if (!step) return;
    step.state = state;
    if (state === 'done') step.done = step.total;
    step.errorCode = state === 'failed' ? (errorCode ?? 'internal') : null;
    await this.enqueue();
  }

  async skip(key: BuildStepKey, reason: BuildSkipCode): Promise<void> {
    const step = this.openStep(key);
    if (!step) return;
    step.state = 'skipped';
    step.errorCode = reason;
    await this.enqueue();
  }

  /**
   * Ends the build. A step still running failed (`internal`), and a build with
   * a step that neither finished nor was skipped is never `completed`.
   *
   * `alongside` is the write of the ontology's new status: in one transaction,
   * so nobody reads a ready ontology with a running build. Returns its result,
   * or undefined when the transaction failed each time; the caller then writes
   * the status alone (`writeAlone`).
   */
  async finish<T = void>(status: BuildOutcome, report?: BuildReport, alongside?: AlongsideWrite<T>): Promise<T | undefined> {
    if (this.state.status !== 'running') return undefined;
    for (const step of this.state.steps) {
      if (step.state === 'running') Object.assign(step, { state: 'failed', errorCode: 'internal' });
    }
    this.state.status = status === 'completed' && !this.state.steps.every(isFinished) ? 'partial' : status;
    this.state.finishedAt = new Date();
    if (report) this.state.report = report;
    this.clearTimers();
    try {
      return await this.inTurn(() => this.writeEnd(this.snapshot(), alongside));
    } finally {
      this.close();
    }
  }

  /** A write to the ontology alone, while this process holds the build or has ended it. Rejects when it fails. */
  writeAlone<T>(write: AlongsideWrite<T>): Promise<T | undefined> {
    return this.hooks.end(null, write);
  }

  /** True when the step still has to run or is running. */
  isOpen(key: BuildStepKey): boolean {
    return this.openStep(key) !== null;
  }

  /** The step while it can still change. */
  private openStep(key: BuildStepKey): BuildStep | null {
    if (this.state.status !== 'running') return null;
    const step = this.state.steps.find((s) => s.key === key);
    return step && (step.state === 'waiting' || step.state === 'running') ? step : null;
  }

  private scheduleProgress(): void {
    if (this.timer || this.closed) return;
    const wait = this.lastWriteAt + PROGRESS_INTERVAL_MS - Date.now();
    if (wait <= 0 && this.pending === 0) {
      // A lost claim is found again by whoever awaits the next step or batch
      void this.enqueue().catch(() => undefined);
      return;
    }
    // The newest value is written when the time is up, also when no further advance comes.
    this.timer = setTimeout(() => {
      this.timer = null;
      this.scheduleProgress();
    }, wait > 0 ? wait : PROGRESS_INTERVAL_MS);
    this.timer.unref?.();
  }

  /** Rejects only when the claim is lost. */
  private async enqueue(): Promise<void> {
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
    const snapshot = this.snapshot();
    this.pending++;
    this.lastWriteAt = Date.now();
    await this.inTurn(async () => {
      this.lastWriteAt = Date.now();
      await this.hold(snapshot);
      this.pending--;
    });
    if (this.lost) throw new BuildClaimLostError();
  }

  /** Runs `work` after the writes before it, whether they succeeded or not. */
  private inTurn<T>(work: () => Promise<T>): Promise<T> {
    const result = this.chain.then(work);
    this.chain = result.catch(() => undefined);
    return result;
  }

  /** Never rejects. */
  private async hold(snapshot?: BuildSnapshot): Promise<void> {
    if (this.lost) return;
    const at = Date.now();
    try {
      if (await this.hooks.hold(snapshot)) this.confirmedAt = at;
      else this.lose();
    } catch (error) {
      if (snapshot) this.hooks.onWriteError(error);
      if (Date.now() - this.confirmedAt >= CLAIM_STALE_MS) this.lose();
    }
  }

  private async writeEnd<T>(snapshot: BuildSnapshot, alongside?: AlongsideWrite<T>): Promise<T | undefined> {
    for (let attempt = 1; attempt <= FINAL_WRITE_ATTEMPTS; attempt++) {
      if (this.lost) throw new BuildClaimLostError();
      try {
        return await this.hooks.end(snapshot, alongside);
      } catch (error) {
        if (error instanceof BuildClaimLostError) {
          this.lose();
          throw error;
        }
        this.hooks.onWriteError(error);
        if (attempt < FINAL_WRITE_ATTEMPTS) await new Promise((resolve) => setTimeout(resolve, FINAL_WRITE_RETRY_MS));
      }
    }
    return undefined;
  }

  private lose(): void {
    this.lost = true;
    this.close();
  }

  private clearTimers(): void {
    clearInterval(this.heartbeat);
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
  }
}
