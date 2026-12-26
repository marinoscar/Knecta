import { Module } from '@nestjs/common';
import { PrismaModule } from '../prisma/prisma.module';
import { SettingsModule } from '../settings/settings.module';
import { AiUsageRecorder } from './ai-usage-recorder';
import { AiUsageRetentionService } from './retention/ai-usage-retention.service';
import { AiUsageRetentionTask } from './retention/ai-usage-retention.task';

/** The AI usage ledger (epic #984; `docs/specs/AI-USAGE.md`). */
@Module({
  imports: [PrismaModule, SettingsModule],
  providers: [
    AiUsageRecorder,
    AiUsageRetentionService,
    AiUsageRetentionTask,
  ],
  exports: [AiUsageRecorder],
})
export class AiUsageModule {}
