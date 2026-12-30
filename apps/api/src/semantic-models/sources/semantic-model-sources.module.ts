import { Module } from '@nestjs/common';
import { PrismaModule } from '../../prisma/prisma.module';
import { SemanticModelSourcesService } from './semantic-model-sources.service';

/** One instance of the sources service for every module that reads the sources of a model. */
@Module({
  imports: [PrismaModule],
  providers: [SemanticModelSourcesService],
  exports: [SemanticModelSourcesService],
})
export class SemanticModelSourcesModule {}
