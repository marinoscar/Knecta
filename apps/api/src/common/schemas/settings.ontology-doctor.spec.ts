import {
  DEFAULT_ONTOLOGY_DOCTOR_SETTINGS,
  mergeOntologyDoctorSettings,
  ontologyDoctorSettingsPatchSchema,
  ontologyDoctorSettingsSchema,
  resolveOntologyDoctorSettings,
  systemSettingsSchema,
} from './settings.schema';
import {
  patchSystemSettingsSchema,
  updateSystemSettingsSchema,
} from '../../settings/dto/update-system-settings.dto';

const DEFAULTS = {
  enabled: true,
  schedule: {
    enabled: true,
    quickTime: '06:00',
    quickTimeZone: 'UTC',
    fullWeekday: 0,
    fullTime: '02:00',
    fullTimeZone: 'UTC',
  },
  quick: { timeoutSeconds: 120, maxQueryDatasets: 50 },
  full: {
    timeoutSeconds: 900,
    maxRelationships: 200,
    maxMetrics: 200,
    maxVerifiedQueries: 200,
    concurrency: 2,
    orphanWarnPercent: 1,
  },
  retention: { runsPerOntology: 200 },
  renameSuggestion: { enabled: true },
};

const BASE = { ui: { allowUserThemeOverride: true }, features: {} };

/** A settings block holding only `value` at `block.key`. */
const only = (block: string, key: string, value: unknown) => ({ [block]: { [key]: value } });

const NUMERIC_KEYS: Array<[string, string, number, number, boolean]> = [
  // block, key, min, max, integer
  ['schedule', 'fullWeekday', 0, 6, true],
  ['quick', 'timeoutSeconds', 30, 900, true],
  ['quick', 'maxQueryDatasets', 1, 500, true],
  ['full', 'timeoutSeconds', 60, 7200, true],
  ['full', 'maxRelationships', 1, 2000, true],
  ['full', 'maxMetrics', 1, 2000, true],
  ['full', 'maxVerifiedQueries', 1, 2000, true],
  ['full', 'concurrency', 1, 8, true],
  ['full', 'orphanWarnPercent', 0.1, 50, false],
  ['retention', 'runsPerOntology', 10, 5000, true],
];

