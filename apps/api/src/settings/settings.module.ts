import { Module } from '@nestjs/common';
import { ModelAccessModule } from '../llm/model-access.module';
import { UserSettingsController } from './user-settings/user-settings.controller';
import { UserSettingsService } from './user-settings/user-settings.service';
import { SystemSettingsController } from './system-settings/system-settings.controller';
import { SystemSettingsService } from './system-settings/system-settings.service';

@Module({
  imports: [ModelAccessModule],
  controllers: [UserSettingsController, SystemSettingsController],
  providers: [UserSettingsService, SystemSettingsService],
  exports: [UserSettingsService, SystemSettingsService],
})
export class SettingsModule {}
