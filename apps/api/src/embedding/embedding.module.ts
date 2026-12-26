import { Global, Module } from '@nestjs/common';
import { AiUsageModule } from '../ai-usage/ai-usage.module';
import { EmbeddingService } from './embedding.service';

@Global()
@Module({
  imports: [AiUsageModule],
  providers: [EmbeddingService],
  exports: [EmbeddingService],
})
export class EmbeddingModule {}
