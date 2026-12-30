import { Controller, Get, HttpException, HttpStatus, Query, Res } from '@nestjs/common';
import { ApiOperation, ApiQuery, ApiResponse } from '@nestjs/swagger';
import type { FastifyReply } from 'fastify';
import { Auth } from '../../auth/decorators/auth.decorator';
import { CurrentUser } from '../../auth/decorators/current-user.decorator';
import { PERMISSIONS } from '../../common/constants/roles.constants';
import { InMemoryRateLimiter } from '../../oauth/rate-limiter';
import { ApiTag } from '../../openapi/api-tags';
import { ApiData, ApiDownload } from '../../openapi/response-schema';
import { AccessReviewPageSchema } from '../access.responses';
import { AccessReviewExportQueryDto, AccessReviewQueryDto } from './access-review.dto';
import { ACCESS_EXPORT_CONTENT_TYPES, ACCESS_EXPORT_MAX, AccessReviewExportService } from './access-review-export.service';
import { AccessReviewService } from './access-review.service';

export const ACCESS_EXPORTS_PER_MINUTE = 10;

const FILTERS =
  '`q` is text in the name of an item and is never logged. `ownerId` is a user or `none` for the items without an owner. `subjectKind` and `subjectId` go together: ' +
  'with a person, the items they reach, also through a group or everyone (nothing for a disabled person, everything for an administrator); with a group, the items shared with it.';

@ApiTag('ACCESS_REVIEW')
@Controller('access/review')
export class AccessReviewController {
  readonly exportLimiter = new InMemoryRateLimiter(ACCESS_EXPORTS_PER_MINUTE, 60_000);

  constructor(
    private readonly reviews: AccessReviewService,
    private readonly exports: AccessReviewExportService,
  ) {}

  @Get()
  @Auth({ permissions: [PERMISSIONS.RBAC_MANAGE] })
  @ApiOperation({
    summary: 'List who can reach which item',
    description: `Ontologies, then semantic models, then connections, each by name. ${FILTERS}`,
  })
  @ApiQuery({ name: 'ownerId', required: false, type: String, description: 'A user id, or `none`' })
  @ApiData(AccessReviewPageSchema, { description: 'A page of items' })
  async review(@Query() query: AccessReviewQueryDto) {
    return this.reviews.review(query);
  }

  @Get('export')
  @Auth({ permissions: [PERMISSIONS.RBAC_MANAGE] })
  @ApiOperation({
    summary: 'Download who can reach which item as CSV or Excel',
    description:
      'One row for each way each active person got to each item: `owner`, `person`, `group` or `everyone`, with the level. Administrators are left out. ' +
      `${FILTERS} With one of them the file holds only the rows of that person or group; for an administrator, one row per item with \`administrator\`. ` +
      `At most ${ACCESS_EXPORT_MAX} rows, in the order of the list. Text is never a formula. Sent as an attachment, not in the { data } envelope. ` +
      `${ACCESS_EXPORTS_PER_MINUTE} exports per person per minute. Audited as access.review_exported.`,
  })
  @ApiQuery({ name: 'ownerId', required: false, type: String, description: 'A user id, or `none`' })
  @ApiDownload(
    { [ACCESS_EXPORT_CONTENT_TYPES.csv.split(';')[0]]: null, [ACCESS_EXPORT_CONTENT_TYPES.xlsx]: 'binary' },
    {
      description: 'The file',
      headers: {
        'X-Access-Count': { description: 'Rows in the file', schema: { type: 'integer' } },
        'X-Access-Total': { description: 'Rows that matched', schema: { type: 'integer' } },
        'X-Access-Truncated': { description: 'true when more rows matched than the file holds', schema: { type: 'string' } },
      },
    },
  )
  @ApiResponse({ status: 429, description: 'Too many exports (TOO_MANY_REQUESTS); Retry-After says when to try again' })
  async export(@Query() query: AccessReviewExportQueryDto, @CurrentUser('id') userId: string, @Res() res: FastifyReply) {
    const limit = this.exportLimiter.hit(userId);
    if (!limit.allowed) {
      res.header('Retry-After', String(limit.retryAfterSeconds));
      throw new HttpException({ code: 'TOO_MANY_REQUESTS', message: 'Too many exports; try again later' }, HttpStatus.TOO_MANY_REQUESTS);
    }
    const file = await this.exports.export(userId, query);
    return res
      .status(200)
      .header('Content-Type', file.contentType)
      .header('Content-Disposition', `attachment; filename="${file.filename}"`)
      .header('Cache-Control', 'no-store')
      .header('X-Access-Count', String(file.count))
      .header('X-Access-Total', String(file.total))
      .header('X-Access-Truncated', String(file.truncated))
      .send(file.body);
  }
}
