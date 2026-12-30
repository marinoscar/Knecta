import { Controller, Get, Param, Query, Res } from '@nestjs/common';
import { ApiOperation, ApiParam, ApiQuery, ApiResponse } from '@nestjs/swagger';
import type { FastifyReply } from 'fastify';
import { Readable } from 'stream';

import { Auth } from '../../auth/decorators/auth.decorator';
import { CurrentUser } from '../../auth/decorators/current-user.decorator';
import { PERMISSIONS } from '../../common/constants/roles.constants';
import { ParseUUIDPipe } from '../../common/pipes/parse-uuid.pipe';
import { RateLimiter } from '../../oauth/rate-limiter';
import { ApiTag } from '../../openapi/api-tags';
import { ApiData, ApiDownload } from '../../openapi/response-schema';
import { DiagnosticsEnabledGuard } from '../diagnostics/diagnostics-enabled.guard';
import { countDiagnosticsDownload, setDiagnosticsFileHeaders } from '../diagnostics/diagnostics-http';
import { AnswerUsageService, UNUSED_FIELDS_MAX } from './answer-usage.service';
import {
  GROUP_SORTS,
  GROUP_STATUSES,
  USAGE_DEFAULT_DAYS,
  USAGE_EXPORT_FORMATS,
  USAGE_MAX_PAGE_SIZE,
  USAGE_PAGE_SIZE,
  UsageElementsQueryDto,
  UsageExportQueryDto,
  UsagePatternsQueryDto,
  UsageSummaryQueryDto,
} from './dto/usage-query.dto';
import { ELEMENT_KINDS } from './usage-codes';
import { UsageEnabledGuard } from './usage-enabled.guard';
import { USAGE_EXPORT_MAX } from './usage-export';
import { QuestionGroupPageSchema, UsageElementPageSchema, UsageSummarySchema } from './usage.responses';

/** Reads of one route per user per minute. */
export const USAGE_READ_RATE_LIMIT = 30;
/** Downloads per user per minute. */
export const USAGE_EXPORT_RATE_LIMIT = 10;
const RATE_WINDOW_MS = 60 * 1000;

const TOO_MANY = 'Too many requests for question usage; try again later';
const PERIOD_NOTE =
  'Period: `from` (inclusive) and `to` (exclusive), ISO 8601 with a time zone, on the time of the answer. ' +
  `Without \`to\` it ends now, without \`from\` it starts ${USAGE_DEFAULT_DAYS} days before its end. The Answers history does not cut it. ` +
  'Benchmark trial chats are never recorded. 404 while dataAgent.diagnostics.enabled or dataAgent.usage.enabled is off. ';
const readNote = (audit: string) => `${USAGE_READ_RATE_LIMIT} per user per minute. ${audit}`;
const PAGE_NOTE = `${USAGE_PAGE_SIZE} per page, at most ${USAGE_MAX_PAGE_SIZE}. `;

/**
 * What people ask on an ontology and what the answers used (QU.5, #1056;
 * docs/specs/QUESTION-USAGE.md), for an administrator. Not reachable through
 * MCP. `DataAgentModule` lists it before `AnswersController`, so that
 * `answers/usage` is not taken for a message id.
 */
@ApiTag('ANSWERS')
@ApiParam({ name: 'id', type: String, format: 'uuid' })
@ApiQuery({ name: 'from', required: false, type: String, format: 'date-time' })
@ApiQuery({ name: 'to', required: false, type: String, format: 'date-time' })
@ApiResponse({ status: 400, description: 'A query value is not valid' })
@ApiResponse({ status: 403, description: 'Missing data_agent:diagnostics' })
@ApiResponse({ status: 404, description: 'Ontology not found, or question usage or Answers is switched off' })
@ApiResponse({ status: 429, description: 'Too many requests (TOO_MANY_REQUESTS); Retry-After says when to try again' })
@Controller('ontologies/:id/answers/usage')
export class AnswerUsageController {
  readonly summaryLimiter = new RateLimiter('usage.summary', USAGE_READ_RATE_LIMIT, RATE_WINDOW_MS);
  readonly patternsLimiter = new RateLimiter('usage.patterns', USAGE_READ_RATE_LIMIT, RATE_WINDOW_MS);
  readonly elementsLimiter = new RateLimiter('usage.elements', USAGE_READ_RATE_LIMIT, RATE_WINDOW_MS);
  readonly exportLimiter = new RateLimiter('usage.export', USAGE_EXPORT_RATE_LIMIT, RATE_WINDOW_MS);

  constructor(private readonly service: AnswerUsageService) {}

  @Get('summary')
  @Auth({ permissions: [PERMISSIONS.DATA_AGENT_DIAGNOSTICS], guards: [DiagnosticsEnabledGuard, UsageEnabledGuard], access: { type: 'ontology', level: 'use', param: 'id' } })
  @ApiOperation({
    summary: 'Count the questions asked on an ontology',
    description:
      'How many answers repeat a question, how many are described in full by the semantic model and why others are not, ' +
      'how close they are to a verified query, and tokens and duration by tier. ' +
      PERIOD_NOTE +
      readNote('Not audited.'),
  })
  @ApiData(UsageSummarySchema, { description: 'The counts' })
  async summary(
    @Param('id', ParseUUIDPipe) id: string,
    @Query() query: UsageSummaryQueryDto,
    @CurrentUser('id') userId: string,
    @Res({ passthrough: true }) res: FastifyReply,
  ) {
    await countDiagnosticsDownload(this.summaryLimiter, userId, res, TOO_MANY);
    return this.service.summary(id, query);
  }

