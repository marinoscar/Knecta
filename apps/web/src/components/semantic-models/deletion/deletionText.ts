// Every word about deleting a semantic model (#826): the steps, the reasons it
// stopped, why it did not start, and the message at the end.
import { hasErrorCode, hasErrorStatus } from '../../../services/errorCodes';
import type { SemanticModel } from '../../../types';
import type { JobProgressView } from '../../../types/jobProgress';
import { CATCHES_UP, type JobStatusCompactProps } from '../../../ui';
import { deletionDisplayStatus, deletionStepOf, startedText } from '../../ontologies/deletion/deletionText';

// ─── State ───────────────────────────────────────────────────────────────────

type Deletable = Pick<SemanticModel, 'status' | 'deletion'>;

export const isModelDeleting = (model: Pick<SemanticModel, 'status'>): boolean => model.status === 'deleting';

/** Waits for a person to continue it, who may be someone else than the one looking at it. */
export const isModelDeletionStopped = (model: Deletable): boolean => isModelDeleting(model) && model.deletion?.status === 'stopped';

/** Any deletion that did not stop, also one with no recorded progress, is under way. */
export const isModelDeletionRunning = (model: Deletable): boolean => isModelDeleting(model) && !isModelDeletionStopped(model);

// ─── Steps ───────────────────────────────────────────────────────────────────

const STEP: Record<string, { title: string; detail: string }> = {
  take_out_of_use: { title: 'Take it out of use', detail: 'It can no longer be edited, regenerated or used for a new ontology' },
  delete_review: { title: 'Delete the review history', detail: 'Decisions and checks of every dataset, field, relationship and metric' },
  delete_runs: { title: 'Delete runs and AI traces', detail: 'Generation runs, suggestions and drafts' },
  delete_model: { title: 'Delete the model', detail: 'With its generation context and its sources' },
};

export const modelDeletionStepTitle = (key: string): string => STEP[key]?.title ?? 'Delete';
export const modelDeletionStepDetail = (key: string): string => STEP[key]?.detail ?? '';

export function currentModelDeletionStep(deletion: Pick<JobProgressView, 'stepIndex' | 'steps'>): string {
  const step = deletion.steps[deletion.stepIndex - 1];
  return step ? modelDeletionStepTitle(step.key) : '';
}

/** One line for the list: "Step 2 of 4 · Delete the review history". */
export function modelDeletionListLine(deletion: JobProgressView): string {
  const line = `${deletionStepOf(deletion)} · ${currentModelDeletionStep(deletion)}`;
  return deletion.status === 'stopped' ? `Stopped at ${line.charAt(0).toLowerCase()}${line.slice(1)}` : line;
}

/** A model's status for `JobStatusCompact`: how far its deletion is, or only its chip. */
export function modelJobStatus(model: Pick<SemanticModel, 'name' | 'status' | 'deletion'>): JobStatusCompactProps {
  if (!isModelDeleting(model)) return { status: model.status };
  const { name, deletion } = model;
  return {
    status: deletionDisplayStatus(model),
    ...(deletion && {
      line: modelDeletionListLine(deletion),
      percent: deletion.percent,
      percentLabel: `Progress of the deletion of ${name}`,
      tone: isModelDeletionStopped(model) ? ('error' as const) : null,
    }),
  };
}

/** Why the deletion stopped, in plain words, never the code. */
export const modelDeletionErrorText = (code: string | null): string =>
  code === 'database_error'
    ? 'The database did not answer as expected after 3 tries. Try again in a few minutes.'
    : 'Something went wrong on the server. Try again, and tell your administrator if it happens again.';

const CANNOT_USE = 'What was removed cannot be brought back, so this semantic model cannot be used again.';

export const MODEL_DELETION_TEXT = {
  /** After "Connection lost." while a deletion is followed. */
  connectionLost: `This does not stop the deletion. ${CATCHES_UP}`,
  stoppedConnectionLost: CATCHES_UP,
  title: 'Deleting this semantic model',
  stoppedTitle: 'The deletion stopped before the end',
  footer:
    'You can leave this page or close the browser: the deletion continues, even if Knecta restarts. It cannot be stopped or undone. The model leaves the list when all four steps are done.',
  phoneFooter: 'You can leave this page: the deletion continues, even if Knecta restarts. It cannot be stopped or undone.',
  stoppedFooter: `${CANNOT_USE} Continue picks up from where it stopped.`,
  askSomeone: `${CANNOT_USE} Ask someone who can delete semantic models to continue it.`,
};

/** "Started by María López at 10:42". */
export const modelDeletionStartedText = ({ startedAt, startedBy }: Pick<JobProgressView, 'startedAt' | 'startedBy'>): string =>
  startedText({ startedAt, startedBy: startedBy && { id: startedBy.id, displayName: startedBy.name } });

/** The end, for the person who was looking. */
export const modelsDeletedText = (names: string[]): string =>
  `${names.map((n) => `“${n}”`).join(', ')} ${names.length === 1 ? 'was' : 'were'} deleted.`;

// ─── Refusals ────────────────────────────────────────────────────────────────

/** Why a deletion did not start. `outOfDate`: the page should ask the API again. */
export function modelDeleteStartError(err: unknown): { message: string; outOfDate: boolean } {
  if (hasErrorCode(err, 'RUN_IN_PROGRESS')) return { message: 'A run of this semantic model is in progress. You can delete it when the run ends.', outOfDate: true };
  if (hasErrorCode(err, 'SEMANTIC_MODEL_DELETING')) return { message: 'This semantic model is already being deleted.', outOfDate: true };
  if (hasErrorStatus(err, 404)) return { message: 'This semantic model was already deleted.', outOfDate: true };
  return { message: err instanceof Error && err.message ? err.message : 'Failed to delete semantic model', outOfDate: hasErrorStatus(err, 409) };
}
