// One schedule of the Ontology Doctor as an administrator sets it (TZ.9, #1159;
// docs/specs/TIME-ZONES.md, "The screen"): a clock time, the zone it is in, the
// UTC time and the next run. The server works out the runs.
import CheckIcon from '@mui/icons-material/Check';
import {
  Alert,
  AlertTitle,
  Box,
  Button,
  Card,
  CardContent,
  Dialog,
  DialogActions,
  DialogContent,
  DialogTitle,
  MenuItem,
  TextField,
  Typography,
} from '@mui/material';
import { useId, useState, type ReactNode } from 'react';

import { useDoctorSchedulePreview } from '../../hooks/useDoctorGlobalSchedule';
import type { DoctorGlobalScheduleEntry } from '../../services/ontologyDoctor';
import { DateTime, formatDayMonth, formatTime, formatZoneLabel, useBreakpoint, useDisplayTimeZone, zonedDateKey } from '../../ui';
import { useSavedTimeZone } from '../../ui/timeZone';
import { TimeZonePicker } from '../time/TimeZonePicker';
import { WEEKDAYS, placeName, weekdayOfKey } from './doctorScheduleWords';

const BUTTON_SX = { minHeight: 44, flexShrink: 0 };
const TWO_COLUMNS = { display: 'grid', gridTemplateColumns: { xs: 'minmax(0, 1fr)', sm: 'repeat(2, minmax(0, 1fr))' }, gap: 2 };

function ZoneDialog({ zone, onClose, onChoose }: { zone: string; onClose: () => void; onChoose: (zone: string) => void }) {
  const [selected, setSelected] = useState(zone);
  const { isPhone } = useBreakpoint();
  const titleId = useId();
  return (
    <Dialog open onClose={onClose} fullScreen={isPhone} fullWidth maxWidth="sm" aria-labelledby={titleId}>
      <DialogTitle id={titleId}>Time zone of this schedule</DialogTitle>
      <DialogContent>
        <Box sx={{ pt: 1 }}>
          <TimeZonePicker value={selected} onChange={setSelected} />
        </Box>
      </DialogContent>
      <DialogActions sx={{ px: 3, pb: 2 }}>
        <Button onClick={onClose} sx={BUTTON_SX}>
          Cancel
        </Button>
        <Button variant="contained" onClick={() => onChoose(selected)} sx={BUTTON_SX}>
          Use this zone
        </Button>
      </DialogActions>
    </Dialog>
  );
}

function Figure({ label, children }: { label: string; children: ReactNode }) {
  const id = useId();
  return (
    <Box role="group" aria-labelledby={id} sx={{ minWidth: 0 }}>
      <Typography id={id} variant="body2" color="text.secondary">
        {label}
      </Typography>
      <Typography variant="body1" component="div">
        {children}
      </Typography>
    </Box>
  );
}

export interface DoctorScheduleCardProps {
  title: string;
  time: string;
  /** The zone the fields show, saved or not. */
  timeZone: string;
  /** 0 is Sunday; only the weekly schedule has one. */
  weekday?: number;
  /** The saved schedule; undefined while it is not read. */
  stored: DoctorGlobalScheduleEntry | undefined;
  /** The fields differ from what is saved. */
  changed: boolean;
  onTime: (time: string) => void;
  onTimeZone: (zone: string) => void;
  onWeekday?: (weekday: number) => void;
  disabled?: boolean;
}

