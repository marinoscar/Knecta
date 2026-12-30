import { Module } from '@nestjs/common';
import { LlmService } from './llm.service';
import { LlmProviderService } from './llm-provider.service';
import { ModelAccessService } from './model-access.service';
import { ModelUpgradeService } from './model-upgrade.service';
import { LlmModelsController, LlmProviderModelsController } from './llm-models.controller';
import { LlmModelsService } from './llm-models.service';
import { LlmProvidersController } from './llm-providers.controller';
import { AiUsageModule } from '../ai-usage/ai-usage.module';
import { PrismaModule } from '../prisma/prisma.module';
import { SettingsModule } from '../settings/settings.module';

@Module({
  imports: [PrismaModule, SettingsModule, AiUsageModule],
  controllers: [LlmProvidersController, LlmProviderModelsController, LlmModelsController],
  providers: [LlmService, LlmProviderService, LlmModelsService, ModelAccessService, ModelUpgradeService],
  exports: [LlmService, LlmProviderService, ModelAccessService],
})
export class LlmModule {}
