import { Module } from '@nestjs/common';
import { PrismaModule } from '../prisma/prisma.module';
import { SettingsModule } from '../settings/settings.module';
import { AiUsageController } from './ai-usage.controller';
import { AiUsageExportService } from './ai-usage-export.service';
import { AiUsageRecorder } from './ai-usage-recorder';
import { AiUsageRetentionService } from './retention/ai-usage-retention.service';
import { AiUsageRetentionTask } from './retention/ai-usage-retention.task';
import { ModelNamesService } from '../llm/model-names.service';
import { AiUsageStatsService } from './ai-usage-stats.service';
import { TokenBudgetService } from './token-budget.service';

/** The AI usage ledger and the daily token caps (epic #984; `docs/specs/AI-USAGE.md`). */
@Module({
  imports: [PrismaModule, SettingsModule],
  controllers: [AiUsageController],
  providers: [
    AiUsageExportService,
    AiUsageRecorder,
    AiUsageRetentionService,
    AiUsageRetentionTask,
    AiUsageStatsService,
    ModelNamesService,
    TokenBudgetService,
  ],
  exports: [AiUsageRecorder, TokenBudgetService],
})
export class AiUsageModule {}
