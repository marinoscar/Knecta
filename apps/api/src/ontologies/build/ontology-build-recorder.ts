import type { BuildErrorCode, BuildSkipCode } from './build-error-code';
import {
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

export interface BuildRecorderHooks {
  write: (snapshot: BuildSnapshot) => Promise<void>;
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
  private chain: Promise<void> = Promise.resolve();
  private pending = 0;
  private lastWriteAt = 0;
  private timer: NodeJS.Timeout | null = null;

  constructor(
    private readonly state: BuildSnapshot,
    private readonly hooks: BuildRecorderHooks,
  ) {}

  /** A copy of what has been recorded so far. */
  snapshot(): BuildSnapshot {
    return { ...this.state, steps: this.state.steps.map((step) => ({ ...step })) };
  }

  /** Writes the row as it stands. */
  save(): Promise<void> {
    return this.enqueue();
  }

  async stepStarted(key: BuildStepKey, total: number): Promise<void> {
    const step = this.openStep(key);
    if (!step || step.state !== 'waiting') return;
    step.state = 'running';
    step.total = toCount(total);
    await this.enqueue();
  }

  /** `done` is the count so far, not an increment. Returns at once. */
  advance(key: BuildStepKey, done: number): void {
    const step = this.openStep(key);
    if (!step || step.state !== 'running') return;
    const next = Math.min(toCount(done), step.total);
    if (next <= step.done) return;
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
   */
  async finish(status: BuildOutcome, report?: BuildReport): Promise<void> {
    if (this.state.status !== 'running') return;
    for (const step of this.state.steps) {
      if (step.state === 'running') Object.assign(step, { state: 'failed', errorCode: 'internal' });
    }
    this.state.status = status === 'completed' && !this.state.steps.every(isFinished) ? 'partial' : status;
    this.state.finishedAt = new Date();
    if (report) this.state.report = report;
    await this.enqueue(FINAL_WRITE_ATTEMPTS);
    this.hooks.onFinished?.();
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

  private enqueue(attempts = 1): Promise<void> {
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
    const snapshot = this.snapshot();
    this.pending++;
    this.lastWriteAt = Date.now();
    this.chain = this.chain.then(async () => {
      this.lastWriteAt = Date.now();
      await this.write(snapshot, attempts);
      this.pending--;
    });
    return this.chain;
  }

  private async write(snapshot: BuildSnapshot, attempts: number): Promise<void> {
    for (let attempt = 1; attempt <= attempts; attempt++) {
      try {
        await this.hooks.write(snapshot);
        return;
      } catch (error) {
        this.hooks.onWriteError(error);
        if (attempt < attempts) await new Promise((resolve) => setTimeout(resolve, FINAL_WRITE_RETRY_MS));
      }
    }
  }
}
