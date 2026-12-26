// The Ontology Doctor (epic #565, OD.13 #581): `ontologyDoctor` in the system
// settings. Ranges and defaults follow `ontologyDoctorSettingsSchema` in
// apps/api/src/common/schemas/settings.schema.ts, which also checks them on
// save. The switches of one ontology are in its Doctor tab, not here.
import { Box, Button, FormControlLabel, FormHelperText, Switch, TextField, Typography } from '@mui/material';
import { useEffect, useId, useState, type ReactNode } from 'react';
import { useDoctorGlobalSchedule } from '../../hooks/useDoctorGlobalSchedule';
import type { DoctorGlobalScheduleEntry } from '../../services/ontologyDoctor';
import type { OntologyDoctorSettingsPatch, OntologyDoctorSystemSettings } from '../../types';
import { ErrorBanner, useDisplayTimeZone } from '../../ui';
import { DoctorScheduleCard, ScheduleRulesCard } from './DoctorScheduleCard';

export const DOCTOR_DEFAULTS: OntologyDoctorSystemSettings = {
  enabled: true,
  schedule: { enabled: true, quickTime: '06:00', quickTimeZone: 'UTC', fullWeekday: 0, fullTime: '02:00', fullTimeZone: 'UTC' },
  quick: { timeoutSeconds: 120, maxQueryDatasets: 50 },
  full: { timeoutSeconds: 900, maxRelationships: 200, maxMetrics: 200, maxVerifiedQueries: 200, concurrency: 2, orphanWarnPercent: 1 },
  retention: { runsPerOntology: 200 },
  renameSuggestion: { enabled: true },
};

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

/** Only the keys this form knows: the API also returns deprecated and server-written ones. */
function scheduleOf(s: Partial<OntologyDoctorSystemSettings['schedule']> | undefined): OntologyDoctorSystemSettings['schedule'] {
  const d = DOCTOR_DEFAULTS.schedule;
  return {
    enabled: s?.enabled ?? d.enabled,
    quickTime: s?.quickTime ?? d.quickTime,
    quickTimeZone: s?.quickTimeZone ?? d.quickTimeZone,
    fullWeekday: s?.fullWeekday ?? d.fullWeekday,
    fullTime: s?.fullTime ?? d.fullTime,
    fullTimeZone: s?.fullTimeZone ?? d.fullTimeZone,
  };
}

/** The stored settings with every absent key at its default. */
export function withDoctorDefaults(s: OntologyDoctorSystemSettings | undefined): OntologyDoctorSystemSettings {
  return {
    enabled: s?.enabled ?? DOCTOR_DEFAULTS.enabled,
    schedule: scheduleOf(s?.schedule),
    quick: { ...DOCTOR_DEFAULTS.quick, ...s?.quick },
    full: { ...DOCTOR_DEFAULTS.full, ...s?.full },
    retention: { ...DOCTOR_DEFAULTS.retention, ...s?.retention },
    renameSuggestion: { ...DOCTOR_DEFAULTS.renameSuggestion, ...s?.renameSuggestion },
  };
}

type Schedule = OntologyDoctorSystemSettings['schedule'];
type Tier = 'quick' | 'full';

interface Draft {
  enabled: boolean;
  rename: boolean;
  scheduleEnabled: boolean;
  quickTime: string;
  fullWeekday: number;
  fullTime: string;
  /** A zone the person chose here; null: the field follows the rule of `zoneShown`. */
  quickZone: string | null;
  fullZone: string | null;
  numbers: Record<string, string>;
}

const toDraft = (s: OntologyDoctorSystemSettings): Draft => ({
  enabled: s.enabled,
  rename: s.renameSuggestion.enabled,
  scheduleEnabled: s.schedule.enabled,
  quickTime: s.schedule.quickTime,
  fullWeekday: s.schedule.fullWeekday,
  fullTime: s.schedule.fullTime,
  quickZone: null,
  fullZone: null,
  numbers: Object.fromEntries(DOCTOR_LIMITS.map((l) => [idOf(l), String(valueOf(s, l))])),
});

/** Whether the time, or for the weekly one the day, differs from what is saved. */
const clockChanged = (d: Draft, stored: Schedule, tier: Tier) =>
  tier === 'quick' ? d.quickTime !== stored.quickTime : d.fullTime !== stored.fullTime || d.fullWeekday !== stored.fullWeekday;

/**
 * The zone of a schedule's field: the chosen one, else the saved one. A change
 * of the time of a schedule nobody has set yet moves the field to the reader's
 * zone, so they see the zone before saving (docs/specs/TIME-ZONES.md, "Which
 * zone a change gets").
 */
