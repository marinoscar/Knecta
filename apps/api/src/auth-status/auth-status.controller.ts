import { Controller, Get } from '@nestjs/common';
import { ApiOperation, ApiResponse } from '@nestjs/swagger';
import { Auth } from '../auth/decorators/auth.decorator';
import { CurrentUser } from '../auth/decorators/current-user.decorator';
import { RequestUser } from '../auth/interfaces/authenticated-user.interface';
import { PERMISSIONS } from '../common/constants/roles.constants';
import { AuthStatusService } from './auth-status.service';
import { AuthStatus } from './auth-status.types';
import { ApiTag } from '../openapi/api-tags';

const method = {
  type: 'object',
  properties: { enabled: { type: 'boolean' }, variable: { type: 'string' } },
} as const;

const passwordMethod = {
  type: 'object',
  properties: {
    enabled: { type: 'boolean', description: 'Effective: the setting, or forced on' },
    setting: { type: 'boolean', description: 'The auth.password.enabled system setting' },
    forced: { type: 'boolean', description: 'No single sign-on provider is configured' },
    canSwitch: { type: 'boolean', description: 'The caller is the first administrator' },
  },
} as const;

@ApiTag('SIGN_IN_METHODS')
@Controller('admin/auth-status')
export class AuthStatusController {
  constructor(private readonly authStatusService: AuthStatusService) {}

  @Get()
  @Auth({ permissions: [PERMISSIONS.SYSTEM_SETTINGS_READ] })
  @ApiOperation({
    summary: 'Get the sign-in methods, user counts and first administrator',
    description:
      'The deployment\'s sign-in configuration: which single sign-on providers are on and the environment ' +
      'variables that switch them; email and password sign-in (the auth.password.enabled setting, whether it is ' +
      'forced on because no single sign-on provider is configured, and whether the caller may switch it); how many ' +
      'users have a password, single sign-on, only a password, a lock or a required change; and whether the first ' +
      'administrator (INITIAL_ADMIN_EMAIL) is created and set up. Never returns a password or a hash.',
  })
  @ApiResponse({
    status: 200,
    description: 'Authentication status',
    schema: {
      type: 'object',
      properties: {
        data: {
          type: 'object',
          properties: {
            methods: {
              type: 'object',
              properties: { password: passwordMethod, google: method, microsoft: method },
            },
            users: {
              type: 'object',
              properties: {
                total: { type: 'integer' },
                withPassword: { type: 'integer' },
                withSso: { type: 'integer' },
                locked: { type: 'integer' },
                mustChange: { type: 'integer' },
                passwordOnly: { type: 'integer' },
              },
            },
            initialAdmin: {
              type: 'object',
              properties: {
                email: { type: 'string', nullable: true },
                method: { type: 'string', enum: ['sso', 'password'] },
                state: { type: 'string', enum: ['not_created', 'temporary_password', 'set_up'] },
              },
            },
          },
        },
      },
    },
  })
  @ApiResponse({ status: 403, description: 'Missing system_settings:read' })
  async getAuthStatus(@CurrentUser() user: RequestUser): Promise<AuthStatus> {
    return this.authStatusService.getStatus(user);
  }
}
