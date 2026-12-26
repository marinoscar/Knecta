import { Injectable } from '@nestjs/common';
import { Cron } from '@nestjs/schedule';
import { UsageRetentionService } from './usage-retention.service';

/** Daily (#1055), ten minutes after the retention of AI usage. */
@Injectable()
export class UsageRetentionTask {
  constructor(private readonly retention: UsageRetentionService) {}

  @Cron('30 5 * * *', { timeZone: 'UTC', name: 'question-usage-retention' })
  async handleCron(): Promise<void> {
    await this.retention.purgeExpired();
  }
}
