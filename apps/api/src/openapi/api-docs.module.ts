import { Module } from '@nestjs/common';
import { SettingsModule } from '../settings/settings.module';
import { ApiDocsController } from './api-docs.controller';
import { ApiDocsService } from './api-docs.service';

@Module({
  imports: [SettingsModule],
  controllers: [ApiDocsController],
  providers: [ApiDocsService],
})
export class ApiDocsModule {}
