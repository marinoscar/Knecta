// The time zone part of the profile page (docs/specs/TIME-ZONES.md, "Profile
// screen"): the notice while no zone is saved, the picker with Save, a preview,
// and where the zone is used.
import CheckIcon from '@mui/icons-material/Check';
import { Box, Button, Card, CardContent, Stack, Typography } from '@mui/material';
import { useEffect, useState, type ReactNode } from 'react';

import {
  addDays,
  browserTimeZone,
  formatDateTime,
  formatOffset,
  formatRelative,
  formatUtc,
  zonedDateKey,
  zonedTimeToInstant,
} from '../../ui';
import { useMinuteTick } from '../../ui/useMinuteTick';
import { TimeZonePicker } from '../time/TimeZonePicker';

const USES: Array<[title: string, text: string]> = [
  ['Every date on screen', 'History, answers, chats, runs, check-ups and jobs show your time. Pointing at one shows UTC.'],
  ['Recent times read naturally', '“5 min ago”, “3 h ago”, “yesterday 17:40”, then a date. Yesterday means your yesterday.'],
  ['Date filters', '“Today” and “Last 7 days” are cut at your midnight, not at midnight UTC.'],
  ['Schedules', 'A time an administrator sets, such as the daily check-up, is shown in your time with UTC beside it.'],
  ['Files and the API stay in UTC', 'Exports, downloads and the API always give UTC, so two people never read a file differently.'],
];

const HOUR_MS = 3_600_000;
const BUTTON_SX = { minHeight: { xs: 44, sm: 36 }, width: { xs: '100%', sm: 'auto' }, flexShrink: 0 };

/** Three moments, as a list would show them. */
function examples(now: Date, zone: string): string {
  const today = zonedDateKey(now, zone)!;
  return [
    new Date(now.getTime() - 3 * HOUR_MS),
    zonedTimeToInstant(addDays(today, -1), '17:40', zone),
    zonedTimeToInstant(addDays(today, -4), '16:20', zone),
  ]
    .map((moment) => formatRelative(moment, now, { timeZone: zone }))
    .join(' · ');
}

function Heading({ children }: { children: ReactNode }) {
  return (
    <Typography variant="h6" component="h2" gutterBottom>
      {children}
    </Typography>
  );
}

function Figure({ label, children }: { label: string; children: ReactNode }) {
  return (
    <Box sx={{ minWidth: 0 }}>
      <Typography variant="body2" color="text.secondary">
        {label}
      </Typography>
      {children}
    </Box>
  );
}

export interface TimeZoneSettingsProps {
  /** The saved zone; absent while the browser's zone is used. */
  timeZone?: string;
  onSave: (zone: string) => Promise<void>;
  disabled?: boolean;
  /** What stands above the time zone cards, in the same column. */
  children?: ReactNode;
}

export function TimeZoneSettings({ timeZone, onSave, disabled = false, children }: TimeZoneSettingsProps) {
  const detected = browserTimeZone();
  const [selected, setSelected] = useState(timeZone || detected);
  useMinuteTick();
  const now = new Date();

  useEffect(() => {
    if (timeZone) setSelected(timeZone);
  }, [timeZone]);

  return (
    <Box sx={{ display: 'grid', gridTemplateColumns: { xs: 'minmax(0, 1fr)', md: 'minmax(0, 1fr) 280px' }, gap: 2, alignItems: 'start' }}>
      <Stack spacing={2} sx={{ minWidth: 0 }}>
        {children}

        {!timeZone && (
          <Card variant="outlined" sx={{ borderColor: 'info.main' }}>
            <CardContent
              sx={{ display: 'flex', flexDirection: { xs: 'column', sm: 'row' }, alignItems: { xs: 'stretch', sm: 'center' }, gap: 2 }}
            >
              <Box sx={{ flexGrow: 1, minWidth: 0 }}>
                <Typography variant="subtitle1" component="h2" fontWeight={600} color="info.main" sx={{ lineHeight: 1.4, mb: 0.5 }}>
                  Knecta is using your browser&apos;s time zone
                </Typography>
                <Typography variant="body2" color="text.secondary" sx={{ overflowWrap: 'anywhere' }}>
                  You have not chosen one yet. Detected: {detected} ({formatOffset(detected, now)}).
                </Typography>
              </Box>
              <Button
                variant="contained"
                disabled={disabled}
                onClick={() => {
                  setSelected(detected);
                  void onSave(detected);
                }}
                sx={BUTTON_SX}
              >
                Use this time zone
              </Button>
            </CardContent>
          </Card>
        )}

        <Card variant="outlined">
          <CardContent>
            <Heading>Time zone</Heading>
            <Box sx={{ mt: 2 }}>
              <TimeZonePicker value={selected} onChange={setSelected} disabled={disabled} />
            </Box>
            <Typography variant="body2" color="text.secondary" sx={{ mt: 2 }}>
              Daylight saving time is applied by the zone, so a time is right in summer and in winter.
            </Typography>
            <Box sx={{ display: 'flex', justifyContent: 'flex-end', mt: 2 }}>
              <Button variant="contained" disabled={disabled || selected === timeZone} onClick={() => void onSave(selected)} sx={BUTTON_SX}>
                Save
              </Button>
            </Box>
          </CardContent>
        </Card>

        <Card variant="outlined">
          <CardContent>
            <Heading>Preview</Heading>
            <Stack spacing={2}>
              <Box sx={{ display: 'flex', flexWrap: 'wrap', columnGap: 4, rowGap: 2 }}>
                <Figure label="Your time">
                  <Typography variant="h6" component="p">
                    {formatDateTime(now, { timeZone: selected })}
                  </Typography>
                </Figure>
                <Figure label="UTC, as stored">
                  <Typography variant="h6" component="p" color="text.secondary">
                    {formatUtc(now)}
                  </Typography>
                </Figure>
              </Box>
              <Figure label="How a list shows it">
                <Typography variant="body1">{examples(now, selected)}</Typography>
              </Figure>
            </Stack>
          </CardContent>
        </Card>
      </Stack>

      <Card variant="outlined" component="aside">
        <CardContent>
          <Heading>Where it is used</Heading>
          <Box component="ul" sx={{ listStyle: 'none', p: 0, m: 0 }}>
            {USES.map(([title, text]) => (
              <Box component="li" key={title} sx={{ display: 'flex', gap: 1, mb: 1.5 }}>
                <CheckIcon fontSize="small" color="success" aria-hidden />
                <Box sx={{ minWidth: 0 }}>
                  <Typography variant="subtitle2" component="p">
                    {title}
                  </Typography>
                  <Typography variant="body2" color="text.secondary">
                    {text}
                  </Typography>
                </Box>
              </Box>
            ))}
          </Box>
          <Typography variant="body2" color="text.secondary">
            Changing it later only changes how times are shown. Nothing stored is rewritten.
          </Typography>
        </CardContent>
      </Card>
    </Box>
  );
}
