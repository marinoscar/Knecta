/**
 * The five steps of an ontology deletion and the pure functions over them
 * (#747, #748). Steps hold keys, codes and counts only: never a chat title, a
 * question, a description, a value or a database message.
 */
import { readSteps, toCount, toStartedBy, type JobProgressView, type JobStarter } from '../../common/jobs/job-steps';
import { isDeletionErrorCode, type DeletionErrorCode } from './deletion-error-code';

/** In order. `take_out_of_use` deletes nothing, so it has no count. */
export const DELETION_STEP_KEYS = ['take_out_of_use', 'delete_graph', 'delete_glossary', 'delete_chats', 'delete_rest'] as const;
export type DeletionStepKey = (typeof DELETION_STEP_KEYS)[number];

export const DELETION_STEP_STATES = ['waiting', 'running', 'done', 'failed'] as const;
export type DeletionStepState = (typeof DELETION_STEP_STATES)[number];

export const DELETION_STATUSES = ['running', 'stopped'] as const;
export type DeletionStatus = (typeof DELETION_STATUSES)[number];

export interface DeletionStep {
  key: DeletionStepKey;
  state: DeletionStepState;
  /** Items deleted. */
  done: number;
  /** Items counted before the first was deleted; null until then, and always for `take_out_of_use`. */
  total: number | null;
  /** Why the step failed; null otherwise. */
  errorCode: DeletionErrorCode | null;
}

/** Items left to delete, per counted step. */
export type DeletionCounts = Record<Exclude<DeletionStepKey, 'take_out_of_use'>, number>;

/** The columns of an `ontology_deletions` row the view reads. */
export interface DeletionRow {
  status: DeletionStatus;
  steps: unknown;
  errorCode: string | null;
  startedAt: Date;
  stoppedAt: Date | null;
  updatedAt?: Date;
  startedByUser?: JobStarter | null;
}

/** `deletion` in the ontology responses. */
export interface DeletionView {
  status: DeletionStatus;
  /** Whole, 0 to 99: an ontology that is gone answers 404. */
  percent: number;
  /** 1-based index of the step that runs or stopped. */
  stepIndex: number;
  stepCount: number;
  steps: DeletionStep[];
  errorCode: DeletionErrorCode | null;
  startedAt: Date;
  startedBy: { id: string; displayName: string | null } | null;
  stoppedAt: Date | null;
  /** This and the next two as in every job; absent when the row was read without `updatedAt`. */
  updatedAt?: Date;
  canCancel?: boolean;
  canRetry?: boolean;
}

/** The view of a row read with `updatedAt`, as the routes do. */
type FullDeletionView = DeletionView & Required<Pick<DeletionView, 'updatedAt' | 'canCancel' | 'canRetry'>>;

export const initialDeletionSteps = (): DeletionStep[] =>
  DELETION_STEP_KEYS.map((key) => ({ key, state: 'waiting', done: 0, total: null, errorCode: null }));

const codeOf = (value: unknown): DeletionErrorCode | null =>
  value === null || value === undefined ? null : isDeletionErrorCode(value) ? value : 'internal';

/** The stored steps, always five and in order; an unknown state or code never leaves the API. */
export const parseDeletionSteps = (stored: unknown): DeletionStep[] =>
  readSteps(initialDeletionSteps(), stored, isDeletionErrorCode, DELETION_STEP_STATES).map((step) => ({
    ...step,
    total: step.total === null ? null : Math.max(step.done, step.total),
  }));

const change = (steps: DeletionStep[], key: DeletionStepKey, patch: (step: DeletionStep) => Partial<DeletionStep>): DeletionStep[] =>
  steps.map((step) => (step.key === key ? { ...step, ...patch(step) } : step));

export const startStep = (steps: DeletionStep[], key: DeletionStepKey): DeletionStep[] =>
  change(steps, key, () => ({ state: 'running', errorCode: null }));

/** `count` more items deleted. More than were counted raises the total, so `done` never passes it. */
export const advanceStep = (steps: DeletionStep[], key: DeletionStepKey, count: number): DeletionStep[] =>
  change(steps, key, ({ done, total }) => {
    const next = done + toCount(count);
    return { done: next, total: Math.max(total ?? 0, next) };
  });

/** The total becomes what was really deleted: an item can have gone with another. */
export const endStep = (steps: DeletionStep[], key: DeletionStepKey): DeletionStep[] =>
  change(steps, key, ({ done, total }) => ({ state: 'done', total: total === null ? null : done, errorCode: null }));

export const failStep = (steps: DeletionStep[], key: DeletionStepKey, code: DeletionErrorCode): DeletionStep[] =>
  change(steps, key, () => ({ state: 'failed', errorCode: code }));

/** A continued deletion: what is done stays done, the rest waits with the counts it reached. */
export { resumeSteps } from '../../common/jobs/job-steps';

/**
 * What is left to delete, counted before `delete_graph` and again when a
 * deletion goes on. The first count is the total. A later one never lowers the
 * percentage: the total stays, and `done` catches up with items deleted after
 * the last progress that was stored.
 */
export function countSteps(steps: DeletionStep[], remaining: DeletionCounts): DeletionStep[] {
  return steps.map((step) => {
    if (step.key === 'take_out_of_use' || step.state === 'done') return step;
    const left = toCount(remaining[step.key]);
    if (step.total === null) return { ...step, total: step.done + left };
    return { ...step, done: Math.max(step.done, step.total - left) };
  });
}

/** Items deleted ÷ items counted, over all steps; at most 99, because the row goes with the last item. */
export function deletionPercent(steps: DeletionStep[]): number {
  const done = steps.reduce((sum, step) => sum + (step.total === null ? 0 : step.done), 0);
  const total = steps.reduce((sum, step) => sum + (step.total ?? 0), 0);
  return total === 0 ? 0 : Math.min(99, Math.floor((done * 100) / total));
}

/** 1-based: the failed or running step, else the next one that waits, else the last. */
export function deletionStepIndex(steps: DeletionStep[]): number {
  const index = steps.findIndex((step) => step.state !== 'done');
  return index >= 0 ? index + 1 : steps.length;
}

/** The API view of a stored deletion; null when the ontology is not being deleted. It cannot be cancelled; one that stopped can go on. */
export function toDeletionView(row: (DeletionRow & { updatedAt: Date }) | null | undefined): FullDeletionView | null;
export function toDeletionView(row: DeletionRow | null | undefined): DeletionView | null;
export function toDeletionView(row: DeletionRow | null | undefined): DeletionView | null {
  if (!row) return null;
  const steps = parseDeletionSteps(row.steps);
  const { startedByUser: user, updatedAt } = row;
  return {
    status: row.status,
    percent: deletionPercent(steps),
    stepIndex: deletionStepIndex(steps),
    stepCount: steps.length,
    steps,
    errorCode: codeOf(row.errorCode),
    startedAt: row.startedAt,
    startedBy: user ? { id: user.id, displayName: user.displayName ?? user.providerDisplayName } : null,
    stoppedAt: row.stoppedAt,
    ...(updatedAt && { updatedAt, canCancel: false, canRetry: row.status === 'stopped' }),
  };
}

/** The same deletion as the view every job has. */
export function deletionProgressView(row: DeletionRow & { updatedAt: Date }): JobProgressView {
  const { startedAt, stoppedAt, updatedAt, ...view } = toDeletionView(row)!;
  return {
    ...view,
    kind: 'delete',
    startedAt: startedAt.toISOString(),
    finishedAt: stoppedAt?.toISOString() ?? null,
    updatedAt: updatedAt.toISOString(),
    startedBy: toStartedBy(row.startedByUser),
  };
}
