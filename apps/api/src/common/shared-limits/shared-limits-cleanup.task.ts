import { Injectable, Logger } from '@nestjs/common';
import { Cron } from '@nestjs/schedule';
import { SharedLimitStore } from './shared-limit-store';

/**
 * Deletes ended request windows, used proofs whose time is over and old failed
 * sign-ins of unknown emails. Every server runs it: deleting twice is harmless.
 */
@Injectable()
export class SharedLimitsCleanupTask {
  private readonly logger = new Logger(SharedLimitsCleanupTask.name);

  constructor(private readonly store: SharedLimitStore) {}

  @Cron('7,22,37,52 * * * *', { timeZone: 'UTC', name: 'shared-limits-cleanup' })
  async handleCron(): Promise<void> {
    try {
      await this.store.cleanup();
    } catch (error) {
      this.logger.warn(`Shared limits cleanup failed (${(error as Error)?.name ?? 'unknown'})`);
    }
  }
}
