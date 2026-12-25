/**
 * The typed steps of a background job and the view every job returns (epic
 * #812, section 6). Pure functions: a job keeps its steps in its own table.
 *
 * Steps hold keys, codes and counts only: never a name, a value, a question,
 * SQL, or a provider or database message.
 */

export const JOB_STEP_STATES = ['waiting', 'running', 'done', 'failed', 'skipped'] as const;
export type JobStepState = (typeof JOB_STEP_STATES)[number];

export const JOB_STATUSES = ['queued', 'running', 'completed', 'partial', 'failed', 'stopped', 'cancelled'] as const;
export type JobStatus = (typeof JOB_STATUSES)[number];
/** How a job can end. `stopped`: it can go on from where it is. */
export type JobOutcome = Exclude<JobStatus, 'queued' | 'running'>;

/** Codes every job can end with, besides its own. */
export const COMMON_JOB_CODES = ['interrupted', 'internal'] as const;
export type CommonJobCode = (typeof COMMON_JOB_CODES)[number];

export interface JobStep<K extends string = string, C extends string = string> {
  key: K;
  state: JobStepState;
  /** Null until counted, both. */
  done: number | null;
  total: number | null;
  /** Why the step failed or was skipped; null otherwise. */
  errorCode: C | null;
}

export interface JobProgressView {
  kind: string;
  status: JobStatus;
  /** Whole, 0 to 100; never goes down within a run, and 100 only when completed. */
  percent: number;
  /** 1-based: the running step, or the one that failed or was stopped. */
  stepIndex: number;
  stepCount: number;
  steps: JobStep[];
  startedAt: string;
  finishedAt: string | null;
  /** Last write of the job: its progress or a sign of life. */
  updatedAt: string;
  startedBy: { id: string; name: string } | null;
  errorCode: string | null;
  /** Both: the state of the job and its object allow it. Whether the reader may is for the route and the page to check. */
  canCancel: boolean;
  canRetry: boolean;
}

/** What the view reads of a stored job. */
export interface JobRow {
  kind: string;
  status: JobStatus;
  steps: unknown;
  errorCode?: string | null;
  startedAt: Date;
  finishedAt: Date | null;
  updatedAt: Date;
  startedByUser?: JobStarter | null;
}

/** Select these of the user who started a job (`JOB_STARTER_SELECT`): never the email. */
export interface JobStarter {
  id: string;
  displayName: string | null;
  providerDisplayName: string | null;
}
export const JOB_STARTER_SELECT = { select: { id: true, displayName: true, providerDisplayName: true } } as const;

export function toStartedBy(user: JobStarter | null | undefined): JobProgressView['startedBy'] {
  const name = user?.displayName ?? user?.providerDisplayName;
  return user && name ? { id: user.id, name } : null;
}

export const isFinished = (step: Pick<JobStep, 'state'>): boolean => step.state === 'done' || step.state === 'skipped';
export const isLive = (status: JobStatus): boolean => status === 'queued' || status === 'running';

/** Whole, not negative; anything else is 0. */
export const toCount = (value: unknown): number =>
  typeof value === 'number' && Number.isFinite(value) && value > 0 ? Math.floor(value) : 0;

// ─── Reading ────────────────────────────────────────────────────────────────

/**
 * `initial` with what is stored of each step. An unknown key or state is left
 * out, and an unknown code becomes `internal`: neither ever leaves the API.
 */
export function readSteps<S extends JobStep>(
  initial: readonly S[],
  stored: unknown,
  isCode: (code: unknown) => boolean,
  states: readonly JobStepState[] = JOB_STEP_STATES,
): S[] {
  const entries: unknown[] = Array.isArray(stored) ? stored : [];
  const count = (value: unknown, fallback: number | null) => (value === null || value === undefined ? fallback : toCount(value));
  return initial.map((step) => {
    const entry = entries.find((e) => (e as JobStep | null)?.key === step.key) as Record<string, unknown> | undefined;
    if (!entry || !states.includes(entry.state as JobStepState)) return { ...step };
    const code = entry.errorCode;
    return {
      ...step,
      state: entry.state as JobStepState,
      done: count(entry.done, step.done),
      total: count(entry.total, step.total),
      errorCode: code === null || code === undefined ? null : isCode(code) ? code : 'internal',
    };
  });
}

/** What a step did of its work. It counts in every state: a step that failed or waits to go on keeps what it reached. */
function shareOf(step: JobStep): number {
  if (isFinished(step)) return 1;
  if (!step.total || step.total <= 0) return 0;
  return Math.min(1, Math.max(0, (step.done ?? 0) / step.total));
}

/** Overall progress by the weight of each step, a whole number. 100 only when completed, else at most 99. */
export function weightedPercent<S extends JobStep>(status: JobStatus, steps: readonly S[], weightOf: (step: S) => number): number {
  if (status === 'completed') return 100;
  const all = steps.reduce((sum, step) => sum + weightOf(step), 0);
  if (all <= 0) return 0;
  const done = steps.reduce((sum, step) => sum + weightOf(step) * shareOf(step), 0);
  // The epsilon keeps a sum such as 28.999999999999996 at 29
  return Math.min(99, Math.floor((done * 100) / all + 1e-9));
}

