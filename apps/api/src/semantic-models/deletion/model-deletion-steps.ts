/**
 * The four steps of the deletion of a semantic model (#826). Steps hold keys,
 * codes and counts only: never a name of an element, a context or a database message.
 */
import { JOB_STARTER_SELECT, JobSteps, type JobProgressView, type JobStarter, type JobStep, type CommonJobCode } from '../../common/jobs/job-steps';

/** Codes of a deletion besides those every job has. */
export type ModelDeletionCode = 'database_error';
export type ModelDeletionStepKey = 'take_out_of_use' | 'delete_review' | 'delete_runs' | 'delete_model';
export type ModelDeletionStep = JobStep<ModelDeletionStepKey, ModelDeletionCode | CommonJobCode>;

/** In order. `take_out_of_use` deletes nothing, so it has no count. */
export const MODEL_DELETION_STEPS = new JobSteps<ModelDeletionStepKey, ModelDeletionCode>(
  [
    { key: 'take_out_of_use', weight: 2 },
    { key: 'delete_review', weight: 48 },
    { key: 'delete_runs', weight: 40 },
    { key: 'delete_model', weight: 10 },
  ],
  ['database_error'],
);

/** The columns of `semantic_model_deletions` the view reads. */
export const MODEL_DELETION_SELECT = {
  select: {
    status: true,
    steps: true,
    errorCode: true,
    startedAt: true,
    stoppedAt: true,
    updatedAt: true,
    startedByUser: JOB_STARTER_SELECT,
  },
} as const;

export interface ModelDeletionRow {
  status: 'running' | 'stopped';
  steps: unknown;
  errorCode: string | null;
  startedAt: Date;
  stoppedAt: Date | null;
  updatedAt: Date;
  startedByUser?: JobStarter | null;
}

/** `deletion` in the semantic model responses; null when the model is not being deleted. It cannot be cancelled; one that stopped can go on. */
export function toModelDeletionView(row: ModelDeletionRow | null | undefined): JobProgressView | null {
  return MODEL_DELETION_STEPS.view(row && { ...row, kind: 'semantic_model_deletion', finishedAt: row.stoppedAt }, { retry: true });
}
