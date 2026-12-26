import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  addDays,
  browserTimeZone,
  dayRangeInstants,
  getDisplayTimeZone,
  isValidTimeZone,
  listTimeZones,
  setPreferredTimeZone,
  startOfZonedDay,
  toValidDate,
  zoneOffsetMinutes,
  zonedDateKey,
  zonedTimeToInstant,
} from '../../ui';

afterEach(() => {
  setPreferredTimeZone(null);
  vi.restoreAllMocks();
});

const at = (day: string, time: string, zone: string) => zonedTimeToInstant(day, time, zone).toISOString();

describe('the display zone', () => {
  it('is the preferred zone, else the browser zone', () => {
    setPreferredTimeZone('Asia/Kolkata');
    expect(getDisplayTimeZone()).toBe('Asia/Kolkata');
    setPreferredTimeZone('+02:00');
    expect(getDisplayTimeZone()).toBe(browserTimeZone());
    setPreferredTimeZone(null);
    expect(getDisplayTimeZone()).toBe(browserTimeZone());
  });

  it('is UTC when the browser gives none', () => {
    vi.spyOn(Intl.DateTimeFormat.prototype, 'resolvedOptions').mockReturnValue({} as Intl.ResolvedDateTimeFormatOptions);
    expect(browserTimeZone()).toBe('UTC');
  });
});

describe('zone names', () => {
  it.each(['UTC', 'America/Mexico_City', 'Europe/Madrid', 'Asia/Kolkata', 'Asia/Calcutta', 'America/Argentina/Buenos_Aires'])(
    'accepts %s',
    (zone) => expect(isValidTimeZone(zone)).toBe(true),
  );

  it.each(['', '+02:00', 'CST', 'Mars/Olympus', 'Etc/GMT+5', `Europe/${'a'.repeat(60)}`])('refuses "%s"', (zone) => {
    expect(isValidTimeZone(zone)).toBe(false);
  });

  it('lists the zones with UTC last', () => {
    const zones = listTimeZones();
    expect(zones).toContain('Europe/Madrid');
    expect(zones[zones.length - 1]).toBe('UTC');
    expect(zones.filter((zone) => zone === 'UTC')).toHaveLength(1);
  });
});

describe('days and offsets', () => {
  it('reads an instant, or nothing', () => {
    expect(toValidDate(0)?.toISOString()).toBe('1970-01-01T00:00:00.000Z');
    expect(toValidDate('')).toBeNull();
    expect(toValidDate('x')).toBeNull();
    expect(toValidDate(undefined)).toBeNull();
  });

  it('gives the calendar day of the zone', () => {
    const instant = '2026-12-26T22:00:00Z';
    expect(zonedDateKey(instant, 'America/Mexico_City')).toBe('2026-12-26');
    expect(zonedDateKey(instant, 'Asia/Kolkata')).toBe('2026-12-27');
    setPreferredTimeZone('Asia/Kolkata');
    expect(zonedDateKey(instant)).toBe('2026-12-27');
    expect(zonedDateKey(null)).toBeNull();
  });

  it('adds calendar days', () => {
    expect(addDays('2026-12-31', 1)).toBe('2027-01-01');
    expect(addDays('2027-03-01', -1)).toBe('2027-02-28');
    expect(addDays('nonsense', 1)).toBe('nonsense');
  });

  it('gives the offset at an instant', () => {
    expect(zoneOffsetMinutes('Europe/Madrid', '2026-12-26T12:00:00Z')).toBe(60);
    expect(zoneOffsetMinutes('Europe/Madrid', '2027-07-01T12:00:00Z')).toBe(120);
    expect(zoneOffsetMinutes('America/Mexico_City', '2027-07-01T12:00:00.500Z')).toBe(-360);
    expect(zoneOffsetMinutes('Asia/Kolkata', '2026-12-26T12:00:00Z')).toBe(330);
  });
});

describe('zonedTimeToInstant (the daylight saving rule of the spec)', () => {
  it.each([
    ['ordinary day', '2026-12-27', '02:00', 'Europe/Madrid', '2026-12-27T01:00:00.000Z'],
    ['Madrid gap', '2027-03-28', '02:30', 'Europe/Madrid', '2027-03-28T01:30:00.000Z'],
    ['Madrid repeated hour', '2026-10-25', '02:30', 'Europe/Madrid', '2026-10-25T00:30:00.000Z'],
    ['New York gap', '2027-03-14', '02:30', 'America/New_York', '2027-03-14T07:30:00.000Z'],
    ['New York repeated hour', '2026-11-01', '01:30', 'America/New_York', '2026-11-01T05:30:00.000Z'],
    ['no daylight saving', '2027-07-01', '06:00', 'America/Mexico_City', '2027-07-01T12:00:00.000Z'],
    ['half hour', '2026-12-27', '06:00', 'Asia/Kolkata', '2026-12-27T00:30:00.000Z'],
    ['UTC', '2026-12-27', '06:00', 'UTC', '2026-12-27T06:00:00.000Z'],
  ])('%s', (_name, day, time, zone, expected) => {
    expect(at(day, time, zone)).toBe(expected);
  });

  it('gives an invalid date for an unreadable day or time', () => {
    expect(Number.isNaN(zonedTimeToInstant('x', '06:00', 'UTC').getTime())).toBe(true);
    expect(Number.isNaN(zonedTimeToInstant('2026-12-27', '24:00', 'UTC').getTime())).toBe(true);
  });
});

describe('day boundaries', () => {
  it('starts a day at the first instant after a skipped midnight', () => {
    // Santiago goes from 00:00 to 01:00 on 2026-09-06.
    expect(startOfZonedDay('2026-09-06', 'America/Santiago').toISOString()).toBe('2026-09-06T04:00:00.000Z');
  });

  it('cuts a range from the first day to the day after the last', () => {
    expect(dayRangeInstants({ from: '2027-03-28', to: '2027-03-28' }, 'Europe/Madrid')).toEqual({
      from: '2027-03-27T23:00:00.000Z',
      to: '2027-03-28T22:00:00.000Z',
    });
    expect(dayRangeInstants({ from: '2026-12-01' }, 'America/Mexico_City')).toEqual({ from: '2026-12-01T06:00:00.000Z' });
    expect(dayRangeInstants({ from: null, to: 'x' }, 'UTC')).toEqual({});
  });
});
