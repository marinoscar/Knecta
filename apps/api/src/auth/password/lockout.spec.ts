import { isLocked, nextFailureState, retryAfterSeconds, FAILURE_STREAK_RESET_MS } from './lockout';
import { UnknownLoginAttempts, MAX_TRACKED_EMAILS } from './login-attempts';

const settings = { lockoutThreshold: 5, lockoutMinutes: 15 };
const fresh = { failedAttempts: 0, lockedUntil: null, lastFailedAt: null };

describe('lockout rules', () => {
  it('locks at the threshold for lockoutMinutes', () => {
    const now = new Date('2026-12-21T10:00:00Z');
    let state = fresh as any;
    for (let i = 1; i < 5; i++) {
      const r = nextFailureState(state, settings, now);
      expect(r.lockedNow).toBe(false);
      state = r.state;
    }
    const r = nextFailureState(state, settings, now);
    expect(r.lockedNow).toBe(true);
    expect(r.state.lockedUntil!.getTime() - now.getTime()).toBe(15 * 60_000);
    expect(isLocked(r.state, now)).toBe(true);
    expect(isLocked(r.state, new Date(now.getTime() + 15 * 60_000))).toBe(false);
    expect(retryAfterSeconds(r.state.lockedUntil!, now)).toBe(900);
  });

  it('starts a new run after the lock ends', () => {
    const now = new Date('2026-12-21T10:00:00Z');
    const locked = { failedAttempts: 5, lastFailedAt: now, lockedUntil: new Date(now.getTime() + 60_000) };
    const later = new Date(now.getTime() + 61_000);
    const r = nextFailureState(locked, settings, later);
    expect(r.state).toEqual({ failedAttempts: 1, lastFailedAt: later, lockedUntil: null });
  });

  it('forgets an old run of failures', () => {
    const now = new Date('2026-12-21T10:00:00Z');
    const old = { failedAttempts: 4, lastFailedAt: new Date(now.getTime() - FAILURE_STREAK_RESET_MS - 1), lockedUntil: null };
    expect(nextFailureState(old, settings, now).state.failedAttempts).toBe(1);
  });
});

describe('UnknownLoginAttempts', () => {
  it('locks an unknown email like a known one, keyed by a hash of the normalised email', () => {
    const attempts = new UnknownLoginAttempts();
    const now = new Date();
    for (let i = 0; i < 4; i++) expect(attempts.recordFailure('Nobody@Example.com ', settings, now).lockedNow).toBe(false);
    expect(attempts.recordFailure('nobody@example.com', settings, now).lockedNow).toBe(true);
    expect(attempts.isLocked('NOBODY@example.com', now)).toBe(true);
    expect(attempts.isLocked('other@example.com', now)).toBe(false);
    expect(UnknownLoginAttempts.keyOf('Nobody@Example.com')).toMatch(/^[0-9a-f]{64}$/);
    expect(JSON.stringify([...(attempts as any).entries.keys()])).not.toContain('nobody');
  });

  it('stays bounded', () => {
    const attempts = new UnknownLoginAttempts();
    const now = new Date();
    for (let i = 0; i < MAX_TRACKED_EMAILS + 50; i++) attempts.recordFailure(`u${i}@example.com`, settings, now);
    expect(attempts.size).toBeLessThanOrEqual(MAX_TRACKED_EMAILS);
    // The most recent ones are kept.
    expect(attempts.get(`u${MAX_TRACKED_EMAILS + 49}@example.com`)).not.toBeNull();
  });
});
