import { Injectable, Logger } from '@nestjs/common';
import { Cron } from '@nestjs/schedule';
import { errorKind } from '../../common/utils/error-kind';
import { EvidenceStore } from '../evidence/evidence-store';
import { ContextFilesService } from './context-files.service';

/**
 * Hourly (#1337), so that a file nobody saved is gone soon after its 24 hours;
 * with the evidence from SQL that lost its owner (#1430). Every server runs it:
 * a row that another one deleted is only not counted.
 */
@Injectable()
export class ContextFileRetentionTask {
  private readonly logger = new Logger(ContextFileRetentionTask.name);

  constructor(
    private readonly files: ContextFilesService,
    private readonly evidence: EvidenceStore,
  ) {}

  @Cron('35 * * * *', { timeZone: 'UTC', name: 'context-file-retention' })
  async handleCron(): Promise<void> {
    try {
      await this.files.purgeExpired();
    } catch (error) {
      this.logger.error(`Could not delete the expired context files (${errorKind(error)})`);
    }
    try {
      const rows = await this.evidence.removeOwnerless();
      if (rows > 0) this.logger.log(`Deleted ${rows} rows of evidence without a model or a run`);
    } catch (error) {
      this.logger.error(`Could not delete the evidence without an owner (${errorKind(error)})`);
    }
  }
}
