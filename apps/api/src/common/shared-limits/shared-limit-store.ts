import type { LockState } from '../../auth/password/lockout';

/** Most unknown emails remembered at once; the least recently failed go first beyond it. */
export const MAX_TRACKED_EMAILS = 10_000;

export interface WindowHit {
  /** Hits of this key in the current window, this one included. */
  hits: number;
  /** Time until the window ends. */
  msLeft: number;
}

export interface AttemptResult {
  state: LockState;
  lockedNow: boolean;
}

/**
 * What every API process counts together (#1406): request limits, failed
 * sign-ins of emails without a password, and used one-time proofs. The only
 * implementation in the product is PostgreSQL (`PostgresSharedLimitStore`).
 *
 * Keys, emails and proofs are passed as they are; the store alone decides what
 * it writes, and it writes keyed hashes only. A method that cannot reach the
 * store throws: nothing is ever let through uncounted.
 */
export abstract class SharedLimitStore {
  /** Counts one hit of `key` in the window of `limiter`, in one step. */
  abstract hit(limiter: string, key: string, windowMs: number): Promise<WindowHit>;

  /** Forgets every window of one limiter. */
  abstract resetLimiter(limiter: string): Promise<void>;

  abstract readAttempts(email: string): Promise<LockState | null>;

  /**
   * Reads the state of `email`, locked against other writers, stores what
   * `apply` returns, and returns it. `apply` gets a zero state for a new email.
   */
  abstract recordAttempt(email: string, apply: (state: LockState) => AttemptResult): Promise<AttemptResult>;

  abstract clearAttempts(email?: string): Promise<void>;

  /** True when `proof` was not used yet; it is now, until `expiresAt`. Check and write are one step. */
  abstract useProof(proof: string, expiresAt: Date): Promise<boolean>;

  /** Deletes what no longer counts. */
  abstract cleanup(): Promise<void>;
}

let bound: SharedLimitStore | null = null;

/**
 * Makes `store` the one every `RateLimiter` of this process counts in.
 * `SharedLimitsModule` calls it once at start-up.
 */
export function bindSharedLimitStore(store: SharedLimitStore): void {
  bound = store;
}

/** The bound store; throws while there is none, so a request fails and is not let through. */
export function sharedLimitStore(): SharedLimitStore {
  if (!bound) throw new Error('No shared limit store is bound');
  return bound;
}
