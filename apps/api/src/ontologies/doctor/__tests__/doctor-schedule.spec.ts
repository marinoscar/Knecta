/** OD.13 (#581): when a scheduled check-up is due. Pure; the default zone is UTC. */
import { DEFAULT_ONTOLOGY_DOCTOR_SETTINGS } from '../../../common/schemas/settings.schema';
import { MAX_SCHEDULED_ATTEMPTS, TICK_MINUTES, isDue, nextTick, slotOf, type SlotRun } from '../doctor-schedule';

const schedule = (over: Partial<typeof DEFAULT_ONTOLOGY_DOCTOR_SETTINGS.schedule> = {}) => ({ ...DEFAULT_ONTOLOGY_DOCTOR_SETTINGS.schedule, ...over });
const at = (iso: string) => new Date(iso);
const slot = (tier: 'quick' | 'full', now: string, over = {}) => {
  const { since, next } = slotOf(schedule(over), tier, at(now));
  return [since.toISOString(), next.toISOString()];
};

describe('slotOf', () => {
  // 2026-12-20 is a Sunday, 2026-12-23 a Wednesday
  describe('quick, daily at 06:00', () => {
    it.each([
      ['below the slot: yesterday', '2026-12-23T05:59:59.999Z', '2026-12-22T06:00:00.000Z', '2026-12-23T06:00:00.000Z'],
      ['at the slot: today', '2026-12-23T06:00:00.000Z', '2026-12-23T06:00:00.000Z', '2026-12-24T06:00:00.000Z'],
      ['after the slot', '2026-12-23T23:59:59.999Z', '2026-12-23T06:00:00.000Z', '2026-12-24T06:00:00.000Z'],
      ['just after midnight', '2026-12-23T00:00:00.000Z', '2026-12-22T06:00:00.000Z', '2026-12-23T06:00:00.000Z'],
    ])('%s', (_name, now, since, next) => {
      expect(slot('quick', now)).toEqual([since, next]);
    });

    it('a slot at midnight is today from midnight on', () => {
      expect(slot('quick', '2026-12-23T00:00:00.000Z', { quickTime: '00:00' })).toEqual(['2026-12-23T00:00:00.000Z', '2026-12-24T00:00:00.000Z']);
      expect(slot('quick', '2026-12-22T23:59:00.000Z', { quickTime: '00:00' })).toEqual(['2026-12-22T00:00:00.000Z', '2026-12-23T00:00:00.000Z']);
    });

    it('a slot at 23:50 is still the slot after midnight, so the next tick catches it', () => {
      expect(slot('quick', '2026-12-24T00:00:00.000Z', { quickTime: '23:50' })).toEqual(['2026-12-23T23:50:00.000Z', '2026-12-24T23:50:00.000Z']);
      expect(slot('quick', '2027-01-01T00:00:00.000Z', { quickTime: '23:50' })).toEqual(['2026-12-31T23:50:00.000Z', '2027-01-01T23:50:00.000Z']);
    });
  });

  describe('full, weekly', () => {
    it.each([
      ['below the slot on its day: last week', 0, '2026-12-20T01:59:59.999Z', '2026-12-13T02:00:00.000Z', '2026-12-20T02:00:00.000Z'],
      ['at the slot', 0, '2026-12-20T02:00:00.000Z', '2026-12-20T02:00:00.000Z', '2026-12-27T02:00:00.000Z'],
      ['the last moment of its week', 0, '2026-12-27T01:59:59.999Z', '2026-12-20T02:00:00.000Z', '2026-12-27T02:00:00.000Z'],
      ['a weekday later than today', 6, '2026-12-23T07:00:00.000Z', '2026-12-19T02:00:00.000Z', '2026-12-26T02:00:00.000Z'],
      ['a weekday earlier than today', 1, '2026-12-23T07:00:00.000Z', '2026-12-21T02:00:00.000Z', '2026-12-28T02:00:00.000Z'],
      ['today is its weekday, after its time', 3, '2026-12-23T07:00:00.000Z', '2026-12-23T02:00:00.000Z', '2026-12-30T02:00:00.000Z'],
      ['today is its weekday, before its time', 3, '2026-12-23T01:00:00.000Z', '2026-12-16T02:00:00.000Z', '2026-12-23T02:00:00.000Z'],
    ])('%s', (_name, fullWeekday, now, since, next) => {
      expect(slot('full', now, { fullWeekday })).toEqual([since, next]);
    });
  });
});

describe('nextTick', () => {
  it.each([
    ['2026-12-23T07:00:00.000Z', '2026-12-23T07:15:00.000Z'],
    ['2026-12-23T07:14:59.999Z', '2026-12-23T07:15:00.000Z'],
    ['2026-12-23T23:50:00.000Z', '2026-12-24T00:00:00.000Z'],
  ])('after %s is %s', (now, next) => {
    expect(nextTick(at(now)).toISOString()).toBe(next);
  });

  it('is on the grid of the cron expression', () => {
    expect(TICK_MINUTES).toBe(15);
  });
});

describe('isDue', () => {
  const since = at('2026-12-23T06:00:00.000Z');
  const run = (over: Partial<SlotRun> = {}): SlotRun => ({ tier: 'quick', trigger: 'schedule', status: 'completed', createdAt: since, ...over });

  it('is due with no run in the slot', () => {
    expect(isDue([], 'quick', since)).toBe(true);
    expect(isDue([run({ createdAt: at('2026-12-23T05:59:59.999Z') })], 'quick', since)).toBe(true);
  });

  it('a run of the other tier does not count', () => {
    expect(isDue([run({ tier: 'full' })], 'quick', since)).toBe(true);
  });

  it.each(['manual', 'schedule', 'model_change', 'rebuild'] as const)('a completed or live %s run settles the slot', (trigger) => {
    for (const status of ['completed', 'queued', 'running'] as const) expect(isDue([run({ trigger, status })], 'quick', since)).toBe(false);
  });

  it('a midweek switch-on is due for the week that has started, until a full run exists', () => {
    const week = slotOf(schedule(), 'full', at('2026-12-23T07:00:00.000Z')).since;
    expect(week.toISOString()).toBe('2026-12-20T02:00:00.000Z');
    expect(isDue([], 'full', week)).toBe(true);
    expect(isDue([run({ tier: 'full', createdAt: at('2026-12-21T10:00:00.000Z'), trigger: 'manual' })], 'full', week)).toBe(false);
  });

  it('gives a failed scheduled run one retry', () => {
    expect(MAX_SCHEDULED_ATTEMPTS).toBe(2);
    expect(isDue([run({ status: 'failed' })], 'quick', since)).toBe(true);
    expect(isDue([run({ status: 'failed' }), run({ status: 'failed' })], 'quick', since)).toBe(false);
  });

  it('does not restart a cancelled scheduled run', () => {
    expect(isDue([run({ status: 'cancelled' })], 'quick', since)).toBe(false);
  });

  it('failed and cancelled runs that were not scheduled do not count', () => {
    const others = (['manual', 'model_change', 'rebuild'] as const).flatMap((trigger) => [
      run({ trigger, status: 'failed' }),
      run({ trigger, status: 'cancelled' }),
    ]);
    expect(isDue(others, 'quick', since)).toBe(true);
  });
});
