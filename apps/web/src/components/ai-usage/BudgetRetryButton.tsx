import { useId } from 'react';
import { Button, Typography, type ButtonProps } from '@mui/material';
import { useAiBudget } from '../../hooks/useAiBudget';
import { RETRY_TEXT } from './budgetText';

interface BudgetRetryButtonProps extends ButtonProps {
  /** The job stopped at the daily AI budget. The budget is read only then. */
  budgetStop: boolean;
}

/** The retry button of a job card: switched off, with the reason beside it, while the budget that stopped the job is still used up (#998). */
export function BudgetRetryButton({ budgetStop, disabled, ...button }: BudgetRetryButtonProps) {
  const reasonId = useId();
  const { reached } = useAiBudget({ enabled: budgetStop });
  const blocked = budgetStop && reached;
  return (
    <>
      <Button variant="contained" {...button} disabled={disabled || blocked} aria-describedby={blocked ? reasonId : undefined} />
      {blocked && (
        <Typography id={reasonId} variant="body2" color="text.secondary" sx={{ alignSelf: 'center' }}>
          {RETRY_TEXT}
        </Typography>
      )}
    </>
  );
}
