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

import { UserSettingsService } from './user-settings.service';
import { Auth } from '../../auth/decorators/auth.decorator';
import { CurrentUser } from '../../auth/decorators/current-user.decorator';
import type { RequestUser } from '../../auth/interfaces/authenticated-user.interface';
import { PERMISSIONS } from '../../common/constants/roles.constants';
import {
  UpdateUserSettingsDto,
  PatchUserSettingsDto,
} from '../dto/update-user-settings.dto';
import { ApiTag } from '../../openapi/api-tags';
import { ApiData } from '../../openapi/response-schema';
import { UserSettingsSchema } from '../settings.responses';

@ApiTag('USER_SETTINGS')
@Controller('user-settings')
export class UserSettingsController {
  constructor(private readonly userSettingsService: UserSettingsService) {}

  @Get()
  @Auth({ permissions: [PERMISSIONS.USER_SETTINGS_READ] })
  @ApiOperation({ summary: 'Get your settings' })
  @ApiData(UserSettingsSchema, { description: 'User settings' })
  async getSettings(@CurrentUser() user: RequestUser) {
    return this.userSettingsService.getSettings(user);
  }

  @Put()
  @Auth({ permissions: [PERMISSIONS.USER_SETTINGS_WRITE] })
  @ApiOperation({ summary: 'Replace your settings' })
  @ApiData(UserSettingsSchema, { description: 'Updated settings' })
  @ApiResponse({ status: 400, description: 'Validation error, or `MODEL_NOT_AVAILABLE`: you cannot use the model in `defaultModelId`' })
  async replaceSettings(
    @CurrentUser() user: RequestUser,
    @Body() dto: UpdateUserSettingsDto,
  ) {
    return this.userSettingsService.replaceSettings(user, dto);
  }

  @Patch()
  @Auth({ permissions: [PERMISSIONS.USER_SETTINGS_WRITE] })
  @ApiOperation({ summary: 'Update some of your settings' })
  @ApiHeader({
    name: 'If-Match',
    description: 'Expected version for optimistic concurrency',
    required: false,
  })
  @ApiData(UserSettingsSchema, { description: 'Updated settings' })
  @ApiResponse({ status: 400, description: 'Validation error, or `MODEL_NOT_AVAILABLE`: you cannot use the model in `defaultModelId`' })
  @ApiResponse({ status: 409, description: 'Version conflict' })
  async patchSettings(
    @CurrentUser() user: RequestUser,
    @Body() dto: PatchUserSettingsDto,
    @Headers('if-match') ifMatch?: string,
  ) {
    const expectedVersion = ifMatch ? parseInt(ifMatch, 10) : undefined;
    return this.userSettingsService.patchSettings(
      user,
      dto,
      expectedVersion,
    );
  }
}
