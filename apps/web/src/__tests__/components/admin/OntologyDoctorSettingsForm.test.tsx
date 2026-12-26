// The `ontologyDoctor` settings form (OD.13, #581): defaults, every range, and
// that its limits are the ones of the API's schema and of docs/specs/SETTINGS.md.
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, it, expect, vi, beforeAll } from 'vitest';
import { fireEvent, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { render } from '../../utils/test-utils';
import {
  DOCTOR_DEFAULTS,
  DOCTOR_LIMITS,
  OntologyDoctorSettingsForm,
  doctorLimitError,
  withDoctorDefaults,
  type DoctorLimit,
} from '../../../components/admin/OntologyDoctorSettingsForm';
import type { OntologyDoctorSystemSettings } from '../../../types';

const ROOT = resolve(__dirname, '../../../../../..');

// Loaded at run time: the API's source is not part of the web's TypeScript project.
let apiSchema: { safeParse: (v: unknown) => { success: boolean; data?: unknown }; parse: (v: unknown) => unknown };
beforeAll(async () => {
  const path = resolve(ROOT, 'apps/api/src/common/schemas/settings.schema.ts');
  apiSchema = (await import(/* @vite-ignore */ path)).ontologyDoctorSettingsSchema;
}, 30_000);

const name = (l: DoctorLimit) => `${l.block}.${l.key}`;

/** `| \`key\` | \`default\` | range | meaning |` rows of the Ontology Doctor table. */
function documented() {
  const doc = readFileSync(resolve(ROOT, 'docs/specs/SETTINGS.md'), 'utf8');
  const block = doc.slice(doc.indexOf('### Ontology Doctor (`ontologyDoctor`')).split('\n### ')[0]!;
  return new Map(
    block
      .split('\n')
      .filter((line) => line.startsWith('| `'))
      .map((line) => {
        const [key, fallback, range] = line.split('|').slice(1).map((c) => c.trim().replace(/`/g, ''));
        return [key!, { fallback: fallback!.replace(/"/g, ''), range: range! }];
      }),
  );
}

const valueAt = (settings: unknown, path: string) => path.split('.').reduce((o, k) => (o as Record<string, unknown>)[k], settings);

describe('the limits are the same in the form, the API and the documentation', () => {
  it('has a field for every numeric limit of the documentation, and no other', () => {
    const numeric = [...documented()].filter(([key, row]) => /\d-\d|\d-[\d.]/.test(row.range) && !key.startsWith('schedule.')).map(([key]) => key);
    expect(DOCTOR_LIMITS.map(name).sort()).toEqual(numeric.sort());
  });

  it.each(DOCTOR_LIMITS.map((l) => [name(l), l] as const))('%s has the documented range and default', (key, limit) => {
    const row = documented().get(key)!;
    const [, min, max] = row.range.match(/([\d.]+)-([\d.]+)/)!;
    expect([limit.min, limit.max]).toEqual([Number(min), Number(max)]);
    expect(limit.integer).toBe(row.range.startsWith('integer'));
    expect(valueAt(DOCTOR_DEFAULTS, key)).toBe(Number(row.fallback));
  });

  it.each(DOCTOR_LIMITS.map((l) => [name(l), l] as const))('%s accepts in the form exactly what the API accepts', (_key, limit) => {
    const step = limit.integer ? 1 : 0.01;
    const between = limit.min + 0.5;
    for (const value of [limit.min, limit.max, limit.min - step, limit.max + step, between]) {
      const api = apiSchema.safeParse({ [limit.block]: { [limit.key]: value } }).success;
      expect({ value, ok: doctorLimitError(limit, String(value)) === null }).toEqual({ value, ok: api });
    }
  });

  it('has the defaults of the API and the documentation', () => {
    // The form works on the deprecated UTC keys until the schedule screen (#1159)
    const api = apiSchema.parse({});
    const { quickTime, quickTimeZone, fullTime, fullTimeZone, ...schedule } = api.schedule;
    expect([quickTimeZone, fullTimeZone]).toEqual(['UTC', 'UTC']);
    expect(DOCTOR_DEFAULTS).toEqual({ ...api, schedule: { ...schedule, quickTimeUtc: quickTime, fullTimeUtc: fullTime } });
    for (const [key, row] of documented()) {
      // The deprecated UTC keys are computed from the next slot: they have no default of their own.
      if (key === 'schedule.quickTimeUtc, schedule.fullTimeUtc' && row.fallback === 'computed') continue;
      if (row.fallback === 'absent') {
        // Written by the server only: no default in the API.
        for (const k of key.split(', ')) expect(api.schedule).not.toHaveProperty(k.replace('schedule.', ''));
        continue;
      }
      if (/^schedule\.(quick|full)TimeZone$/.test(key)) {
        expect(row.fallback).toBe('UTC');
        continue;
      }
      const formKey = key.replace(/^schedule\.(quick|full)Time$/, 'schedule.$1TimeUtc');
      expect({ key, value: String(valueAt(DOCTOR_DEFAULTS, formKey)) }).toEqual({ key, value: row.fallback });
    }
  });
});

describe('doctorLimitError and withDoctorDefaults', () => {
  const concurrency = DOCTOR_LIMITS.find((l) => l.key === 'concurrency')!;

  it.each(['', '   ', 'two', '1.5', '0', '9', 'Infinity'])('rejects "%s"', (text) => {
    expect(doctorLimitError(concurrency, text)).toBe('A whole number from 1 to 8');
  });

  it('keeps stored keys and fills the absent ones', () => {
    const partial = { schedule: { quickTimeUtc: '05:30' }, full: { concurrency: 4 } } as unknown as OntologyDoctorSystemSettings;
    expect(withDoctorDefaults(partial)).toEqual({
      ...DOCTOR_DEFAULTS,
      schedule: { ...DOCTOR_DEFAULTS.schedule, quickTimeUtc: '05:30' },
      full: { ...DOCTOR_DEFAULTS.full, concurrency: 4 },
    });
  });
});

const save = () => screen.getByRole('button', { name: 'Save Changes' });
const field = (l: DoctorLimit) => screen.getByRole('spinbutton', { name: l.label });
const change = (el: HTMLElement, value: string) => fireEvent.change(el, { target: { value } });
const quickTime = () => screen.getByLabelText('Quick check-up time (UTC)');
const fullTime = () => screen.getByLabelText('Full examination time (UTC)');
const day = () => screen.getByRole('combobox', { name: /Full examination day \(UTC\)/ });

function setup(settings?: OntologyDoctorSystemSettings, disabled?: boolean) {
  const onSave = vi.fn().mockResolvedValue(undefined);
  render(<OntologyDoctorSettingsForm settings={settings} onSave={onSave} disabled={disabled} />);
  return { user: userEvent.setup(), onSave };
}

describe('OntologyDoctorSettingsForm', () => {
  it('shows the defaults when there is no block, with nothing to save', () => {
    setup(undefined);
    for (const control of screen.getAllByRole('switch')) expect(control).toBeChecked();
    expect(screen.getAllByRole('switch')).toHaveLength(3);
    expect(quickTime()).toHaveValue('06:00');
    expect(fullTime()).toHaveValue('02:00');
    expect(day()).toHaveTextContent('Sunday');
    for (const limit of DOCTOR_LIMITS) expect(field(limit)).toHaveValue(valueAt(DOCTOR_DEFAULTS, name(limit)) as number);
    expect(save()).toBeDisabled();
  });

  it.each(DOCTOR_LIMITS.map((l) => [name(l), l] as const))('%s refuses a value outside its range and allows its ends', (_key, limit) => {
    setup();
    const step = limit.integer ? 1 : 0.01;
    for (const bad of [String(limit.min - step), String(limit.max + step), '']) {
      change(field(limit), bad);
      expect(field(limit)).toHaveAttribute('aria-invalid', 'true');
      expect(field(limit)).toHaveAccessibleDescription(`${limit.integer ? 'A whole number' : 'A number'} from ${limit.min} to ${limit.max}`);
      expect(save()).toBeDisabled();
    }
    for (const good of [limit.min, limit.max]) {
      change(field(limit), String(good));
      expect(field(limit)).toHaveAttribute('aria-invalid', 'false');
      expect(save()).toBeEnabled();
    }
  });

  it('saves the whole block with every change', async () => {
    const { user, onSave } = setup();
    await user.click(screen.getByRole('switch', { name: 'Allow check-ups' }));
    await user.click(screen.getByRole('switch', { name: 'Suggest a rename for a missing column' }));
    await user.click(screen.getByRole('switch', { name: 'Scheduled check-ups' }));
    change(quickTime(), '23:45');
    change(fullTime(), '00:00');
    await user.click(day());
    await user.click(within(screen.getByRole('listbox')).getByRole('option', { name: 'Saturday' }));
    change(field(DOCTOR_LIMITS.find((l) => l.key === 'orphanWarnPercent')!), '2.5');
    change(screen.getByRole('spinbutton', { name: 'Most datasets from a query checked' }), '75');
    await user.click(save());
    expect(onSave).toHaveBeenCalledExactlyOnceWith({
      enabled: false,
      renameSuggestion: { enabled: false },
      schedule: { enabled: false, quickTimeUtc: '23:45', fullWeekday: 6, fullTimeUtc: '00:00' },
      quick: { timeoutSeconds: 120, maxQueryDatasets: 75 },
      full: { ...DOCTOR_DEFAULTS.full, orphanWarnPercent: 2.5 },
      retention: { runsPerOntology: 200 },
    });
  });

  it('says what a full examination does, with every limit of it open to change', () => {
    setup();
    const section = screen.getByRole('region', { name: 'Full examination' });
    expect(within(section).getByText('Proves relationships and dry-runs metrics and verified queries with read-only queries on the warehouse.')).toBeInTheDocument();
    for (const limit of DOCTOR_LIMITS.filter((l) => l.block === 'full')) expect(within(section).getByRole('spinbutton', { name: limit.label })).toBeEnabled();
  });

  it('has the limit of datasets from a query with the quick check-up limits, and says what happens to the rest', () => {
    setup({ ...DOCTOR_DEFAULTS, quick: { timeoutSeconds: 120, maxQueryDatasets: 12 } });
    const section = screen.getByRole('region', { name: 'Limits and history' });
    const input = within(section).getByRole('spinbutton', { name: 'Most datasets from a query checked' });
    expect(input).toHaveValue(12);
    expect(input).toHaveAccessibleDescription('In one check-up; the rest is reported as not checked (1 to 500)');
  });

  it('shows the default for datasets from a query when the stored block has no such key', () => {
    setup({ ...DOCTOR_DEFAULTS, quick: { timeoutSeconds: 300 } } as unknown as OntologyDoctorSystemSettings);
    expect(screen.getByRole('spinbutton', { name: 'Most datasets from a query checked' })).toHaveValue(50);
    expect(save()).toBeDisabled();
  });

  it('has nothing to save once a value is typed back', () => {
    setup();
    change(quickTime(), '07:00');
    expect(save()).toBeEnabled();
    change(quickTime(), '06:00');
    expect(save()).toBeDisabled();
  });

  it.each([
    ['quick', quickTime],
    ['full', fullTime],
  ])('will not save without a %s time', (_name, input) => {
    setup();
    change(input(), '');
    expect(input()).toHaveAccessibleDescription('Enter a time');
    expect(save()).toBeDisabled();
  });

  it('cannot be changed when disabled', () => {
    setup(undefined, true);
    for (const control of screen.getAllByRole('switch')) expect(control).toBeDisabled();
    for (const limit of DOCTOR_LIMITS) expect(field(limit)).toBeDisabled();
    expect(quickTime()).toBeDisabled();
    expect(fullTime()).toBeDisabled();
    expect(day()).toHaveAttribute('aria-disabled', 'true');
    expect(save()).toBeDisabled();
  });
});
