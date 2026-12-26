/**
 * The Schedule section of the Doctor tab (OD.13): which check-ups of this
 * ontology start by themselves, and when the next ones are. The switches
 * belong to the ontology; the times are system settings, so they are only
 * shown here.
 */
import { useId } from 'react';
import { Alert, Box, Card, Link, Switch, Typography } from '@mui/material';
import { Link as RouterLink } from 'react-router-dom';
import { useDoctorSchedule } from '../../../hooks/useDoctorSchedule';
import type { DoctorSchedule, DoctorScheduleSwitches } from '../../../services/ontologyDoctor';
import {
  CardSkeleton,
  ErrorBanner,
  addDays,
  formatDayTime,
  formatTime,
  type DateInput,
  useDisplayTimeZone,
  zonedDateKey,
  zonedTimeToInstant,
} from '../../../ui';
import { WEEKDAYS, weekdayOfKey } from '../../admin/doctorScheduleWords';

const NOT_PLANNED =
  'No next time: scheduled check-ups are switched off in Administration, the ontology is not ready, or it belongs to a benchmark.';

const utcClock = (at: DateInput) => `${formatTime(at, { timeZone: 'UTC' })} UTC`;

const nextText = (iso: string, readerZone: string) => `Next: ${formatDayTime(iso, undefined, { timeZone: readerZone })} (${utcClock(iso)}).`;

/**
 * The next moment the clock of `zone` reads `time` (on `weekday`), only to show
 * it on the reader's clock and in UTC: when a check-up runs is the API's, which
 * gives no time for a switch that is off.
 */
function nextClockTime(time: string, zone: string, weekday: number | undefined, now: Date): Date | null {
  const today = zonedDateKey(now, zone);
  if (!today) return null;
  for (let i = 0; i <= 7; i += 1) {
    const day = addDays(today, i);
    if (weekday !== undefined && weekdayOfKey(day) !== weekday) continue;
    const at = zonedTimeToInstant(day, time, zone);
    if (at > now) return at;
  }
  return null;
}

/** "every Saturday at 19:00 (your time)", with the schedule's zone when it differs, and the UTC time. */
function whenText(time: string, zone: string, weekday: number | undefined, readerZone: string, now: Date) {
  const at = nextClockTime(time, zone, weekday, now);
  const every = (dayZone: string) => WEEKDAYS[weekdayOfKey(zonedDateKey(at, dayZone) ?? '')];
  const local = formatTime(at, { timeZone: readerZone });
  const utc = weekday === undefined ? utcClock(at) : `${every('UTC')} ${utcClock(at)}`;
  return {
    title: `every ${weekday === undefined ? 'day' : every(readerZone)} at ${local} (your time)`,
    detail: zone === readerZone ? `${utc}.` : `Schedule zone: ${zone}. ${utc}.`,
  };
}

interface Row {
  key: keyof DoctorScheduleSwitches;
  title: string;
  body: string;
  /** The schedule's zone and the UTC time. */
  detail?: string;
  /** When it runs next, or why it does not. */
  note: string | null;
  /** Nobody can change it now; `note` says why. */
  unavailable?: boolean;
}

/** The four switches, with their words for this schedule. */
export function scheduleRows(s: DoctorSchedule, doctorEnabled: boolean, readerZone: string, now: Date = new Date()): Row[] {
  const quick = whenText(s.quickTime, s.quickTimeZone, undefined, readerZone, now);
  const full = whenText(s.fullTime, s.fullTimeZone, s.fullWeekday, readerZone, now);
  const next = (on: boolean, at: string | null) => {
    if (!on || !doctorEnabled) return null;
    return at ? nextText(at, readerZone) : NOT_PLANNED;
  };
  return [
    {
      key: 'quickEnabled',
      title: `Quick check-up, ${quick.title}`,
      detail: quick.detail,
      body: 'Compares the source catalog with the model and follows every change to what depends on it. Runs no query on your data.',
      note: next(s.quickEnabled, s.nextQuickAt),
    },
    {
      key: 'fullEnabled',
      title: `Full examination, ${full.title}`,
      detail: full.detail,
      body: 'Also proves every relationship and dry-runs every metric and verified query. Read-only, but it uses warehouse compute.',
      note: next(s.fullEnabled, s.nextFullAt),
    },
    {
      key: 'onChangeEnabled',
      title: 'Quick check-up after a model edit, an import or a rebuild',
      body: 'Confirms a treatment worked without waiting for the next scheduled check-up.',
      note: null,
    },
    {
      key: 'emailEnabled',
      title: 'Email administrators when a breaking finding appears',
      body: 'Ids and counts only. Never a value, a question or SQL.',
      note: s.emailAvailable ? null : 'Email is not configured on this deployment',
      unavailable: !s.emailAvailable,
    },
  ];
}

