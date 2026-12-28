import { Injectable, Logger } from '@nestjs/common';
import { Cron } from '@nestjs/schedule';
import { errorKind } from '../common/utils/error-kind';
import { ExcelJobsService } from './excel-jobs.service';

/** Hourly (#1260), so that files and reports are gone soon after their 24 hours. */
@Injectable()
export class ExcelJobRetentionTask {
  private readonly logger = new Logger(ExcelJobRetentionTask.name);

  constructor(private readonly jobs: ExcelJobsService) {}

  @Cron('40 * * * *', { timeZone: 'UTC', name: 'excel-job-retention' })
  async handleCron(): Promise<void> {
    try {
      await this.jobs.purgeExpired();
    } catch (error) {
      this.logger.error(`Could not delete the expired Excel jobs (${errorKind(error)})`);
    }
  }
}
