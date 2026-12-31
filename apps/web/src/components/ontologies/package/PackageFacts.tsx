/** Name and value rows of what a package holds, in the export window and on the finished card. */
import type { ReactNode } from 'react';
import { Box, Typography } from '@mui/material';

export function PackageFacts({ rows }: { rows: { label: string; value: ReactNode }[] }) {
  return (
    <Box component="dl" sx={{ m: 0 }}>
      {rows.map((row) => (
        <Box
          key={row.label}
          sx={{ display: 'grid', gridTemplateColumns: { xs: '1fr', sm: '2fr 3fr' }, columnGap: 2, rowGap: 0.25, py: 1.25, borderBottom: 1, borderColor: 'divider' }}
        >
          <Typography component="dt">{row.label}</Typography>
          <Typography component="dd" variant="body2" color="text.secondary" sx={{ m: 0, minWidth: 0, overflowWrap: 'anywhere' }}>
            {row.value}
          </Typography>
        </Box>
      ))}
    </Box>
  );
}
