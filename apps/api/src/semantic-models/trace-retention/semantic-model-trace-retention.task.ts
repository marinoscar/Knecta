import { Injectable } from '@nestjs/common';
import { Cron } from '@nestjs/schedule';
import { SemanticModelTraceRetentionService } from './semantic-model-trace-retention.service';

/** Daily (#741), ten minutes after the trace retention of Data Agent answers, which works on the same table. */
@Injectable()
export class SemanticModelTraceRetentionTask {
  constructor(private readonly retention: SemanticModelTraceRetentionService) {}

  @Cron('10 5 * * *', { timeZone: 'UTC', name: 'semantic-model-trace-retention' })
  async handleCron(): Promise<void> {
    await this.retention.purgeExpired();
  }
}
