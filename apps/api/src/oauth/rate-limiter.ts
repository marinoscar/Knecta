import { sharedLimitStore } from '../common/shared-limits/shared-limit-store';
import { isPublicIpAddress } from './ssrf/ip-address.util';

/**
 * Fixed-window rate limiter, counted in PostgreSQL for every API process
 * together (#1406). The window of a key starts at its first hit; a refused hit
 * is counted and does not extend it.
 *
 * `name` identifies the counter in the database: unique and stable
 * (`apps/api/test/architecture/shared-limits.spec.ts`). Keys are stored as
 * keyed hashes. `hit` throws (503) when the count cannot be made.
 */
export class RateLimiter {
  constructor(
    readonly name: string,
    private readonly limit: number,
    private readonly windowMs: number,
  ) {}

  /** Counts one hit; false when the key is over its limit for this window. */
  async hit(key: string): Promise<{ allowed: boolean; retryAfterSeconds: number }> {
    const { hits, msLeft } = await sharedLimitStore().hit(this.name, key, this.windowMs);
    return { allowed: hits <= this.limit, retryAfterSeconds: Math.max(1, Math.ceil(msLeft / 1000)) };
  }

  /** Forgets every count of this limiter (tests). */
  async reset(): Promise<void> {
    await sharedLimitStore().resetLimiter(this.name);
  }
}

/**
 * The caller's IP for rate limiting. When the socket peer is a private
 * address (our nginx), the right-most public address in X-Forwarded-For is
 * used: entries to its left can be forged by the client, entries to its right
 * are our own proxies.
 */
export function clientIpOf(req: {
  ip?: string;
  headers?: Record<string, string | string[] | undefined>;
}): string {
  const peer = (req.ip || 'unknown').replace(/^::ffff:/, '');
  if (isPublicIpAddress(peer)) return peer;
  const header = req.headers?.['x-forwarded-for'];
  const xff = (Array.isArray(header) ? header.join(',') : header || '')
    .split(',')
    .map((s) => s.trim().replace(/^::ffff:/, ''))
    .filter(Boolean);
  for (let i = xff.length - 1; i >= 0; i--) {
    if (isPublicIpAddress(xff[i])) return xff[i];
  }
  const realIp = req.headers?.['x-real-ip'];
  const real = Array.isArray(realIp) ? realIp[0] : realIp;
  return real?.trim() || peer;
}
