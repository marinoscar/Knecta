import { Controller, Get } from '@nestjs/common';
import { ApiOperation } from '@nestjs/swagger';
import { Auth } from '../auth/decorators/auth.decorator';
import { PERMISSIONS } from '../common/constants/roles.constants';
import { AboutService } from './about.service';
import { AboutInfo } from './about.types';
import { ApiTag } from '../openapi/api-tags';
import { ApiData } from '../openapi/response-schema';
import { AboutInfoSchema } from './about.responses';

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
  @ApiData(AboutInfoSchema, { description: 'About information' })
  async getAbout(): Promise<AboutInfo> {
    return this.aboutService.getAbout();
  }
}