function zoneShown(d: Draft, stored: Schedule, tier: Tier, isDefault: boolean, readerZone: string): string {
  const chosen = tier === 'quick' ? d.quickZone : d.fullZone;
  if (chosen) return chosen;
  if (isDefault && clockChanged(d, stored, tier)) return readerZone;
  return stored[`${tier}TimeZone`];
}

/**
 * The keys of the schedule to send: only what changed. The zone of a default
 * schedule goes with a change of its time even when it is the saved one, so the
 * API does not choose another than the field shows.
 */
function schedulePatch(
  d: Draft,
  stored: Schedule,
  zones: Record<Tier, string>,
  isDefault: Record<Tier, boolean>,
): Partial<Schedule> {
  const patch: Partial<Schedule> = {};
  if (d.scheduleEnabled !== stored.enabled) patch.enabled = d.scheduleEnabled;
  if (d.quickTime !== stored.quickTime) patch.quickTime = d.quickTime;
  if (d.fullWeekday !== stored.fullWeekday) patch.fullWeekday = d.fullWeekday;
  if (d.fullTime !== stored.fullTime) patch.fullTime = d.fullTime;
  for (const tier of ['quick', 'full'] as const) {
    const moved = zones[tier] !== stored[`${tier}TimeZone`];
    if (moved || (isDefault[tier] && clockChanged(d, stored, tier))) patch[`${tier}TimeZone`] = zones[tier];
  }
  return patch;
}

function toSettings(d: Draft, schedule: Partial<Schedule>): OntologyDoctorSettingsPatch {
  const block = (name: DoctorLimit['block']) =>
    Object.fromEntries(DOCTOR_LIMITS.filter((l) => l.block === name).map((l) => [l.key, Number(d.numbers[idOf(l)])]));
  return {
    enabled: d.enabled,
    ...(Object.keys(schedule).length > 0 ? { schedule } : {}),
    quick: block('quick') as OntologyDoctorSystemSettings['quick'],
    full: block('full') as OntologyDoctorSystemSettings['full'],
    retention: block('retention') as OntologyDoctorSystemSettings['retention'],
    renameSuggestion: { enabled: d.rename },
  };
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
  onSave: (settings: OntologyDoctorSettingsPatch) => Promise<void>;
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

  const readerZone = useDisplayTimeZone();
  const { schedule: saved, error: scheduleError, reload } = useDoctorGlobalSchedule();
  const isDefault = { quick: saved?.quick.source === 'default', full: saved?.full.source === 'default' };
  const zones = {
    quick: zoneShown(draft, current.schedule, 'quick', isDefault.quick, readerZone),
    full: zoneShown(draft, current.schedule, 'full', isDefault.full, readerZone),
  };
  const scheduleChanges = schedulePatch(draft, current.schedule, zones, isDefault);
  const next = toSettings(draft, scheduleChanges);
  const invalid = !TIME.test(draft.quickTime) || !TIME.test(draft.fullTime) || DOCTOR_LIMITS.some((l) => doctorLimitError(l, draft.numbers[idOf(l)]) !== null);
  const hasChanges =
    next.enabled !== current.enabled ||
    next.renameSuggestion.enabled !== current.renameSuggestion.enabled ||
    next.schedule !== undefined ||
    DOCTOR_LIMITS.some((l) => (next[l.block] as Record<string, number>)[l.key] !== valueOf(current, l));

  const handleSave = async () => {
    setSaving(true);
    try {
      await onSave(next);
      // Who set a schedule, and when, changed with it.
      await reload();
    } finally {
      setSaving(false);
    }
  };

  const card = (tier: Tier, title: string, entry: DoctorGlobalScheduleEntry | undefined) => (
    <DoctorScheduleCard
      title={title}
      time={tier === 'quick' ? draft.quickTime : draft.fullTime}
      timeZone={zones[tier]}
      weekday={tier === 'full' ? draft.fullWeekday : undefined}
      stored={entry}
      changed={clockChanged(draft, current.schedule, tier) || zones[tier] !== current.schedule[`${tier}TimeZone`]}
      onTime={(time) => patch(tier === 'quick' ? { quickTime: time } : { fullTime: time })}
      onTimeZone={(zone) => patch(tier === 'quick' ? { quickZone: zone } : { fullZone: zone })}
      onWeekday={(fullWeekday) => patch({ fullWeekday })}
      disabled={disabled}
    />
  );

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
          checked={draft.scheduleEnabled}
          onChange={(scheduleEnabled) => patch({ scheduleEnabled })}
          disabled={disabled}
        />
        <ErrorBanner error={scheduleError} onRetry={() => void reload()} />
        {card('quick', 'Daily quick check-up', saved?.quick)}
        {card('full', 'Weekly full examination', saved?.full)}
        <ScheduleRulesCard />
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
