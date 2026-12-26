// One panel of a usage page: an outlined Paper with its title.
import { Paper, Typography } from '@mui/material';
import type { ReactNode } from 'react';

export function UsagePanel({ title, children }: { title?: string; children: ReactNode }) {
  return (
    <Paper variant="outlined" component="section" aria-label={title} sx={{ p: { xs: 2, sm: 3 }, minWidth: 0 }}>
      {title && (
        <Typography variant="h6" component="h2" sx={{ mb: 1.5 }}>
          {title}
        </Typography>
      )}
      {children}
    </Paper>
  );
}
