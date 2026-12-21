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
import { SemanticModelInterchangeService } from './interchange/semantic-model-interchange.service';
import { RelationshipRecheckController } from './elements/relationship-recheck.controller';
import { RelationshipRecheckService } from './elements/relationship-recheck.service';

@Module({
  imports: [PrismaModule, DiscoveryModule, LlmModule, SettingsModule],
  controllers: [SemanticModelsController, AgentStreamController, SemanticModelElementsController, RelationshipRecheckController],
  providers: [SemanticModelsService, AgentService, OsiSpecService, SemanticModelElementsService, SemanticModelInterchangeService, RelationshipRecheckService],
  exports: [SemanticModelsService, AgentService, SemanticModelElementsService],
})
export class SemanticModelsModule {}
