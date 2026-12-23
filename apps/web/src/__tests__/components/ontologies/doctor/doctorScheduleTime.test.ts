/**
 * The schedule's UTC times as a reader sees them (OD.13): time zones, the day
 * that differs from the UTC day, and summer and winter time.
 */
import { describe, it, expect, afterEach } from 'vitest';
import {
  dailyText,
  localAndUtc,
  nextDailyUtc,
  nextWeeklyUtc,
  utcClock,
  weeklyText,
} from '../../../../components/ontologies/doctor/doctorScheduleTime';

const originalTz = process.env.TZ;
const inZone = (tz: string) => {
  process.env.TZ = tz;
};
afterEach(() => {
  if (originalTz === undefined) delete process.env.TZ;
  else process.env.TZ = originalTz;
});

/** A wall-clock time as the reader's locale writes it. */
const wall = (h: number, m = 0) =>
  new Date(Date.UTC(2000, 0, 1, h, m)).toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit', timeZone: 'UTC' });
/** The reader's locale name of a weekday, 0 is Sunday. */
const dayName = (n: number) => new Date(Date.UTC(2027, 0, 3 + n, 12)).toLocaleDateString(undefined, { weekday: 'long', timeZone: 'UTC' });
const [SUNDAY, MONDAY, SATURDAY] = [dayName(0), dayName(1), dayName(6)];

const at = (iso: string) => new Date(iso);

describe('nextDailyUtc', () => {
  it.each([
    ['later today', '2026-12-23T05:59:00Z', '06:00', '2026-12-23T06:00:00.000Z'],
    ['tomorrow once passed', '2026-12-23T06:01:00Z', '06:00', '2026-12-24T06:00:00.000Z'],
    ['tomorrow at the very moment', '2026-12-23T06:00:00Z', '06:00', '2026-12-24T06:00:00.000Z'],
    ['across the end of the year', '2026-12-31T23:30:00Z', '00:15', '2027-01-01T00:15:00.000Z'],
    ['across the end of February', '2027-02-28T23:59:00Z', '23:58', '2027-03-01T23:58:00.000Z'],
  ])('is %s', (_name, now, time, expected) => {
    expect(nextDailyUtc(time, at(now)).toISOString()).toBe(expected);
  });

  it.each(['UTC', 'America/Costa_Rica', 'Pacific/Kiritimati', 'Pacific/Pago_Pago'])('does not depend on the reader in %s', (tz) => {
    inZone(tz);
    expect(nextDailyUtc('23:45', at('2026-12-23T23:50:00Z')).toISOString()).toBe('2026-12-24T23:45:00.000Z');
  });
});

describe('nextWeeklyUtc', () => {
  // 2026-12-23 is a Wednesday.
  it.each([
    [3, '06:00', '2026-12-23T05:00:00Z', '2026-12-23T06:00:00.000Z'],
    [3, '06:00', '2026-12-23T06:00:00Z', '2026-12-30T06:00:00.000Z'],
    [4, '06:00', '2026-12-23T07:00:00Z', '2026-12-24T06:00:00.000Z'],
    [2, '06:00', '2026-12-23T07:00:00Z', '2026-12-29T06:00:00.000Z'],
    [0, '02:00', '2026-12-31T12:00:00Z', '2027-01-03T02:00:00.000Z'],
  ])('weekday %s at %s after %s is %s', (day, time, now, expected) => {
    expect(nextWeeklyUtc(day, time, at(now)).toISOString()).toBe(expected);
  });

  it('is always after now, within seven days, on the asked UTC day and time', () => {
    inZone('Pacific/Auckland');
    const start = Date.UTC(2027, 2, 20);
    const problems: string[] = [];
    for (let hour = 0; hour < 24 * 20; hour += 1) {
      const now = new Date(start + hour * 3_600_000);
      for (let day = 0; day < 7; day += 1) {
        for (const time of ['00:00', '12:30', '23:59']) {
          const next = nextWeeklyUtc(day, time, now);
          const gap = next.getTime() - now.getTime();
          if (gap <= 0 || gap > 7 * 86_400_000 || next.getUTCDay() !== day || next.toISOString().slice(11, 16) !== time) {
            problems.push(`${now.toISOString()} ${day} ${time} -> ${next.toISOString()}`);
          }
        }
      }
    }
    expect(problems).toEqual([]);
  });
});

describe('the words of a time', () => {
  const now = at('2026-12-23T12:00:00Z');

  it('shows only UTC to a reader whose clock shows UTC', () => {
    inZone('UTC');
    expect(localAndUtc('06:00', now)).toBe('06:00 UTC');
    expect(dailyText('06:00', now)).toBe('every day at 06:00 UTC');
    expect(weeklyText(0, '02:00', now)).toBe(`every ${SUNDAY} at 02:00 UTC`);
  });

  it('shows the local time beside the UTC time west of UTC, on the previous day', () => {
    inZone('America/Costa_Rica');
    expect(dailyText('06:00', now)).toBe(`every day at ${wall(0)} (06:00 UTC)`);
    expect(weeklyText(0, '02:00', now)).toBe(`every ${SATURDAY} at ${wall(20)} (${SUNDAY} 02:00 UTC)`);
  });

  it('names the next day east of UTC', () => {
    inZone('Pacific/Kiritimati');
    expect(weeklyText(0, '20:00', now)).toBe(`every ${MONDAY} at ${wall(10)} (${SUNDAY} 20:00 UTC)`);
  });

  it('names the day once when it is the same', () => {
    inZone('Asia/Kolkata');
    expect(localAndUtc('06:00', now)).toBe(`${wall(11, 30)} (06:00 UTC)`);
    expect(weeklyText(0, '02:00', now)).toBe(`every ${SUNDAY} at ${wall(7, 30)} (02:00 UTC)`);
  });

  it('uses the summer or winter time of the date the daily check-up comes next', () => {
    inZone('America/New_York'); // clocks go forward on 2027-03-14 at 07:00 UTC
    expect(localAndUtc('12:00', at('2027-03-13T11:00:00Z'))).toBe(`${wall(7)} (12:00 UTC)`);
    expect(localAndUtc('12:00', at('2027-03-13T13:00:00Z'))).toBe(`${wall(8)} (12:00 UTC)`);
  });

  it('uses the summer or winter time of the date the weekly examination comes next', () => {
    inZone('America/New_York'); // clocks go back on 2027-11-07 at 06:00 UTC
    expect(weeklyText(0, '12:00', at('2027-10-29T00:00:00Z'))).toBe(`every ${SUNDAY} at ${wall(8)} (12:00 UTC)`);
    expect(weeklyText(0, '12:00', at('2027-11-05T00:00:00Z'))).toBe(`every ${SUNDAY} at ${wall(7)} (12:00 UTC)`);
  });

  it('drops the local time only while the reader is at UTC', () => {
    inZone('Europe/London'); // summer time from 2027-03-28
    expect(localAndUtc('12:00', at('2027-01-10T00:00:00Z'))).toBe('12:00 UTC');
    expect(localAndUtc('12:00', at('2027-06-10T00:00:00Z'))).toBe(`${wall(13)} (12:00 UTC)`);
  });

  it('writes the UTC clock of a moment whatever the zone', () => {
    inZone('Pacific/Kiritimati');
    expect(utcClock('2026-12-24T06:15:42Z')).toBe('06:15 UTC');
    expect(utcClock('2026-12-24T01:05:00-05:00')).toBe('06:05 UTC');
  });
});
