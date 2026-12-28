import { HttpException, HttpStatus } from '@nestjs/common';
import { InMemoryRateLimiter } from '../oauth/rate-limiter';

/** Exports, checks and imports per person per minute, each counted on its own. */
export const EXCEL_REQUESTS_PER_MINUTE = 10;

export class ExcelRateLimit {
  private readonly limiter = new InMemoryRateLimiter(EXCEL_REQUESTS_PER_MINUTE, 60_000);

  /** Counts one request of this person; 429 `RATE_LIMITED` over the limit. */
  assert(userId: string): void {
    const hit = this.limiter.hit(userId);
    if (hit.allowed) return;
    throw new HttpException(
      { code: 'RATE_LIMITED', message: 'Too many requests; try again later', details: { retryAfterSeconds: hit.retryAfterSeconds } },
      HttpStatus.TOO_MANY_REQUESTS,
    );
  }
}
