import type { Prisma } from '@prisma/client';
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
/** A lost final write would leave the build `running` until the next restart, so it is tried again. */
export const FINAL_WRITE_ATTEMPTS = 3;
const FINAL_WRITE_RETRY_MS = 500;

/** The whole row: each write replaces it, so a failed write is repaired by the next one. */
export interface BuildSnapshot {
  ontologyId: string;
  kind: BuildKind;
  status: BuildStatus;
  steps: BuildStep[];
  report: BuildReport | null;
  startedByUserId: string | null;
  startedAt: Date;
  finishedAt: Date | null;
}

/** A statement written in one transaction with the end of the build. Called once per attempt. */
export type AlongsideWrite<T> = () => Prisma.PrismaPromise<T>;

export interface BuildRecorderHooks {
  /** Writes the row; with `alongside`, both or neither, and returns what that statement returned. */
  write: <T>(snapshot: BuildSnapshot, alongside?: AlongsideWrite<T>) => Promise<T | undefined>;
  /** A write failed. The build goes on. */
  onWriteError: (error: unknown) => void;
  /** The build ended and its last write was made or given up. */
  onFinished?: () => void;
}

/**
 * Records the progress of one build (OB.4, #694). Created by
 * `OntologyBuildService`. No method throws or rejects: progress never fails a
 * build. Writes run one after the other, so a slow one never overtakes a newer
 * one, and a step's counts and state never go back.
 */
export class OntologyBuildRecorder {
  private chain: Promise<unknown> = Promise.resolve();
  private pending = 0;
  private lastWriteAt = 0;
  private timer: NodeJS.Timeout | null = null;

  constructor(
    private readonly state: BuildSnapshot,
    private readonly hooks: BuildRecorderHooks,
  ) {}

  /** A recorder that stores nothing, for a service built without the build table. */
  static unrecorded(ontologyId: string, kind: BuildKind): OntologyBuildRecorder {
    return new OntologyBuildRecorder(
      {
        ontologyId,
        kind,
        status: 'running',
        steps: initialSteps(),
        report: null,
        startedByUserId: null,
        startedAt: new Date(),
        finishedAt: null,
      },
      { write: async (_snapshot, alongside) => alongside?.(), onWriteError: () => undefined },
    );
  }

  /** A copy of what has been recorded so far. */
  snapshot(): BuildSnapshot {
    return { ...this.state, steps: this.state.steps.map((step) => ({ ...step })) };
  }

  /** Writes the row as it stands. */
  async save(): Promise<void> {
    await this.enqueue();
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
   * the status alone.
   */
  async finish<T = void>(status: BuildOutcome, report?: BuildReport, alongside?: AlongsideWrite<T>): Promise<T | undefined> {
    if (this.state.status !== 'running') return undefined;
    for (const step of this.state.steps) {
      if (step.state === 'running') Object.assign(step, { state: 'failed', errorCode: 'internal' });
    }
    this.state.status = status === 'completed' && !this.state.steps.every(isFinished) ? 'partial' : status;
    this.state.finishedAt = new Date();
    if (report) this.state.report = report;
    const written = await this.enqueue(FINAL_WRITE_ATTEMPTS, alongside);
    this.hooks.onFinished?.();
    return written;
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
    if (this.timer) return;
    const wait = this.lastWriteAt + PROGRESS_INTERVAL_MS - Date.now();
    if (wait <= 0 && this.pending === 0) {
      void this.enqueue();
      return;
    }
    // The newest value is written when the time is up, also when no further advance comes.
    this.timer = setTimeout(() => {
      this.timer = null;
      this.scheduleProgress();
    }, wait > 0 ? wait : PROGRESS_INTERVAL_MS);
    this.timer.unref?.();
  }

  private enqueue<T>(attempts = 1, alongside?: AlongsideWrite<T>): Promise<T | undefined> {
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
    const snapshot = this.snapshot();
    this.pending++;
    this.lastWriteAt = Date.now();
    const written = this.chain.then(async () => {
      this.lastWriteAt = Date.now();
      const result = await this.write(snapshot, attempts, alongside);
      this.pending--;
      return result;
    });
    this.chain = written;
    return written;
  }

  private async write<T>(snapshot: BuildSnapshot, attempts: number, alongside?: AlongsideWrite<T>): Promise<T | undefined> {
    for (let attempt = 1; attempt <= attempts; attempt++) {
      try {
        return await this.hooks.write(snapshot, alongside);
      } catch (error) {
        this.hooks.onWriteError(error);
        if (attempt < attempts) await new Promise((resolve) => setTimeout(resolve, FINAL_WRITE_RETRY_MS));
      }
    }
    return undefined;
  }
}
