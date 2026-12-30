/**
 * The steps of a generation run and the progress view of a stored one (#821).
 * Pure. A run keeps its steps in `progress`, next to what its screens show
 * beside them. Names, codes and counts only.
 */
import { JobSteps, interruptSteps, isFinished, type JobProgressView, type JobStarter, type JobStatus, type JobStep, type CommonJobCode } from '../../common/jobs/job-steps';
import { TOKEN_BUDGET_EXCEEDED } from '../../ai-usage/token-budget.exception';
import type { CheckedRelationship } from '../agent/relationships/relationship-progress';
import { truncateMessage } from '../agent/report/run-report';
import { LIVE_RUN_STATUSES } from '../agent/run-cancellation';
import { isRegenerationPlan } from '../regeneration/regeneration-types';

/** Why a step was skipped or failed, or a run ended short. */
export const RUN_CODES = [
  /** Skipped: a setting switches the step off. */
  'switched_off',
  /** Skipped: there was nothing for it in these tables. */
  'nothing_to_do',
  /** Skipped: this regeneration was asked for without metrics. */
  'not_requested',
  'no_tables_read',
  /** The tables were read, and no answer of the model could be used. */
  'no_tables_described',
  /** The provider could not be reached, or answered with an error. */
  'llm_error',
  /** The provider refused the key. */
  'llm_key_refused',
  /** There was no provider any more when the run started to work. */
  'llm_not_configured',
  'model_invalid',
  /** The regenerated part does not fit the model any more; the model is unchanged. */
  'merge_failed',
  'model_not_found',
  'context_exceeds_model_window',
  /** The person who started it reached their daily cap (#991). */
  TOKEN_BUDGET_EXCEEDED,
  /** A run of an older version that never started. */
  'abandoned',
] as const;
export type RunCode = (typeof RUN_CODES)[number] | CommonJobCode;

export type RunStepKey =
  | 'read_context'
  | 'profile_tables'
  | 'collect_evidence'
  | 'describe_datasets'
  | 'prove_relationships'
  | 'cross_source_relationships'
  | 'suggest_domains'
  | 'check_metrics'
  | 'verify_and_save';
export type RunStep = JobStep<RunStepKey, RunCode>;

/** The weights follow how long a step takes: one model call per table is most of a run. */
export const RUN_STEPS = new JobSteps<RunStepKey, (typeof RUN_CODES)[number]>(
  [
    { key: 'read_context', weight: 2 },
    { key: 'profile_tables', weight: 15 },
    { key: 'collect_evidence', weight: 5 },
    { key: 'describe_datasets', weight: 38 },
    { key: 'prove_relationships', weight: 12 },
    { key: 'cross_source_relationships', weight: 10 },
    { key: 'suggest_domains', weight: 3 },
    { key: 'check_metrics', weight: 7 },
    { key: 'verify_and_save', weight: 8 },
  ],
  RUN_CODES,
);

/** The nodes of the graph: the step each belongs to, and the words of its `step_start` event. */
export const RUN_NODES: Record<string, { step: RunStepKey; label: string }> = {
  read_context: { step: 'read_context', label: 'Read your context' },
  profile_tables: { step: 'profile_tables', label: 'Profiling Tables' },
  collect_evidence: { step: 'collect_evidence', label: 'Learn from how the data is used' },
  describe_datasets: { step: 'describe_datasets', label: 'Describing Datasets' },
  discover_relationships: { step: 'prove_relationships', label: 'Analyzing Relationships' },
  generate_relationships: { step: 'prove_relationships', label: 'Generating Relationships' },
  prove_relationships: { step: 'prove_relationships', label: 'Proving Relationships' },
  cross_source_relationships: { step: 'cross_source_relationships', label: 'Relationships Across Connections' },
  suggest_domains: { step: 'suggest_domains', label: 'Suggesting Domains' },
  propose_metrics: { step: 'check_metrics', label: 'Proposing Metrics' },
  check_metrics: { step: 'check_metrics', label: 'Checking Metrics' },
  assemble_model: { step: 'verify_and_save', label: 'Assembling Model' },
  verify_model: { step: 'verify_and_save', label: 'Verifying Model' },
  repair_model: { step: 'verify_and_save', label: 'Repairing Model' },
  persist_model: { step: 'verify_and_save', label: 'Saving Model' },
  fail_run: { step: 'verify_and_save', label: 'Run Failed' },
};

