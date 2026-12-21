import { Injectable } from '@nestjs/common';
import { createHash } from 'crypto';
import { LockSettings, LockState, isLocked, nextFailureState, FAILURE_STREAK_RESET_MS } from './lockout';

/** Most emails remembered at once; the oldest entry goes first beyond it. */
export const MAX_TRACKED_EMAILS = 10_000;

/**
 * Failed sign-ins for emails that have no credential (unknown email, or a
 * user without a password), kept in this process only. They lock with the
 * same threshold and duration as a credential row, so "Too many attempts"
 * appears for an unknown email exactly as for a real one and the lock does
 * not reveal whether an account exists.
 *
 * The key is sha256 of the normalised email: the map never holds an email.
 * It is bounded (MAX_TRACKED_EMAILS) and loses its content on restart, which
 * is acceptable for a throttle on emails that cannot sign in anyway.
 */
@Injectable()
export class UnknownLoginAttempts {
  private readonly entries = new Map<string, LockState>();

  static keyOf(email: string): string {
    return createHash('sha256').update(email.trim().toLowerCase()).digest('hex');
  }

  get(email: string): LockState | null {
    return this.entries.get(UnknownLoginAttempts.keyOf(email)) ?? null;
  }

  isLocked(email: string, now: Date): boolean {
    return isLocked(this.get(email), now);
  }

  /** Counts one failure; returns the new state and whether it just locked. */
  recordFailure(email: string, settings: LockSettings, now: Date): { state: LockState; lockedNow: boolean } {
    const key = UnknownLoginAttempts.keyOf(email);
    const current = this.entries.get(key) ?? { failedAttempts: 0, lockedUntil: null, lastFailedAt: null };
    const next = nextFailureState(current, settings, now);
    // Re-insert so the Map order is "least recently failed first".
    this.entries.delete(key);
    this.entries.set(key, next.state);
    this.bound(now);
    return next;
  }

  clear(email?: string): void {
    if (email === undefined) this.entries.clear();
    else this.entries.delete(UnknownLoginAttempts.keyOf(email));
  }

  get size(): number {
    return this.entries.size;
  }

  private bound(now: Date): void {
    if (this.entries.size <= MAX_TRACKED_EMAILS) return;
    // Drop entries that no longer matter, then the oldest ones.
    for (const [key, state] of this.entries) {
      const stale =
        !isLocked(state, now) &&
        (!state.lastFailedAt || now.getTime() - state.lastFailedAt.getTime() > FAILURE_STREAK_RESET_MS);
      if (stale) this.entries.delete(key);
    }
    for (const key of this.entries.keys()) {
      if (this.entries.size <= MAX_TRACKED_EMAILS) break;
      this.entries.delete(key);
    }
  }
}