export interface DoctorScheduleSectionProps {
  ontologyId: string;
  /** The Doctor as a whole, switched in Administration. */
  doctorEnabled: boolean;
  hasPermission: (permission: string) => boolean;
  /** A switch was saved: the next check-up may have changed. */
  onSaved: () => void;
  onNotify: (message: string, severity: 'success' | 'error') => void;
}

export function DoctorScheduleSection({ ontologyId, doctorEnabled, hasPermission, onSaved, onNotify }: DoctorScheduleSectionProps) {
  const { schedule, loading, error, saving, reload, change } = useDoctorSchedule(ontologyId);
  const id = useId();
  const canWrite = hasPermission('ontologies:write');
  // The lines below are strings in the display zone
  const readerZone = useDisplayTimeZone();

  const toggle = async (key: keyof DoctorScheduleSwitches, value: boolean) => {
    try {
      await change(key, value);
      onNotify('Schedule saved', 'success');
      onSaved();
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Failed to save the schedule', 'error');
    }
  };

  return (
    <>
      <ErrorBanner error={error} onRetry={() => void reload()} />
      {!schedule && loading && <CardSkeleton rows={4} />}
      {schedule && (
        <Card variant="outlined" component="section" aria-labelledby={`${id}-heading`} sx={{ p: { xs: 2, sm: 3 } }}>
          <Typography id={`${id}-heading`} variant="h6" component="h2">
            Schedule
          </Typography>
          <Typography variant="body2" color="text.secondary" sx={{ mt: 0.5, maxWidth: '80ch' }}>
            Check-ups of this ontology that start by themselves. Times are in your time zone.
          </Typography>
          {!doctorEnabled && (
            <Alert severity="info" sx={{ mt: 2 }}>
              The Doctor is switched off in Administration, so no check-up starts. These choices are kept.
            </Alert>
          )}
          {!canWrite && (
            <Typography variant="body2" color="text.secondary" sx={{ mt: 1 }}>
              Read-only: only someone who may edit ontologies can change these.
            </Typography>
          )}
          <Box component="ul" sx={{ listStyle: 'none', p: 0, m: 0, mt: 2 }}>
            {scheduleRows(schedule, doctorEnabled, readerZone).map((row) => {
              const disabled = !canWrite || !!row.unavailable || saving !== null;
              return (
                <Box component="li" key={row.key} sx={{ borderTop: 1, borderColor: 'divider' }}>
                  <Box
                    component="label"
                    sx={{ display: 'grid', gridTemplateColumns: 'auto minmax(0, 1fr)', columnGap: 1, alignItems: 'start', minHeight: 44, py: 1.5, cursor: disabled ? 'default' : 'pointer' }}
                  >
                    <Switch
                      checked={schedule[row.key]}
                      disabled={disabled}
                      onChange={(e) => void toggle(row.key, e.target.checked)}
                      inputProps={{ role: 'switch', 'aria-labelledby': `${id}-${row.key}`, 'aria-describedby': `${id}-${row.key}-body` }}
                      sx={{ mt: -0.75 }}
                    />
                    <Box sx={{ minWidth: 0 }}>
                      <Typography id={`${id}-${row.key}`} component="span" sx={{ display: 'block', fontWeight: 600 }}>
                        {row.title}
                      </Typography>
                      <Box id={`${id}-${row.key}-body`} component="span" sx={{ display: 'block' }}>
                        {row.detail && (
                          <Typography component="span" variant="body2" sx={{ display: 'block', mt: 0.5, overflowWrap: 'anywhere' }}>
                            {row.detail}
                          </Typography>
                        )}
                        <Typography component="span" variant="body2" color="text.secondary" sx={{ display: 'block', mt: 0.5 }}>
                          {row.body}
                        </Typography>
                        {row.note && (
                          <Typography component="span" variant="body2" sx={{ display: 'block', mt: 0.5 }}>
                            {row.note}
                          </Typography>
                        )}
                      </Box>
                    </Box>
                  </Box>
                </Box>
              );
            })}
          </Box>
          <Box sx={{ borderTop: 1, borderColor: 'divider', pt: 1.5, display: 'flex', flexWrap: 'wrap', alignItems: 'center', columnGap: 1 }}>
            <Typography variant="body2" color="text.secondary">
              The times are set by an administrator and are the same for every ontology.
            </Typography>
            {hasPermission('system_settings:read') && (
              <Link component={RouterLink} to="/admin/settings/ontology-doctor" variant="body2" sx={{ display: 'inline-flex', alignItems: 'center', minHeight: 44 }}>
                Open the settings
              </Link>
            )}
          </Box>
        </Card>
      )}
    </>
  );
}
