import { Controller, Get } from '@nestjs/common';
import { ApiOperation, ApiResponse } from '@nestjs/swagger';
import { Auth } from '../auth/decorators/auth.decorator';
import { PERMISSIONS } from '../common/constants/roles.constants';
import { AboutService } from './about.service';
import { AboutInfo } from './about.types';
import { ApiTag } from '../openapi/api-tags';

const nullableString = { type: 'string', nullable: true } as const;

@ApiTag('ABOUT')
@Controller('admin/about')
export class AboutController {
  constructor(private readonly aboutService: AboutService) {}

  @Get()
  @Auth({ permissions: [PERMISSIONS.SYSTEM_SETTINGS_READ] })
  @ApiOperation({
    summary: 'Get the deployed version',
    description:
      'Returns the source commit the running API was built from, when it started, and the latest applied database migration. ' +
      'The git commit is the version. Contains no secrets, host names or connection strings.',
  })
  @ApiResponse({
    status: 200,
    description: 'About information',
    schema: {
      type: 'object',
      properties: {
        data: {
          type: 'object',
          properties: {
            api: {
              type: 'object',
              properties: {
                commit: { ...nullableString, example: '3f2c9a1e8b7d6c5f4a3b2c1d0e9f8a7b6c5d4e3f' },
                commitShort: { ...nullableString, example: '3f2c9a1' },
                ref: { ...nullableString, example: 'main' },
                builtAt: { ...nullableString, format: 'date-time' },
                startedAt: { type: 'string', format: 'date-time' },
                uptimeSeconds: { type: 'integer', example: 3600 },
                nodeVersion: { type: 'string', example: 'v20.11.0' },
                environment: { type: 'string', example: 'production' },
              },
            },
            database: {
              type: 'object',
              properties: {
                status: { type: 'string', enum: ['up', 'down'] },
                latestMigration: { ...nullableString, example: '20260101000000_add_table' },
                appliedMigrations: { type: 'integer', nullable: true, example: 42 },
              },
            },
            repository: {
              type: 'object',
              properties: {
                url: { type: 'string', example: 'https://github.com/marinoscar/Knecta' },
                commitUrl: { ...nullableString },
              },
            },
          },
        },
        meta: {
          type: 'object',
          properties: { timestamp: { type: 'string', format: 'date-time' } },
        },
      },
    },
  })
  async getAbout(): Promise<AboutInfo> {
    return this.aboutService.getAbout();
  }
}
