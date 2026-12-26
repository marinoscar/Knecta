import { budgetState, effectiveCap, nextUtcMidnight, tokenBudget, utcToday } from '../token-budget';

describe('Token budget rules (#991)', () => {
  it.each([
    [null, null, null, 'none'],
    [undefined, undefined, null, 'none'],
    [null, 5000, 5000, 'default'],
    [2000, 5000, 2000, 'user'],
    [9000, 5000, 9000, 'user'],
    [9000, null, 9000, 'user'],
  ])('own %p, default %p: %p from %s', (own, defaultCap, limit, source) => {
    expect(effectiveCap(own, defaultCap)).toEqual({ limit, source });
  });

  it.each([
    [0, 80, 'ok'],
    [7999, 80, 'ok'],
    [8000, 80, 'warning'],
    [9999, 80, 'warning'],
    [10_000, 80, 'reached'],
    [10_001, 80, 'reached'],
    [4999, 50, 'ok'],
    [5000, 50, 'warning'],
    [9499, 95, 'ok'],
    [9500, 95, 'warning'],
  ])('%i of 10,000 used, warned at %i%%: %s', (used, warnAt, state) => {
    expect(budgetState(used, 10_000, warnAt)).toBe(state);
  });

  it('has no state without a limit, whatever was used', () => {
    expect(budgetState(9_000_000_000, null, 80)).toBe('none');
  });

  it('never has less than nothing left', () => {
    const now = new Date('2026-12-25T18:00:00Z');
    expect(tokenBudget({ limit: 1000, source: 'user' }, 1500, 80, now)).toEqual({
      limit: 1000, source: 'user', used: 1500, remaining: 0, resetsAt: '2026-12-26T00:00:00.000Z', warnAtPercent: 80, state: 'reached',
    });
    expect(tokenBudget({ limit: null, source: 'none' }, 1500, 80, now)).toMatchObject({ used: 1500, remaining: null, state: 'none' });
  });

  it('the day is a UTC day', () => {
    const last = new Date('2026-12-31T23:59:59.999Z');
    const first = new Date('2027-01-01T00:00:00Z');
    expect(utcToday(last).toISOString()).toBe('2026-12-31T00:00:00.000Z');
    expect(nextUtcMidnight(last)).toEqual(first);
    expect(utcToday(first)).toEqual(first);
    expect(nextUtcMidnight(first).toISOString()).toBe('2027-01-02T00:00:00.000Z');
    expect(utcToday(new Date('2026-12-26T01:30:00+02:00')).toISOString()).toBe('2026-12-25T00:00:00.000Z');
  });
});
