import { Controller, Get, Query, UseGuards } from '@nestjs/common';
import { ApiOperation, ApiQuery, ApiResponse } from '@nestjs/swagger';
import { Auth } from '../../auth/decorators/auth.decorator';
import { CurrentUser } from '../../auth/decorators/current-user.decorator';
import { ApiTag } from '../../openapi/api-tags';
import { ApiData } from '../../openapi/response-schema';
import { AccessSubjectSchema } from './access-subjects.responses';
import { AccessSubjectsService } from './access-subjects.service';
import { AccessSubjectsQueryDto } from './dto/access-subjects.dto';
import { SubjectLookupGuard } from './subject-lookup.guard';

@ApiTag('GROUPS')
@Controller('access/subjects')
export class AccessSubjectsController {
  constructor(private readonly service: AccessSubjectsService) {}

  @Get()
  @UseGuards(SubjectLookupGuard)
  @Auth()
  @ApiOperation({
    summary: 'Search people and groups to share with',
    description:
      'Active users by name or email, and groups by name; names that start with the text first. Disabled users and pending invitations are left out. ' +
      'Needs one of `connections:write`, `semantic_models:write` and `ontologies:write`. 60 searches per user per minute; the text is never logged.',
  })
  @ApiQuery({ name: 'q', required: true, type: String, description: 'At least 2 characters' })
  @ApiQuery({ name: 'limit', required: false, type: Number, description: 'Default and most: 20' })
  @ApiData(AccessSubjectSchema.array(), { description: 'The people and groups that match' })
  @ApiResponse({ status: 403, description: 'None of `connections:write`, `semantic_models:write` and `ontologies:write`' })
  @ApiResponse({ status: 429, description: 'RATE_LIMITED (details.retryAfterSeconds)' })
  async search(@Query() query: AccessSubjectsQueryDto, @CurrentUser('id') userId: string) {
    await this.service.assertRate(userId);
    return this.service.search(query);
  }
}
