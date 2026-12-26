import { useEffect, useState } from 'react';
import { Alert, Link, type SxProps, type Theme } from '@mui/material';
import { Link as RouterLink } from 'react-router-dom';
import type { TokenBudget } from '../../types/aiUsage';
import { useDisplayTimeZone, zonedDateKey } from '../../ui';
import { formatTimeUntil } from '../../utils/timeUntil';
import { resetText } from './budgetText';

export const MY_USAGE_PATH = '/settings/ai-usage';
/** The UTC day on which the person closed the warning. */
export const WARNING_CLOSED_KEY = 'knecta.aiBudget.warningClosed';

const utcDay = (now: Date) => zonedDateKey(now, 'UTC')!;

function readClosedDay(): string | null {
  try {
    return window.localStorage.getItem(WARNING_CLOSED_KEY);
  } catch {
    return null;
  }
}

function storeClosedDay(day: string): void {
  try {
    window.localStorage.setItem(WARNING_CLOSED_KEY, day);
  } catch {
    // Storage unavailable (private mode): closed for this visit only.
  }
}

interface AiBudgetNoticeProps {
  /** Null when it is not known: nothing is shown. */
  budget: TokenBudget | null;
  sx?: SxProps<Theme>;
}

/**
 * Above a question box, for a person who is near or at the daily AI budget
 * (#998). The warning can be closed until the next UTC day; the notice of a
 * budget that is used up cannot.
 */
export function AiBudgetNotice({ budget, sx }: AiBudgetNoticeProps) {
  const { state } = budget ?? {};
  const shown = state === 'warning' || state === 'reached';
  const [now, setNow] = useState(() => new Date());
  const [closedDay, setClosedDay] = useState(readClosedDay);
  const timeZone = useDisplayTimeZone();

  // The time left, and the day on which a closed warning ends
  useEffect(() => {
    if (!shown) return undefined;
    setNow(new Date());
    const timer = setInterval(() => setNow(new Date()), 60_000);
    return () => clearInterval(timer);
  }, [shown, budget]);

  if (!budget || !shown) return null;

  const usage = (
    <Link component={RouterLink} to={MY_USAGE_PATH} color="inherit" sx={{ fontWeight: 600, whiteSpace: 'nowrap' }}>
      See my usage
    </Link>
  );

  if (state === 'reached') {
    return (
      <Alert severity="error" role="status" sx={sx}>
        <strong>You reached today&apos;s AI budget.</strong> You can ask again at {resetText(budget.resetsAt, timeZone)}, in{' '}
        {/* Not read out again each minute */}
        <span aria-live="off">{formatTimeUntil(budget.resetsAt, now)}</span>, or when an administrator raises your cap. {usage}
      </Alert>
    );
  }

  if (closedDay === utcDay(now)) return null;
  const percent = budget.limit ? Math.floor((budget.used / budget.limit) * 100) : budget.warnAtPercent;
  const close = () => {
    const day = utcDay(new Date());
    storeClosedDay(day);
    setClosedDay(day);
  };
  return (
    <Alert severity="warning" role="status" onClose={close} sx={sx}>
      <strong>You used {percent}% of today&apos;s AI budget.</strong> It starts again at {resetText(budget.resetsAt, timeZone)}. {usage}
    </Alert>
  );
}
