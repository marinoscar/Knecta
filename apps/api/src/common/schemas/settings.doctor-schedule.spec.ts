/** TZ.8 (#1158): what a write of `ontologyDoctor.schedule` leads to. */
import {
  DEFAULT_ONTOLOGY_DOCTOR_SETTINGS,
  doctorScheduleInputSchema,
  isDefaultDoctorSchedule,
  resolveOntologyDoctorSettings,
  withDoctorUtcTimes,
  writeDoctorSchedule,
  type DoctorScheduleInput,
  type DoctorScheduleSettings,
  type DoctorScheduleWriter,
} from './settings.schema';

const NOW = new Date('2026-12-26T12:00:00.000Z');
const THEN = '2026-11-01T00:00:00.000Z';
const writer: DoctorScheduleWriter = { userId: 'writer', timeZone: 'America/Bogota', now: NOW };
const stored = (raw: Record<string, unknown> = {}) => resolveOntologyDoctorSettings({ schedule: raw }).schedule;
const write = (
  current: DoctorScheduleSettings,
  input: DoctorScheduleInput,
  mode: 'patch' | 'replace' = 'patch',
  by: DoctorScheduleWriter = writer,
) => writeDoctorSchedule(current, input, by, mode);

describe('reading an old block', () => {
  it('maps each old key to the new one with zone UTC', () => {
    expect(stored({ quickTimeUtc: '07:15', fullTimeUtc: '03:30' })).toMatchObject({
      quickTime: '07:15',
      quickTimeZone: 'UTC',
      fullTime: '03:30',
      fullTimeZone: 'UTC',
    });
  });

  it('prefers the new key over the old one stored beside it', () => {
    expect(stored({ quickTime: '09:00', quickTimeZone: 'Europe/Madrid', quickTimeUtc: '08:00' })).toMatchObject({
      quickTime: '09:00',
      quickTimeZone: 'Europe/Madrid',
    });
  });
});

describe('a legacy write', () => {
  const madrid = stored({
    quickTime: '07:00',
    quickTimeZone: 'Europe/Madrid',
    fullTime: '03:00',
    fullTimeZone: 'Europe/Madrid',
    quickChangedAt: THEN,
    fullChangedAt: THEN,
  });

  it('of the old keys sets the time and zone UTC', () => {
    const next = write(madrid, { quickTimeUtc: '08:00', fullTimeUtc: '04:00' });
    expect(next).toMatchObject({
      quickTime: '08:00',
      quickTimeZone: 'UTC',
      fullTime: '04:00',
      fullTimeZone: 'UTC',
      quickTimeUtc: '08:00',
      fullTimeUtc: '04:00',
      quickChangedByUserId: 'writer',
      quickChangedAt: NOW.toISOString(),
    });
  });

  it.each([
    ['quickTime', { quickTime: '10:00' }, '10:00', 'Europe/Madrid'],
    ['quickTimeZone', { quickTimeZone: 'Asia/Kolkata' }, '07:00', 'Asia/Kolkata'],
  ] as const)('ignores the old key when %s is in the body', (_name, input, time, zone) => {
    const next = write(madrid, { ...input, quickTimeUtc: '23:00' });
    expect([next.quickTime, next.quickTimeZone]).toEqual([time, zone]);
  });
});

