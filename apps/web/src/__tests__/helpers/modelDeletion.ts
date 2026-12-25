import type { JobProgressStep, JobProgressView } from '../../types/jobProgress';

const KEYS = ['take_out_of_use', 'delete_review', 'delete_runs', 'delete_model'];

/** The example of the mock of #826: step 2 of 4, 1,310 of 2,264. */
export function modelDeletion(over: Partial<JobProgressView> = {}, review: Partial<JobProgressStep> = {}): JobProgressView {
  const steps: Record<string, Partial<JobProgressStep>> = {
    take_out_of_use: { state: 'done' },
    delete_review: { state: 'running', done: 1_310, total: 2_264, ...review },
  };
  return {
    kind: 'semantic_model_deletion',
    status: 'running',
    percent: 58,
    stepIndex: 2,
    stepCount: 4,
    steps: KEYS.map((key) => ({ key, state: 'waiting', done: null, total: null, errorCode: null, ...steps[key] })),
    startedAt: new Date().toISOString(),
    finishedAt: null,
    updatedAt: new Date().toISOString(),
    startedBy: { id: 'u-2', name: 'María López' },
    errorCode: null,
    canCancel: false,
    canRetry: false,
    ...over,
  };
}

export const stoppedModelDeletion = (): JobProgressView =>
  modelDeletion({ status: 'stopped', errorCode: 'database_error', finishedAt: new Date().toISOString(), canRetry: true }, { state: 'failed', errorCode: 'database_error' });
