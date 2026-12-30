import { Global, Module } from '@nestjs/common';
import { PrismaModule } from '../prisma/prisma.module';
import { AccessService } from './access.service';
import { AccessReviewController } from './review/access-review.controller';
import { AccessReviewExportService } from './review/access-review-export.service';
import { AccessReviewService } from './review/access-review.service';
import { AccessSharingService } from './sharing/access-sharing.service';
import { ConnectionAccessController } from './sharing/connection-access.controller';
import { LlmModelAccessController } from './sharing/llm-model-access.controller';
import { OntologyAccessController } from './sharing/ontology-access.controller';
import { SemanticModelAccessController } from './sharing/semantic-model-access.controller';

/** Global: every protected area asks `AccessService`. The sharing and the review stay inside. */
@Global()
@Module({
  imports: [PrismaModule],
  controllers: [ConnectionAccessController, SemanticModelAccessController, OntologyAccessController, LlmModelAccessController, AccessReviewController],
  providers: [AccessService, AccessSharingService, AccessReviewService, AccessReviewExportService],
  exports: [AccessService],
})
export class AccessModule {}
