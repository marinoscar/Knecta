import { isPublicIpAddress } from './ssrf/ip-address.util';

/**
 * Fixed-window in-memory rate limiter (one process). Used for dynamic client
 * registration: 20 per IP per hour (contract §5).
 */
export class InMemoryRateLimiter {
  private readonly windows = new Map<string, { start: number; count: number }>();

  constructor(
    private readonly limit: number,
    private readonly windowMs: number,
    private readonly now: () => number = Date.now,
  ) {}

  /** Counts one hit; false when the key is over its limit for this window. */
  hit(key: string): { allowed: boolean; retryAfterSeconds: number } {
    const now = this.now();
    if (this.windows.size > 10_000) this.prune(now);
    let w = this.windows.get(key);
    if (!w || now - w.start >= this.windowMs) {
      w = { start: now, count: 0 };
      this.windows.set(key, w);
    }
    w.count++;
    const retryAfterSeconds = Math.max(1, Math.ceil((w.start + this.windowMs - now) / 1000));
    return { allowed: w.count <= this.limit, retryAfterSeconds };
  }

  reset(): void {
    this.windows.clear();
  }

  private prune(now: number): void {
    for (const [key, w] of this.windows) {
      if (now - w.start >= this.windowMs) this.windows.delete(key);
    }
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
