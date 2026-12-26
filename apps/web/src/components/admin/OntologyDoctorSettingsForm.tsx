// The Ontology Doctor (epic #565, OD.13 #581): `ontologyDoctor` in the system
// settings. Ranges and defaults follow `ontologyDoctorSettingsSchema` in
// apps/api/src/common/schemas/settings.schema.ts, which also checks them on
// save. The switches of one ontology are in its Doctor tab, not here.
import { Box, Button, FormControlLabel, FormHelperText, MenuItem, Switch, TextField, Typography } from '@mui/material';
import { useEffect, useId, useState, type ReactNode } from 'react';
import type { OntologyDoctorSystemSettings } from '../../types';
import { dailyText, weeklyText } from '../ontologies/doctor/doctorScheduleTime';

export const DOCTOR_DEFAULTS: OntologyDoctorSystemSettings = {
  enabled: true,
  schedule: { enabled: true, quickTimeUtc: '06:00', fullWeekday: 0, fullTimeUtc: '02:00' },
  quick: { timeoutSeconds: 120, maxQueryDatasets: 50 },
  full: { timeoutSeconds: 900, maxRelationships: 200, maxMetrics: 200, maxVerifiedQueries: 200, concurrency: 2, orphanWarnPercent: 1 },
  retention: { runsPerOntology: 200 },
  renameSuggestion: { enabled: true },
};

const WEEKDAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
const TIME = /^([01]\d|2[0-3]):[0-5]\d$/;

export interface DoctorLimit {
  block: 'quick' | 'full' | 'retention';
  key: string;
  label: string;
  help: string;
  min: number;
  max: number;
  /** Whole numbers only (every limit but the percentage). */
  integer: boolean;
}

/** The numbers in the order the form shows them, with the API's ranges. */
export const DOCTOR_LIMITS: DoctorLimit[] = [
  { block: 'quick', key: 'timeoutSeconds', label: 'Quick check-up time limit (seconds)', help: 'A check-up that takes longer ends as failed', min: 30, max: 900, integer: true },
  { block: 'quick', key: 'maxQueryDatasets', label: 'Most datasets from a query checked', help: 'In one check-up; the rest is reported as not checked', min: 1, max: 500, integer: true },
  { block: 'retention', key: 'runsPerOntology', label: 'Check-ups kept per ontology', help: 'Older ones are deleted with their findings', min: 10, max: 5000, integer: true },
  { block: 'full', key: 'timeoutSeconds', label: 'Full examination time limit (seconds)', help: 'An examination that takes longer ends as failed', min: 60, max: 7200, integer: true },
  { block: 'full', key: 'concurrency', label: 'Warehouse checks at once', help: 'More is faster and loads the warehouse more', min: 1, max: 8, integer: true },
  { block: 'full', key: 'maxRelationships', label: 'Most relationships proved', help: 'In one examination', min: 1, max: 2000, integer: true },
  { block: 'full', key: 'maxMetrics', label: 'Most metrics dry-run', help: 'In one examination', min: 1, max: 2000, integer: true },
  { block: 'full', key: 'maxVerifiedQueries', label: 'Most verified queries dry-run', help: 'In one examination', min: 1, max: 2000, integer: true },
  { block: 'full', key: 'orphanWarnPercent', label: 'Rows without a match to report (%)', help: 'A relationship with this share or more is a finding', min: 0.1, max: 50, integer: false },
];

const idOf = (l: DoctorLimit) => `${l.block}.${l.key}`;
const valueOf = (s: OntologyDoctorSystemSettings, l: DoctorLimit) => (s[l.block] as Record<string, number>)[l.key];

/** The error to show for a number's text, or null when it is in range. */
export function doctorLimitError(limit: DoctorLimit, text: string): string | null {
  const n = Number(text);
  const ok = text.trim() !== '' && Number.isFinite(n) && (!limit.integer || Number.isInteger(n)) && n >= limit.min && n <= limit.max;
  return ok ? null : `${limit.integer ? 'A whole number' : 'A number'} from ${limit.min} to ${limit.max}`;
}

/** The stored settings with every absent key at its default. */
export function withDoctorDefaults(s: OntologyDoctorSystemSettings | undefined): OntologyDoctorSystemSettings {
  return {
    enabled: s?.enabled ?? DOCTOR_DEFAULTS.enabled,
    schedule: { ...DOCTOR_DEFAULTS.schedule, ...s?.schedule },
    quick: { ...DOCTOR_DEFAULTS.quick, ...s?.quick },
    full: { ...DOCTOR_DEFAULTS.full, ...s?.full },
    retention: { ...DOCTOR_DEFAULTS.retention, ...s?.retention },
    renameSuggestion: { ...DOCTOR_DEFAULTS.renameSuggestion, ...s?.renameSuggestion },
  };
}

