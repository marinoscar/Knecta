import { Typography } from '@mui/material';
import type { TreatmentContext } from './treatmentLinks';

/** The name behind the source key that a finding's sentences use (#648); nothing when they are the same. */
export function DoctorConnectionLine({ connection }: { connection: TreatmentContext['connection'] }) {
  if (!connection || connection.name === connection.sourceKey) return null;
  return (
    <Typography variant="body2" sx={{ mt: 0.5, overflowWrap: 'anywhere' }}>
      Connection: {connection.name}
    </Typography>
  );
}
