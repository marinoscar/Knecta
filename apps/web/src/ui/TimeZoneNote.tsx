import Link from '@mui/material/Link';
import Typography from '@mui/material/Typography';
import { Link as RouterLink } from 'react-router-dom';
import { formatZoneLabel } from './time';
import { useDisplayTimeZone, useSavedTimeZone } from './timeZone';
import { useBreakpoint } from './useBreakpoint';

/** The line over a list of times that says which zone they are in. */
export function TimeZoneNote() {
  const zone = useDisplayTimeZone();
  const saved = useSavedTimeZone();
  const { isPhone } = useBreakpoint();

  return (
    <Typography variant="body2" color="text.secondary" sx={{ overflowWrap: 'anywhere' }}>
      Times are shown in {saved ? 'your time zone' : "your browser's time zone"}, <strong>{formatZoneLabel(zone)}</strong>, and
      stored in UTC. {isPhone ? 'Tap a time' : 'Point at a time'} to see it in UTC.{' '}
      <Link
        component={RouterLink}
        to="/settings/profile"
        sx={{ display: 'inline-block', fontWeight: 600, py: { xs: 1.5, sm: 0 } }}
      >
        Change time zone
      </Link>
    </Typography>
  );
}
