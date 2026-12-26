import { Injectable, Logger } from '@nestjs/common';
import { Cron, CronExpression } from '@nestjs/schedule';
import { PatService } from './pat.service';

@Injectable()
export class PatCleanupTask {
  private readonly logger = new Logger(PatCleanupTask.name);

  constructor(private readonly patService: PatService) {}

  @Cron(CronExpression.EVERY_DAY_AT_3AM, { timeZone: 'UTC' })
  async handleCron(): Promise<void> {
    try {
      const count = await this.patService.cleanupExpiredTokens();
      this.logger.log(`PAT cleanup completed: ${count} expired or revoked tokens removed`);
    } catch (err) {
      this.logger.error(`PAT cleanup failed: ${(err as Error)?.message ?? err}`);
    }
  }
}
