import { Body, Controller, HttpCode, HttpStatus, Put } from '@nestjs/common';
import { ApiBody, ApiOperation, ApiResponse } from '@nestjs/swagger';
import { createZodDto } from 'nestjs-zod';
import { z } from 'zod';
import { Auth } from '../auth/decorators/auth.decorator';
import { CurrentUser } from '../auth/decorators/current-user.decorator';
import { RequestUser } from '../auth/interfaces/authenticated-user.interface';
import { PERMISSIONS } from '../common/constants/roles.constants';
import {
  PasswordSignInSwitchResult,
  PasswordSignInSwitchService,
} from './password-sign-in-switch.service';
import { ApiTag } from '../openapi/api-tags';

export const passwordSignInSwitchSchema = z.object({ enabled: z.boolean() }).strict();

export class PasswordSignInSwitchDto extends createZodDto(passwordSignInSwitchSchema) {}

@ApiTag('SIGN_IN_METHODS')
@Controller('admin/auth/password-sign-in')
export class PasswordSignInController {
  constructor(private readonly switchService: PasswordSignInSwitchService) {}

  @Put()
  @HttpCode(HttpStatus.OK)
  @Auth({ permissions: [PERMISSIONS.SYSTEM_SETTINGS_WRITE], webSessionOnly: true })
  @ApiOperation({
    summary: 'Switch email and password sign-in on or off',
    description:
      'Sets the auth.password.enabled system setting. Web session only (a personal access token gets 403 ' +
      'WEB_SESSION_REQUIRED); only the first administrator (active, INITIAL_ADMIN_EMAIL, Admin role) may call ' +
      'it, others get 403 SUPER_ADMIN_REQUIRED. Turning it off answers 409 NO_OTHER_SIGN_IN_METHOD when no ' +
      'single sign-on provider is configured (it is then forced on), and 409 WOULD_LOCK_OUT_SUPER_ADMIN when ' +
      'the caller has no single sign-on identity. Existing sessions are kept; the password routes answer 404 ' +
      'once it is off. Audited auth.password_sign_in_switched { enabled, previous }.',
  })
  @ApiBody({
    schema: { type: 'object', required: ['enabled'], properties: { enabled: { type: 'boolean' } } },
  })
  @ApiResponse({
    status: 200,
    description: 'The setting, the effective state and whether it is forced on',
    schema: {
      type: 'object',
      properties: {
        data: {
          type: 'object',
          properties: {
            enabled: { type: 'boolean' },
            effective: { type: 'boolean' },
            forced: { type: 'boolean' },
          },
        },
      },
    },
  })
  @ApiResponse({ status: 403, description: 'WEB_SESSION_REQUIRED, SUPER_ADMIN_REQUIRED or missing permission' })
  @ApiResponse({ status: 409, description: 'NO_OTHER_SIGN_IN_METHOD or WOULD_LOCK_OUT_SUPER_ADMIN' })
  async switchPasswordSignIn(
    @Body() dto: PasswordSignInSwitchDto,
    @CurrentUser() user: RequestUser,
  ): Promise<{ data: PasswordSignInSwitchResult }> {
    return { data: await this.switchService.switch(user, dto.enabled) };
  }
}
