/**
 * What waits in a bulk synonym job (#827), and every word about it. The API
 * keeps a job for 24 hours after it ended, also when its suggestions were
 * saved, so what still waits is told from the model document.
 */
import type { BulkSynonymItem, BulkSynonymsJob } from '../../../services/semanticModelBulkSynonyms';
import { isSynonymJobLive } from '../../../services/semanticModelBulkSynonyms';
import { BUDGET_STOP_STATUS, BUDGET_STOP_TEXT, isBudgetStop } from '../../ai-usage/budgetText';
import type { JobProgressStep, JobProgressView } from '../../../types/jobProgress';
import type { ProgressStep } from '../../../ui';
import { fieldValues, findField } from './datasetDocument';

type Doc = Record<string, unknown> | null;

const num = (n: number) => n.toLocaleString('en-US');
export const plural = (n: number, one: string, many: string) => `${num(n)} ${n === 1 ? one : many}`;

// ─── What waits ──────────────────────────────────────────────────────────────

/** Suggestions this person can tick: another dataset or field does not use them. */
const isUsable = (item: BulkSynonymItem) => item.suggestions.some((s) => !s.conflict);

/** Fields with a suggestion that are in the model and still have no synonym. */
export function waitingFields(job: BulkSynonymsJob | null, document: Doc): number {
  return (job?.result?.items ?? []).filter((item) => {
    if (!isUsable(item)) return false;
    const field = findField(document, `${item.dataset}.${item.field}`);
    return field !== null && fieldValues(field).synonyms.length === 0;
  }).length;
}

/** It failed before any field was answered: there is only the reason to show. */
export const failedWithNothing = (job: BulkSynonymsJob): boolean => job.progress.status === 'failed' && !job.result?.items.length;

/** Opening the dialog shows this job; otherwise it asks for new suggestions. */
export function isWorthShowing(job: BulkSynonymsJob, document: Doc, saved: boolean): boolean {
  if (isSynonymJobLive(job)) return true;
  if (saved) return false;
  if (waitingFields(job, document) > 0) return true;
  const { items = [], skipped = [] } = job.result ?? {};
  // They were saved elsewhere, or the fields got synonyms by hand
  if (items.some(isUsable)) return false;
  // Nothing to tick, but asking again would spend tokens before the person knows why
  return job.progress.status === 'failed' || (job.progress.status === 'completed' && items.length + skipped.length > 0);
}

/** Fields the job ended before asking about. */
export function notAsked({ result }: BulkSynonymsJob): number {
  return result ? Math.max(0, result.fieldCount - result.items.length - result.skipped.length) : 0;
}

// ─── What this browser remembers ─────────────────────────────────────────────

/** The job this person saved from, or whose banner they hid. */
export interface SynonymJobNote {
  jobId: string;
  saved: boolean;
}

const noteKey = (modelId: string) => `knecta.semanticModel.synonymJob.${modelId}`;

export function readNote(modelId: string): SynonymJobNote | null {
  try {
    const note = JSON.parse(window.localStorage.getItem(noteKey(modelId)) ?? 'null') as SynonymJobNote | null;
    return typeof note?.jobId === 'string' ? note : null;
  } catch {
    return null;
  }
}

export function writeNote(modelId: string, note: SynonymJobNote): void {
  try {
    window.localStorage.setItem(noteKey(modelId), JSON.stringify(note));
  } catch {
    // Storage refused (private mode, quota): the choice still holds for this visit.
  }
}

// ─── Words ───────────────────────────────────────────────────────────────────

const STEP: Record<string, { title: string; detail: string }> = {
  read_fields: { title: 'Read the fields', detail: 'Names, descriptions and the generation context' },
  ask_model: { title: 'Ask the AI model', detail: 'In groups of fields per dataset, two at a time' },
  check_suggestions: { title: 'Check the suggestions', detail: 'Duplicates removed, clashes with other fields marked' },
};
const stepTitle = (key: string) => STEP[key]?.title ?? 'Work on the suggestions';

function stepStateText({ state, done, total }: JobProgressStep): string {
  const count = total !== null && total > 0 ? `${num(done ?? 0)} of ${plural(total, 'field', 'fields')}` : null;
  if (state === 'done') return 'Done';
  if (state === 'running') return count ?? 'Working';
  if (state === 'failed') return count ? `Stopped at ${count}` : 'Stopped';
  return state === 'skipped' ? 'Skipped' : 'Waiting';
}

export const progressSteps = ({ steps }: JobProgressView): ProgressStep[] =>
  steps.map((step) => ({
    key: step.key,
    title: stepTitle(step.key),
    state: step.state,
    stateText: stepStateText(step),
    detail: STEP[step.key]?.detail ?? null,
    percent: step.state === 'running' && step.total ? ((step.done ?? 0) / step.total) * 100 : null,
  }));

/** "Step 2 of 3", or that the person's Stop is on its way. */
export const stepOf = ({ stepIndex, stepCount, canCancel }: JobProgressView): string => (canCancel ? `Step ${stepIndex} of ${stepCount}` : 'Stopping…');

export function currentStep({ steps, stepIndex }: JobProgressView): string {
  const step = steps[stepIndex - 1];
  return step ? stepTitle(step.key) : '';
}

/** Null until the fields are read. */
export const fieldTotal = ({ steps }: JobProgressView): number | null => steps.find((s) => s.key === 'ask_model')?.total ?? null;

const FAILURE: Record<string, string> = {
  TOKEN_BUDGET_EXCEEDED: BUDGET_STOP_TEXT,
  suggestions_failed: 'The AI model could not suggest synonyms for any batch.',
  llm_timeout: 'The AI model took too long for every batch.',
  context_exceeds_model_window: 'The context does not fit the AI model. Shorten the context, or ask an administrator for a model that reads more.',
  interrupted: 'Knecta restarted while it worked on these suggestions.',
};
export const failureText = (errorCode: string | null): string => FAILURE[errorCode ?? ''] ?? 'Something went wrong while Knecta worked on these suggestions.';

/** It ended at the person's daily AI budget (#998): a card says so, with the retry. */
export const stoppedAtBudget = ({ progress }: BulkSynonymsJob): boolean => progress.status === 'failed' && isBudgetStop(progress.errorCode);

/** Why a job that ended early has only a part, or nothing; null for one that completed. */
export function endedEarlyText(job: BulkSynonymsJob): string | null {
  const { status, errorCode } = job.progress;
  if (status !== 'failed' && status !== 'cancelled') return null;
  const reason = status === 'cancelled' ? 'You stopped this request.' : isBudgetStop(errorCode) ? BUDGET_STOP_STATUS : failureText(errorCode);
  if (!job.result?.items.length) return `${reason} ${status === 'cancelled' ? 'No field was answered before that.' : `Nothing was changed.${isBudgetStop(errorCode) ? '' : ' Try again.'}`}`;
  const missing = notAsked(job);
  const rest = missing > 0 ? ` ${plural(missing, 'field was', 'fields were')} not asked about: save these first, then ask again for the rest.` : '';
  return `${reason} The suggestions made before that are below.${rest}`;
}
