import { Injectable } from '@nestjs/common';
import { RateLimiter } from '../../oauth/rate-limiter';

/** Exports of many answers per user per minute. */
export const ADMIN_DIAGNOSTICS_EXPORT_RATE_LIMIT = 10;
export const ADMIN_DIAGNOSTICS_RATE_WINDOW_MS = 60 * 1000;

/** One counter per user for the diagnostics export and the Answers downloads (ANS.3, #974). */
@Injectable()
export class DiagnosticsExportLimiter extends RateLimiter {
  constructor() {
    super('diagnostics.export', ADMIN_DIAGNOSTICS_EXPORT_RATE_LIMIT, ADMIN_DIAGNOSTICS_RATE_WINDOW_MS);
  }
}
