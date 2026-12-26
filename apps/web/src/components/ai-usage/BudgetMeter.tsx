// Today's tokens against a daily cap: "1.6M of 2.0M" over a bar, or the used
// number and "No limit". The bar takes the colour of the budget's state.
import { Box, LinearProgress, Typography, type TypographyProps } from '@mui/material';
import type { TokenBudgetState } from '../../types/aiUsage';
import { StatusChip } from '../../ui';
import { TokenCount } from './TokenCount';

const BAR_COLOR: Record<TokenBudgetState, 'primary' | 'warning' | 'error'> = { none: 'primary', ok: 'primary', warning: 'warning', reached: 'error' };

export interface BudgetMeterProps {
  used: number;
  /** Null: no cap applies. */
  limit: number | null;
  state: TokenBudgetState;
  /** Words after the numbers ("tokens today"). */
  suffix?: string;
  /** What stands for a missing cap. */
  noLimitText?: string;
  /** The size of the numbers. */
  variant?: TypographyProps['variant'];
}

export function BudgetMeter({ used, limit, state, suffix, noLimitText = 'No limit', variant = 'body2' }: BudgetMeterProps) {
  const words = suffix ? ` ${suffix}` : '';
  if (limit === null) {
    return (
      <Box>
        <Typography variant={variant} component="div">
          <TokenCount value={used} />
          {words}
        </Typography>
        <Typography variant="body2" color="text.secondary" component="div">
          {noLimitText}
        </Typography>
      </Box>
    );
  }
  return (
    <Box>
      <Typography variant={variant} component="div">
        <TokenCount value={used} /> of <TokenCount value={limit} />
        {words}
      </Typography>
      <LinearProgress
        variant="determinate"
        value={Math.min(100, limit > 0 ? (used / limit) * 100 : 100)}
        color={BAR_COLOR[state]}
        aria-label="Share of the daily cap used today"
        aria-valuetext={`${used.toLocaleString()} of ${limit.toLocaleString()} tokens`}
        sx={{ mt: 0.5, height: 4, borderRadius: 1, bgcolor: 'divider' }}
      />
    </Box>
  );
}

/** "Near cap" or "Cap reached"; nothing in the other states. */
export function BudgetStateChip({ state }: { state: TokenBudgetState }) {
  if (state === 'warning') return <StatusChip status="partial" label="Near cap" />;
  if (state === 'reached') return <StatusChip status="failed" label="Cap reached" />;
  return null;
}
