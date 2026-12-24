/**
 * The five steps of an ontology build and the pure functions over them
 * (OB.4, #694; decisions D2, D3 and D7 of epic #690).
 *
 * Steps hold keys, codes and counts only: never a description, an expression,
 * or a provider or database message.
 */
import { isBuildStepCode, type BuildStepCode } from './build-error-code';

/** In build order. The weights add up to 100. */
export const BUILD_STEPS = [
  { key: 'load_graph', weight: 15 },
  { key: 'embed_graph', weight: 20 },
  { key: 'seed_concepts', weight: 10 },
  { key: 'project_concepts', weight: 15 },
  { key: 'embed_concepts', weight: 40 },
] as const;

export type BuildStepKey = (typeof BUILD_STEPS)[number]['key'];
export const BUILD_STEP_KEYS: readonly BuildStepKey[] = BUILD_STEPS.map((step) => step.key);

export const BUILD_STEP_STATES = ['waiting', 'running', 'done', 'failed', 'skipped'] as const;
export type BuildStepState = (typeof BUILD_STEP_STATES)[number];

export const BUILD_KINDS = ['create', 'rebuild', 'retry'] as const;
export type BuildKind = (typeof BUILD_KINDS)[number];

export const BUILD_STATUSES = ['running', 'completed', 'partial', 'failed'] as const;
export type BuildStatus = (typeof BUILD_STATUSES)[number];
/** How a build can end. */
export type BuildOutcome = Exclude<BuildStatus, 'running'>;

export interface BuildStep {
  key: BuildStepKey;
  state: BuildStepState;
  done: number;
  total: number;
  /** Why the step failed or was skipped; null otherwise. */
  errorCode: BuildStepCode | null;
}

/**
 * Result of a rebuild (#696): counts, ids and concept names only, never a
 * question, SQL or an error message. A part that did not run is absent.
 */
export interface BuildReport {
  /**
   * Active verified queries run again, the ids of those that no longer ran and
   * were disabled, and of those not checked, which stay active: their SQL does
   * not tell which of several connections they use (absent when none).
   */
  verifiedQueries?: { checked: number; disabled: string[]; notChecked?: string[] };
  /** Business concepts checked, and the names of those mapped to a table or field the semantic model lacks. */
  concepts?: { checked: number; gaps: string[] };
}

/** The columns of an `ontology_builds` row the view reads. */
export interface BuildRow {
  kind: BuildKind;
  status: BuildStatus;
  steps: unknown;
  report?: unknown;
  startedAt: Date;
  finishedAt: Date | null;
}

/** `build` in the ontology responses. */
export interface BuildView {
  kind: BuildKind;
  status: BuildStatus;
  percent: number;
  /** 1-based. */
  stepIndex: number;
  stepCount: number;
  startedAt: Date;
  finishedAt: Date | null;
  steps: BuildStep[];
  report: BuildReport | null;
}

export const initialSteps = (): BuildStep[] =>
  BUILD_STEP_KEYS.map((key) => ({ key, state: 'waiting', done: 0, total: 0, errorCode: null }));

export const isFinished = (step: Pick<BuildStep, 'state'>): boolean => step.state === 'done' || step.state === 'skipped';

/** Whole, not negative; anything else is 0. */
export const toCount = (value: unknown): number =>
  typeof value === 'number' && Number.isFinite(value) && value > 0 ? Math.floor(value) : 0;

/** The stored steps, always five and in order; an unknown state or code never leaves the API. */
export function parseSteps(stored: unknown): BuildStep[] {
  const entries: unknown[] = Array.isArray(stored) ? stored : [];
  return initialSteps().map((step) => {
    const entry = entries.find((e) => (e as BuildStep | null)?.key === step.key) as Record<string, unknown> | undefined;
    if (!entry || !BUILD_STEP_STATES.includes(entry.state as BuildStepState)) return step;
    const code = entry.errorCode;
    return {
      key: step.key,
      state: entry.state as BuildStepState,
      done: toCount(entry.done),
      total: toCount(entry.total),
      errorCode: code === null || code === undefined ? null : isBuildStepCode(code) ? code : 'internal',
    };
  });
}

