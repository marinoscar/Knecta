import { Injectable } from '@nestjs/common';
import { Cron, CronExpression } from '@nestjs/schedule';
import { TraceRetentionService } from './trace-retention.service';

/**
 * Daily trace retention (DIAG.5, #519), after the token cleanups of 03:00 and
 * 04:00. The service logs the outcome, never throws and refuses to overlap
 * with a run that is still going.
 */
@Injectable()
export class TraceRetentionTask {
  constructor(private readonly retention: TraceRetentionService) {}

  @Cron(CronExpression.EVERY_DAY_AT_5AM, { timeZone: 'UTC', name: 'data-agent-trace-retention' })
  async handleCron(): Promise<void> {
    await this.retention.purgeExpired();
  }
}
