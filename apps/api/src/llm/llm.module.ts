import { Module } from '@nestjs/common';
import { LlmService } from './llm.service';
import { LlmProviderService } from './llm-provider.service';
import { LlmProvidersController } from './llm-providers.controller';
import { AiUsageModule } from '../ai-usage/ai-usage.module';
import { PrismaModule } from '../prisma/prisma.module';
import { SettingsModule } from '../settings/settings.module';

@Module({
  imports: [PrismaModule, SettingsModule, AiUsageModule],
  controllers: [LlmProvidersController],
  providers: [LlmService, LlmProviderService],
  exports: [LlmService, LlmProviderService],
})
export class LlmModule {}