describe('a new write', () => {
  it.each([
    ['time', { quickTime: '08:00' }],
    ['time through the old key is UTC, not the writer zone', { quickTimeUtc: '08:00' }],
  ])('of the %s of a default schedule', (name, input) => {
    const next = write(stored(), input);
    expect(next.quickTimeZone).toBe(name === 'time' ? 'America/Bogota' : 'UTC');
    expect(next.quickChangedAt).toBe(NOW.toISOString());
    // The other schedule is untouched
    expect(next.fullTimeZone).toBe('UTC');
    expect(next.fullChangedAt).toBeUndefined();
  });

  it('of the weekday of a default full schedule gets the writer zone', () => {
    const next = write(stored(), { fullWeekday: 3 });
    expect(next).toMatchObject({ fullWeekday: 3, fullTime: '02:00', fullTimeZone: 'America/Bogota' });
    expect(next.quickChangedAt).toBeUndefined();
  });

  it('gets UTC when the writer has no profile zone', () => {
    const next = write(stored(), { quickTime: '08:00' }, 'patch', { ...writer, timeZone: null });
    expect(next.quickTimeZone).toBe('UTC');
  });

  it('keeps a named zone over the writer zone', () => {
    expect(write(stored(), { quickTime: '08:00', quickTimeZone: 'UTC' }).quickTimeZone).toBe('UTC');
  });

  it.each([
    ['changed before', { quickChangedAt: THEN }],
    ['changed before this work (no name or date)', { quickTimeUtc: '07:00' }],
  ])('keeps the zone of a schedule %s', (_name, raw) => {
    const current = stored(raw);
    expect(isDefaultDoctorSchedule(current, 'quick')).toBe(false);
    expect(write(current, { quickTime: '09:00' }).quickTimeZone).toBe('UTC');
  });

  it('counts stored default keys without a change date as default', () => {
    const current = stored({ quickTime: '06:00', quickTimeZone: 'UTC', quickTimeUtc: '06:00' });
    expect(isDefaultDoctorSchedule(current, 'quick')).toBe(true);
    expect(write(current, { quickTime: '09:00' }).quickTimeZone).toBe('America/Bogota');
  });

  it('a zone change alone restamps; without a user id the old name is dropped', () => {
    const current = stored({ quickChangedAt: THEN, quickChangedByUserId: 'earlier' });
    const next = write(current, { quickTimeZone: 'Europe/Madrid' }, 'patch', { ...writer, userId: null });
    expect(next.quickChangedAt).toBe(NOW.toISOString());
    expect(next.quickChangedByUserId).toBeUndefined();
  });
});

describe('a write that changes no time, weekday or zone', () => {
  const current = stored({
    quickTime: '07:00',
    quickTimeZone: 'Europe/Madrid',
    fullWeekday: 2,
    fullTime: '03:00',
    fullTimeZone: 'Asia/Tokyo',
    quickChangedAt: THEN,
    quickChangedByUserId: 'earlier',
    fullChangedAt: THEN,
    fullChangedByUserId: 'earlier',
  });
  const same = {
    quickTime: '07:00',
    quickTimeZone: 'Europe/Madrid',
    fullWeekday: 2,
    fullTime: '03:00',
    fullTimeZone: 'Asia/Tokyo',
  };

  it.each(['patch', 'replace'] as const)('does not restamp (%s)', (mode) => {
    const next = write(current, { ...same, enabled: false }, mode);
    expect(next).toMatchObject({
      enabled: false,
      quickChangedAt: THEN,
      quickChangedByUserId: 'earlier',
      fullChangedAt: THEN,
      fullChangedByUserId: 'earlier',
    });
  });

  it('nor on a default schedule, which stays default', () => {
    const next = write(stored(), { quickTime: '06:00', fullWeekday: 0, fullTime: '02:00' });
    expect(isDefaultDoctorSchedule(next, 'quick')).toBe(true);
    expect(isDefaultDoctorSchedule(next, 'full')).toBe(true);
    expect([next.quickTimeZone, next.fullTimeZone]).toEqual(['UTC', 'UTC']);
  });
});

describe('server-written keys and checks', () => {
  it('are stripped from what a client sends', () => {
    expect(
      doctorScheduleInputSchema.parse({
        quickTime: '08:00',
        quickChangedByUserId: 'someone',
        quickChangedAt: THEN,
        fullChangedByUserId: 'someone',
        fullChangedAt: THEN,
      }),
    ).toEqual({ quickTime: '08:00' });
  });

  it.each([
    { quickTime: '24:00' },
    { fullTime: '2:00' },
    { quickTimeZone: 'CST' },
    { fullTimeZone: '+02:00' },
    { fullWeekday: 7 },
  ])('refuses %p', (input) => {
    expect(doctorScheduleInputSchema.safeParse(input).success).toBe(false);
  });
});

describe('the deprecated UTC times', () => {
  it('are the UTC clock of the next slot, so they follow the clock change', () => {
    const madrid = stored({ quickTime: '07:00', quickTimeZone: 'Europe/Madrid', fullTime: '03:00', fullTimeZone: 'Asia/Tokyo' });
    expect(withDoctorUtcTimes(madrid, new Date('2026-12-26T12:00:00.000Z'))).toMatchObject({
      quickTimeUtc: '06:00',
      fullTimeUtc: '18:00',
    });
    expect(withDoctorUtcTimes(madrid, new Date('2027-07-01T12:00:00.000Z')).quickTimeUtc).toBe('05:00');
  });

  it('are the defaults for the default block', () => {
    expect(withDoctorUtcTimes(DEFAULT_ONTOLOGY_DOCTOR_SETTINGS.schedule, NOW)).toMatchObject({
      quickTimeUtc: '06:00',
      fullTimeUtc: '02:00',
    });
  });
});
