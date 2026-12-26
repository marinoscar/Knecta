// The examples of docs/specs/TIME-ZONES.md, "Formatters". Every case sets its
// zone and its `now`: none depends on the machine's TZ.
import { afterEach, describe, expect, it } from 'vitest';
import {
  NO_DATE,
  formatCalendarDay,
  formatDate,
  formatDateTime,
  formatDayMonth,
  formatDayTime,
  formatFileDay,
  formatOffset,
  formatRelative,
  formatTime,
  formatUtc,
  formatZoneLabel,
  setPreferredTimeZone,
  formatMonth,
} from '../../ui';

const AT = '2026-12-26T15:14:07Z';
const NOW = '2026-12-26T18:14:00Z';
const MEXICO = { timeZone: 'America/Mexico_City' };
const MADRID = { timeZone: 'Europe/Madrid' };
const KOLKATA = { timeZone: 'Asia/Kolkata' };
const UTC = { timeZone: 'UTC' };

afterEach(() => setPreferredTimeZone(null));

describe('the formats of the spec', () => {
  it.each([
    ['formatDateTime', () => formatDateTime(AT, MEXICO), 'Dec 26, 2026, 09:14'],
    ['formatDate', () => formatDate(AT, MEXICO), 'Dec 26, 2026'],
    ['formatDayMonth', () => formatDayMonth(AT, NOW, MEXICO), 'Dec 26'],
    ['formatDayMonth, another year', () => formatDayMonth('2025-12-26T15:14:07Z', NOW, MEXICO), 'Dec 26, 2025'],
    ['formatTime', () => formatTime(AT, MEXICO), '09:14'],
    ['formatTime with seconds', () => formatTime(AT, { ...MEXICO, seconds: true }), '09:14:07'],
    ['formatUtc', () => formatUtc(AT), 'Dec 26, 2026, 15:14 UTC'],
    ['formatRelative', () => formatRelative(AT, NOW, MEXICO), '2 h ago'],
    ['formatDayTime', () => formatDayTime(AT, NOW, MEXICO), 'today 09:14'],
    ['formatOffset', () => formatOffset('America/Mexico_City', AT), 'UTC\u22126'],
    ['formatOffset, half hour', () => formatOffset('Asia/Kolkata', AT), 'UTC+5:30'],
    ['formatOffset, UTC', () => formatOffset('UTC', AT), 'UTC+0'],
    ['formatZoneLabel', () => formatZoneLabel('America/Mexico_City', AT), 'America/Mexico_City (UTC\u22126)'],
    ['formatCalendarDay', () => formatCalendarDay('2026-12-25'), 'Dec 25, 2026'],
    ['formatCalendarDay without the year', () => formatCalendarDay('2026-12-25', { year: false }), 'Dec 25'],
    ['formatFileDay', () => formatFileDay(AT, MEXICO), '2026-12-26'],
  ])('%s', (_name, format, expected) => {
    expect(format()).toBe(expected);
  });

  it('shows the same instant in each zone', () => {
    expect(formatDateTime(AT, MADRID)).toBe('Dec 26, 2026, 16:14');
    expect(formatDateTime(AT, KOLKATA)).toBe('Dec 26, 2026, 20:44');
    expect(formatDateTime(AT, UTC)).toBe('Dec 26, 2026, 15:14');
  });

  it('never converts a calendar day', () => {
    for (const zone of ['America/Mexico_City', 'Pacific/Kiritimati', 'Pacific/Niue']) {
      setPreferredTimeZone(zone);
      expect(formatCalendarDay('2026-12-25')).toBe('Dec 25, 2026');
    }
  });

  it('writes midnight as 00:00 of the new day', () => {
    expect(formatDateTime('2026-12-27T06:00:00Z', MEXICO)).toBe('Dec 27, 2026, 00:00');
    expect(formatDateTime('2026-12-27T05:59:59Z', MEXICO)).toBe('Dec 26, 2026, 23:59');
  });

  it('uses the display zone when none is given, and UTC for an unknown one', () => {
    setPreferredTimeZone('Asia/Kolkata');
    expect(formatDateTime(AT)).toBe('Dec 26, 2026, 20:44');
    expect(formatDateTime(AT, { timeZone: 'Mars/Olympus' })).toBe('Dec 26, 2026, 15:14');
    expect(formatZoneLabel('Mars/Olympus', AT)).toBe('UTC (UTC+0)');
  });

  it.each([null, undefined, '', 'not a date', Number.NaN, new Date(Number.NaN)])('gives n/a for %s', (value) => {
    expect(formatDateTime(value, MEXICO)).toBe(NO_DATE);
    expect(formatDate(value, MEXICO)).toBe(NO_DATE);
    expect(formatDayMonth(value, NOW, MEXICO)).toBe(NO_DATE);
    expect(formatTime(value, MEXICO)).toBe(NO_DATE);
    expect(formatUtc(value)).toBe(NO_DATE);
    expect(formatRelative(value, NOW, MEXICO)).toBe(NO_DATE);
    expect(formatDayTime(value, NOW, MEXICO)).toBe(NO_DATE);
    expect(formatFileDay(value, MEXICO)).toBe(NO_DATE);
  });

  it('gives n/a for a day that does not exist', () => {
    expect(formatCalendarDay('2026-02-30')).toBe(NO_DATE);
    expect(formatCalendarDay('December 25')).toBe(NO_DATE);
    expect(formatCalendarDay('')).toBe(NO_DATE);
    expect(formatOffset('UTC', 'nonsense')).toBe(NO_DATE);
    expect(formatZoneLabel('UTC', null)).toBe(NO_DATE);
  });
});

