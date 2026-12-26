/**
 * Whose "today" a run counts from (#1160; `docs/specs/TIME-ZONES.md`, "The Data
 * Agent's today"). Pure. The zone's name stays in code: it never enters a
 * prompt, a log, an audit row or message metadata.
 */
import { zonedDateKey } from '../../../common/time/time-zone';
import { type TodayKind, utcDay } from '../prompts/output-rules.prompt';

export interface AskerToday {
  /** The calendar day of the run's start in `todayZone`, `2026-12-25`. */
  today: string;
  todayKind: TodayKind;
  /** IANA zone or `UTC`: the zone a stored instant is read in (period coverage). */
  todayZone: string;
}

/** Zones that are UTC under another name read as UTC. */
function isUtc(zone: string): boolean {
  return zone === 'UTC' || new Intl.DateTimeFormat('en-US', { timeZone: zone }).resolvedOptions().timeZone === 'UTC';
}

/** `zone` is a valid zone, or null when the asker saved none. */
export function askerToday(at: Date, zone: string | null): AskerToday {
  if (!zone || isUtc(zone)) return { today: utcDay(at), todayKind: 'utc', todayZone: 'UTC' };
  const today = zonedDateKey(at, zone);
  return { today, todayKind: today === utcDay(at) ? 'local' : 'local_differs', todayZone: zone };
}
