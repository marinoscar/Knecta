/**
 * Stop a generation run (SMQ.14): ask first, then
 * `POST /semantic-models/runs/:runId/cancel`. The API stops the run and saves
 * nothing. Needs `semantic_models:generate`, as the API does.
 */
import { useCallback, useState } from 'react';
import { RUN_ENDED, hasErrorCode } from '../../../services/errorCodes';
import type { RunProgress } from '../../../services/semanticModelRunProgress';
import { cancelRun, type RunWithReport } from '../../../services/semanticModelRuns';
import { usePermissions } from '../../../hooks/usePermissions';
import { useConfirm } from '../../../ui';
import { stopRunBody } from './runText';

export interface CancelRunState {
  /** False without `semantic_models:generate`, or without "Can edit" on the model: hide the button. */
  canCancel: boolean;
  cancelling: boolean;
  error: string | null;
  /**
   * Resolves the stopped run, `ended` when it had ended before the person
   * confirmed, or null when the person said no or the call failed (see `error`).
   */
  cancel: (runId: string, progress: Pick<RunProgress, 'kind'> | null) => Promise<RunWithReport | 'ended' | null>;
}

/** `allowed` false: the person's access to the model does not let them. */
export function useCancelRun(allowed = true): CancelRunState {
  const confirm = useConfirm();
  const { hasPermission } = usePermissions();
  const [cancelling, setCancelling] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const cancel = useCallback<CancelRunState['cancel']>(
    async (runId, progress) => {
      const ok = await confirm({
        title: 'Stop this run?',
        body: stopRunBody(progress),
        confirmLabel: 'Stop the run',
        cancelLabel: 'Keep running',
        destructive: true,
      });
      if (!ok) return null;
      setCancelling(true);
      setError(null);
      try {
        return await cancelRun(runId);
      } catch (err) {
        if (hasErrorCode(err, RUN_ENDED)) return 'ended';
        setError(err instanceof Error ? err.message : 'The run could not be stopped');
        return null;
      } finally {
        setCancelling(false);
      }
    },
    [confirm],
  );

  return { canCancel: allowed && hasPermission('semantic_models:generate'), cancelling, error, cancel };
}
