/** #1160: whose "today" a run counts from, and what the prompts say of it. Instants are fixed; no machine zone is read. */
import { todayLine, todaySection } from '../../prompts/output-rules.prompt';
import { askerToday } from '../asker-today';

/** 23:30 UTC: already tomorrow east of Greenwich. */
const LATE = new Date('2026-12-25T23:30:00.000Z');
/** 03:00 UTC: still yesterday in the Americas. */
const EARLY = new Date('2026-12-26T03:00:00.000Z');

describe('askerToday', () => {
  it.each([null, 'UTC', 'Etc/UTC'])('with zone %p is the UTC day', (zone) => {
    expect(askerToday(LATE, zone)).toEqual({ today: '2026-12-25', todayKind: 'utc', todayZone: 'UTC' });
    expect(askerToday(EARLY, zone)).toEqual({ today: '2026-12-26', todayKind: 'utc', todayZone: 'UTC' });
  });

  it('a zone behind UTC is still on the day before', () => {
    expect(askerToday(EARLY, 'America/Costa_Rica')).toEqual({ today: '2026-12-25', todayKind: 'local_differs', todayZone: 'America/Costa_Rica' });
  });

  it('a zone ahead of UTC is already on the next day', () => {
    expect(askerToday(LATE, 'Asia/Tokyo')).toEqual({ today: '2026-12-26', todayKind: 'local_differs', todayZone: 'Asia/Tokyo' });
  });

  it.each([
    [LATE, 'America/Costa_Rica', '2026-12-25'],
    [EARLY, 'Asia/Tokyo', '2026-12-26'],
  ])('on the same day as UTC (%p, %s) is local', (at, zone, today) => {
    expect(askerToday(at, zone)).toEqual({ today, todayKind: 'local', todayZone: zone });
  });

  it('crosses the year', () => {
    expect(askerToday(new Date('2027-01-01T02:00:00.000Z'), 'America/Costa_Rica').today).toBe('2026-12-31');
  });
});

describe('todayLine by kind', () => {
  const REST =
    'A relative period (last month, last quarter, this year, last 12 months) is counted from today. ' +
    'A month or quarter named without a year is the most recent one that has ended, counted from today. ' +
    'Never move a period to match the data. ' +
    'When the question names no period, do not add one: use all the data, and say that no period was applied.';
  const UTC_LINE = `Today is 2026-12-25 (UTC). ${REST}`;
  const LOCAL_LINE = `Today is 2026-12-25 (the user's local date). ${REST}`;

  it('UTC is the line of before #1160, byte for byte, and the default', () => {
    expect(todayLine('2026-12-25')).toBe(UTC_LINE);
    expect(todayLine('2026-12-25', 'utc')).toBe(UTC_LINE);
    expect(todaySection('2026-12-25')).toBe(`\n## Today\n\n${UTC_LINE}\n`);
    expect(todaySection('2026-12-25', 'utc')).toBe(todaySection('2026-12-25'));
  });

  it('a zone on the UTC day says whose date it is, with no word about literal dates', () => {
    expect(todayLine('2026-12-25', 'local')).toBe(LOCAL_LINE);
  });

  it('a zone on another day asks for literal dates', () => {
    expect(todayLine('2026-12-25', 'local_differs')).toBe(
      `${LOCAL_LINE} Write the dates of a relative period as literal dates counted from today; do not use CURRENT_DATE or NOW(), because the database's date is not the user's.`,
    );
    expect(todaySection('2026-12-25', 'local_differs')).toContain(todayLine('2026-12-25', 'local_differs'));
    expect(todaySection(undefined, 'local_differs')).toBe('');
  });
});
