// Said when the period starts before the first day still kept.
import { Alert } from '@mui/material';
import { formatDayLong } from './period';

export function HistoryNotice({ startsOn }: { startsOn: string | null }) {
  if (!startsOn) return null;
  return (
    <Alert severity="info" sx={{ mb: 2 }}>
      Usage is kept from {formatDayLong(startsOn)}
    </Alert>
  );
}
