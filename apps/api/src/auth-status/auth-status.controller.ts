import { Controller, Get } from '@nestjs/common';
import { ApiOperation, ApiResponse, ApiTags } from '@nestjs/swagger';
import { Auth } from '../auth/decorators/auth.decorator';
import { PERMISSIONS } from '../common/constants/roles.constants';
import { AuthStatusService } from './auth-status.service';
import { AuthStatus } from './auth-status.types';

const method = {
  type: 'object',
  properties: { enabled: { type: 'boolean' }, variable: { type: 'string' } },
} as const;

@ApiTags('Admin')
@Controller('admin/auth-status')
export class AuthStatusController {
  constructor(private readonly authStatusService: AuthStatusService) {}

  @Get()
  @Auth({ permissions: [PERMISSIONS.SYSTEM_SETTINGS_READ] })
  @ApiOperation({
    summary: 'Sign-in methods, user counts and the first administrator (requires system_settings:read)',
    description:
      'Read-only view of the deployment\'s sign-in configuration: which methods are on and the environment ' +
      'variables that switch them, how many users have a password, single sign-on, a lock or a required change, ' +
      'and whether the first administrator (INITIAL_ADMIN_EMAIL) is created and set up. Never returns a password or a hash.',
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
              properties: { password: method, google: method, microsoft: method },
            },
            users: {
              type: 'object',
              properties: {
                total: { type: 'integer' },
                withPassword: { type: 'integer' },
                withSso: { type: 'integer' },
                locked: { type: 'integer' },
                mustChange: { type: 'integer' },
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
  async getAuthStatus(): Promise<AuthStatus> {
    return this.authStatusService.getStatus();
  }
}
