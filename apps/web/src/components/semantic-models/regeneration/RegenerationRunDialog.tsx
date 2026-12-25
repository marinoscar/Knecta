/**
 * The run view of a regeneration (SMQ.16): the same `RunProgressView` as the
 * wizard and the run page (#822), then its merge report (`RegenerationSummary`).
 * Closing before the end leaves the run working on the server: the model page
 * then shows `RegenerationStatus`.
 */
import { useState } from 'react';
import { Button, Dialog, DialogActions, DialogContent, DialogTitle } from '@mui/material';
import { regenerationOf } from '../../../services/semanticModelRegeneration';
import { useBreakpoint } from '../../../ui';
import { RunProgressView } from '../runs/RunProgressView';
import type { RunEnd } from '../runs/useFollowRun';
import { RegenerationSummary } from './RegenerationSummary';

export interface RegenerationRunDialogProps {
  runId: string | null;
  title: string;
  /** Closed; `ended` is false while the run still works. */
  onClose: (ended: boolean) => void;
}

export function RegenerationRunDialog({ runId, title, onClose }: RegenerationRunDialogProps) {
  const { isPhone } = useBreakpoint();
  const [end, setEnd] = useState<RunEnd | null>(null);
  const report = end?.outcome === 'completed' && end.run ? regenerationOf(end.run) : null;

  const close = () => {
    setEnd(null);
    onClose(end !== null);
  };

  if (!runId) return null;
  return (
    <Dialog open onClose={close} fullWidth maxWidth="md" fullScreen={isPhone} aria-labelledby="regeneration-run-title">
      <DialogTitle id="regeneration-run-title" sx={{ overflowWrap: 'anywhere' }}>
        {title}
      </DialogTitle>
      <DialogContent>
        <RunProgressView key={runId} runId={runId} facts={false} notifies onEnded={setEnd} />
        {report && <RegenerationSummary report={report} />}
      </DialogContent>
      <DialogActions sx={{ px: 3, pb: 2 }}>
        <Button onClick={close} variant={end ? 'contained' : 'text'} sx={{ minHeight: 44, width: { xs: '100%', sm: 'auto' } }}>
          {end ? 'Close' : 'Hide'}
        </Button>
      </DialogActions>
    </Dialog>
  );
}