/**
 * 1-based: the running step, or the first failed one, or the last. While the
 * job runs between two steps, the one that starts next, so the number does not
 * jump to a failed or the last step and back; of a cancelled job, the one it
 * was stopped in.
 */
export function stepIndexOf(status: JobStatus, steps: readonly JobStep[]): number {
  const states: JobStepState[] = isLive(status) || status === 'cancelled' ? ['running', 'waiting', 'failed'] : ['running', 'failed'];
  for (const state of states) {
    const index = steps.findIndex((step) => step.state === state);
    if (index >= 0) return index + 1;
  }
  return steps.length;
}

// ─── Changing ───────────────────────────────────────────────────────────────

/** A job that goes on: what is finished stays, the rest waits with the counts it reached. */
export const resumeSteps = <S extends JobStep>(steps: readonly S[]): S[] =>
  steps.map((step) => (isFinished(step) ? step : { ...step, state: 'waiting', errorCode: null }));

/**
 * The steps of a job whose process is gone: the running one failed with `code`,
 * or between two steps the next one, so that it is known where to go on. After
 * a step that failed, the later ones wait on purpose: no second failure.
 */
export function interruptSteps<S extends JobStep>(steps: readonly S[], code: NonNullable<S['errorCode']>): S[] {
  let index = steps.findIndex((step) => step.state === 'running');
  if (index < 0 && !steps.some((step) => step.state === 'failed')) index = steps.findIndex((step) => step.state === 'waiting');
  // Every step ended, and only the end of the job was not written
  if (index < 0 && steps.every(isFinished)) index = steps.length - 1;
  return steps.map((step, i) => (i === index ? { ...step, state: 'failed', errorCode: code } : step));
}

// ─── The steps of one kind of job ───────────────────────────────────────────

export interface JobStepDefinition<K extends string = string> {
  /** Stable, snake_case: the web finds its words by it. */
  key: K;
  /** Its part of the percentage, relative to the other steps of the run. */
  weight: number;
}

/**
 * The steps of one kind of job, in order, and the codes a step or the job can
 * have (why it failed, or why a step was skipped). One constant per process:
 *
 *   const IMPORT_STEPS = new JobSteps([{ key: 'parsing', weight: 20 }, ...], ['file_unreadable']);
 */
export class JobSteps<K extends string, C extends string> {
  private readonly codes: ReadonlySet<unknown>;
  private readonly weights: ReadonlyMap<string, number>;

  constructor(
    readonly definitions: readonly JobStepDefinition<K>[],
    codes: readonly C[],
  ) {
    this.codes = new Set<unknown>([...codes, ...COMMON_JOB_CODES]);
    this.weights = new Map(definitions.map((d) => [d.key, d.weight]));
  }

  /** The steps of a new run, all of them waiting. `only`: a step this run does not have is absent, not skipped. */
  initial(only?: readonly K[]): JobStep<K, C | CommonJobCode>[] {
    return this.definitions
      .filter(({ key }) => !only || only.includes(key))
      .map(({ key }) => ({ key, state: 'waiting', done: null, total: null, errorCode: null }));
  }

  /** The stored steps of a run, in order. */
  parse(stored: unknown): JobStep<K, C | CommonJobCode>[] {
    const keys = new Set((Array.isArray(stored) ? stored : []).map((e) => (e as JobStep | null)?.key));
    const own = this.definitions.map((d) => d.key).filter((key) => keys.has(key));
    return readSteps(this.initial(own.length > 0 ? own : undefined), stored, (code) => this.codes.has(code));
  }

  percent(status: JobStatus, steps: readonly JobStep[]): number {
    return weightedPercent(status, steps, (step) => this.weights.get(step.key) ?? 0);
  }

  /**
   * The view of a stored job; null without one. `can`: what this kind of job
   * supports for its object as it is now. It says nothing about the reader's
   * permission, which the route checks and the page checks before it shows a
   * button. A job that ended is not cancelled, and one that runs or completed
   * is not tried again.
   */
  view(row: JobRow | null | undefined, can: { cancel?: boolean; retry?: boolean } = {}): JobProgressView | null {
    if (!row) return null;
    const { status, errorCode } = row;
    const steps = this.parse(row.steps);
    return {
      kind: row.kind,
      status,
      percent: this.percent(status, steps),
      stepIndex: stepIndexOf(status, steps),
      stepCount: steps.length,
      steps,
      startedAt: row.startedAt.toISOString(),
      finishedAt: row.finishedAt?.toISOString() ?? null,
      updatedAt: row.updatedAt.toISOString(),
      startedBy: toStartedBy(row.startedByUser),
      errorCode: !errorCode ? null : this.codes.has(errorCode) ? errorCode : 'internal',
      canCancel: Boolean(can.cancel) && isLive(status),
      canRetry: Boolean(can.retry) && !isLive(status) && status !== 'completed',
    };
  }
}
