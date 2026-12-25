import {
  Controller,
  Get,
  Put,
  Patch,
  Body,
  Headers,
} from '@nestjs/common';
import {
  ApiOperation,
  ApiResponse,
  ApiHeader,
} from '@nestjs/swagger';

import { SystemSettingsService } from './system-settings.service';
import { Auth } from '../../auth/decorators/auth.decorator';
import { CurrentUser } from '../../auth/decorators/current-user.decorator';
import { PERMISSIONS } from '../../common/constants/roles.constants';
import {
  UpdateSystemSettingsDto,
  PatchSystemSettingsDto,
} from '../dto/update-system-settings.dto';
import { ApiTag } from '../../openapi/api-tags';
import { ApiData } from '../../openapi/response-schema';
import { SystemSettingsSchema } from '../settings.responses';

@ApiTag('SYSTEM_SETTINGS')
@Controller('system-settings')
export class SystemSettingsController {
  constructor(private readonly systemSettingsService: SystemSettingsService) {}

  @Get()
  @Auth({ permissions: [PERMISSIONS.SYSTEM_SETTINGS_READ] })
  @ApiOperation({ summary: 'Get the system settings' })
  @ApiData(SystemSettingsSchema, { description: 'System settings' })
  async getSettings() {
    return this.systemSettingsService.getSettings();
  }

  @Put()
  @Auth({ permissions: [PERMISSIONS.SYSTEM_SETTINGS_WRITE] })
  @ApiOperation({ summary: 'Replace the system settings' })
  @ApiData(SystemSettingsSchema, { description: 'Updated settings' })
  @ApiResponse({ status: 400, description: 'Validation error' })
  async replaceSettings(
    @Body() dto: UpdateSystemSettingsDto,
    @CurrentUser('id') userId: string,
  ) {
    return this.systemSettingsService.replaceSettings(dto, userId);
  }

  @Patch()
  @Auth({ permissions: [PERMISSIONS.SYSTEM_SETTINGS_WRITE] })
  @ApiOperation({ summary: 'Update some system settings' })
  @ApiHeader({
    name: 'If-Match',
    description: 'Expected version for optimistic concurrency',
    required: false,
  })
  @ApiData(SystemSettingsSchema, { description: 'Updated settings' })
  @ApiResponse({ status: 400, description: 'Validation error' })
  @ApiResponse({ status: 409, description: 'Version conflict' })
  async patchSettings(
    @Body() dto: PatchSystemSettingsDto,
    @CurrentUser('id') userId: string,
    @Headers('if-match') ifMatch?: string,
  ) {
    const expectedVersion = ifMatch ? parseInt(ifMatch, 10) : undefined;
    return this.systemSettingsService.patchSettings(dto, userId, expectedVersion);
  }
}
