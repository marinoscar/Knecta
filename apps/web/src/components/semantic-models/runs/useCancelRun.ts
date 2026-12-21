/**
 * Cancel a generation run (SMQ.14): ask first, then
 * `POST /semantic-models/runs/:runId/cancel`. The API stops the graph and
 * saves no model. Needs `semantic_models:generate`, as the API does.
 */
import { useCallback, useState } from 'react';
import { cancelRun, type RunWithReport } from '../../../services/semanticModelRuns';
import { usePermissions } from '../../../hooks/usePermissions';
import { useConfirm } from '../../../ui';

export interface CancelRunState {
  /** False without `semantic_models:generate`: hide the button. */
  canCancel: boolean;
  cancelling: boolean;
  error: string | null;
  /** Resolves the cancelled run, or null when the person said no or the call failed (see `error`). */
  cancel: (runId: string) => Promise<RunWithReport | null>;
}

export function useCancelRun(): CancelRunState {
  const confirm = useConfirm();
  const { hasPermission } = usePermissions();
  const [cancelling, setCancelling] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const cancel = useCallback(
    async (runId: string) => {
      const ok = await confirm({
        title: 'Cancel this run?',
        body: 'The run stops and no model is saved. The work done so far is lost.',
        confirmLabel: 'Cancel run',
        cancelLabel: 'Keep running',
        destructive: true,
      });
      if (!ok) return null;
      setCancelling(true);
      setError(null);
      try {
        return await cancelRun(runId);
      } catch (err) {
        setError(err instanceof Error ? err.message : 'The run could not be cancelled');
        return null;
      } finally {
        setCancelling(false);
      }
    },
    [confirm],
  );

  return { canCancel: hasPermission('semantic_models:generate'), cancelling, error, cancel };
}
