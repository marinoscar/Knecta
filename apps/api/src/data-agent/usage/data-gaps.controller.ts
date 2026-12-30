import { applyDecorators, Controller, Get, Param, Query, Res } from '@nestjs/common';
import { ApiOperation, ApiParam, ApiQuery, ApiResponse } from '@nestjs/swagger';
import type { FastifyReply } from 'fastify';

import { Auth } from '../../auth/decorators/auth.decorator';
import { CurrentUser } from '../../auth/decorators/current-user.decorator';
import { PERMISSIONS } from '../../common/constants/roles.constants';
import { ParseUUIDPipe } from '../../common/pipes/parse-uuid.pipe';
import { RateLimiter } from '../../oauth/rate-limiter';
import { ApiTag } from '../../openapi/api-tags';
import { ApiData, ApiDownload } from '../../openapi/response-schema';
import { ANSWERS_EXPORT_CONTENT_TYPES } from '../answers/answers-export';
import { countDiagnosticsDownload, setDiagnosticsFileHeaders } from '../diagnostics/diagnostics-http';
import { USAGE_EXPORT_RATE_LIMIT, USAGE_READ_RATE_LIMIT } from './answer-usage.controller';
import { DATA_GAPS_EXPORT_MAX, DataGapsListService } from './data-gaps.service';
import {
  DATA_GAP_FORMATS,
  DATA_GAP_SORTS,
  DATA_GAPS_MAX_PAGE_SIZE,
  DATA_GAPS_PAGE_SIZE,
  DataGapsExportQueryDto,
  DataGapsQueryDto,
} from './dto/data-gaps.dto';
import { USAGE_DEFAULT_DAYS } from './dto/usage-query.dto';
import { MISSING_KINDS } from './usage-codes';
import { DataGapPageSchema } from './usage.responses';

const RATE_WINDOW_MS = 60 * 1000;
const TOO_MANY = 'Too many requests for data gaps; try again later';

const LIST_NOTE =
  'Concepts, attributes and relationships of the business model whose mapping status is `none`, with how many questions needed each, how many people asked and when last. ' +
  'An item leaves the list as soon as data is mapped to it. No question, SQL, value or person is returned. ' +
  'Items nobody asked for come last, except with sort=name. `domain=Unassigned` keeps the items of concepts without a domain. ' +
  `Period of the counts: \`from\` (inclusive) and \`to\` (exclusive), ISO 8601 with a time zone. Without \`to\` it ends now, without \`from\` it starts ${USAGE_DEFAULT_DAYS} days before its end. ` +
  'Benchmark trial chats are never counted. ' +
  'The counts are null, not 0, when they are not recorded: `usage_off` (dataAgent.usage.enabled is off) or `nothing_recorded` (no answer of the ontology has a record that says what was missing). ';

const ApiGapsFilters = () =>
  applyDecorators(
    ApiQuery({ name: 'from', required: false, type: String, format: 'date-time' }),
    ApiQuery({ name: 'to', required: false, type: String, format: 'date-time' }),
    ApiQuery({ name: 'domain', required: false, type: String }),
    ApiQuery({ name: 'kind', required: false, enum: MISSING_KINDS }),
    ApiQuery({ name: 'sort', required: false, enum: DATA_GAP_SORTS }),
  );

/**
 * What the business needs and the data does not have (BF.7, #1234;
 * docs/specs/QUESTION-USAGE.md, "Data gaps"), for everyone who can read the
 * ontology. Not reachable through MCP.
 */
@ApiTag('DATA_GAPS')
@ApiParam({ name: 'id', type: String, format: 'uuid' })
@ApiResponse({ status: 400, description: 'A query value is not valid' })
@ApiResponse({ status: 403, description: 'Missing ontologies:read' })
@ApiResponse({ status: 404, description: 'Ontology not found' })
@ApiResponse({ status: 429, description: 'Too many requests (TOO_MANY_REQUESTS); Retry-After says when to try again' })
@Controller('ontologies/:id/data-gaps')
export class DataGapsController {
  readonly listLimiter = new RateLimiter('data-gaps.list', USAGE_READ_RATE_LIMIT, RATE_WINDOW_MS);
  readonly exportLimiter = new RateLimiter('data-gaps.export', USAGE_EXPORT_RATE_LIMIT, RATE_WINDOW_MS);

