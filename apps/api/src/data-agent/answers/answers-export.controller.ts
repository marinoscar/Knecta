import { Controller, Get, Param, Query, Res } from '@nestjs/common';
import { ApiOperation, ApiParam, ApiQuery, ApiResponse } from '@nestjs/swagger';
import type { FastifyReply } from 'fastify';

import { Auth } from '../../auth/decorators/auth.decorator';
import { CurrentUser } from '../../auth/decorators/current-user.decorator';
import { PERMISSIONS } from '../../common/constants/roles.constants';
import { ParseUUIDPipe } from '../../common/pipes/parse-uuid.pipe';
import { ApiTag } from '../../openapi/api-tags';
import { ApiDownload } from '../../openapi/response-schema';
import { ApiDiagnosticsFilters } from '../diagnostics/admin-diagnostics.controller';
import { DiagnosticsEnabledGuard } from '../diagnostics/diagnostics-enabled.guard';
import { countDiagnosticsDownload, setDiagnosticsFileHeaders } from '../diagnostics/diagnostics-http';
import { ADMIN_DIAGNOSTICS_EXPORT_RATE_LIMIT, DiagnosticsExportLimiter } from '../diagnostics/export-limiter';
import { ANSWERS_EXPORT_CONTENT_TYPES, ANSWERS_EXPORT_MAX } from './answers-export';
import { AnswersService, type AnswersExport } from './answers.service';
import {
  ANSWERS_EXPORT_FORMATS,
  ANSWERS_SAVABLE,
  ANSWERS_VERIFIED,
  AllAnswersExportQueryDto,
  AnswersExportQueryDto,
} from './dto/answers-query.dto';

const FILE_NOTE =
  'One row per answer, newest first: when, who asked (their name, else the user id, never an email), the question, follow-up, mode, outcome, ' +
  'rating, reason, review requested, verified, provider, model name, model at the provider, tokens, duration in seconds, model calls, signals, chat and message id. ' +
  'No comment, SQL, answer text or cost. A value that was not recorded is an empty cell. ' +
  'format xlsx (default) or csv (UTF-8 with a byte order mark). Text is never read as a formula. ' +
  'In xlsx a question longer than an Excel cell holds (32,767 characters) is cut with a note. ' +
  'Benchmark trial chats are excluded. ' +
  'Answers older than dataAgent.diagnostics.retentionDays (0: no limit) are left out, except those a review keeps (keepTraces). ' +
  `At most ${ANSWERS_EXPORT_MAX} answers per file: when more match, X-Answers-Truncated is true. ` +
  `404 while dataAgent.diagnostics.enabled is off. ${ADMIN_DIAGNOSTICS_EXPORT_RATE_LIMIT} downloads per user per minute, counted together with the diagnostics export. ` +
  'Audited as data_agent.answers_exported (scope, ontology id, filters, format, count and truncated).';

/** The file and its headers, the same on both routes. */
const ApiAnswersFile = () =>
  ApiDownload(
    { [ANSWERS_EXPORT_CONTENT_TYPES.xlsx]: 'binary', 'text/csv': null },
    {
      description: 'The file',
      headers: {
        'X-Answers-Count': { description: 'Answers in the file', schema: { type: 'integer' } },
        'X-Answers-Total': { description: 'Answers that match the filters', schema: { type: 'integer' } },
        'X-Answers-Truncated': { description: 'true when more answers match than the file holds', schema: { type: 'string' } },
      },
    },
  );

/**
 * The answers as a spreadsheet (ANS.3, #974; docs/specs/ANSWERS.md), of one
 * ontology or of every one, for an administrator. Not reachable through MCP.
 *
 * `DataAgentModule` lists this controller before `AnswersController`, so that
 * `answers/export` is matched before `answers/:messageId`.
 */
@ApiTag('ANSWERS')
@Controller()
export class AnswersExportController {
  constructor(
    private readonly service: AnswersService,
    private readonly limiter: DiagnosticsExportLimiter,
  ) {}

  @Get('ontologies/:id/answers/export')
  @Auth({ permissions: [PERMISSIONS.DATA_AGENT_DIAGNOSTICS], guards: [DiagnosticsEnabledGuard], access: { type: 'ontology', level: 'use', param: 'id' } })
  @ApiOperation({
    summary: 'Download the answers on an ontology as a spreadsheet',
    description: `The answers that match the filters of the list, as an attachment. ${FILE_NOTE}`,
  })
  @ApiParam({ name: 'id', type: String, format: 'uuid' })
  @ApiQuery({ name: 'format', required: false, enum: ANSWERS_EXPORT_FORMATS })
  @ApiDiagnosticsFilters()
  @ApiQuery({ name: 'verified', required: false, enum: ANSWERS_VERIFIED })
  @ApiQuery({ name: 'savable', required: false, enum: ANSWERS_SAVABLE })
  @ApiQuery({ name: 'model', required: false, type: String, description: 'The display name (`modelName`) or the name at the provider (`model`), exactly' })
  @ApiAnswersFile()
  @ApiResponse({ status: 400, description: 'The format or a filter is not valid' })
  @ApiResponse({ status: 403, description: 'Missing data_agent:diagnostics' })
  @ApiResponse({ status: 404, description: 'Ontology not found, or Answers is switched off' })
  @ApiResponse({ status: 429, description: 'Too many downloads (TOO_MANY_REQUESTS); Retry-After says when to try again' })
  async exportOntology(
    @Param('id', ParseUUIDPipe) id: string,
    @Query() query: AnswersExportQueryDto,
    @CurrentUser('id') userId: string,
    @Res() res: FastifyReply,
  ) {
    await countDiagnosticsDownload(this.limiter, userId, res);
    return this.send(res, await this.service.export(id, userId, query));
  }

  @Get('data-agent/answers/export')
  @Auth({ permissions: [PERMISSIONS.DATA_AGENT_DIAGNOSTICS], guards: [DiagnosticsEnabledGuard] })
  @ApiOperation({
    summary: 'Download the answers of every ontology as a spreadsheet',
    description:
      'The answers created from `from` (inclusive) to `to` (exclusive), as an attachment with the extra columns ontology_id and ontology. ' +
      `An ontology that is being deleted is left out. ${FILE_NOTE}`,
  })
  @ApiQuery({ name: 'format', required: false, enum: ANSWERS_EXPORT_FORMATS })
  @ApiQuery({ name: 'from', required: false, type: String, format: 'date-time' })
  @ApiQuery({ name: 'to', required: false, type: String, format: 'date-time' })
  @ApiAnswersFile()
  @ApiResponse({ status: 400, description: 'The format or a time is not valid' })
  @ApiResponse({ status: 403, description: 'Missing data_agent:diagnostics' })
  @ApiResponse({ status: 404, description: 'Answers is switched off' })
  @ApiResponse({ status: 429, description: 'Too many downloads (TOO_MANY_REQUESTS); Retry-After says when to try again' })
  async exportAll(@Query() query: AllAnswersExportQueryDto, @CurrentUser('id') userId: string, @Res() res: FastifyReply) {
    await countDiagnosticsDownload(this.limiter, userId, res);
    return this.send(res, await this.service.export(null, userId, query));
  }

  private send(res: FastifyReply, file: AnswersExport) {
    return setDiagnosticsFileHeaders(res, file)
      .header('X-Answers-Count', String(file.count))
      .header('X-Answers-Total', String(file.total))
      .header('X-Answers-Truncated', String(file.truncated))
      .send(file.body);
  }
}
