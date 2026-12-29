import { Injectable } from '@nestjs/common';
import { SharedLimitStore } from '../../common/shared-limits/shared-limit-store';
import { countFailure, LockSettings, LockState } from './lockout';

/**
 * Failed sign-ins for emails that have no credential (unknown email, or a
 * user without a password), counted in PostgreSQL for every API process
 * (#1406). They lock with the same threshold, duration and rules as a
 * credential row, so "Too many attempts" appears for an unknown email exactly
 * as for a real one and the lock does not reveal whether an account exists.
 *
 * The store keeps a keyed hash of the normalised email, never the email, and at
 * most `MAX_TRACKED_EMAILS` of them.
 */
@Injectable()
export class UnknownLoginAttempts {
  constructor(private readonly store: SharedLimitStore) {}

  get(email: string): Promise<LockState | null> {
    return this.store.readAttempts(normalise(email));
  }

  /** Counts one failure; returns the new state and whether it just locked. */
  recordFailure(email: string, settings: LockSettings, now: Date): Promise<{ state: LockState; lockedNow: boolean }> {
    return this.store.recordAttempt(normalise(email), (state) => countFailure(state, settings, now));
  }

  async clear(email?: string): Promise<void> {
    await this.store.clearAttempts(email === undefined ? undefined : normalise(email));
  }
}

const normalise = (email: string) => email.trim().toLowerCase();