/**
 * The steps a retry starts with: everything before the first step that failed
 * stays as it is, and so do later steps that are done; the others wait. When
 * the graph itself was not loaded, all five run again (#696).
 */
export function retrySteps(previous: BuildStep[]): BuildStep[] {
  if (previous[0]?.state !== 'done') return initialSteps();
  const firstFailed = previous.findIndex((step) => step.state === 'failed');
  return initialSteps().map((fresh, i) => {
    const old = previous[i];
    const keep = old.state === 'done' || (old.state === 'skipped' && (firstFailed === -1 || i < firstFailed));
    return keep ? { ...old } : fresh;
  });
}

function stepShare(step: BuildStep): number {
  if (isFinished(step)) return 1;
  // A failed step keeps the share it reached, so the percentage never goes down.
  if (step.state === 'waiting' || step.total <= 0) return 0;
  return Math.min(1, Math.max(0, step.done / step.total));
}

/**
 * Overall progress, a whole number: finished step weights + weight × done/total
 * of a started step (D3). 100 only for a completed build, else at most 99.
 */
export function buildPercent(status: BuildStatus, steps: BuildStep[]): number {
  if (status === 'completed') return 100;
  const sum = BUILD_STEPS.reduce((acc, { key, weight }) => {
    const step = steps.find((s) => s.key === key);
    return step ? acc + weight * stepShare(step) : acc;
  }, 0);
  // The epsilon keeps a sum such as 28.999999999999996 at 29.
  return Math.min(99, Math.floor(sum + 1e-9));
}

/**
 * 1-based: the running step, or the first failed one, or the last. While the
 * build runs between two steps, the step that starts next, so the number does
 * not jump to a failed or the last step and back.
 */
export function buildStepIndex(status: BuildStatus, steps: BuildStep[]): number {
  const states: BuildStepState[] = status === 'running' ? ['running', 'waiting', 'failed'] : ['running', 'failed'];
  for (const state of states) {
    const index = steps.findIndex((step) => step.state === state);
    if (index >= 0) return index + 1;
  }
  return steps.length;
}

/** The API view of a stored build; null when the ontology has no build row. */
export function toBuildView(row: BuildRow | null | undefined): BuildView | null {
  if (!row) return null;
  const steps = parseSteps(row.steps);
  return {
    kind: row.kind,
    status: row.status,
    percent: buildPercent(row.status, steps),
    stepIndex: buildStepIndex(row.status, steps),
    stepCount: steps.length,
    startedAt: row.startedAt,
    finishedAt: row.finishedAt,
    steps,
    report: (row.report as BuildReport | null | undefined) ?? null,
  };
}

/** Error message of an ontology whose build was cut short by an API restart (#535, #696). */
export const CREATION_INTERRUPTED_MESSAGE = 'The build was interrupted by an API restart. Try the build again.';

/**
 * The build after an API restart cut it short. The running step failed with
 * `interrupted`; between two steps it is the next one, so a retry knows where
 * to continue. An ontology that is `ready` keeps its graph: the build is
 * `partial`, or `completed` when all its steps had ended well and only the last
 * write was missing. Any other status is a `failed` build.
 */
export function interruptedBuild(
  ontologyStatus: string,
  stored: BuildStep[],
): { status: BuildOutcome; steps: BuildStep[] } {
  const ready = ontologyStatus === 'ready';
  if (ready && stored.every(isFinished)) return { status: 'completed', steps: stored };

  const running = stored.findIndex((step) => step.state === 'running');
  const waiting = stored.findIndex((step) => step.state === 'waiting');
  let index = running >= 0 ? running : waiting;
  // Every step ended, yet the ontology was not marked ready.
  if (index < 0 && stored.every(isFinished)) index = stored.length - 1;
  // A partial build stopped after a failed step: the later steps wait on purpose.
  if (running < 0 && stored.some((step) => step.state === 'failed')) index = -1;

  return {
    status: ready ? 'partial' : 'failed',
    steps: stored.map((step, i) => (i === index ? { ...step, state: 'failed', errorCode: 'interrupted' } : step)),
  };
}
