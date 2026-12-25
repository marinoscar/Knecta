import { Box, Button, Card, LinearProgress, Typography } from '@mui/material';
import type { DoctorLiveRun } from '../../../services/ontologyDoctor';
import { currentStage, progressText, stageText } from './findingText';

export interface DoctorProgressCardProps {
  live: DoctorLiveRun;
  /** `ontologies:write`: the run can be cancelled. */
  canCancel: boolean;
  cancelling: boolean;
  onCancel: () => void;
}

/** The check-up that is running: its stage and how far it is. */
export function DoctorProgressCard({ live, canCancel, cancelling, onCancel }: DoctorProgressCardProps) {
  const p = currentStage(live.progress);
  const known = !!p && p.total > 0;
  return (
    <Card variant="outlined" component="section" aria-label="Check-up in progress" sx={{ p: { xs: 2, sm: 3 } }}>
      <Box sx={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', justifyContent: 'space-between', gap: 2 }}>
        <Box role="status" sx={{ minWidth: 0 }}>
          <Typography variant="h6" component="h2">
            {live.tier === 'full' ? 'The full examination is running' : 'The check-up is running'}
          </Typography>
          <Typography variant="body2" color="text.secondary">
            {stageText(p?.stage)}
            {known ? ` · ${progressText(p)}` : ''}
          </Typography>
        </Box>
        {canCancel && (
          <Button variant="outlined" onClick={onCancel} disabled={cancelling} sx={{ minHeight: 44 }}>
            Cancel
          </Button>
        )}
      </Box>
      <LinearProgress
        aria-label="Progress of the check-up"
        variant={known ? 'determinate' : 'indeterminate'}
        value={known ? Math.min(100, (p.done / p.total) * 100) : undefined}
        sx={{ mt: 2, borderRadius: 1 }}
      />
    </Card>
  );
}
