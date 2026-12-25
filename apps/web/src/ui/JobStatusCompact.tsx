// A background job in a list or a header: its chip and, while it runs or when
// it ended short, how far it is. The words come from the caller.
import { Box, LinearProgress, Stack, Typography } from '@mui/material';
import { type ReactNode } from 'react';

import { StatusChip } from './StatusChip';

export interface JobStatusCompactProps {
  /** The status of the chip. */
  status: string;
  /** The chip's word, when it is not the status' own. */
  statusLabel?: string;
  /** "Step 2 of 5 · Delete the data graph"; without it only the chip shows. */
  line?: ReactNode;
  /** 0 to 100 as the API reported it; null: it runs and its percentage is not known; left out: no bar. */
  percent?: number | null;
  /** The bar's accessible name: "Progress of the build of Sales". */
  percentLabel?: string;
  /** The outcome: it colours the percentage and the bar. */
  tone?: 'error' | 'warning' | null;
  /** As wide as what holds it (a card on a phone), not a table cell. */
  fullWidth?: boolean;
}

export function JobStatusCompact({ status, statusLabel, line, percent, percentLabel, tone, fullWidth = false }: JobStatusCompactProps) {
  const chip = <StatusChip status={status} label={statusLabel} />;
  if (!line) return chip;
  const color = tone ?? 'primary';
  return (
    <Box sx={{ width: fullWidth ? '100%' : 210, whiteSpace: 'normal' }}>
      <Stack direction="row" spacing={1} sx={{ alignItems: 'center', justifyContent: 'space-between' }}>
        {chip}
        {typeof percent === 'number' && (
          <Typography component="span" variant="body2" color={`${color}.main`} sx={{ fontWeight: 600, fontVariantNumeric: 'tabular-nums' }}>
            {`${percent}%`}
          </Typography>
        )}
      </Stack>
      {percent !== undefined && (
        <LinearProgress
          variant={percent === null ? 'indeterminate' : 'determinate'}
          color={color}
          value={percent ?? undefined}
          aria-label={percentLabel}
          sx={{ mt: 1, height: 6, borderRadius: 3 }}
        />
      )}
      <Typography variant="body2" color="text.secondary" component="p" sx={{ mt: 1 }}>
        {line}
      </Typography>
    </Box>
  );
}
