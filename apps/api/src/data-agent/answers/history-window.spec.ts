import { clampPeriod, historyCutoff } from './history-window';

/** ANS.4 (#975): the cutoff of the history window and the period moved to it. */
const at = (iso: string) => new Date(iso);

describe('historyCutoff', () => {
  const now = at('2026-12-25T10:30:00.123Z');

  it('is the number of days before now, to the millisecond, as trace retention cuts', () => {
    expect(historyCutoff(now, 90)).toEqual(at('2026-09-26T10:30:00.123Z'));
    expect(historyCutoff(now, 7)).toEqual(at('2026-12-18T10:30:00.123Z'));
  });

  it('is null for 0: no window', () => {
    expect(historyCutoff(now, 0)).toBeNull();
  });
});

describe('clampPeriod', () => {
  const history = { from: at('2026-12-10T00:00:00Z'), keptMessageIds: [] };
  const to = at('2026-12-20T00:00:00Z');

  it('moves a `from` before the cutoff and leaves a later one', () => {
    expect(clampPeriod({ from: at('2026-12-01T00:00:00Z'), to }, history)).toEqual({ from: history.from, to });
    const inside = { from: at('2026-12-15T00:00:00Z'), to };
    expect(clampPeriod(inside, history)).toEqual(inside);
  });

  it('makes a period that ends before the cutoff empty, never one that ends before it starts', () => {
    const end = at('2026-12-05T00:00:00Z');
    expect(clampPeriod({ from: at('2026-12-01T00:00:00Z'), to: end }, history)).toEqual({ from: end, to: end });
  });

  it('changes nothing without a window', () => {
    const period = { from: at('2020-01-01T00:00:00Z'), to };
    expect(clampPeriod(period, null)).toEqual(period);
  });
});
