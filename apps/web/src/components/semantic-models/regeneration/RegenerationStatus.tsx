/** A regeneration whose view was closed while it worked (#816): its status on the model page until it ends. */
import { useEffect, useState } from 'react';
import { Alert, Box, Button, Paper } from '@mui/material';
import { mergeProgress, type RunProgressState } from '../../../services/semanticModelRunProgress';
import { CATCHES_UP, ConnectionNotice, JobStatusCompact } from '../../../ui';
import { useFollowRun, type RunEnd } from '../runs/useFollowRun';
import { useRunStart } from '../runs/useRunStart';

export interface RegenerationStatusProps {
  runId: string;
  /** "Regenerate orders". */
  title: string;
  /** Opens the view of the run again. */
  onOpen: () => void;
  onEnded: (end: RunEnd) => void;
}

export function RegenerationStatus({ runId, title, onOpen, onEnded }: RegenerationStatusProps) {
  const [progress, setProgress] = useState<RunProgressState>({});
  const { refusal, request, shouldAskAgain } = useRunStart(runId);
  const { run, failing, check } = useFollowRun(runId, {
    onRun: (next) => {
      setProgress((p) => mergeProgress(p, next.progress));
      // The view was closed before its request started the run. Only the start matters here, not the stream
      if (shouldAskAgain(next)) void request().then((response) => response?.body?.cancel()).catch(() => undefined);
    },
    onEnded,
  });
  useEffect(() => void check(), [check]);

  return (
    <Box sx={{ mb: 2 }}>
      {failing && <ConnectionNotice>This does not stop the run. {CATCHES_UP}</ConnectionNotice>}
      {refusal && run?.status === 'pending' && (
        <Alert severity="error" sx={{ mb: 2 }}>
          {refusal}
        </Alert>
      )}
      <Paper variant="outlined" component="section" aria-label="Regeneration in progress" sx={{ p: 2, display: 'flex', flexDirection: { xs: 'column', sm: 'row' }, alignItems: { xs: 'stretch', sm: 'center' }, gap: 2 }}>
        <Box sx={{ flex: 1, minWidth: 0, overflowWrap: 'anywhere' }}>
          <JobStatusCompact
            status={run?.status ?? 'executing'}
            line={[title, progress.currentStepLabel].filter(Boolean).join(' · ')}
            percent={run ? (progress.percentComplete ?? 0) : null}
            percentLabel={`Progress of: ${title}`}
            fullWidth
          />
        </Box>
        <Button onClick={onOpen} sx={{ minHeight: 44, flexShrink: 0 }}>
          See progress
        </Button>
      </Paper>
    </Box>
  );
}
