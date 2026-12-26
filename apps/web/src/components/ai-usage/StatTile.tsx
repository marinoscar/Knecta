// One figure with its label above and a line under it.
import { Box, Typography } from '@mui/material';
import type { ReactNode } from 'react';

export function StatTile({ label, value, note }: { label: ReactNode; value: ReactNode; note?: ReactNode }) {
  return (
    <Box sx={{ minWidth: 0 }}>
      <Typography variant="body2" color="text.secondary" component="div">
        {label}
      </Typography>
      <Typography variant="h5" component="div" sx={{ my: 0.5, overflowWrap: 'anywhere' }}>
        {value}
      </Typography>
      {note && (
        <Typography variant="body2" color="text.secondary" component="div">
          {note}
        </Typography>
      )}
    </Box>
  );
}
