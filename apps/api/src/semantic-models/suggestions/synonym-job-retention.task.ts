import { Injectable, Logger } from '@nestjs/common';
import { Cron } from '@nestjs/schedule';
import { errorKind } from '../../common/utils/error-kind';
import { SynonymJobsService } from './synonym-jobs.service';

/** Hourly (#827), so that suggestions are gone soon after their 24 hours. */
@Injectable()
export class SynonymJobRetentionTask {
  private readonly logger = new Logger(SynonymJobRetentionTask.name);

  constructor(private readonly jobs: SynonymJobsService) {}

  @Cron('25 * * * *', { timeZone: 'UTC', name: 'synonym-job-retention' })
  async handleCron(): Promise<void> {
    try {
      await this.jobs.purgeExpired();
    } catch (error) {
      this.logger.error(`Could not delete the expired synonym suggestion jobs (${errorKind(error)})`);
    }
  }
}
