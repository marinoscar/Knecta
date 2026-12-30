import { Module } from '@nestjs/common';
import { PrismaModule } from '../prisma/prisma.module';
import { ModelAccessService } from './model-access.service';
import { ModelChoiceService } from './model-choice.service';

/** Who may use a model, and which one a question runs on. Apart from `LlmModule`, which needs the settings, because the settings need it. */
@Module({
  imports: [PrismaModule],
  providers: [ModelAccessService, ModelChoiceService],
  exports: [ModelAccessService, ModelChoiceService],
})
export class ModelAccessModule {}
