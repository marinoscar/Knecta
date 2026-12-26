import { Injectable } from '@nestjs/common';
import { Cron } from '@nestjs/schedule';
import { AiUsageRetentionService } from './ai-usage-retention.service';

/** Daily (#994), ten minutes after the trace retention of semantic models. */
@Injectable()
export class AiUsageRetentionTask {
  constructor(private readonly retention: AiUsageRetentionService) {}

  @Cron('20 5 * * *', { timeZone: 'UTC', name: 'ai-usage-retention' })
  async handleCron(): Promise<void> {
    await this.retention.purgeExpired();
  }
}
