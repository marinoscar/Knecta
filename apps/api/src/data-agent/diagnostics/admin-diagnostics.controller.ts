import { Readable } from 'stream';
import { Controller, Get, Param, Query, Res } from '@nestjs/common';
import { ApiOperation, ApiParam, ApiQuery, ApiResponse } from '@nestjs/swagger';
import type { FastifyReply } from 'fastify';

import { Auth } from '../../auth/decorators/auth.decorator';
import { CurrentUser } from '../../auth/decorators/current-user.decorator';
import { PERMISSIONS } from '../../common/constants/roles.constants';
import { ParseUUIDPipe } from '../../common/pipes/parse-uuid.pipe';
import { RateLimiter } from '../../oauth/rate-limiter';
import { AdminDiagnosticsService, ADMIN_DIAGNOSTICS_EXPORT_MAX } from './admin-diagnostics.service';
import { DiagnosticsEnabledGuard } from './diagnostics-enabled.guard';
import {
  countDiagnosticsDownload,
  DIAGNOSTICS_LEVEL_NOTE,
  sendDiagnosticsFile,
  setDiagnosticsFileHeaders,
} from './diagnostics-http';
import { ADMIN_DIAGNOSTICS_EXPORT_RATE_LIMIT, ADMIN_DIAGNOSTICS_RATE_WINDOW_MS, DiagnosticsExportLimiter } from './export-limiter';
import { DIAGNOSTIC_BUNDLE_LEVELS } from './bundle.types';
import { DIAGNOSTIC_MODES, DIAGNOSTIC_OUTCOMES } from './outcome';
import { DIAGNOSTIC_SIGNAL_CODES } from './types';
import { MESSAGE_DIAGNOSTICS_FORMATS } from './dto/diagnostics-query.dto';
import {
  ADMIN_DIAGNOSTICS_EXPORT_FORMATS,
  ADMIN_DIAGNOSTICS_MAX_PAGE_SIZE,
  ADMIN_DIAGNOSTICS_PAGE_SIZE,
  ADMIN_DIAGNOSTICS_RATINGS,
  AdminDiagnosticsExportQueryDto,
  AdminDiagnosticsListQueryDto,
  AdminMessageDiagnosticsQueryDto,
} from './dto/admin-diagnostics-query.dto';
import { ApiTag } from '../../openapi/api-tags';
import { ApiData, ApiDownload } from '../../openapi/response-schema';
import { DiagnosticBundleComponent, DiagnosticsSummaryPageSchema } from './diagnostics.responses';


/** Single-bundle downloads per user per minute (the figure of the owner routes, counted separately). */
export const ADMIN_DIAGNOSTICS_VIEW_RATE_LIMIT = 20;

const FILTERS_NOTE =
  'Filters: from (inclusive) and to (exclusive), ISO 8601 with a time zone, on the time the answer was created; ' +
  'outcome; mode; rating (none: no feedback); signal (a diagnostic signal code); userId (the owner of the chat).';

/** The filter parameters shared by the list and the export. */
export function ApiDiagnosticsFilters(): MethodDecorator {
  const decorators = [
    ApiQuery({ name: 'from', required: false, type: String, format: 'date-time' }),
    ApiQuery({ name: 'to', required: false, type: String, format: 'date-time' }),
    ApiQuery({ name: 'outcome', required: false, enum: DIAGNOSTIC_OUTCOMES }),
    ApiQuery({ name: 'mode', required: false, enum: DIAGNOSTIC_MODES }),
    ApiQuery({ name: 'rating', required: false, enum: ADMIN_DIAGNOSTICS_RATINGS }),
    ApiQuery({ name: 'signal', required: false, enum: DIAGNOSTIC_SIGNAL_CODES }),
    ApiQuery({ name: 'userId', required: false, type: String, format: 'uuid' }),
  ];
  return (target, key, descriptor) => {
    for (const decorate of decorators) decorate(target, key, descriptor);
  };
}

