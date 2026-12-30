import { Module } from '@nestjs/common';
import { AvailableModelsService } from './available-models.service';
import { LlmService } from './llm.service';
import { LlmProviderService } from './llm-provider.service';
import { ModelAccessModule } from './model-access.module';
import { ModelUpgradeService } from './model-upgrade.service';
import { LlmModelsController, LlmProviderModelsController } from './llm-models.controller';
import { LlmModelsService } from './llm-models.service';
import { LlmProvidersController } from './llm-providers.controller';
import { AiUsageModule } from '../ai-usage/ai-usage.module';
import { PrismaModule } from '../prisma/prisma.module';
import { SettingsModule } from '../settings/settings.module';

@Module({
  imports: [PrismaModule, SettingsModule, AiUsageModule, ModelAccessModule],
  controllers: [LlmProvidersController, LlmProviderModelsController, LlmModelsController],
  providers: [LlmService, LlmProviderService, LlmModelsService, ModelUpgradeService, AvailableModelsService],
  exports: [LlmService, LlmProviderService, AvailableModelsService, ModelAccessModule],
})
export class LlmModule {}
