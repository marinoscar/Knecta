// Said when the period starts before the oldest usage row in the ledger.
import { Alert } from '@mui/material';
import { formatCalendarDay } from '../../ui';

export function HistoryNotice({ startsOn }: { startsOn: string | null }) {
  if (!startsOn) return null;
  return (
    <Alert severity="info" sx={{ mb: 2 }}>
      Usage is recorded from {formatCalendarDay(startsOn)}
    </Alert>
  );
}