describe('ontologyDoctor settings (OD.2, #570)', () => {
  const parsers = [ontologyDoctorSettingsSchema, ontologyDoctorSettingsPatchSchema];

  describe('defaults', () => {
    it.each([undefined, null, {}])('resolves %p to every default', (raw) => {
      expect(resolveOntologyDoctorSettings(raw)).toEqual(DEFAULTS);
    });

    it('exports the defaults and applies them to empty sub-blocks', () => {
      expect(DEFAULT_ONTOLOGY_DOCTOR_SETTINGS).toEqual(DEFAULTS);
      expect(
        ontologyDoctorSettingsSchema.parse({
          schedule: {},
          quick: {},
          full: {},
          retention: {},
          renameSuggestion: {},
        }),
      ).toEqual(DEFAULTS);
    });

    it('fills the other keys of a partially stored block', () => {
      expect(resolveOntologyDoctorSettings({ full: { concurrency: 4 } })).toEqual({
        ...DEFAULTS,
        full: { ...DEFAULTS.full, concurrency: 4 },
      });
    });

    it.each([
      [{ timeoutSeconds: 60 }, { timeoutSeconds: 60, maxQueryDatasets: 50 }],
      [{ maxQueryDatasets: 7 }, { timeoutSeconds: 120, maxQueryDatasets: 7 }],
    ])('fills the missing key of a stored quick block %p (#675)', (quick, expected) => {
      expect(resolveOntologyDoctorSettings({ quick })).toEqual({ ...DEFAULTS, quick: expected });
    });

    it('is an optional block of the system settings', () => {
      expect(systemSettingsSchema.parse(BASE).ontologyDoctor).toBeUndefined();
      expect(systemSettingsSchema.parse({ ...BASE, ontologyDoctor: {} }).ontologyDoctor).toEqual(DEFAULTS);
    });
  });

  describe.each(NUMERIC_KEYS)('%s.%s (%p to %p)', (block, key, min, max, integer) => {
    const step = integer ? 1 : 0.01;

    it.each([min, max])('accepts the bound %p', (value) => {
      for (const schema of parsers) {
        expect(schema.safeParse(only(block, key, value)).success).toBe(true);
      }
    });

    it.each([min - step, max + step])('rejects %p, outside the bounds', (value) => {
      for (const schema of parsers) {
        expect(schema.safeParse(only(block, key, value)).success).toBe(false);
      }
    });

    it('rejects a string, null and, for an integer key, a fraction', () => {
      const bad: unknown[] = [String(min), null, ...(integer ? [min + 0.5] : [])];
      for (const value of bad) {
        for (const schema of parsers) {
          expect(schema.safeParse(only(block, key, value)).success).toBe(false);
        }
      }
    });
  });

  describe.each(['quickTime', 'fullTime'])('schedule.%s (HH:mm)', (key) => {
    it.each(['00:00', '09:05', '19:59', '20:00', '23:59'])('accepts %p', (value) => {
      for (const schema of parsers) {
        expect(schema.safeParse(only('schedule', key, value)).success).toBe(true);
      }
    });

    it.each(['24:00', '29:00', '06:60', '6:00', '06:0', '0600', '06:00:00', ' 06:00', '06:00 ', '06:00\n', '06:00Z', ''])(
      'rejects %p',
      (value) => {
        for (const schema of parsers) {
          expect(schema.safeParse(only('schedule', key, value)).success).toBe(false);
        }
      },
    );

    it('rejects a number', () => {
      for (const schema of parsers) {
        expect(schema.safeParse(only('schedule', key, 600)).success).toBe(false);
      }
    });
  });

  it.each([
    { enabled: 'yes' },
    { schedule: { enabled: 1 } },
    { renameSuggestion: { enabled: 'no' } },
    { schedule: null },
    { full: 5 },
  ])('rejects %p', (value) => {
    for (const schema of parsers) {
      expect(schema.safeParse(value).success).toBe(false);
    }
  });

  describe('invalid stored block', () => {
    it.each([
      { full: { concurrency: 99 } },
      { schedule: { quickTimeUtc: '25:00' } },
      { enabled: false, retention: { runsPerOntology: 1 } },
      'not an object',
      7,
    ])('falls back to the defaults for %p', (stored) => {
      expect(resolveOntologyDoctorSettings(stored)).toEqual(DEFAULTS);
    });
  });

  describe('partial patch', () => {
    it('parses without adding defaults to the keys it does not name', () => {
      expect(ontologyDoctorSettingsPatchSchema.parse({})).toEqual({});
      expect(ontologyDoctorSettingsPatchSchema.parse({ schedule: {} })).toEqual({ schedule: {} });
      expect(ontologyDoctorSettingsPatchSchema.parse({ full: { concurrency: 3 } })).toEqual({
        full: { concurrency: 3 },
      });
    });

    /** Every setting moved away from its default, so a reset would be visible. */
    const current = ontologyDoctorSettingsSchema.parse({
      enabled: false,
      schedule: { enabled: false, quickTime: '07:15', fullWeekday: 3, fullTime: '03:30' },
      quick: { timeoutSeconds: 60, maxQueryDatasets: 25 },
      full: {
        timeoutSeconds: 1200,
        maxRelationships: 10,
        maxMetrics: 20,
        maxVerifiedQueries: 30,
        concurrency: 5,
        orphanWarnPercent: 2.5,
      },
      retention: { runsPerOntology: 50 },
      renameSuggestion: { enabled: false },
    });

    const now = new Date('2026-12-26T12:00:00.000Z');
    const apply = (patch: unknown) =>
      mergeOntologyDoctorSettings(current, ontologyDoctorSettingsPatchSchema.parse(patch), {
        userId: null,
        timeZone: null,
        now,
      });
    /** What a change of a schedule key writes beside the key itself. */
    const alsoWritten: Record<string, object> = {
      quickTime: { quickChangedAt: now.toISOString() },
      fullWeekday: { fullChangedAt: now.toISOString() },
      fullTime: { fullChangedAt: now.toISOString() },
    };

    const LEAVES: Array<[string, string, unknown]> = [
      ['schedule', 'enabled', true],
      ['schedule', 'quickTime', '08:00'],
      ['schedule', 'fullWeekday', 6],
      ['schedule', 'fullTime', '04:00'],
      ['quick', 'timeoutSeconds', 90],
      ['quick', 'maxQueryDatasets', 100],
      ['full', 'timeoutSeconds', 600],
      ['full', 'maxRelationships', 11],
      ['full', 'maxMetrics', 21],
      ['full', 'maxVerifiedQueries', 31],
      ['full', 'concurrency', 6],
      ['full', 'orphanWarnPercent', 3],
      ['retention', 'runsPerOntology', 60],
      ['renameSuggestion', 'enabled', true],
    ];

    it.each(LEAVES)('of %s.%s changes that key only', (block, key, value) => {
      expect(apply(only(block, key, value))).toEqual({
        ...current,
        [block]: { ...(current as any)[block], [key]: value, ...(block === 'schedule' ? alsoWritten[key] : {}) },
      });
    });

    it('of the top-level switch changes that key only', () => {
      expect(apply({ enabled: true })).toEqual({ ...current, enabled: true });
    });

    it('of nothing or an empty sub-block changes nothing', () => {
      expect(apply({})).toEqual(current);
      expect(apply({ schedule: {}, full: {} })).toEqual(current);
      expect(mergeOntologyDoctorSettings(current, undefined)).toEqual(current);
      expect(mergeOntologyDoctorSettings(current, null)).toEqual(current);
    });

    it('does not modify the current block', () => {
      const before = structuredClone(current);
      apply({ enabled: true, full: { concurrency: 1 } });
      expect(current).toEqual(before);
    });
  });

  describe('request schemas', () => {
    it('PUT fills a partial block with defaults and enforces the ranges', () => {
      expect(updateSystemSettingsSchema.parse({ ...BASE, ontologyDoctor: { enabled: false } }).ontologyDoctor).toEqual({
        ...DEFAULTS,
        enabled: false,
        // No time defaults in a request: the service fills them
        schedule: {},
      });
      expect(
        updateSystemSettingsSchema.safeParse({ ...BASE, ontologyDoctor: { quick: { timeoutSeconds: 29 } } }).success,
      ).toBe(false);
    });

    it('PATCH keeps only the given keys and enforces the ranges', () => {
      expect(
        patchSystemSettingsSchema.parse({ ontologyDoctor: { schedule: { fullWeekday: 2 } } }).ontologyDoctor,
      ).toEqual({ schedule: { fullWeekday: 2 } });
      expect(
        patchSystemSettingsSchema.safeParse({ ontologyDoctor: { schedule: { fullTime: '2am' } } }).success,
      ).toBe(false);
    });

    it('PUT and PATCH strip the former UTC keys', () => {
      const ontologyDoctor = { schedule: { quickTimeUtc: '08:00', fullTimeUtc: '2am' } };
      expect(patchSystemSettingsSchema.parse({ ontologyDoctor }).ontologyDoctor).toEqual({ schedule: {} });
      expect(updateSystemSettingsSchema.parse({ ...BASE, ontologyDoctor }).ontologyDoctor?.schedule).toEqual({});
    });
  });
});
