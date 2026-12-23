/**
 * When a scheduled check-up is due (OD.13, #581). Pure, in UTC.
 *
 * A tier has a slot: every day at `quickTimeUtc`, or every week on
 * `fullWeekday` at `fullTimeUtc`. What counts is the latest slot that has
 * passed, so a check-up missed while the API was down is caught up, and a time
 * shortly before midnight still falls between two ticks.
 */
import type { OntologyDoctorSettings } from '../../common/schemas/settings.schema';
import { isLiveRun, type DoctorRunStatus, type DoctorTrigger } from './doctor-run.types';
import type { DoctorTier } from './doctor.types';

/** Minutes between two ticks of the scheduler. */
export const TICK_MINUTES = 15;

/** Scheduled runs of one tier in one slot: the first, and one retry when it failed. */
export const MAX_SCHEDULED_ATTEMPTS = 2;

const MINUTE_MS = 60_000;
const DAY_MS = 24 * 60 * MINUTE_MS;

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
  const [hours, minutes] = (tier === 'quick' ? schedule.quickTimeUtc : schedule.fullTimeUtc).split(':').map(Number);
  const daysBack = tier === 'quick' ? 0 : (now.getUTCDay() - schedule.fullWeekday + 7) % 7;
  const period = tier === 'quick' ? DAY_MS : 7 * DAY_MS;
  let since = Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate() - daysBack, hours, minutes);
  if (since > now.getTime()) since -= period;
  return { since: new Date(since), next: new Date(since + period) };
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
