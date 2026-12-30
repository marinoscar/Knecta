import { Injectable, Logger } from '@nestjs/common';
import { Cron } from '@nestjs/schedule';
import { errorKind } from '../../common/utils/error-kind';
import { ContextFilesService } from './context-files.service';

/** Hourly (#1337), so that a file nobody saved is gone soon after its 24 hours. */
@Injectable()
export class ContextFileRetentionTask {
  private readonly logger = new Logger(ContextFileRetentionTask.name);

  constructor(private readonly files: ContextFilesService) {}

  @Cron('35 * * * *', { timeZone: 'UTC', name: 'context-file-retention' })
  async handleCron(): Promise<void> {
    try {
      await this.files.purgeExpired();
    } catch (error) {
      this.logger.error(`Could not delete the expired context files (${errorKind(error)})`);
    }
  }
}