/** A new run. The step between connections is there only when there are several. */
export function newRunSteps(tables: number, severalConnections: boolean): RunStep[] {
  const keys = RUN_STEPS.definitions.map(({ key }) => key).filter((key) => severalConnections || key !== 'cross_source_relationships');
  return RUN_STEPS.initial(keys).map((step) => (step.key === 'profile_tables' ? { ...step, total: tables } : step));
}

export interface TokensUsed {
  prompt: number;
  completion: number;
  total: number;
}

/** What a run shows beside its steps. */
export interface RunExtras {
  /** The node that works, or worked last. */
  currentStep: string | null;
  failedTables: string[];
  tokensUsed: TokensUsed;
  /** Of a run over several connections, once one is checked. */
  relationships: CheckedRelationship[];
}
export const NO_EXTRAS: RunExtras = { currentStep: null, failedTables: [], tokensUsed: { prompt: 0, completion: 0, total: 0 }, relationships: [] };

const stepOf = (steps: readonly JobStep[], key: RunStepKey) => steps.find((step) => step.key === key);

/** The counts of the fields from before #821, which the web, home and API clients read for one more release. */
function tableCounts(steps: readonly JobStep[]) {
  const [profiled, described] = [stepOf(steps, 'profile_tables'), stepOf(steps, 'describe_datasets')];
  return {
    ...(typeof profiled?.done === 'number' ? { profiledTables: profiled.done } : {}),
    // Above 0 it means that describing has started
    completedTables: described?.done ?? 0,
    totalTables: described?.total ?? profiled?.total ?? 0,
  };
}

/** `semantic_model_runs.progress`. */
export function storedProgress(state: { steps: readonly RunStep[]; errorCode?: string | null; errorDetails?: unknown } & RunExtras) {
  const { steps, errorCode, errorDetails, currentStep, failedTables, tokensUsed, relationships } = state;
  return {
    steps,
    errorCode: errorCode ?? null,
    ...(errorDetails ? { errorDetails } : {}),
    currentStep,
    failedTables,
    tokensUsed,
    ...(relationships.length > 0 ? { relationships } : {}),
    // Home reads these two from the row
    ...tableCounts(steps),
  };
}

type Stored = Partial<ReturnType<typeof storedProgress>> & Record<string, unknown>;
const readStored = (progress: unknown): Stored => (progress && typeof progress === 'object' && !Array.isArray(progress) ? (progress as Stored) : {});

/** The stored progress of a run that someone other than its worker ends. */
export function interruptedProgress(progress: unknown, code: 'interrupted' | 'abandoned') {
  const { currentStep, currentStepLabel, ...stored } = readStored(progress);
  return { ...stored, steps: interruptSteps(RUN_STEPS.parse(stored.steps), code), errorCode: code };
}

/** Said of a run that ended for a reason Knecta has no code for. */
export const INTERNAL_FAILURE = 'The run ended because of an unexpected error; the log of the server names its kind';

/**
 * What a person reads of why a run failed: its message and its report. A run of
 * before #1379 stored the text of whatever ended it, which can name the host or
 * the login of a connection; without a code of its own it is not repeated.
 */
export function shownFailure<R>(row: { errorMessage: string | null; report?: R }, errorCode: string | null): { errorMessage: string | null; report: R | null } {
  const { errorMessage, report = null as R | null } = row;
  if (errorCode !== 'internal' || !errorMessage || errorMessage === INTERNAL_FAILURE) return { errorMessage, report };
  const validation = (report as { validation?: { fatal?: unknown } } | null)?.validation;
  if (!Array.isArray(validation?.fatal)) return { errorMessage: INTERNAL_FAILURE, report };
  const stored = truncateMessage(errorMessage);
  const fatal = validation.fatal.map((line) => (line === stored ? INTERNAL_FAILURE : line));
  return { errorMessage: INTERNAL_FAILURE, report: { ...report, validation: { ...validation, fatal } } as R };
}

