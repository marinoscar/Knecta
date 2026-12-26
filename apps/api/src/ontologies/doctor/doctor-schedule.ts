/**
 * When a scheduled check-up is due (OD.13, #581). Pure.
 *
 * A tier has a slot: every day at `quickTime` in `quickTimeZone`, or every week
 * on `fullWeekday` at `fullTime` in `fullTimeZone` (TZ.8, #1158; a clock change
 * is handled by `common/time/schedule-slot.ts`). What counts is the latest slot that has
 * passed, so a check-up missed while the API was down is caught up, and a time
 * shortly before midnight still falls between two ticks.
 */
import { doctorClockSchedule, type OntologyDoctorSettings } from '../../common/schemas/settings.schema';
import { scheduleSlot } from '../../common/time/schedule-slot';
import { isLiveRun, type DoctorRunStatus, type DoctorTrigger } from './doctor-run.types';
import type { DoctorTier } from './doctor.types';

/** Minutes between two ticks of the scheduler. */
export const TICK_MINUTES = 15;

/** Scheduled runs of one tier in one slot: the first, and one retry when it failed. */
export const MAX_SCHEDULED_ATTEMPTS = 2;

const MINUTE_MS = 60_000;

export interface DoctorSlot {
  /** The latest slot that has passed: runs created from here on count for it. */
  since: Date;
  next: Date;
}

export interface SlotRun {
  tier: DoctorTier;
  trigger: DoctorTrigger;
  status: DoctorRunStatus;
  createdAt: Date;
}

export function slotOf(schedule: OntologyDoctorSettings['schedule'], tier: DoctorTier, now: Date): DoctorSlot {
  const { since, next } = scheduleSlot(doctorClockSchedule(schedule, tier), now);
  return { since, next };
}

/**
 * Whether the slot still needs a run. A live or completed run of the tier
 * settles it, whoever started it. So does a scheduled run that a person
 * cancelled, or that failed as often as it may.
 */
export function isDue(runs: readonly SlotRun[], tier: DoctorTier, since: Date): boolean {
  const inSlot = runs.filter((r) => r.tier === tier && r.createdAt >= since);
  if (inSlot.some((r) => r.status === 'completed' || isLiveRun(r.status))) return false;
  const scheduled = inSlot.filter((r) => r.trigger === 'schedule');
  return !scheduled.some((r) => r.status === 'cancelled') && scheduled.length < MAX_SCHEDULED_ATTEMPTS;
}

/** The first tick after `now`: when a check-up that is due starts. */
export function nextTick(now: Date): Date {
  const tick = TICK_MINUTES * MINUTE_MS;
  return new Date((Math.floor(now.getTime() / tick) + 1) * tick);
}
