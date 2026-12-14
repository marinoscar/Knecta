import { computePatExpiry } from './pat-expiry';

describe('computePatExpiry', () => {
  it('adds minutes', () => {
    const from = new Date('2026-03-10T10:00:00.000Z');
    expect(computePatExpiry(from, 'minutes', 90).toISOString()).toBe('2026-03-10T11:30:00.000Z');
  });

  it('adds calendar days in UTC, across a month end', () => {
    const from = new Date('2026-01-30T08:15:00.000Z');
    expect(computePatExpiry(from, 'days', 3).toISOString()).toBe('2026-02-02T08:15:00.000Z');
  });

  it('adds months keeping the day and time', () => {
    const from = new Date('2026-03-15T12:00:00.000Z');
    expect(computePatExpiry(from, 'months', 2).toISOString()).toBe('2026-05-15T12:00:00.000Z');
  });

  it('clamps Jan 31 + 1 month to Feb 28 in a common year', () => {
    const from = new Date('2027-01-31T23:59:00.000Z');
    expect(computePatExpiry(from, 'months', 1).toISOString()).toBe('2027-02-28T23:59:00.000Z');
  });

  it('clamps Jan 31 + 1 month to Feb 29 in a leap year', () => {
    const from = new Date('2028-01-31T00:00:00.000Z');
    expect(computePatExpiry(from, 'months', 1).toISOString()).toBe('2028-02-29T00:00:00.000Z');
  });

  it('rolls months over the year end', () => {
    const from = new Date('2026-11-30T06:00:00.000Z');
    expect(computePatExpiry(from, 'months', 3).toISOString()).toBe('2027-02-28T06:00:00.000Z');
  });

  it('does not mutate the input date', () => {
    const from = new Date('2026-01-31T00:00:00.000Z');
    computePatExpiry(from, 'days', 5);
    expect(from.toISOString()).toBe('2026-01-31T00:00:00.000Z');
  });
});