/**
 * Every user's diagnostics on one ontology, for an administrator (DIAG.4,
 * #518; epic #514). All three routes need `data_agent:diagnostics` (a web
 * session or a personal access token), answer 404 while
 * `dataAgent.diagnostics.enabled` is off and never show a benchmark trial
 * chat. Not reachable through MCP.
 *
 * `export` is declared before `:messageId` so that the static path is the one
 * matched (the router also prefers a static segment over a parameter).
 */
@ApiTag('DIAGNOSTICS')
@Controller('ontologies/:id/diagnostics')
export class AdminDiagnosticsController {
  /** 20 single-bundle downloads per user per minute. */
  readonly viewLimiter = new RateLimiter('diagnostics.admin-view', ADMIN_DIAGNOSTICS_VIEW_RATE_LIMIT, ADMIN_DIAGNOSTICS_RATE_WINDOW_MS);

  constructor(
    private readonly service: AdminDiagnosticsService,
    /** 10 exports per user per minute, together with the Answers downloads. */
    readonly exportLimiter: DiagnosticsExportLimiter,
  ) {}

  @Get()
  @Auth({ permissions: [PERMISSIONS.DATA_AGENT_DIAGNOSTICS], guards: [DiagnosticsEnabledGuard], access: { type: 'ontology', level: 'use', param: 'id' } })
  @ApiOperation({
    summary: 'List the diagnostics of every answer on an ontology',
    description:
      'Summaries of the finished assistant messages of the ontology\'s chats, newest first: message, chat and user id, time, mode, ' +
      'outcome, status, tier, duration, LLM calls, cost (only where the answer recorded it), rating, review requested and signal codes. ' +
      'No question, SQL, prompt, answer or other free text. Benchmark trial chats are excluded. ' +
      `${FILTERS_NOTE} ${ADMIN_DIAGNOSTICS_PAGE_SIZE} per page, at most ${ADMIN_DIAGNOSTICS_MAX_PAGE_SIZE}. ` +
      '404 while dataAgent.diagnostics.enabled is off. Not audited.',
  })
  @ApiParam({ name: 'id', type: String, format: 'uuid' })
  @ApiDiagnosticsFilters()
  @ApiQuery({ name: 'page', required: false, type: Number })
  @ApiQuery({ name: 'pageSize', required: false, type: Number })
  @ApiData(DiagnosticsSummaryPageSchema, { description: '{ items, total, page, pageSize, totalPages }' })
  @ApiResponse({ status: 400, description: 'A filter or page value is not valid' })
  @ApiResponse({ status: 403, description: 'Missing data_agent:diagnostics' })
  @ApiResponse({ status: 404, description: 'Ontology not found, or diagnostics are switched off' })
  async list(@Param('id', ParseUUIDPipe) id: string, @Query() query: AdminDiagnosticsListQueryDto) {
    return this.service.list(id, query as any);
  }