export function DoctorScheduleCard({
  title,
  time,
  timeZone,
  weekday,
  stored,
  changed,
  onTime,
  onTimeZone,
  onWeekday,
  disabled,
}: DoctorScheduleCardProps) {
  const id = useId();
  const readerZone = useDisplayTimeZone();
  const savedZone = useSavedTimeZone();
  const [picking, setPicking] = useState(false);
  const { preview, error } = useDoctorSchedulePreview(time, timeZone, weekday);
  const timeOk = time !== '';
  const elsewhere = timeZone !== readerZone;

  const origin = (): string => {
    if (!elsewhere) return savedZone ? 'Your profile time zone.' : "Your browser's time zone.";
    if (changed) return 'Not saved yet.';
    if (!stored) return '';
    const name = stored.changedBy?.displayName;
    const on = stored.changedAt ? ` on ${formatDayMonth(stored.changedAt, undefined, { timeZone: readerZone })}` : '';
    if (name) return `Set by ${name}${on}.`;
    if (stored.source === 'default') return 'The default.';
    // A recorded change whose account is gone has a date and no name.
    return on ? `Set${on}.` : 'Set before time zones were added.';
  };

  /** "Saturday 19:00" or "19:00": the next run on the reader's clock. */
  const forReader = (nextRunAt: string) => {
    const clock = formatTime(nextRunAt, { timeZone: readerZone });
    if (weekday === undefined) return clock;
    const day = zonedDateKey(nextRunAt, readerZone);
    return day ? `${WEEKDAYS[weekdayOfKey(day)]} ${clock}` : clock;
  };

  const pending = !timeOk ? 'Enter a time' : error ? 'Not available' : 'Working it out...';

  return (
    <Card variant="outlined" component="section" aria-labelledby={`${id}-title`} sx={{ mt: 2 }}>
      <CardContent sx={{ display: 'flex', flexDirection: 'column', gap: 2 }}>
        <Typography id={`${id}-title`} variant="subtitle1" component="h3" fontWeight={600}>
          {title}
        </Typography>

        <Box sx={{ ...TWO_COLUMNS, alignItems: 'start' }}>
          <Box sx={{ display: 'flex', gap: 2, flexDirection: { xs: 'column', md: 'row' }, minWidth: 0 }}>
            {weekday !== undefined && (
              <TextField
                select
                label="Day"
                value={weekday}
                onChange={(e) => onWeekday?.(Number(e.target.value))}
                disabled={disabled}
                fullWidth
              >
                {WEEKDAYS.map((name, i) => (
                  <MenuItem key={name} value={i} sx={{ minHeight: 44 }}>
                    {name}
                  </MenuItem>
                ))}
              </TextField>
            )}
            <TextField
              label="Runs at"
              type="time"
              value={time}
              onChange={(e) => onTime(e.target.value)}
              disabled={disabled}
              error={!timeOk}
              helperText={timeOk ? 'A clock time in the zone beside it.' : 'Enter a time'}
              InputLabelProps={{ shrink: true }}
              fullWidth
            />
          </Box>
          <Box sx={{ minWidth: 0 }}>
            <Box
              role="group"
              aria-labelledby={`${id}-zone`}
              sx={{ border: 1, borderColor: 'divider', borderRadius: 1, px: 1.75, py: 0.5, minHeight: 56, display: 'flex', alignItems: 'center', gap: 1 }}
            >
              <Box sx={{ flexGrow: 1, minWidth: 0 }}>
                <Typography id={`${id}-zone`} variant="caption" color="text.secondary" component="p">
                  Time zone of this schedule
                </Typography>
                <Typography variant="body1" sx={{ overflowWrap: 'anywhere' }}>
                  {formatZoneLabel(timeZone)}
                </Typography>
              </Box>
              <Button onClick={() => setPicking(true)} disabled={disabled} aria-describedby={`${id}-zone`} sx={BUTTON_SX}>
                Change
              </Button>
            </Box>
            <Typography variant="caption" color="text.secondary" component="p" sx={{ mx: 1.75, mt: 0.5 }}>
              {origin()}
            </Typography>
          </Box>
        </Box>

        <Box sx={{ display: 'flex', flexWrap: 'wrap', columnGap: 6, rowGap: 2, pt: 2, borderTop: 1, borderColor: 'divider' }}>
          <Figure label="In UTC, as stored">
            {preview
              ? weekday === undefined
                ? `${preview.utcTime} UTC, every day`
                : `${WEEKDAYS[preview.utcWeekday]} ${preview.utcTime} UTC`
              : pending}
          </Figure>
          <Figure label="Next run, in your time">
            {preview ? <DateTime value={preview.nextRunAt} format="dayTime" /> : pending}
          </Figure>
        </Box>
        {timeOk && error && <Alert severity="error">{error}</Alert>}

        {preview && preview.adjusted !== 'none' && (
          <Typography variant="body2">
            {preview.adjusted === 'skipped'
              ? `On the day of the next run the clocks go forward and ${time} does not exist in ${placeName(timeZone)}: it runs later by the length of the gap.`
              : `On the day of the next run the clocks go back and ${time} comes twice in ${placeName(timeZone)}: it runs once, the first time.`}
          </Typography>
        )}

        {elsewhere && timeOk && (
          <Alert
            severity="warning"
            variant="outlined"
            sx={{ flexWrap: 'wrap', '& .MuiAlert-message': { flex: '1 1 240px', minWidth: 0 } }}
            action={
              disabled ? undefined : (
                <Button color="inherit" variant="outlined" onClick={() => onTimeZone(readerZone)} sx={BUTTON_SX}>
                  Use my time zone
                </Button>
              )
            }
          >
            <AlertTitle>This schedule is not in your time zone</AlertTitle>
            It runs at {time} in {placeName(timeZone)}
            {preview ? `, which is ${forReader(preview.nextRunAt)} for you` : ''}. Changing your profile never moves a schedule.
          </Alert>
        )}
      </CardContent>
      {picking && (
        <ZoneDialog
          zone={timeZone}
          onClose={() => setPicking(false)}
          onChoose={(zone) => {
            setPicking(false);
            onTimeZone(zone);
          }}
        />
      )}
    </Card>
  );
}

const RULES: Array<[title: string, text: string]> = [
  ['A schedule keeps its clock time', 'When daylight saving time changes, 06:00 in the zone stays 06:00. The UTC time moves instead.'],
  ['It stores the zone and the time', 'Knecta works out the UTC moment of each run, so every server runs it at the same instant.'],
  ['Everyone reads it in their own time', 'Each person sees it on their own clock, with the zone of the schedule beside it.'],
  ['Existing schedules are kept', 'A schedule entered in UTC stays in UTC until someone changes its zone.'],
];

export function ScheduleRulesCard() {
  const id = useId();
  return (
    <Card variant="outlined" component="section" aria-labelledby={id} sx={{ mt: 2 }}>
      <CardContent>
        <Typography id={id} variant="subtitle1" component="h3" fontWeight={600} gutterBottom>
          How schedule times work
        </Typography>
        <Box component="ul" sx={{ listStyle: 'none', p: 0, m: 0 }}>
          {RULES.map(([title, text]) => (
            <Box component="li" key={title} sx={{ display: 'flex', gap: 1, mt: 1.5 }}>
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
      </CardContent>
    </Card>
  );
}
