// Feeds the display zone from the signed-in user. Signed-out pages use the
// browser's zone.
import { useEffect } from 'react';
import { useAuth } from '../../contexts/AuthContext';
import { setPreferredTimeZone } from '../../ui/timeZone';

export function TimeZoneSync() {
  const { user } = useAuth();
  const timeZone = user?.timeZone ?? null;
  useEffect(() => setPreferredTimeZone(timeZone), [timeZone]);
  return null;
}
