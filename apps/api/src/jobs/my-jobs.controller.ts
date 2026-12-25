import { Controller, Get } from '@nestjs/common';
import { ApiOperation } from '@nestjs/swagger';
import { Auth } from '../auth/decorators/auth.decorator';
import { CurrentUser } from '../auth/decorators/current-user.decorator';
import { AuthenticatedUser, RequestUser, toRequestUser } from '../auth/interfaces/authenticated-user.interface';
import { ApiTag } from '../openapi/api-tags';
import { ApiData } from '../openapi/response-schema';
import { MyJobsSchema } from './my-jobs.responses';
import { MyJobsService, type MyJobs } from './my-jobs.service';

@ApiTag('JOBS')
@Controller('jobs')
export class MyJobsController {
  constructor(private readonly myJobs: MyJobsService) {}

  @Get('mine')
  @Auth()
  @ApiOperation({
    summary: 'List your background work',
    description:
      'The jobs the caller started that run now, and those that ended in the last 24 hours. A job type is listed only while the caller ' +
      'may read what it works on. An administrator sees their own jobs too, not those of others, and nobody sees scheduled or triggered ' +
      'check-ups. Answers of the Data Agent are not listed, and an ontology deletion that finished is gone with its ontology. A type ' +
      'that cannot be read is named in `unavailable`; the request still answers 200. Never returns a question, SQL, a value or a description.',
  })
  @ApiData(MyJobsSchema, { description: 'Your jobs' })
  async mine(@CurrentUser() user: RequestUser | AuthenticatedUser): Promise<MyJobs> {
    // As in the home summary: `@Auth()` without a permission sets only the JWT user
    return this.myJobs.list('permissions' in user ? user : toRequestUser(user));
  }
}
