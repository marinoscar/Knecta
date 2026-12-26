/**
 * TZ.8 (#1158): scheduled check-ups as a clock time in a time zone
 * (`docs/specs/TIME-ZONES.md`, "Schedules"). Instants are written in UTC, so
 * the machine's own zone does not matter.
 */
import { Logger } from '@nestjs/common';
import {
  resolveOntologyDoctorSettings,
  type DoctorScheduleSettings,
} from '../../../common/schemas/settings.schema';
import { slotOf } from '../doctor-schedule';
import { DoctorScheduleTask } from '../doctor-schedule.task';
import { createDoctorStore, createFakeRuns } from './fake-doctor-store';

const scheduleOf = (stored: Record<string, unknown>): DoctorScheduleSettings =>
  resolveOntologyDoctorSettings({ schedule: stored }).schedule;
const slot = (schedule: DoctorScheduleSettings, tier: 'quick' | 'full', now: string | number) => {
  const { since, next } = slotOf(schedule, tier, new Date(now));
  return [since.toISOString(), next.toISOString()];
};

describe('a row stored with the old UTC keys only', () => {
  const HOUR = 3_600_000;
  /** The arithmetic of `slotOf` before the schedules had a zone. */
  function before(tier: 'quick' | 'full', time: string, weekday: number, now: Date): string[] {
    const [hours, minutes] = time.split(':').map(Number);
    const daysBack = tier === 'quick' ? 0 : (now.getUTCDay() - weekday + 7) % 7;
    const period = (tier === 'quick' ? 24 : 7 * 24) * HOUR;
    let since = Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate() - daysBack, hours, minutes);
    if (since > now.getTime()) since -= period;
    return [new Date(since).toISOString(), new Date(since + period).toISOString()];
  }

  it.each([
    ['00:00', 0, '23:45'],
    ['02:30', 3, '01:00'],
    ['06:00', 6, '02:00'],
  ])('runs at the same instants: quick %s, full weekday %i at %s', (quickTimeUtc, fullWeekday, fullTimeUtc) => {
    const schedule = scheduleOf({ quickTimeUtc, fullWeekday, fullTimeUtc });
    expect(schedule).toMatchObject({
      quickTime: quickTimeUtc,
      quickTimeZone: 'UTC',
      fullTime: fullTimeUtc,
      fullTimeZone: 'UTC',
      fullWeekday,
    });
    // Three weeks around the European clock change, every 15 minutes
    for (let now = Date.UTC(2027, 2, 20); now < Date.UTC(2027, 3, 10); now += HOUR / 4) {
      expect(slot(schedule, 'quick', now)).toEqual(before('quick', quickTimeUtc, fullWeekday, new Date(now)));
      expect(slot(schedule, 'full', now)).toEqual(before('full', fullTimeUtc, fullWeekday, new Date(now)));
    }
  });
});

describe('the Daylight saving table of the spec, through slotOf', () => {
  // [case, zone, time, the slot of the day in the spec, the day before, the day after]
  it.each([
    ['ordinary day', 'Europe/Madrid', '02:00', '2026-12-27T01:00', '2026-12-26T01:00', '2026-12-28T01:00'],
    ['skipped time', 'Europe/Madrid', '02:30', '2027-03-28T01:30', '2027-03-27T01:30', '2027-03-29T00:30'],
    ['repeated time: the first', 'Europe/Madrid', '02:30', '2026-10-25T00:30', '2026-10-24T00:30', '2026-10-26T01:30'],
    ['west of UTC, forward', 'America/New_York', '02:30', '2027-03-14T07:30', '2027-03-13T07:30', '2027-03-15T06:30'],
    ['west of UTC, back', 'America/New_York', '01:30', '2026-11-01T05:30', '2026-10-31T05:30', '2026-11-02T06:30'],
    ['no daylight saving', 'America/Mexico_City', '06:00', '2027-07-01T12:00', '2027-06-30T12:00', '2027-07-02T12:00'],
    ['half-hour zone', 'Asia/Kolkata', '06:00', '2026-12-27T00:30', '2026-12-26T00:30', '2026-12-28T00:30'],
  ])('%s: %s %s', (_case, quickTimeZone, quickTime, ...instants) => {
    const [day, previous, following] = instants.map((i) => `${i}:00.000Z`);
    const schedule = scheduleOf({ quickTime, quickTimeZone });
    const at = Date.parse(day);
    expect(slot(schedule, 'quick', at - 1)).toEqual([previous, day]);
    expect(slot(schedule, 'quick', at)).toEqual([day, following]);
    expect(slot(schedule, 'quick', Date.parse(following) - 1)).toEqual([day, following]);
  });

  it('the second occurrence of a repeated time is not a slot', () => {
    const schedule = scheduleOf({ quickTime: '02:30', quickTimeZone: 'Europe/Madrid' });
    for (const now of ['2026-10-25T01:30:00.000Z', '2026-10-25T02:00:00.000Z']) {
      expect(slot(schedule, 'quick', now)).toEqual(['2026-10-25T00:30:00.000Z', '2026-10-26T01:30:00.000Z']);
    }
  });

  it('a weekly slot holds its clock time across a clock change', () => {
    const schedule = scheduleOf({ fullTime: '12:00', fullTimeZone: 'Europe/Madrid', fullWeekday: 0 });
    expect(slot(schedule, 'full', '2027-03-21T11:00:00.000Z')).toEqual(['2027-03-21T11:00:00.000Z', '2027-03-28T10:00:00.000Z']);
  });
});

