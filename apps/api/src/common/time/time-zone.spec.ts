import {
  addDays,
  formatZonedDateTime,
  isValidTimeZone,
  timeZoneSchema,
  weekdayOf,
  zonedDateKey,
  zonedTimeToInstant,
  zoneOffsetMinutes,
} from './time-zone';

// Every case names its zone: nothing depends on the machine's TZ.
const at = (iso: string) => new Date(iso);

describe('time-zone', () => {
  it.each([
    'UTC',
    'Etc/UTC',
    'Asia/Kolkata',
    'Asia/Calcutta',
    'Europe/Madrid',
    'America/Mexico_City',
    'America/Argentina/Buenos_Aires',
  ])('accepts %s', (zone) => {
    expect(isValidTimeZone(zone)).toBe(true);
    expect(timeZoneSchema.safeParse(zone).success).toBe(true);
  });

  it.each(['+02:00', '-0600', 'CST', 'Etc/GMT+2', 'Mars/Olympus', '', ' UTC', `Europe/${'a'.repeat(60)}`])(
    'refuses %p',
    (zone) => {
      expect(isValidTimeZone(zone)).toBe(false);
      expect(timeZoneSchema.safeParse(zone).success).toBe(false);
    },
  );

  it('gives the calendar day of an instant in the zone, across midnight', () => {
    const instant = at('2026-12-26T23:30:00Z');
    expect(zonedDateKey(instant, 'UTC')).toBe('2026-12-26');
    expect(zonedDateKey(instant, 'Europe/Madrid')).toBe('2026-12-27');
    expect(zonedDateKey(instant, 'Asia/Kolkata')).toBe('2026-12-27');
    expect(zonedDateKey(at('2026-12-26T03:00:00Z'), 'America/Mexico_City')).toBe('2026-12-25');
  });

  it('adds calendar days and names the weekday', () => {
    expect(addDays('2026-12-31', 1)).toBe('2027-01-01');
    expect(addDays('2027-03-01', -1)).toBe('2027-02-28');
    expect(addDays('2027-03-27', 7)).toBe('2027-04-03');
    expect(weekdayOf('2026-12-27')).toBe(0);
    expect(weekdayOf('2026-12-26')).toBe(6);
  });

  it('refuses a malformed day or time', () => {
    expect(() => addDays('2027-02-30', 1)).toThrow(RangeError);
    expect(() => weekdayOf('26/12/2026')).toThrow(RangeError);
    expect(() => zonedTimeToInstant('2026-12-26', '24:00', 'UTC')).toThrow(RangeError);
  });

  it('gives the offset of a zone at an instant', () => {
    expect(zoneOffsetMinutes('Europe/Madrid', at('2026-12-26T12:00:00Z'))).toBe(60);
    expect(zoneOffsetMinutes('Europe/Madrid', at('2027-07-01T12:00:00.999Z'))).toBe(120);
    expect(zoneOffsetMinutes('America/Mexico_City', at('2027-07-01T12:00:00Z'))).toBe(-360);
    expect(zoneOffsetMinutes('Asia/Kolkata', at('2026-12-26T12:00:00Z'))).toBe(330);
    expect(zoneOffsetMinutes('UTC', at('2026-12-26T12:00:00Z'))).toBe(0);
  });

  it.each([
    // day, time, zone, instant, adjusted
    ['2026-12-27', '02:00', 'Europe/Madrid', '2026-12-27T01:00:00.000Z', 'none'],
    ['2027-03-28', '01:59', 'Europe/Madrid', '2027-03-28T00:59:00.000Z', 'none'],
    ['2027-03-28', '02:00', 'Europe/Madrid', '2027-03-28T01:00:00.000Z', 'skipped'],
    ['2027-03-28', '02:30', 'Europe/Madrid', '2027-03-28T01:30:00.000Z', 'skipped'],
    ['2027-03-28', '03:00', 'Europe/Madrid', '2027-03-28T01:00:00.000Z', 'none'],
    ['2026-10-25', '02:30', 'Europe/Madrid', '2026-10-25T00:30:00.000Z', 'repeated'],
    ['2026-10-25', '03:00', 'Europe/Madrid', '2026-10-25T02:00:00.000Z', 'none'],
    ['2027-03-14', '02:30', 'America/New_York', '2027-03-14T07:30:00.000Z', 'skipped'],
    ['2026-11-01', '01:30', 'America/New_York', '2026-11-01T05:30:00.000Z', 'repeated'],
    ['2026-12-26', '06:00', 'America/Mexico_City', '2026-12-26T12:00:00.000Z', 'none'],
    ['2027-07-01', '06:00', 'America/Mexico_City', '2027-07-01T12:00:00.000Z', 'none'],
    ['2026-12-26', '06:00', 'Asia/Kolkata', '2026-12-26T00:30:00.000Z', 'none'],
    ['2026-12-26', '00:00', 'UTC', '2026-12-26T00:00:00.000Z', 'none'],
  ])('%s %s in %s is %s (%s)', (day, time, zone, instant, adjusted) => {
    const result = zonedTimeToInstant(day, time, zone);
    expect(result.instant.toISOString()).toBe(instant);
    expect(result.adjusted).toBe(adjusted);
  });

  it('formats a date and time in the zone with a 24-hour clock', () => {
    expect(formatZonedDateTime(at('2026-12-26T15:14:07Z'), 'America/Mexico_City')).toBe('Dec 26, 2026, 09:14');
    expect(formatZonedDateTime(at('2026-12-01T00:05:00Z'), 'UTC')).toBe('Dec 1, 2026, 00:05');
  });
});
