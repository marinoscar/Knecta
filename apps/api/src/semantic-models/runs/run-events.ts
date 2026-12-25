import type { SemanticModelRun } from '@prisma/client';
import { LIVE_RUN_STATUSES } from '../agent/run-cancellation';
import type { RunProgressView } from './run-steps';

export const isRunOver = (status: string): boolean => !(LIVE_RUN_STATUSES as readonly string[]).includes(status);

/** A run as `GET /semantic-models/runs/:runId` answers it, as far as its last event needs it. */
type EndedRun = Pick<SemanticModelRun, 'status' | 'semanticModelId' | 'errorMessage' | 'startedAt' | 'completedAt' | 'createdAt'> & {
  report: unknown;
  progress: RunProgressView;
};

/** The last event of a run's stream, from the stored run: every client gets the same one, whenever it asks. */
export function runEndEvent({ status, semanticModelId, errorMessage, startedAt, completedAt, createdAt, report, progress }: EndedRun): object {
  if (status === 'cancelled') return { type: 'run_cancelled', message: 'The run was cancelled. No model was saved.' };
  if (status === 'failed') {
    return {
      type: 'run_error',
      message: errorMessage || 'The generated model failed validation and was not saved',
      report,
      code: progress.errorCode,
      ...(progress.errorDetails ? { details: progress.errorDetails } : {}),
    };
  }
  const failed = (report as { datasets?: { failed?: { table: string }[] } } | null)?.datasets?.failed;
  return {
    type: 'run_complete',
    semanticModelId,
    tokensUsed: progress.tokensUsed,
    failedTables: Array.isArray(failed) ? failed.map(({ table }) => table) : progress.failedTables,
    report,
    duration: completedAt ? completedAt.getTime() - (startedAt ?? createdAt).getTime() : 0,
  };
}
