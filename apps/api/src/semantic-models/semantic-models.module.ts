import { Module } from '@nestjs/common';
import { PrismaModule } from '../prisma/prisma.module';
import { DiscoveryModule } from '../discovery/discovery.module';
import { LlmModule } from '../llm/llm.module';
import { SettingsModule } from '../settings/settings.module';
import { SemanticModelsController } from './semantic-models.controller';
import { AgentStreamController } from './agent-stream.controller';
import { SemanticModelsService } from './semantic-models.service';
import { AgentService } from './agent/agent.service';
import { OsiSpecService } from './agent/osi';
import { SemanticModelElementsController } from './elements/semantic-model-elements.controller';
import { SemanticModelElementsService } from './elements/semantic-model-elements.service';
import { SemanticModelRegenerationController } from './regeneration/regeneration.controller';
import { SemanticModelRegenerationService } from './regeneration/regeneration.service';

@Module({
  imports: [PrismaModule, DiscoveryModule, LlmModule, SettingsModule],
  controllers: [SemanticModelsController, AgentStreamController, SemanticModelElementsController, SemanticModelRegenerationController],
  providers: [SemanticModelsService, AgentService, OsiSpecService, SemanticModelElementsService, SemanticModelRegenerationService],
  exports: [SemanticModelsService, AgentService, SemanticModelElementsService],
})
export class SemanticModelsModule {}