  @Get('export')
  @Auth({ permissions: [PERMISSIONS.DATA_AGENT_DIAGNOSTICS], guards: [DiagnosticsEnabledGuard], access: { type: 'ontology', level: 'use', param: 'id' } })
  @ApiOperation({
    summary: 'Export the diagnostics of the answers on an ontology',
    description:
      'The diagnostic bundles of the matching answers, newest first, streamed as an attachment: format jsonl (default; one bundle per ' +
      'line, application/x-ndjson) or md (the bundles separated by a rule). ' +
      `${DIAGNOSTICS_LEVEL_NOTE} ${FILTERS_NOTE} ` +
      `At most ${ADMIN_DIAGNOSTICS_EXPORT_MAX} answers per request: when more match, X-Diagnostics-Truncated is true. ` +
      'X-Diagnostics-Count is the number of answers selected for the file and X-Diagnostics-Total the number that match. ' +
      'Benchmark trial chats are excluded. The file name holds the ontology id and the level only. ' +
      `404 while dataAgent.diagnostics.enabled is off. ${ADMIN_DIAGNOSTICS_EXPORT_RATE_LIMIT} exports per user per minute. ` +
      'Audited as data_agent.diagnostics_exported (scope ontology, ids, level, format, count, truncated and the filters).',
  })
  @ApiParam({ name: 'id', type: String, format: 'uuid' })
  @ApiDiagnosticsFilters()
  @ApiQuery({ name: 'format', required: false, enum: ADMIN_DIAGNOSTICS_EXPORT_FORMATS })
  @ApiQuery({ name: 'level', required: false, enum: DIAGNOSTIC_BUNDLE_LEVELS })
  @ApiDownload({ 'application/x-ndjson': null, 'text/markdown': null }, { description: 'The file',
    headers: {
      'X-Diagnostics-Truncated': { description: 'true when more answers match than the file holds', schema: { type: 'string' } },
      'X-Diagnostics-Count': { description: 'Answers selected for the file', schema: { type: 'integer' } },
      'X-Diagnostics-Total': { description: 'Answers that match the filters', schema: { type: 'integer' } },
    } })
  @ApiResponse({ status: 400, description: 'A filter, format or level is not valid' })
  @ApiResponse({ status: 403, description: 'Missing data_agent:diagnostics' })
  @ApiResponse({ status: 404, description: 'Ontology not found, or diagnostics are switched off' })
  @ApiResponse({ status: 429, description: 'Too many exports (TOO_MANY_REQUESTS); Retry-After says when to try again' })
  async export(
    @Param('id', ParseUUIDPipe) id: string,
    @Query() query: AdminDiagnosticsExportQueryDto,
    @CurrentUser('id') userId: string,
    @Res() res: FastifyReply,
  ) {
    await countDiagnosticsDownload(this.exportLimiter, userId, res);
    const file = await this.service.export(id, userId, query as any);
    return setDiagnosticsFileHeaders(res, file)
      .header('X-Diagnostics-Truncated', String(file.truncated))
      .header('X-Diagnostics-Count', String(file.count))
      .header('X-Diagnostics-Total', String(file.total))
      .send(Readable.from(file.chunks, { objectMode: false }));
  }

  @Get(':messageId')
  @Auth({ permissions: [PERMISSIONS.DATA_AGENT_DIAGNOSTICS], guards: [DiagnosticsEnabledGuard], access: { type: 'ontology', level: 'use', param: 'id' } })
  @ApiOperation({
    summary: 'Download the diagnostics of any answer on an ontology',
    description:
      'The diagnostic bundle of one assistant message, whoever owns the chat. format json (default) or md. ' +
      `${DIAGNOSTICS_LEVEL_NOTE} Sent as an attachment, not in the { data } envelope; the file name holds ids only. ` +
      '404 for a message that is not an assistant message of a chat of this ontology, a benchmark trial chat, ' +
      `and while dataAgent.diagnostics.enabled is off. ${ADMIN_DIAGNOSTICS_VIEW_RATE_LIMIT} downloads per user per minute. ` +
      'Audited as data_agent.diagnostics_viewed (ids, level and format only).',
  })
  @ApiParam({ name: 'id', type: String, format: 'uuid' })
  @ApiParam({ name: 'messageId', type: String, format: 'uuid' })
  @ApiQuery({ name: 'format', required: false, enum: MESSAGE_DIAGNOSTICS_FORMATS })
  @ApiQuery({ name: 'level', required: false, enum: DIAGNOSTIC_BUNDLE_LEVELS })
  @ApiDownload({ 'application/json': DiagnosticBundleComponent, 'text/markdown': null }, { description: 'The file' })
  @ApiResponse({ status: 400, description: 'Unknown format or level' })
  @ApiResponse({ status: 403, description: 'Missing data_agent:diagnostics' })
  @ApiResponse({ status: 404, description: 'Ontology or message not found, or diagnostics are switched off' })
  @ApiResponse({ status: 429, description: 'Too many downloads (TOO_MANY_REQUESTS); Retry-After says when to try again' })
  async messageDiagnostics(
    @Param('id', ParseUUIDPipe) id: string,
    @Param('messageId', ParseUUIDPipe) messageId: string,
    @Query() query: AdminMessageDiagnosticsQueryDto,
    @CurrentUser('id') userId: string,
    @Res() res: FastifyReply,
  ) {
    await countDiagnosticsDownload(this.viewLimiter, userId, res);
    const file = await this.service.exportMessage(id, messageId, userId, query.format, query.level);
    return sendDiagnosticsFile(res, file);
  }
}