/** What the view reads of a run row. */
export interface RunProgressRow {
  status: string;
  plan?: unknown;
  progress?: unknown;
  startedAt?: Date | null;
  createdAt?: Date;
  completedAt?: Date | null;
  updatedAt?: Date;
  createdByUser?: JobStarter | null;
}

/** The progress of a run: the view of every job, and what only a run has. */
export interface RunProgressView extends JobProgressView {
  /** The numbers behind `context_exceeds_model_window`. */
  errorDetails: Record<string, unknown> | null;
  /** Tables that could not be profiled or described. */
  failedTables: string[];
  tokensUsed: TokensUsed;
  relationships?: CheckedRelationship[];
  /** Deprecated (#821), all of these: derived from the steps for one release. */
  currentStep: string | null;
  currentStepLabel: string | null;
  profiledTables?: number;
  completedTables: number;
  totalTables: number;
  percentComplete: number;
}

/**
 * The row's status and its steps are written one after the other when a run
 * ends (the model and the status commit together), and a person's cancel
 * writes the status only: the status decides, and the steps follow it here.
 */
function settled(row: RunProgressRow, stored: Stored): { status: JobStatus; steps: RunStep[]; errorCode: string | null } {
  const steps = RUN_STEPS.parse(stored.steps);
  const errorCode = typeof stored.errorCode === 'string' ? stored.errorCode : null;
  switch (row.status) {
    case 'pending':
      return { status: 'queued', steps, errorCode };
    case 'completed': {
      const ended = steps.map((step): RunStep => (isFinished(step) || step.state === 'failed' ? step : { ...step, state: 'done', done: step.total ?? step.done }));
      return { status: ended.some((step) => step.state === 'failed') ? 'partial' : 'completed', steps: ended, errorCode };
    }
    case 'failed': {
      // Until the worker writes the code, that of a table step that found nothing: the run failed because of it
      const tableStep = (['profile_tables', 'describe_datasets'] as const).map((key) => stepOf(steps, key)).find((step) => step?.state === 'failed');
      const code = (errorCode ?? tableStep?.errorCode ?? 'internal') as RunCode;
      const open = steps.some((step) => step.state === 'running') || !steps.some((step) => step.state === 'failed');
      return { status: 'failed', steps: open ? interruptSteps(steps, code) : steps, errorCode: code };
    }
    case 'cancelled':
      return { status: 'cancelled', steps: steps.map((step): RunStep => (step.state === 'running' ? { ...step, state: 'waiting' } : step)), errorCode: null };
    default:
      return { status: 'running', steps, errorCode };
  }
}

export function runProgressView(row: RunProgressRow): RunProgressView {
  const stored = readStored(row.progress);
  const { status, steps, errorCode } = settled(row, stored);
  const createdAt = row.createdAt ?? new Date(0);
  const view = RUN_STEPS.view(
    {
      kind: isRegenerationPlan(row.plan) ? 'regenerate' : 'generate',
      status,
      steps,
      errorCode,
      startedAt: row.startedAt ?? createdAt,
      finishedAt: row.completedAt ?? null,
      updatedAt: row.updatedAt ?? createdAt,
      startedByUser: row.createdByUser,
    },
    { cancel: true },
  )!;
  const live = (LIVE_RUN_STATUSES as readonly string[]).includes(row.status);
  const currentStep = live && typeof stored.currentStep === 'string' ? stored.currentStep : null;
  const relationships = Array.isArray(stored.relationships) ? stored.relationships : [];
  const counts = tableCounts(steps);
  return {
    ...view,
    errorDetails: (stored.errorDetails as Record<string, unknown> | undefined) ?? null,
    failedTables: Array.isArray(stored.failedTables) ? stored.failedTables : [],
    tokensUsed: stored.tokensUsed ?? NO_EXTRAS.tokensUsed,
    ...(relationships.length > 0 ? { relationships } : {}),
    currentStep,
    currentStepLabel: currentStep ? (RUN_NODES[currentStep]?.label ?? currentStep) : null,
    ...counts,
    // A run from before #821 has counts and no steps
    completedTables: counts.completedTables || (typeof stored.completedTables === 'number' ? stored.completedTables : 0),
    totalTables: counts.totalTables || (typeof stored.totalTables === 'number' ? stored.totalTables : 0),
    percentComplete: row.status === 'completed' ? 100 : view.percent,
  };
}
