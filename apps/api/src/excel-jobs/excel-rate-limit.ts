import { HttpException, HttpStatus } from '@nestjs/common';
import { RateLimiter } from '../oauth/rate-limiter';

/** Exports, checks and imports per person per minute, each counted on its own. */
export const EXCEL_REQUESTS_PER_MINUTE = 10;

export class ExcelRateLimit {
  private readonly limiter: RateLimiter;

  /** `name`: the counter of this limit, `excel.<subject>.<kind>`. */
  constructor(name: string) {
    this.limiter = new RateLimiter(name, EXCEL_REQUESTS_PER_MINUTE, 60_000);
  }

  /** Counts one request of this person; 429 `RATE_LIMITED` over the limit. */
  async assert(userId: string): Promise<void> {
    const hit = await this.limiter.hit(userId);
    if (hit.allowed) return;
    throw new HttpException(
      { code: 'RATE_LIMITED', message: 'Too many requests; try again later', details: { retryAfterSeconds: hit.retryAfterSeconds } },
      HttpStatus.TOO_MANY_REQUESTS,
    );
  }
}