  constructor(private readonly service: DataGapsListService) {}

  @Get()
  @Auth({ permissions: [PERMISSIONS.ONTOLOGIES_READ], access: { type: 'ontology', level: 'use', param: 'id' } })
  @ApiOperation({
    summary: 'List what the business model has and the data does not',
    description:
      LIST_NOTE +
      '`summary` and `domains` are of the whole ontology and period, whatever `domain` and `kind`. ' +
      '`summary.olderAnswersNotCounted` is true while the period has answers recorded before gaps were: a rebuild of the usage records counts what they missed. ' +
      `${DATA_GAPS_PAGE_SIZE} per page, at most ${DATA_GAPS_MAX_PAGE_SIZE}. ${USAGE_READ_RATE_LIMIT} per user per minute. Not audited.`,
  })
  @ApiGapsFilters()
  @ApiQuery({ name: 'page', required: false, type: Number })
  @ApiQuery({ name: 'pageSize', required: false, type: Number })
  @ApiData(DataGapPageSchema, { description: 'The items without data' })
  async list(
    @Param('id', ParseUUIDPipe) id: string,
    @Query() query: DataGapsQueryDto,
    @CurrentUser('id') userId: string,
    @Res({ passthrough: true }) res: FastifyReply,
  ) {
    await countDiagnosticsDownload(this.listLimiter, userId, res, TOO_MANY);
    return this.service.list(id, query);
  }

  @Get('export')
  @Auth({ permissions: [PERMISSIONS.ONTOLOGIES_READ], access: { type: 'ontology', level: 'use', param: 'id' } })
  @ApiOperation({
    summary: 'Download the data gaps of an ontology',
    description:
      LIST_NOTE +
      'One row per item that matches the filters, as an attachment: item, kind, concept, domain, questions, people, last_asked_at and name. A count that is not recorded is an empty cell. ' +
      'format csv (default; UTF-8 with a byte order mark) or xlsx. Text is never read as a formula. ' +
      `At most ${DATA_GAPS_EXPORT_MAX} rows: when more match, X-Data-Gaps-Truncated is true. ` +
      `${USAGE_EXPORT_RATE_LIMIT} downloads per user per minute. Audited as ontology.data_gaps_exported (ontology id, format, filters, count and truncated).`,
  })
  @ApiGapsFilters()
  @ApiQuery({ name: 'format', required: false, enum: DATA_GAP_FORMATS })
  @ApiDownload(
    { 'text/csv': null, [ANSWERS_EXPORT_CONTENT_TYPES.xlsx]: 'binary' },
    {
      description: 'The file',
      headers: {
        'X-Data-Gaps-Count': { description: 'Items in the file', schema: { type: 'integer' } },
        'X-Data-Gaps-Total': { description: 'Items that match the filters', schema: { type: 'integer' } },
        'X-Data-Gaps-Truncated': { description: 'true when more items match than the file holds', schema: { type: 'string' } },
      },
    },
  )
  async export(
    @Param('id', ParseUUIDPipe) id: string,
    @Query() query: DataGapsExportQueryDto,
    @CurrentUser('id') userId: string,
    @Res() res: FastifyReply,
  ) {
    await countDiagnosticsDownload(this.exportLimiter, userId, res, TOO_MANY);
    const file = await this.service.export(id, userId, query);
    return setDiagnosticsFileHeaders(res, file)
      .header('X-Data-Gaps-Count', String(file.count))
      .header('X-Data-Gaps-Total', String(file.total))
      .header('X-Data-Gaps-Truncated', String(file.truncated))
      .send(file.body);
  }
}