describe('formatRelative', () => {
  it.each([
    ['less than a minute ago', '2026-12-26T18:13:01Z', 'just now'],
    ['less than a minute ahead', '2026-12-26T18:14:59Z', 'just now'],
    ['minutes ago', '2026-12-26T18:09:00Z', '5 min ago'],
    ['minutes ahead', '2026-12-26T18:19:00Z', 'in 5 min'],
    ['hours ahead on the same day', '2026-12-26T21:20:00Z', 'in 3 h'],
    ['the previous day', '2026-12-25T23:40:00Z', 'yesterday 17:40'],
    ['the next day', '2026-12-27T15:00:00Z', 'tomorrow 09:00'],
    ['the same year', '2026-12-22T22:20:00Z', 'Dec 22, 16:20'],
    ['ahead in the same year', '2026-12-29T15:00:00Z', 'Dec 29, 09:00'],
    ['another year', '2025-12-22T22:20:00Z', 'Dec 22, 2025, 16:20'],
  ])('%s', (_name, value, expected) => {
    expect(formatRelative(value, NOW, MEXICO)).toBe(expected);
  });

  it('counts minutes also across midnight', () => {
    expect(formatRelative('2026-12-27T05:58:00Z', '2026-12-27T06:03:00Z', MEXICO)).toBe('5 min ago');
  });

  it('takes "yesterday" from the calendar of the zone', () => {
    // 23:00 UTC: yesterday evening in Mexico City, already today in Madrid.
    const value = '2026-12-25T23:00:00Z';
    expect(formatRelative(value, '2026-12-26T07:00:00Z', MEXICO)).toBe('yesterday 17:00');
    expect(formatRelative(value, '2026-12-26T07:00:00Z', MADRID)).toBe('8 h ago');
  });

  it('keeps "yesterday" the day after a clock change', () => {
    // Madrid skips 02:00 to 03:00 on 2027-03-28. 23:30 on the 27th seen at 23:00 on the 28th.
    expect(formatRelative('2027-03-27T22:30:00Z', '2027-03-28T21:00:00Z', MADRID)).toBe('yesterday 23:30');
    // 00:30 on the 28th is today, although more than "yesterday" is away in wall clock hours.
    expect(formatRelative('2027-03-27T23:30:00Z', '2027-03-28T21:00:00Z', MADRID)).toBe('21 h ago');
  });
});

describe('formatDayTime', () => {
  it.each([
    ['2026-12-27T01:00:00Z', 'today 19:00'],
    ['2026-12-25T23:40:00Z', 'yesterday 17:40'],
    ['2026-12-27T12:00:00Z', 'tomorrow 06:00'],
    ['2026-12-22T22:20:00Z', 'Dec 22, 16:20'],
    ['2027-01-02T12:00:00Z', 'Jan 2, 2027, 06:00'],
  ])('%s', (value, expected) => {
    expect(formatDayTime(value, NOW, MEXICO)).toBe(expected);
  });
});

describe('formatMonth', () => {
  it('names the month of a day key, with the year on request, in any zone', () => {
    setPreferredTimeZone('Pacific/Pago_Pago');
    expect(formatMonth('2026-11-01')).toBe('November');
    expect(formatMonth('2025-01-31', { year: true })).toBe('January 2025');
    expect(formatMonth('2026-02-30')).toBe('n/a');
  });
});