interface Draft {
  enabled: boolean;
  rename: boolean;
  schedule: OntologyDoctorSystemSettings['schedule'];
  numbers: Record<string, string>;
}

const toDraft = (s: OntologyDoctorSystemSettings): Draft => ({
  enabled: s.enabled,
  rename: s.renameSuggestion.enabled,
  schedule: s.schedule,
  numbers: Object.fromEntries(DOCTOR_LIMITS.map((l) => [idOf(l), String(valueOf(s, l))])),
});

function toSettings(d: Draft): OntologyDoctorSystemSettings {
  const block = (name: DoctorLimit['block']) =>
    Object.fromEntries(DOCTOR_LIMITS.filter((l) => l.block === name).map((l) => [l.key, Number(d.numbers[idOf(l)])]));
  return {
    enabled: d.enabled,
    schedule: d.schedule,
    quick: block('quick') as OntologyDoctorSystemSettings['quick'],
    full: block('full') as OntologyDoctorSystemSettings['full'],
    retention: block('retention') as OntologyDoctorSystemSettings['retention'],
    renameSuggestion: { enabled: d.rename },
  };
}

/**
 * The schedule to send. The API returns the times with their zones; this form
 * works on the deprecated UTC keys until the schedule screen (#1159). The API
 * ignores those when the new keys are sent, and reading a UTC time as written
 * moves a schedule to UTC, so a time goes only when the person changed it (the
 * full one with its day, which is then a UTC day too).
 */
function scheduleToSend(next: Draft['schedule'], current: Draft['schedule']): Draft['schedule'] {
  const full = next.fullTimeUtc !== current.fullTimeUtc || next.fullWeekday !== current.fullWeekday;
  return {
    enabled: next.enabled,
    ...(next.quickTimeUtc !== current.quickTimeUtc ? { quickTimeUtc: next.quickTimeUtc } : {}),
    ...(full ? { fullWeekday: next.fullWeekday, fullTimeUtc: next.fullTimeUtc } : {}),
  } as Draft['schedule'];
}

function SwitchField({ label, help, checked, onChange, disabled }: { label: string; help: string; checked: boolean; onChange: (v: boolean) => void; disabled?: boolean }) {
  const id = useId();
  return (
    <Box>
      <FormControlLabel
        control={<Switch checked={checked} onChange={(e) => onChange(e.target.checked)} disabled={disabled} inputProps={{ role: 'switch', 'aria-describedby': id }} />}
        label={label}
        sx={{ minHeight: 44 }}
      />
      <FormHelperText id={id} sx={{ mt: 0, ml: 0 }}>
        {help}
      </FormHelperText>
    </Box>
  );
}

function Section({ title, intro, children }: { title: string; intro?: string; children: ReactNode }) {
  const id = useId();
  return (
    <Box component="section" aria-labelledby={id} sx={{ '& + &': { mt: 4 } }}>
      <Typography variant="h6" component="h2" id={id} gutterBottom>
        {title}
      </Typography>
      {intro && (
        <Typography variant="body2" color="text.secondary" sx={{ mb: 2 }}>
          {intro}
        </Typography>
      )}
      {children}
    </Box>
  );
}

const GRID = { display: 'grid', gridTemplateColumns: { xs: 'minmax(0, 1fr)', sm: 'repeat(2, minmax(0, 1fr))' }, gap: 2, mt: 2 };

export interface OntologyDoctorSettingsFormProps {
  /** undefined on an API that does not return the block (the defaults show). */
  settings: OntologyDoctorSystemSettings | undefined;
  onSave: (settings: OntologyDoctorSystemSettings) => Promise<void>;
  /** Without `system_settings:write`, or while a save is in flight. */
  disabled?: boolean;
}

