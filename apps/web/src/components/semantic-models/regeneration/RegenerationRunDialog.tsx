/**
 * The run view of a regeneration (SMQ.16): AgentLog follows the run, by
 * its stream and by polling (#816); when it ends the dialog reads the run and
 * shows its merge report (`RegenerationSummary`). Closing before the end leaves
 * the run working on the server: the model page then shows `RegenerationStatus`.
 */
import { useCallback, useState } from 'react';
import { Alert, Box, Button, Dialog, DialogActions, DialogContent, DialogTitle, Typography } from '@mui/material';
import { getSemanticModelRun } from '../../../services/api';
import { regenerationOf, type RegenerationReport } from '../../../services/semanticModelRegeneration';
import { useBreakpoint } from '../../../ui';
import { AgentLog } from '../AgentLog';
import { RegenerationSummary } from './RegenerationSummary';

export interface RegenerationRunDialogProps {
  runId: string | null;
  title: string;
  /** Closed; `ended` is false while the run still works. */
  onClose: (ended: boolean) => void;
}

export function RegenerationRunDialog({ runId, title, onClose }: RegenerationRunDialogProps) {
  const { isPhone } = useBreakpoint();
  const [ended, setEnded] = useState<'completed' | 'error' | 'cancelled' | null>(null);
  const [report, setReport] = useState<RegenerationReport | null>(null);
  const [reportError, setReportError] = useState<string | null>(null);

  const onFinished = useCallback(
    (outcome: 'completed' | 'error' | 'cancelled') => {
      setEnded(outcome);
      if (outcome !== 'completed' || !runId) return;
      getSemanticModelRun(runId)
        .then((run) => setReport(regenerationOf(run)))
        .catch((err) => setReportError(err instanceof Error ? err.message : 'The run report could not be loaded'));
    },
    [runId],
  );

  const close = () => {
    setEnded(null);
    setReport(null);
    setReportError(null);
    onClose(ended !== null);
  };

  if (!runId) return null;
  return (
    <Dialog open onClose={close} fullWidth maxWidth="md" fullScreen={isPhone} aria-labelledby="regeneration-run-title">
      <DialogTitle id="regeneration-run-title" sx={{ overflowWrap: 'anywhere' }}>
        {title}
      </DialogTitle>
      <DialogContent sx={{ display: 'flex', flexDirection: 'column', gap: 2 }}>
        <AgentLog key={runId} runId={runId} onFinished={onFinished} onViewModel={close} viewModelLabel="Back to the model" onExit={close} />
        {report && <RegenerationSummary report={report} />}
        {reportError && <Alert severity="warning">{`The merge report could not be loaded: ${reportError}. Open the Run report tab to see it.`}</Alert>}
        {ended === null && (
          <Typography variant="body2" color="text.secondary">
            You can close this window: the run keeps working on the server, and the model updates when it ends.
          </Typography>
        )}
      </DialogContent>
      <DialogActions sx={{ px: 3, pb: 2 }}>
        <Box sx={{ flexGrow: 1 }} />
        <Button onClick={close} variant={ended ? 'contained' : 'text'} sx={{ minHeight: 44, width: { xs: '100%', sm: 'auto' } }}>
          {ended ? 'Close' : 'Hide'}
        </Button>
      </DialogActions>
    </Dialog>
  );
}
