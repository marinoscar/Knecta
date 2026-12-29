/**
 * The five steps of an ontology build and the pure functions over them
 * (OB.4, #694; decisions D2, D3 and D7 of epic #690).
 *
 * Steps hold keys, codes and counts only: never a description, an expression,
 * or a provider or database message.
 */
import {
  interruptSteps,
  isFinished,
  JOB_STEP_STATES,
  readSteps,
  stepIndexOf,
  toStartedBy,
  weightedPercent,
  type JobProgressView,
  type JobStarter,
  type JobStepState,
} from '../../common/jobs/job-steps';
import { isBuildStepCode, type BuildStepCode } from './build-error-code';

export { isFinished, toCount } from '../../common/jobs/job-steps';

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

export const BUILD_STEP_STATES = JOB_STEP_STATES;
export type BuildStepState = JobStepState;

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
  /**
   * Business concepts checked, the names of those mapped to a table or field
   * the semantic model lacks, and how many seeded drafts have a description
   * that differs from the text of their dataset or field (#1139; absent when
   * not counted). The rebuild changes none of them.
   */
  concepts?: { checked: number; gaps: string[]; descriptionsBehind?: number };
  /**
   * Relationships in the graph that no answer joins on, because their check was
   * inconclusive and no person accepted them (#1345). Absent when there are
   * none. The first build of an ontology reports it too.
   */
  relationships?: { heldBack: number };
}

/** The columns of an `ontology_builds` row the view reads. */
export interface BuildRow {
  kind: BuildKind;
  status: BuildStatus;
  steps: unknown;
  report?: unknown;
  startedAt: Date;
  finishedAt: Date | null;
  updatedAt?: Date;
  startedByUser?: JobStarter | null;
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
  /** This and the next three as in every job (`JobProgressView`); absent when the row was read without `updatedAt`. */
  updatedAt?: Date;
  startedBy?: { id: string; name: string } | null;
  canCancel?: boolean;
  canRetry?: boolean;
}

/** The view of a row read with `updatedAt`, as the routes do. */
type FullBuildView = BuildView & Required<Pick<BuildView, 'updatedAt' | 'startedBy' | 'canCancel' | 'canRetry'>>;

export const initialSteps = (): BuildStep[] =>
  BUILD_STEP_KEYS.map((key) => ({ key, state: 'waiting', done: 0, total: 0, errorCode: null }));

/** The stored steps, always five and in order; an unknown state or code never leaves the API. */
export const parseSteps = (stored: unknown): BuildStep[] => readSteps(initialSteps(), stored, isBuildStepCode);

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

const WEIGHTS = Object.fromEntries(BUILD_STEPS.map(({ key, weight }) => [key, weight])) as Record<BuildStepKey, number>;

/** Overall progress (D3), a whole number: 100 only for a completed build, else at most 99. */
export const buildPercent = (status: BuildStatus, steps: BuildStep[]): number => weightedPercent(status, steps, ({ key }) => WEIGHTS[key]);

export const buildStepIndex = (status: BuildStatus, steps: BuildStep[]): number => stepIndexOf(status, steps);

/**
 * The API view of a stored build; null when the ontology has no build row. A
 * build cannot be cancelled; one that ended short can be retried, unless its
 * ontology is being deleted.
 */
export function toBuildView(row: (BuildRow & { updatedAt: Date }) | null | undefined, ontologyStatus?: string): FullBuildView | null;
export function toBuildView(row: BuildRow | null | undefined, ontologyStatus?: string): BuildView | null;
export function toBuildView(row: BuildRow | null | undefined, ontologyStatus?: string): BuildView | null {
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
    ...(row.updatedAt && {
      updatedAt: row.updatedAt,
      startedBy: toStartedBy(row.startedByUser),
      canCancel: false,
      canRetry: (row.status === 'failed' || row.status === 'partial') && ontologyStatus !== 'deleting',
    }),
  };
}

/** The same build as the view every job has. */
export function buildProgressView(row: BuildRow & { updatedAt: Date }, ontologyStatus?: string): JobProgressView {
  const { report: _, startedAt, finishedAt, updatedAt, ...view } = toBuildView(row, ontologyStatus)!;
  return {
    ...view,
    startedAt: startedAt.toISOString(),
    finishedAt: finishedAt?.toISOString() ?? null,
    updatedAt: updatedAt.toISOString(),
    // A build keeps no code of its own: the step that failed has it
    errorCode: view.status === 'running' ? null : (view.steps.find((step) => step.state === 'failed')?.errorCode ?? null),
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
  return { status: ready ? 'partial' : 'failed', steps: interruptSteps(stored, 'interrupted') };
}
