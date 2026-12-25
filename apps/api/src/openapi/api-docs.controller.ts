import { Controller, Get } from '@nestjs/common';
import { ApiOperation } from '@nestjs/swagger';
import { Auth } from '../auth/decorators/auth.decorator';
import { ApiDocsService } from './api-docs.service';
import { ApiDocsStatusSchema } from './api-docs.responses';
import { ApiTag } from './api-tags';
import { ApiData } from './response-schema';

@ApiTag('SYSTEM_SETTINGS')
@Controller('api-docs')
export class ApiDocsController {
  constructor(private readonly apiDocs: ApiDocsService) {}

  @Get('status')
  @Auth()
  @ApiOperation({
    summary: 'Check whether the API reference is switched on',
    description:
      'Any signed-in user. The web app shows a link to /api/docs only while this is true. ' +
      'An administrator switches it with the system setting apiDocs.enabled.',
  })
  @ApiData(ApiDocsStatusSchema, { description: 'State of the API reference' })
  async getStatus(): Promise<{ enabled: boolean }> {
    return { enabled: await this.apiDocs.isEnabled() };
  }
}
