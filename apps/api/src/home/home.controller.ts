import { Controller, Get } from '@nestjs/common';
import { ApiOperation, ApiResponse } from '@nestjs/swagger';
import { Auth } from '../auth/decorators/auth.decorator';
import { CurrentUser } from '../auth/decorators/current-user.decorator';
import { AuthenticatedUser, RequestUser, toRequestUser } from '../auth/interfaces/authenticated-user.interface';
import { HomeService } from './home.service';
import { HOME_SUMMARY_SCHEMA, HomeSummary } from './dto/home-summary.dto';
import { ApiTag } from '../openapi/api-tags';

@ApiTag('HOME')
@Controller('home')
export class HomeController {
  constructor(private readonly homeService: HomeService) {}

  @Get('summary')
  @Auth()
  @ApiOperation({
    summary: 'Get everything the home page shows',
    description:
      'One request for home. Each section is returned only when the caller holds its permission, otherwise it is null: ' +
      '`ontologies` needs data_agent:read and ontologies:read; `recentChats` needs data_agent:read; ' +
      '`attention` lists only the kinds the caller can fix; each of `counts` needs its read permission. ' +
      'A section that fails to compute is null and named in `sectionErrors`; the request still answers 200. ' +
      'Never returns a question, an SQL text, a value-index value or a concept description.',
  })
  @ApiResponse({
    status: 200,
    description: 'Home summary',
    schema: {
      type: 'object',
      properties: {
        data: HOME_SUMMARY_SCHEMA as any,
        meta: { type: 'object', properties: { timestamp: { type: 'string', format: 'date-time' } } },
      },
    },
  })
  async getSummary(@CurrentUser() user: RequestUser | AuthenticatedUser): Promise<HomeSummary> {
    // With `@Auth()` and no permission guard only `request.user` (the JWT user, with
    // `userRoles`) is set; `request.requestUser` is not. Build the simple user then.
    const requestUser: RequestUser = 'permissions' in user ? user : toRequestUser(user);
    return this.homeService.getSummary(requestUser);
  }
}