export function OntologyDoctorSettingsForm({ settings, onSave, disabled }: OntologyDoctorSettingsFormProps) {
  const current = withDoctorDefaults(settings);
  const [draft, setDraft] = useState(() => toDraft(current));
  const [saving, setSaving] = useState(false);

  // By value: saving the other card of the page must not undo an edit here.
  const stored = JSON.stringify(current);
  useEffect(() => {
    setDraft(toDraft(JSON.parse(stored) as OntologyDoctorSystemSettings));
  }, [stored]);

  const patch = (p: Partial<Draft>) => setDraft((d) => ({ ...d, ...p }));
  const setSchedule = (p: Partial<Draft['schedule']>) => setDraft((d) => ({ ...d, schedule: { ...d.schedule, ...p } }));

  const { schedule } = draft;
  const quickOk = TIME.test(schedule.quickTimeUtc);
  const fullOk = TIME.test(schedule.fullTimeUtc);
  const next = toSettings(draft);
  const invalid = !quickOk || !fullOk || DOCTOR_LIMITS.some((l) => doctorLimitError(l, draft.numbers[idOf(l)]) !== null);
  const hasChanges =
    next.enabled !== current.enabled ||
    next.renameSuggestion.enabled !== current.renameSuggestion.enabled ||
    (Object.keys(next.schedule) as (keyof Draft['schedule'])[]).some((k) => next.schedule[k] !== current.schedule[k]) ||
    DOCTOR_LIMITS.some((l) => valueOf(next, l) !== valueOf(current, l));

  const handleSave = async () => {
    setSaving(true);
    try {
      await onSave({ ...next, schedule: scheduleToSend(next.schedule, current.schedule) });
    } finally {
      setSaving(false);
    }
  };

  const limits = (blocks: DoctorLimit['block'][]) => (
    <Box sx={GRID}>
      {DOCTOR_LIMITS.filter((l) => blocks.includes(l.block)).map((l) => {
        const text = draft.numbers[idOf(l)];
        const error = doctorLimitError(l, text);
        return (
          <TextField
            key={idOf(l)}
            label={l.label}
            type="number"
            value={text}
            onChange={(e) => {
              const value = e.target.value;
              setDraft((d) => ({ ...d, numbers: { ...d.numbers, [idOf(l)]: value } }));
            }}
            disabled={disabled}
            error={error !== null}
            helperText={error ?? `${l.help} (${l.min} to ${l.max})`}
            inputProps={{ min: l.min, max: l.max, step: l.integer ? 1 : 0.1 }}
            fullWidth
          />
        );
      })}
    </Box>
  );

  return (
    <Box>
      <Section title="Ontology Doctor">
        <SwitchField
          label="Allow check-ups"
          help="Off: no check-up starts, by a person, the schedule or a change. Past diagnoses stay readable."
          checked={draft.enabled}
          onChange={(enabled) => patch({ enabled })}
          disabled={disabled}
        />
        <Box sx={{ mt: 2 }}>
          <SwitchField
            label="Suggest a rename for a missing column"
            help="When a column is gone, the Doctor looks for a new one with a similar name and type."
            checked={draft.rename}
            onChange={(rename) => patch({ rename })}
            disabled={disabled}
          />
        </Box>
      </Section>

      <Section title="Schedule" intro="The same times for every ontology. Each ontology chooses its own check-ups in its Doctor tab, under Schedule.">
        <SwitchField
          label="Scheduled check-ups"
          help="Off: nothing starts at these times. Check-ups after a model change or a rebuild still run."
          checked={schedule.enabled}
          onChange={(enabled) => setSchedule({ enabled })}
          disabled={disabled}
        />
        <Box sx={GRID}>
          <TextField
            label="Quick check-up time (UTC)"
            type="time"
            value={schedule.quickTimeUtc}
            onChange={(e) => setSchedule({ quickTimeUtc: e.target.value })}
            disabled={disabled}
            error={!quickOk}
            helperText={quickOk ? `For you: ${dailyText(schedule.quickTimeUtc)}` : 'Enter a time'}
            InputLabelProps={{ shrink: true }}
            fullWidth
            sx={{ gridColumn: '1 / -1', maxWidth: { sm: 'calc(50% - 8px)' } }}
          />
          <TextField
            select
            label="Full examination day (UTC)"
            value={schedule.fullWeekday}
            onChange={(e) => setSchedule({ fullWeekday: Number(e.target.value) })}
            disabled={disabled}
            fullWidth
          >
            {WEEKDAYS.map((name, i) => (
              <MenuItem key={name} value={i} sx={{ minHeight: 44 }}>
                {name}
              </MenuItem>
            ))}
          </TextField>
          <TextField
            label="Full examination time (UTC)"
            type="time"
            value={schedule.fullTimeUtc}
            onChange={(e) => setSchedule({ fullTimeUtc: e.target.value })}
            disabled={disabled}
            error={!fullOk}
            helperText={fullOk ? `For you: ${weeklyText(schedule.fullWeekday, schedule.fullTimeUtc)}` : 'Enter a time'}
            InputLabelProps={{ shrink: true }}
            fullWidth
          />
        </Box>
        <FormHelperText sx={{ ml: 0, mt: 1 }}>A check-up starts within 15 minutes after its time, or later when many ontologies are due at once.</FormHelperText>
      </Section>

      <Section title="Limits and history">{limits(['quick', 'retention'])}</Section>

      <Section title="Full examination" intro="Proves relationships and dry-runs metrics and verified queries with read-only queries on the warehouse.">
        {limits(['full'])}
      </Section>

      <Box sx={{ mt: 3 }}>
        <Button
          variant="contained"
          onClick={() => void handleSave()}
          disabled={disabled || !hasChanges || invalid || saving}
          sx={{ minHeight: 44, width: { xs: '100%', sm: 'auto' } }}
        >
          {saving ? 'Saving...' : 'Save Changes'}
        </Button>
      </Box>
    </Box>
  );
}
