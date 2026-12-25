/** A regeneration whose view was closed while it worked (#816): its status on the model page until it ends. */
import { useEffect } from 'react';
import { Box, Button, Paper } from '@mui/material';
import { ConnectionNotice, JobStatusCompact, type JobStatusCompactProps } from '../../../ui';
import { RUN_CONNECTION_LOST, runJobStatus } from '../runs/runText';
import { useFollowRun, type RunEnd } from '../runs/useFollowRun';

export interface RegenerationStatusProps {
  runId: string;
  /** "Regenerate orders". */
  title: string;
  /** Opens the view of the run again. */
  onOpen: () => void;
  onEnded: (end: RunEnd) => void;
}

export function RegenerationStatus({ runId, title, onOpen, onEnded }: RegenerationStatusProps) {
  const { run, failing, check } = useFollowRun(runId, { onEnded });
  useEffect(() => void check(), [check]);
  const status: JobStatusCompactProps = run ? runJobStatus(run, title) : { status: 'generating', statusLabel: 'Regenerating', percent: null, percentLabel: `Progress of: ${title}` };

  return (
    <Box sx={{ mb: 2 }}>
      {failing && <ConnectionNotice>{RUN_CONNECTION_LOST}</ConnectionNotice>}
      <Paper variant="outlined" component="section" aria-label="Regeneration in progress" sx={{ p: 2, display: 'flex', flexDirection: { xs: 'column', sm: 'row' }, alignItems: { xs: 'stretch', sm: 'center' }, gap: 2 }}>
        <Box sx={{ flex: 1, minWidth: 0, overflowWrap: 'anywhere' }}>
          <JobStatusCompact {...status} line={[title, status.line].filter(Boolean).join(' · ')} fullWidth />
        </Box>
        <Button onClick={onOpen} sx={{ minHeight: 44, flexShrink: 0 }}>
          See progress
        </Button>
      </Paper>
    </Box>
  );
}
