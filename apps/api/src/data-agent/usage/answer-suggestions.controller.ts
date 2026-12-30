import { Controller, Delete, Get, HttpCode, HttpStatus, Param, Put, Query, Res } from '@nestjs/common';
import { ApiOperation, ApiParam, ApiQuery, ApiResponse } from '@nestjs/swagger';
import type { FastifyReply } from 'fastify';

import { Auth } from '../../auth/decorators/auth.decorator';
import { CurrentUser } from '../../auth/decorators/current-user.decorator';
import { PERMISSIONS } from '../../common/constants/roles.constants';
import { ParseUUIDPipe } from '../../common/pipes/parse-uuid.pipe';
import { RateLimiter } from '../../oauth/rate-limiter';
import { ApiTag } from '../../openapi/api-tags';
import { ApiData } from '../../openapi/response-schema';
import { DiagnosticsEnabledGuard } from '../diagnostics/diagnostics-enabled.guard';
import { countDiagnosticsDownload } from '../diagnostics/diagnostics-http';
import { AnswerSuggestionsService } from './answer-suggestions.service';
import {
  DismissedQueryDto,
  PatternKeyPipe,
  SUGGESTIONS_DEFAULT_DAYS,
  SUGGESTIONS_MAX_PAGE_SIZE,
  SUGGESTIONS_PAGE_SIZE,
  SuggestionsQueryDto,
} from './dto/suggestions.dto';
import { UsageEnabledGuard } from './usage-enabled.guard';
import { DismissedSuggestionPageSchema, QuerySuggestionPageSchema } from './usage.responses';

/** Requests of one route per user per minute. */
export const SUGGESTIONS_RATE_LIMIT = 30;
const RATE_WINDOW_MS = 60 * 1000;

const TOO_MANY = 'Too many requests for suggested verified queries; try again later';
const SWITCH_NOTE = '404 while dataAgent.diagnostics.enabled or dataAgent.usage.enabled is off. ';
const LIMIT_NOTE = `${SUGGESTIONS_RATE_LIMIT} per user per minute. `;
const PATTERN_KEY = { name: 'patternKey', type: String, description: 'The `patternKey` of the suggestion (64 hex characters, lower case)' };
const DISMISSAL_PERMISSIONS = [PERMISSIONS.DATA_AGENT_DIAGNOSTICS, PERMISSIONS.ONTOLOGIES_WRITE];
const DELETING = { status: 409, description: 'The ontology is being deleted (ONTOLOGY_DELETING)' };

/**
 * Suggested verified queries (QU.6, #1057; docs/specs/QUESTION-USAGE.md,
 * "Suggestions"), for an administrator. Not reachable through MCP, and nothing
 * here writes a verified query. `DataAgentModule` lists it before
 * `AnswersController`, so that `answers/suggestions` is not taken for a
 * message id.
 */
@ApiTag('ANSWERS')
@ApiParam({ name: 'id', type: String, format: 'uuid' })
@ApiResponse({ status: 429, description: 'Too many requests (TOO_MANY_REQUESTS); Retry-After says when to try again' })
@Controller('ontologies/:id/answers/suggestions')
export class AnswerSuggestionsController {
  readonly listLimiter = new RateLimiter('query-suggestions.list', SUGGESTIONS_RATE_LIMIT, RATE_WINDOW_MS);
  readonly dismissedLimiter = new RateLimiter('query-suggestions.dismissed', SUGGESTIONS_RATE_LIMIT, RATE_WINDOW_MS);
  readonly dismissLimiter = new RateLimiter('query-suggestions.dismiss', SUGGESTIONS_RATE_LIMIT, RATE_WINDOW_MS);
  readonly restoreLimiter = new RateLimiter('query-suggestions.restore', SUGGESTIONS_RATE_LIMIT, RATE_WINDOW_MS);

  constructor(private readonly service: AnswerSuggestionsService) {}

  @Get()
  @Auth({ permissions: [PERMISSIONS.DATA_AGENT_DIAGNOSTICS], guards: [DiagnosticsEnabledGuard, UsageEnabledGuard], access: { type: 'ontology', level: 'use', param: 'id' } })
  @ApiOperation({
    summary: 'List the questions worth saving as verified queries',
    description:
      'Groups of the same question that were asked at least twice or rated helpful, with more helpful answers than not right ones (or no not right one), ' +
      'that no active verified query covers and nobody dismissed. `answer` is the one to open and save: it is still stored, can be saved, and is inside the Answers history ' +
      '(dataAgent.diagnostics.retentionDays, or kept by a review). ' +
      'Most helpful answers first, then people, then answers, then the latest. No model ranks them, and nothing is saved here. ' +
      `${SUGGESTIONS_PAGE_SIZE} per page, at most ${SUGGESTIONS_MAX_PAGE_SIZE}. ` +
      'Period: `from` (inclusive) and `to` (exclusive), ISO 8601 with a time zone, on the time of the answer. ' +
      `Without \`to\` it ends now, without \`from\` it starts ${SUGGESTIONS_DEFAULT_DAYS} days before its end. ` +
      SWITCH_NOTE +
      LIMIT_NOTE +
      'Audited as data_agent.query_suggestions_listed (ontology id, period, page and counts).',
  })
  @ApiQuery({ name: 'from', required: false, type: String, format: 'date-time' })
  @ApiQuery({ name: 'to', required: false, type: String, format: 'date-time' })
  @ApiQuery({ name: 'page', required: false, type: Number })
  @ApiQuery({ name: 'pageSize', required: false, type: Number })
  @ApiData(QuerySuggestionPageSchema, { description: 'The suggestions' })
  @ApiResponse({ status: 400, description: 'A query value is not valid' })
  @ApiResponse({ status: 403, description: 'Missing data_agent:diagnostics' })
  @ApiResponse({ status: 404, description: 'Ontology not found, or question usage or Answers is switched off' })
  async list(
    @Param('id', ParseUUIDPipe) id: string,
    @Query() query: SuggestionsQueryDto,
    @CurrentUser('id') userId: string,
    @Res({ passthrough: true }) res: FastifyReply,
  ) {
    await countDiagnosticsDownload(this.listLimiter, userId, res, TOO_MANY);
    return this.service.list(id, userId, query);
  }

