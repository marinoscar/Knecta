import { PasswordSettings } from '../../common/schemas/settings.schema';

/**
 * Failed-attempt state of one email (a credential row, or a row of
 * `unknown_login_attempts` for an email without one). The same rules apply to both, so a lock never
 * reveals whether an account exists.
 */
export interface LockState {
  failedAttempts: number;
  lockedUntil: Date | null;
  lastFailedAt: Date | null;
}

export type LockSettings = Pick<PasswordSettings, 'lockoutThreshold' | 'lockoutMinutes'>;

/**
 * A run of failures with no failure for this long starts again from zero, so
 * a handful of typos spread over days never locks anyone out.
 */
export const FAILURE_STREAK_RESET_MS = 24 * 60 * 60 * 1000;

export function isLocked(state: Pick<LockState, 'lockedUntil'> | null | undefined, now: Date): boolean {
  return !!state?.lockedUntil && state.lockedUntil.getTime() > now.getTime();
}

/** Seconds until the lock ends (at least 1). */
export function retryAfterSeconds(lockedUntil: Date, now: Date): number {
  return Math.max(1, Math.ceil((lockedUntil.getTime() - now.getTime()) / 1000));
}

/** True when the previous failures no longer count (lock over, or too old). */
export function streakExpired(state: LockState, now: Date): boolean {
  if (state.lockedUntil && state.lockedUntil.getTime() <= now.getTime()) return true;
  if (state.lastFailedAt && now.getTime() - state.lastFailedAt.getTime() > FAILURE_STREAK_RESET_MS) {
    return true;
  }
  return false;
}

/**
 * The state after one more failure. Locks for `lockoutMinutes` when the run
 * reaches `lockoutThreshold`. Callers never record a failure while locked
 * (a locked email is refused before its password is checked), so a lock is
 * never extended by further guesses.
 */
export function nextFailureState(
  state: LockState,
  settings: LockSettings,
  now: Date,
): { state: LockState; lockedNow: boolean } {
  const previous = streakExpired(state, now) ? 0 : state.failedAttempts;
  const failedAttempts = previous + 1;
  const lockedNow = failedAttempts >= settings.lockoutThreshold;
  return {
    state: {
      failedAttempts,
      lastFailedAt: now,
      // Not locked now: any earlier lock has already ended.
      lockedUntil: lockedNow ? new Date(now.getTime() + settings.lockoutMinutes * 60_000) : null,
    },
    lockedNow,
  };
}

/**
 * One more failure of a state read under a row lock. A request that passed the
 * lock check before another one locked the email changes nothing, so a lock is
 * never extended by guesses that arrive together. Real and unknown emails count
 * with this one function.
 */
export function countFailure(
  state: LockState,
  settings: LockSettings,
  now: Date,
): { state: LockState; lockedNow: boolean } {
  return isLocked(state, now) ? { state, lockedNow: false } : nextFailureState(state, settings, now);
}