  @Get('patterns')
  @Auth({ permissions: [PERMISSIONS.DATA_AGENT_DIAGNOSTICS], guards: [DiagnosticsEnabledGuard, UsageEnabledGuard], access: { type: 'ontology', level: 'use', param: 'id' } })
  @ApiOperation({
    summary: 'List the questions asked on an ontology, the same ones grouped',
    description:
      'Answers that computed the same are one group, whatever the wording, the dates or the filter values. An answer without a pattern key is in no group. ' +
      'Sort (descending): answers (default), people, or tokens (the total of the group). ' +
      'example is the latest answer that still exists and is inside the Answers history (dataAgent.diagnostics.retentionDays, or kept by a review). ' +
      PAGE_NOTE +
      PERIOD_NOTE +
      readNote('Audited as data_agent.question_groups_listed (ontology id, filters, sort, page and counts).'),
  })
  @ApiQuery({ name: 'status', required: false, enum: GROUP_STATUSES })
  @ApiQuery({ name: 'sort', required: false, enum: GROUP_SORTS })
  @ApiQuery({ name: 'page', required: false, type: Number })
  @ApiQuery({ name: 'pageSize', required: false, type: Number })
  @ApiData(QuestionGroupPageSchema, { description: 'The groups' })
  async patterns(
    @Param('id', ParseUUIDPipe) id: string,
    @Query() query: UsagePatternsQueryDto,
    @CurrentUser('id') userId: string,
    @Res({ passthrough: true }) res: FastifyReply,
  ) {
    await countDiagnosticsDownload(this.patternsLimiter, userId, res, TOO_MANY);
    return this.service.patterns(id, userId, query);
  }

  @Get('elements')
  @Auth({ permissions: [PERMISSIONS.DATA_AGENT_DIAGNOSTICS], guards: [DiagnosticsEnabledGuard, UsageEnabledGuard], access: { type: 'ontology', level: 'use', param: 'id' } })
  @ApiOperation({
    summary: 'List what the answers on an ontology used, or never used',
    description:
      'used=true (default): one row per name and role, most answers first. used=false: the names in the current model that no answer of the period used, in any role; ' +
      `for fields the first ${UNUSED_FIELDS_MAX} by name (\`truncated\`). modelTotal and usedInModel are null, and the list of unused names is empty, when the model cannot be read. ` +
      'A field whose use is not recorded (a calculated one, or a second field on the same column) is in neither count nor list: `untracked` says how many there are. ' +
      PAGE_NOTE +
      PERIOD_NOTE +
      readNote('Not audited.'),
  })
  @ApiQuery({ name: 'kind', required: true, enum: ELEMENT_KINDS })
  @ApiQuery({ name: 'used', required: false, enum: ['true', 'false'] })
  @ApiQuery({ name: 'page', required: false, type: Number })
  @ApiQuery({ name: 'pageSize', required: false, type: Number })
  @ApiData(UsageElementPageSchema, { description: 'The elements' })
  async elements(
    @Param('id', ParseUUIDPipe) id: string,
    @Query() query: UsageElementsQueryDto,
    @CurrentUser('id') userId: string,
    @Res({ passthrough: true }) res: FastifyReply,
  ) {
    await countDiagnosticsDownload(this.elementsLimiter, userId, res, TOO_MANY);
    return this.service.elements(id, query);
  }

  @Get('export')
  @Auth({ permissions: [PERMISSIONS.DATA_AGENT_DIAGNOSTICS], guards: [DiagnosticsEnabledGuard, UsageEnabledGuard], access: { type: 'ontology', level: 'use', param: 'id' } })
  @ApiOperation({
    summary: 'Download the usage records of the answers on an ontology',
    description:
      'One row per answer, newest first, as an attachment: ids, codes, names of model elements, hashes, counts and times. No question, SQL, value, name of a person or email. ' +
      'format csv (default; UTF-8 with a byte order mark, text is never read as a formula) or jsonl. `pattern` is JSON text. ' +
      `At most ${USAGE_EXPORT_MAX} rows: when more match, X-Usage-Truncated is true. ` +
      PERIOD_NOTE +
      `${USAGE_EXPORT_RATE_LIMIT} downloads per user per minute. Audited as data_agent.usage_exported (ontology id, format, period, count and truncated).`,
  })
  @ApiQuery({ name: 'format', required: false, enum: USAGE_EXPORT_FORMATS })
  @ApiDownload(
    { 'text/csv': null, 'application/x-ndjson': null },
    {
      description: 'The file',
      headers: { 'X-Usage-Truncated': { description: 'true when more answers match than the file holds', schema: { type: 'string' } } },
    },
  )
  async export(
    @Param('id', ParseUUIDPipe) id: string,
    @Query() query: UsageExportQueryDto,
    @CurrentUser('id') userId: string,
    @Res() res: FastifyReply,
  ) {
    await countDiagnosticsDownload(this.exportLimiter, userId, res, TOO_MANY);
    const file = await this.service.export(id, userId, query);
    return setDiagnosticsFileHeaders(res, file)
      .header('X-Usage-Truncated', String(file.truncated))
      .send(Readable.from(file.chunks, { objectMode: false }));
  }
}