  @Get('dismissed')
  @Auth({ permissions: [PERMISSIONS.DATA_AGENT_DIAGNOSTICS], guards: [DiagnosticsEnabledGuard, UsageEnabledGuard], access: { type: 'ontology', level: 'use', param: 'id' } })
  @ApiOperation({
    summary: 'List the dismissed suggestions',
    description:
      'Latest first, with who dismissed each one and when, so that it can be restored. No question. ' +
      `${SUGGESTIONS_PAGE_SIZE} per page, at most ${SUGGESTIONS_MAX_PAGE_SIZE}. ` +
      SWITCH_NOTE +
      LIMIT_NOTE +
      'Not audited.',
  })
  @ApiQuery({ name: 'page', required: false, type: Number })
  @ApiQuery({ name: 'pageSize', required: false, type: Number })
  @ApiData(DismissedSuggestionPageSchema, { description: 'The dismissed suggestions' })
  @ApiResponse({ status: 400, description: 'A query value is not valid' })
  @ApiResponse({ status: 403, description: 'Missing data_agent:diagnostics' })
  @ApiResponse({ status: 404, description: 'Ontology not found, or question usage or Answers is switched off' })
  async dismissed(
    @Param('id', ParseUUIDPipe) id: string,
    @Query() query: DismissedQueryDto,
    @CurrentUser('id') userId: string,
    @Res({ passthrough: true }) res: FastifyReply,
  ) {
    await countDiagnosticsDownload(this.dismissedLimiter, userId, res, TOO_MANY);
    return this.service.dismissed(id, query);
  }

  @Put(':patternKey/dismissal')
  @HttpCode(HttpStatus.NO_CONTENT)
  @Auth({ permissions: DISMISSAL_PERMISSIONS, guards: [DiagnosticsEnabledGuard, UsageEnabledGuard], access: { type: 'ontology', level: 'edit', param: 'id' } })
  @ApiOperation({
    summary: 'Remove a question from the suggestions',
    description:
      'Dismisses it: the question is suggested to nobody until it is restored. Also 204 when it is dismissed already: who dismissed it first is kept. ' +
      SWITCH_NOTE +
      LIMIT_NOTE +
      'A change is audited as data_agent.query_suggestion_dismissed (ontology id and pattern key).',
  })
  @ApiParam(PATTERN_KEY)
  @ApiResponse({ status: 204, description: 'Dismissed' })
  @ApiResponse({ status: 400, description: 'The pattern key is not 64 hex characters' })
  @ApiResponse({ status: 403, description: 'Missing data_agent:diagnostics or ontologies:write' })
  @ApiResponse({
    status: 404,
    description: 'No recorded answer of the ontology has the key (SUGGESTION_NOT_FOUND); ontology not found; or question usage or Answers is switched off',
  })
  @ApiResponse(DELETING)
  async dismiss(
    @Param('id', ParseUUIDPipe) id: string,
    @Param('patternKey', PatternKeyPipe) patternKey: string,
    @CurrentUser('id') userId: string,
    @Res({ passthrough: true }) res: FastifyReply,
  ): Promise<void> {
    await countDiagnosticsDownload(this.dismissLimiter, userId, res, TOO_MANY);
    await this.service.dismiss(id, patternKey, userId);
  }

  @Delete(':patternKey/dismissal')
  @HttpCode(HttpStatus.NO_CONTENT)
  @Auth({ permissions: DISMISSAL_PERMISSIONS, guards: [DiagnosticsEnabledGuard, UsageEnabledGuard], access: { type: 'ontology', level: 'edit', param: 'id' } })
  @ApiOperation({
    summary: 'Restore a dismissed suggestion',
    description:
      'The question is suggested again when the rules hold. Also 204 when it is not dismissed. ' +
      SWITCH_NOTE +
      LIMIT_NOTE +
      'A change is audited as data_agent.query_suggestion_restored (ontology id and pattern key).',
  })
  @ApiParam(PATTERN_KEY)
  @ApiResponse({ status: 204, description: 'Restored' })
  @ApiResponse({ status: 400, description: 'The pattern key is not 64 hex characters' })
  @ApiResponse({ status: 403, description: 'Missing data_agent:diagnostics or ontologies:write' })
  @ApiResponse({ status: 404, description: 'Ontology not found, or question usage or Answers is switched off' })
  @ApiResponse(DELETING)
  async restore(
    @Param('id', ParseUUIDPipe) id: string,
    @Param('patternKey', PatternKeyPipe) patternKey: string,
    @CurrentUser('id') userId: string,
    @Res({ passthrough: true }) res: FastifyReply,
  ): Promise<void> {
    await countDiagnosticsDownload(this.restoreLimiter, userId, res, TOO_MANY);
    await this.service.restore(id, patternKey, userId);
  }
}
