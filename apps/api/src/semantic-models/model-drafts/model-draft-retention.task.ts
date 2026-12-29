import { Injectable, Logger } from '@nestjs/common';
import { Cron } from '@nestjs/schedule';
import { errorKind } from '../../common/utils/error-kind';
import { ModelDraftsService } from './model-drafts.service';

/** Hourly (#1340), so that a draft is gone soon after its 7 days. */
@Injectable()
export class ModelDraftRetentionTask {
  private readonly logger = new Logger(ModelDraftRetentionTask.name);

  constructor(private readonly drafts: ModelDraftsService) {}

  @Cron('50 * * * *', { timeZone: 'UTC', name: 'semantic-model-draft-retention' })
  async handleCron(): Promise<void> {
    try {
      await this.drafts.purgeExpired();
    } catch (error) {
      this.logger.error(`Could not delete the expired semantic model drafts (${errorKind(error)})`);
    }
  }
}
