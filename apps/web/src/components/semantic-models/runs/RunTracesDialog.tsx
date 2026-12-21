/**
 * The trace of each model call of a generation run (SMQ.3 route, SMQ.14
 * link). Full screen on a phone. Prompts can hold warehouse samples: shown to
 * a person who may read the model, never logged.
 */
import { useEffect, useState } from 'react';
import { Alert, Button, Dialog, DialogActions, DialogContent, DialogTitle, Typography } from '@mui/material';
import { LlmTracesSection } from '../../data-agent/LlmTracesSection';
import { getRunTraces } from '../../../services/semanticModelRuns';
import type { LlmTraceRecord } from '../../../types';
import { useBreakpoint } from '../../../ui';

export function RunTracesDialog({ open, onClose, runId }: { open: boolean; onClose: () => void; runId: string }) {
  const { isPhone } = useBreakpoint();
  const [traces, setTraces] = useState<LlmTraceRecord[] | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    setTraces(null);
  }, [runId]);

  useEffect(() => {
    if (!open || traces) return;
    let live = true;
    setError(null);
    getRunTraces(runId)
      .then((t) => live && setTraces(t))
      .catch((err) => live && setError(err instanceof Error && err.message ? err.message : 'Could not load the traces'));
    return () => {
      live = false;
    };
  }, [open, traces, runId]);

  return (
    <Dialog open={open} onClose={onClose} fullScreen={isPhone} fullWidth maxWidth="md" aria-labelledby="run-traces-title">
      <DialogTitle id="run-traces-title">Trace of each model call</DialogTitle>
      <DialogContent dividers>
        {error ? (
          <Alert severity="error">{error}</Alert>
        ) : traces ? (
          traces.length === 0 ? (
            <Typography variant="body2" color="text.secondary">
              No model call of this run was traced. Runs recorded before traces existed have none.
            </Typography>
          ) : (
            <LlmTracesSection streamEvents={[]} isLiveMode={false} historyTraces={traces} />
          )
        ) : (
          <Typography variant="body2" color="text.secondary">
            Loading the traces…
          </Typography>
        )}
      </DialogContent>
      <DialogActions>
        <Button onClick={onClose} sx={{ minHeight: 44 }}>
          Close
        </Button>
      </DialogActions>
    </Dialog>
  );
}