describe('a full schedule whose local day is not the UTC day', () => {
  it('east of UTC: Sunday 02:00 in Tokyo is Saturday 17:00 UTC', () => {
    const schedule = scheduleOf({ fullWeekday: 0, fullTime: '02:00', fullTimeZone: 'Asia/Tokyo' });
    expect(slot(schedule, 'full', '2026-12-26T16:59:59.999Z')).toEqual(['2026-12-19T17:00:00.000Z', '2026-12-26T17:00:00.000Z']);
    expect(slot(schedule, 'full', '2026-12-26T17:00:00.000Z')).toEqual(['2026-12-26T17:00:00.000Z', '2027-01-02T17:00:00.000Z']);
  });

  it('west of UTC: Saturday 22:00 in Mexico City is Sunday 04:00 UTC', () => {
    const schedule = scheduleOf({ fullWeekday: 6, fullTime: '22:00', fullTimeZone: 'America/Mexico_City' });
    expect(slot(schedule, 'full', '2026-12-27T04:00:00.000Z')).toEqual(['2026-12-27T04:00:00.000Z', '2027-01-03T04:00:00.000Z']);
    expect(slot(schedule, 'full', '2026-12-27T03:59:59.999Z')).toEqual(['2026-12-20T04:00:00.000Z', '2026-12-27T04:00:00.000Z']);
  });
});

describe('the schedule task across a clock change', () => {
  beforeEach(() => {
    jest.spyOn(Logger.prototype, 'log').mockImplementation(() => undefined);
  });
  afterEach(() => jest.restoreAllMocks());

  function setup(start: string, schedule: Partial<DoctorScheduleSettings>, lastRun: string) {
    const store = createDoctorStore(start);
    Object.assign(store.settings.schedule, schedule);
    const runs = createFakeRuns(store);
    const task = new DoctorScheduleTask(store.prisma as never, store.systemSettings as never, runs as never, store.clock);
    const id = store.addOntology({ switches: { fullEnabled: schedule.fullTime !== undefined, quickEnabled: schedule.quickTime !== undefined } });
    for (const tier of ['quick', 'full'] as const) store.addRun(id, { tier, createdAt: new Date(lastRun) });
    /** Ticks every 15 minutes until `end`; returns the instants that started a run. */
    const tickUntil = async (end: string) => {
      const startedAt: string[] = [];
      for (; store.time.now <= new Date(end); store.time.now = new Date(store.time.now.getTime() + 15 * 60_000)) {
        const count = store.started.length;
        await task.tick();
        if (store.started.length > count) startedAt.push(store.time.now.toISOString());
      }
      return startedAt;
    };
    return { store, tickUntil };
  }

  it('the repeated hour starts one run, at the first occurrence', async () => {
    const { store, tickUntil } = setup(
      '2026-10-24T23:00:00.000Z',
      { quickTime: '02:30', quickTimeZone: 'Europe/Madrid' },
      '2026-10-24T00:30:00.000Z',
    );
    expect(await tickUntil('2026-10-25T03:00:00.000Z')).toEqual(['2026-10-25T00:30:00.000Z']);
    expect(store.started).toHaveLength(1);
  });

  it.each([
    ['going back', '2026-10-27T09:00:00.000Z', '2026-10-23T00:30:00.000Z'],
    ['going forward', '2027-03-30T09:00:00.000Z', '2027-03-26T01:30:00.000Z'],
  ])('a catch-up after downtime across a clock change (%s) runs once', async (_name, back, lastRun) => {
    const { store, tickUntil } = setup(back, { quickTime: '02:30', quickTimeZone: 'Europe/Madrid' }, lastRun);
    const later = new Date(Date.parse(back) + 6 * 3_600_000).toISOString();
    expect(await tickUntil(later)).toEqual([back]);
    expect(store.started).toEqual([expect.objectContaining({ tier: 'quick', trigger: 'schedule' })]);
  });

  it('a weekly examination missed over a clock change is caught up once', async () => {
    const { store, tickUntil } = setup(
      '2027-03-29T09:00:00.000Z',
      { fullWeekday: 0, fullTime: '02:30', fullTimeZone: 'Europe/Madrid' },
      '2027-03-14T01:30:00.000Z',
    );
    expect(await tickUntil('2027-03-29T15:00:00.000Z')).toEqual(['2027-03-29T09:00:00.000Z']);
    expect(store.started[0]).toMatchObject({ tier: 'full' });
  });
});
