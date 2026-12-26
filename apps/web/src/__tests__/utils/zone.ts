// A fixed clock and a display zone that is not the machine's, for the tests of
// screens that show times (#1145). Only `Date` is faked, so timers still run.
import { afterEach, beforeEach, vi } from 'vitest';
import { setPreferredTimeZone } from '../../ui';

/** 12:00 on Dec 26 in Mexico City (UTC−6). */
export const FIXED_NOW = '2026-12-26T18:00:00Z';
/** Dec 20 in UTC, still "Dec 19, 20:00" in Mexico City. */
export const EVENING_BEFORE = '2026-12-20T02:00:00Z';

export function useFixedZone(zone = 'America/Mexico_City', now = FIXED_NOW): void {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date'], now: new Date(now) });
    setPreferredTimeZone(zone);
  });
  afterEach(() => {
    vi.useRealTimers();
    setPreferredTimeZone(null);
  });
}
