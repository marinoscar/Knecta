// The instants the Answers screens send: the days are those of the display zone,
// not of the browser (docs/specs/TIME-ZONES.md, "Date filters").
import { afterEach, describe, expect, it } from 'vitest';
import { periodFromParams } from '../../../components/answers/useAnswersAddress';
import { filterParams } from '../../../services/diagnostics';
import { setPreferredTimeZone } from '../../../ui/timeZone';

/** 2026-12-26 03:00 UTC: still the 25th in Mexico City, already the 26th in Madrid and Kolkata. */
const NOW = new Date('2026-12-26T03:00:00Z');

const sent = (query: string, zone: string, now: Date = NOW) => {
  const { from, to, timeZone } = periodFromParams(new URLSearchParams(query), zone, now);
  return Object.fromEntries(filterParams({ from, to, timeZone }));
};

afterEach(() => setPreferredTimeZone(null));

describe('the instants of a period', () => {
  it.each([
    ['America/Mexico_City', '2026-12-19T06:00:00.000Z'],
    ['Europe/Madrid', '2026-12-19T23:00:00.000Z'],
    ['Asia/Kolkata', '2026-12-19T18:30:00.000Z'],
  ])('starts the last 7 days at the start of the day six days before today in %s', (zone, from) => {
    expect(sent('period=7', zone)).toEqual({ from });
  });

  it.each([
    ['America/Mexico_City', '2026-12-01T06:00:00.000Z', '2026-12-04T06:00:00.000Z'],
    ['Europe/Madrid', '2026-11-30T23:00:00.000Z', '2026-12-03T23:00:00.000Z'],
    ['Asia/Kolkata', '2026-11-30T18:30:00.000Z', '2026-12-03T18:30:00.000Z'],
  ])('runs chosen days from the first to the start of the day after the last in %s', (zone, from, to) => {
    expect(sent('from=2026-12-01&to=2026-12-03', zone)).toEqual({ from, to });
  });

  it.each([
    // Clocks go back on 2026-10-25: the range starts in summer time and ends in winter time.
    ['from=2026-10-24&to=2026-10-25', '2026-10-23T22:00:00.000Z', '2026-10-25T23:00:00.000Z'],
    // Clocks go forward on 2027-03-28.
    ['from=2027-03-27&to=2027-03-28', '2027-03-26T23:00:00.000Z', '2027-03-28T22:00:00.000Z'],
  ])('cuts each end at its own midnight across a clock change in Europe/Madrid: %s', (query, from, to) => {
    expect(sent(query, 'Europe/Madrid')).toEqual({ from, to });
  });

  it('counts the last days across a clock change in calendar days', () => {
    expect(sent('period=7', 'Europe/Madrid', new Date('2026-10-28T12:00:00Z'))).toEqual({ from: '2026-10-21T22:00:00.000Z' });
  });

  it('takes the display zone when none is given', () => {
    setPreferredTimeZone('Asia/Kolkata');
    expect(periodFromParams(new URLSearchParams('period=7'), undefined, NOW)).toMatchObject({ from: '2026-12-20', timeZone: 'Asia/Kolkata' });
    expect(Object.fromEntries(filterParams({ from: '2026-12-01' }))).toEqual({ from: '2026-11-30T18:30:00.000Z' });
  });
});
