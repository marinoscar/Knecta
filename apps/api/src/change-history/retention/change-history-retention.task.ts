import { Injectable } from '@nestjs/common';
import { Cron } from '@nestjs/schedule';
import { ChangeHistoryRetentionService } from './change-history-retention.service';

/** Daily (#1171), ten minutes after the retention of question usage. */
@Injectable()
export class ChangeHistoryRetentionTask {
  constructor(private readonly retention: ChangeHistoryRetentionService) {}

  @Cron('40 5 * * *', { timeZone: 'UTC', name: 'change-history-retention' })
  async handleCron(): Promise<void> {
    await this.retention.purgeExpired();
  }
}
