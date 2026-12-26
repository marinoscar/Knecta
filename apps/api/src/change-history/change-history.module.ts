import { Module } from '@nestjs/common';
import { PrismaModule } from '../prisma/prisma.module';
import { SettingsModule } from '../settings/settings.module';
import { ChangeHistoryStatsController } from './change-history-stats.controller';
import { HistorySettingsService } from './history-settings.service';
import { ChangeHistoryRetentionService } from './retention/change-history-retention.service';
import { ChangeHistoryRetentionTask } from './retention/change-history-retention.task';

/**
 * What change history has of its own (CH.10, #1171): retention, its settings
 * and the storage numbers. The read, pin and restore routes belong to the
 * modules of the two layers.
 */
@Module({
  imports: [PrismaModule, SettingsModule],
  controllers: [ChangeHistoryStatsController],
  providers: [ChangeHistoryRetentionService, ChangeHistoryRetentionTask, HistorySettingsService],
})
export class ChangeHistoryModule {}
