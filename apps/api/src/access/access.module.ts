import { Global, Module } from '@nestjs/common';
import { PrismaModule } from '../prisma/prisma.module';
import { AccessService } from './access.service';
import { AccessSharingService } from './sharing/access-sharing.service';
import { ConnectionAccessController } from './sharing/connection-access.controller';
import { LlmModelAccessController } from './sharing/llm-model-access.controller';
import { OntologyAccessController } from './sharing/ontology-access.controller';
import { SemanticModelAccessController } from './sharing/semantic-model-access.controller';

/** Global: every protected area asks `AccessService`. The sharing stays inside. */
@Global()
@Module({
  imports: [PrismaModule],
  controllers: [ConnectionAccessController, SemanticModelAccessController, OntologyAccessController, LlmModelAccessController],
  providers: [AccessService, AccessSharingService],
  exports: [AccessService],
})
export class AccessModule {}
