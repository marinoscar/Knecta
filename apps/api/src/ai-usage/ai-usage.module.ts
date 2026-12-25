import { Module } from '@nestjs/common';
import { PrismaModule } from '../prisma/prisma.module';
import { AiUsageRecorder } from './ai-usage-recorder';

/** The AI usage ledger (epic #984; `docs/specs/AI-USAGE.md`). */
@Module({
  imports: [PrismaModule],
  providers: [AiUsageRecorder],
  exports: [AiUsageRecorder],
})
export class AiUsageModule {}
