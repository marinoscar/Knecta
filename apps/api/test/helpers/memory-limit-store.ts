/**
 * The shared limit store of #1406 in this process's memory, for tests without a
 * database: `test/setup.ts` binds one, and the test applications with a mocked
 * Prisma put it in place of `PostgresSharedLimitStore`, which
 * `long-running/shared-limits.pg.integration.spec.ts` covers.
 */
import {
  MAX_TRACKED_EMAILS,
  SharedLimitStore,
  type AttemptResult,
  type WindowHit,
} from '../../src/common/shared-limits/shared-limit-store';
import type { LockState } from '../../src/auth/password/lockout';

export class MemorySharedLimitStore extends SharedLimitStore {
  private readonly windows = new Map<string, Map<string, { start: number; count: number }>>();
  private readonly attempts = new Map<string, LockState>();
  private readonly proofs = new Map<string, number>();

  // A field, not a constructor parameter: Nest builds this class where it overrides the real store.
  now: () => number = () => Date.now();

  async hit(limiter: string, key: string, windowMs: number): Promise<WindowHit> {
    const now = this.now();
    const windows = this.windows.get(limiter) ?? new Map<string, { start: number; count: number }>();
    this.windows.set(limiter, windows);
    let w = windows.get(key);
    if (!w || now - w.start >= windowMs) windows.set(key, (w = { start: now, count: 0 }));
    w.count++;
    return { hits: w.count, msLeft: w.start + windowMs - now };
  }

  async resetLimiter(limiter: string): Promise<void> {
    this.windows.delete(limiter);
  }

  async readAttempts(email: string): Promise<LockState | null> {
    return this.attempts.get(email) ?? null;
  }

  async recordAttempt(email: string, apply: (state: LockState) => AttemptResult): Promise<AttemptResult> {
    const next = apply(this.attempts.get(email) ?? { failedAttempts: 0, lockedUntil: null, lastFailedAt: null });
    this.attempts.delete(email);
    this.attempts.set(email, next.state);
    for (const oldest of this.attempts.keys()) {
      if (this.attempts.size <= MAX_TRACKED_EMAILS) break;
      this.attempts.delete(oldest);
    }
    return next;
  }

  async clearAttempts(email?: string): Promise<void> {
    if (email === undefined) this.attempts.clear();
    else this.attempts.delete(email);
  }

  async useProof(proof: string, expiresAt: Date): Promise<boolean> {
    if ((this.proofs.get(proof) ?? 0) > this.now()) return false;
    this.proofs.set(proof, expiresAt.getTime());
    return true;
  }

  async cleanup(): Promise<void> {}

  /** Forgets everything. */
  clearAll(): void {
    this.windows.clear();
    this.attempts.clear();
    this.proofs.clear();
  }
}
