/**
 * The run that follows a saved context (#1341). The context is stored before
 * the run starts, so a run that could not start is said on the page, with the
 * start offered again, until the person starts it or leaves it.
 */
import { useCallback, useState, type ReactNode } from 'react';
import { Alert, AlertTitle, Button } from '@mui/material';
import { regenerationErrorMessage, type RegenerationRequest } from '../../../services/semanticModelRegeneration';
import { isStaleVersion } from '../../../services/semanticModelElements';
import type { SemanticModelSource } from '../../../types';
import type { RegenerationFlow } from '../regeneration/useRegenerationFlow';
import { updateTitle } from './ContextImpactStep';

export interface ContextUpdate {
  begin: (request: RegenerationRequest, version: number) => void;
  /** Only while an update is wanted and did not start. */
  notice: ReactNode;
}

export function useContextUpdate(modelVersion: number, startNow: RegenerationFlow['startNow'], onReload: () => Promise<void> | void, sources?: readonly SemanticModelSource[]): ContextUpdate {
  const [waiting, setWaiting] = useState<{ request: RegenerationRequest; error: string } | null>(null);
  const [busy, setBusy] = useState(false);

  const begin = useCallback(
    (request: RegenerationRequest, version: number) => {
      setBusy(true);
      startNow(request, updateTitle(request), version)
        .then(() => setWaiting(null))
        .catch(async (err: unknown) => {
          if (!isStaleVersion(err)) return setWaiting({ request, error: regenerationErrorMessage(err, false, sources) });
          await onReload();
          setWaiting({ request, error: 'Someone changed this model in the meantime. The latest version is loaded now, so you can start the update again.' });
        })
        .finally(() => setBusy(false));
    },
    [startNow, onReload, sources],
  );

  const notice = waiting && (
    <Alert
      severity="warning"
      role="alert"
      onClose={() => setWaiting(null)}
      sx={{ mb: 2, '& .MuiAlert-message': { minWidth: 0, overflowWrap: 'anywhere' } }}
    >
      <AlertTitle>The context is saved, but the update did not start</AlertTitle>
      {waiting.error}
      <Button variant="outlined" color="inherit" disabled={busy} onClick={() => begin(waiting.request, modelVersion)} sx={{ display: 'flex', minHeight: 44, mt: 1 }}>
        {busy ? 'Starting…' : 'Start the update'}
      </Button>
    </Alert>
  );
  return { begin, notice };
}
