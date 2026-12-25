import { Controller, Get } from '@nestjs/common';
import { ApiOperation, ApiResponse, ApiTags } from '@nestjs/swagger';
import { Auth } from '../auth/decorators/auth.decorator';
import { ApiDocsService } from './api-docs.service';

@ApiTags('System Settings')
@Controller('api-docs')
export class ApiDocsController {
  constructor(private readonly apiDocs: ApiDocsService) {}

  @Get('status')
  @Auth()
  @ApiOperation({
    summary: 'Whether the API reference is switched on (any signed-in user)',
    description:
      'The web app shows a link to /api/docs only while this is true. ' +
      'An administrator switches it with the system setting apiDocs.enabled.',
  })
  @ApiResponse({
    status: 200,
    description: 'State of the API reference',
    schema: {
      type: 'object',
      properties: {
        data: { type: 'object', properties: { enabled: { type: 'boolean' } }, required: ['enabled'] },
        meta: { type: 'object', properties: { timestamp: { type: 'string', format: 'date-time' } } },
      },
    },
  })
  async getStatus(): Promise<{ enabled: boolean }> {
    return { enabled: await this.apiDocs.isEnabled() };
  }
}
