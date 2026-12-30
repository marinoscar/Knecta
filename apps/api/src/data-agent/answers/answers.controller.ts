import { Controller, Get, Param, Query, Res } from '@nestjs/common';
import { ApiOperation, ApiParam, ApiQuery, ApiResponse } from '@nestjs/swagger';
import type { FastifyReply } from 'fastify';

import { Auth } from '../../auth/decorators/auth.decorator';
import { CurrentUser } from '../../auth/decorators/current-user.decorator';
import { AuthenticatedUser, RequestUser, toRequestUser } from '../../auth/interfaces/authenticated-user.interface';
import { PERMISSIONS } from '../../common/constants/roles.constants';
import { ParseUUIDPipe } from '../../common/pipes/parse-uuid.pipe';
import { RateLimiter } from '../../oauth/rate-limiter';
import { ApiTag } from '../../openapi/api-tags';
import { ApiData } from '../../openapi/response-schema';
import { ApiDiagnosticsFilters } from '../diagnostics/admin-diagnostics.controller';
import { DiagnosticsEnabledGuard } from '../diagnostics/diagnostics-enabled.guard';
import { countDiagnosticsDownload } from '../diagnostics/diagnostics-http';
import { AnswerDetailSchema, AnswersInsightsSchema, AnswersSummarySchema, AnswerSummaryPageSchema } from './answers.responses';
import { AnswersService } from './answers.service';
import {
  ANSWERS_MAX_PAGE_SIZE,
  ANSWERS_PAGE_SIZE,
  ANSWERS_SAVABLE,
  ANSWERS_VERIFIED,
  AnswersInsightsQueryDto,
  AnswersListQueryDto,
  AnswersSummaryQueryDto,
  INSIGHTS_DEFAULT_DAYS,
} from './dto/answers-query.dto';
import { INSIGHTS_MAX_ANSWERS } from './insights';

/** The history window, the same on the list, the summary and Insights. */
const HISTORY_NOTE =
  'Answers older than dataAgent.diagnostics.retentionDays (0: no limit) are left out, except those a review keeps (keepTraces). ';

/** Lists, and summaries, per user per minute (counted separately). */
export const ANSWERS_READ_RATE_LIMIT = 120;
/** Insights reads per user per minute. */
export const ANSWERS_INSIGHTS_RATE_LIMIT = 30;
/** Answers opened per user per minute. */
export const ANSWER_VIEW_RATE_LIMIT = 20;
export const ANSWERS_RATE_WINDOW_MS = 60 * 1000;

const TOO_MANY = 'Too many requests for answers; try again later';

/**
 * Answers (ANS.2, #973; Insights: ANS.7, #978; docs/specs/ANSWERS.md): what people asked on one
 * ontology, for an administrator. The list, the summary and
 * Insights need `data_agent:diagnostics` and answer 404 while
 * `dataAgent.diagnostics.enabled` is off. One answer is also open to a
 * reviewer, so `AnswersService.getAnswer` checks its access. Never a benchmark
 * trial chat. Not reachable through MCP.
 *
 * `summary` and `insights` are declared before `:messageId` so that the static
 * path is the one matched.
 */
@ApiTag('ANSWERS')
@Controller('ontologies/:id/answers')
export class AnswersController {
  readonly listLimiter = new RateLimiter('answers.list', ANSWERS_READ_RATE_LIMIT, ANSWERS_RATE_WINDOW_MS);
  readonly summaryLimiter = new RateLimiter('answers.summary', ANSWERS_READ_RATE_LIMIT, ANSWERS_RATE_WINDOW_MS);
  readonly insightsLimiter = new RateLimiter('answers.insights', ANSWERS_INSIGHTS_RATE_LIMIT, ANSWERS_RATE_WINDOW_MS);
  readonly viewLimiter = new RateLimiter('answers.view', ANSWER_VIEW_RATE_LIMIT, ANSWERS_RATE_WINDOW_MS);

  constructor(private readonly service: AnswersService) {}

  @Get()
  @Auth({ permissions: [PERMISSIONS.DATA_AGENT_DIAGNOSTICS], guards: [DiagnosticsEnabledGuard], access: { type: 'ontology', level: 'use', param: 'id' } })
  @ApiOperation({
    summary: 'List the answers on an ontology with their questions',
    description:
      'The finished answers of every user, newest first: the question, who asked, outcome, rating, whether it is verified, model, tokens and duration. ' +
      'Benchmark trial chats are excluded. A value that was not recorded is null. ' +
      'Filters: from (inclusive) and to (exclusive), ISO 8601 with a time zone, on the time the answer was created; ' +
      'outcome; mode; rating (none: no feedback); signal; userId (the owner of the chat); ' +
      'verified (yes: an active verified query was saved from the answer, or the answer used one; no: an answer of outcome answer that is not verified); ' +
      'savable (yes: the answer can be saved as a verified query: it is complete, not a Deep research report, its verification did not fail, it read one connection and it ran SQL; no: an answer of outcome answer that cannot); model (the `model` of the answer, exactly). ' +
      HISTORY_NOTE +
      'When that cuts the period, historyFrom is the time it starts. ' +
      `${ANSWERS_PAGE_SIZE} per page, at most ${ANSWERS_MAX_PAGE_SIZE}. 404 while dataAgent.diagnostics.enabled is off. ` +
      `${ANSWERS_READ_RATE_LIMIT} per user per minute. Audited as data_agent.answers_listed (ontology id, filters, page and counts).`,
  })
  @ApiParam({ name: 'id', type: String, format: 'uuid' })
  @ApiDiagnosticsFilters()
  @ApiQuery({ name: 'verified', required: false, enum: ANSWERS_VERIFIED })
  @ApiQuery({ name: 'savable', required: false, enum: ANSWERS_SAVABLE })
  @ApiQuery({ name: 'model', required: false, type: String, description: 'The display name (`modelName`) or the name at the provider (`model`), exactly' })
  @ApiQuery({ name: 'page', required: false, type: Number })
  @ApiQuery({ name: 'pageSize', required: false, type: Number })
  @ApiData(AnswerSummaryPageSchema, { description: 'The answers' })
  @ApiResponse({ status: 400, description: 'A filter or page value is not valid' })
  @ApiResponse({ status: 403, description: 'Missing data_agent:diagnostics' })
  @ApiResponse({ status: 404, description: 'Ontology not found, or Answers is switched off' })
  @ApiResponse({ status: 429, description: 'Too many requests (TOO_MANY_REQUESTS); Retry-After says when to try again' })
  async list(
    @Param('id', ParseUUIDPipe) id: string,
    @Query() query: AnswersListQueryDto,
    @CurrentUser('id') userId: string,
    @Res({ passthrough: true }) res: FastifyReply,
  ) {
    await countDiagnosticsDownload(this.listLimiter, userId, res, TOO_MANY);
    return this.service.list(id, userId, query);
  }

  @Get('summary')
  @Auth({ permissions: [PERMISSIONS.DATA_AGENT_DIAGNOSTICS], guards: [DiagnosticsEnabledGuard], access: { type: 'ontology', level: 'use', param: 'id' } })
  @ApiOperation({
    summary: 'Count the answers on an ontology',
    description:
      'Counts of the finished answers created from `from` (inclusive) to `to` (exclusive): all, rated, helpful, not right, with an open review, ' +
      'that could not be answered, and to verify: helpful, not verified yet and savable as a verified query ' +
      '(what the list returns for outcome=answer, rating=up, verified=no and savable=yes). Benchmark trial chats are excluded. ' +
      HISTORY_NOTE +
      `404 while dataAgent.diagnostics.enabled is off. ${ANSWERS_READ_RATE_LIMIT} per user per minute. Not audited.`,
  })
  @ApiParam({ name: 'id', type: String, format: 'uuid' })
  @ApiQuery({ name: 'from', required: false, type: String, format: 'date-time' })
  @ApiQuery({ name: 'to', required: false, type: String, format: 'date-time' })
  @ApiData(AnswersSummarySchema, { description: 'The counts' })
  @ApiResponse({ status: 400, description: 'A time is not valid' })
  @ApiResponse({ status: 403, description: 'Missing data_agent:diagnostics' })
  @ApiResponse({ status: 404, description: 'Ontology not found, or Answers is switched off' })
  @ApiResponse({ status: 429, description: 'Too many requests (TOO_MANY_REQUESTS); Retry-After says when to try again' })
  async summary(
    @Param('id', ParseUUIDPipe) id: string,
    @Query() query: AnswersSummaryQueryDto,
    @CurrentUser('id') userId: string,
    @Res({ passthrough: true }) res: FastifyReply,
  ) {
    await countDiagnosticsDownload(this.summaryLimiter, userId, res, TOO_MANY);
    return this.service.summary(id, query);
  }

  @Get('insights')
  @Auth({ permissions: [PERMISSIONS.DATA_AGENT_DIAGNOSTICS], guards: [DiagnosticsEnabledGuard], access: { type: 'ontology', level: 'use', param: 'id' } })
  @ApiOperation({
    summary: 'Get the quality, speed and use of the answers on an ontology',
    description:
      'Figures of the finished answers created from `from` (inclusive) to `to` (exclusive): totals, outcomes, ratings per week, reasons, ' +
      'by dataset, by AI model, and what could not be answered. Counts only, no rate; what was not recorded is left out of medians and averages. ' +
      'ISO weeks start on Monday in `timeZone` (an IANA name, default UTC); it changes no other figure and not the period. ' +
      `Without \`to\` the period ends now, without \`from\` it starts ${INSIGHTS_DEFAULT_DAYS} days before its end. ` +
      '`allTime=true` counts every answer the history shows: the period starts at the oldest answer counted, and is empty without answers. It can be used with `to`, not with `from`. ' +
      `At most the newest ${INSIGHTS_MAX_ANSWERS} answers are read (\`truncated\`). Benchmark trial chats are excluded. ` +
      HISTORY_NOTE +
      '`period.from` is moved to the start of the history when it was earlier. ' +
      `404 while dataAgent.diagnostics.enabled is off. ${ANSWERS_INSIGHTS_RATE_LIMIT} per user per minute. Not audited.`,
  })
  @ApiParam({ name: 'id', type: String, format: 'uuid' })
  @ApiQuery({ name: 'from', required: false, type: String, format: 'date-time' })
  @ApiQuery({ name: 'to', required: false, type: String, format: 'date-time' })
  @ApiQuery({ name: 'allTime', required: false, enum: ['true', 'false'], description: 'Every answer the history shows, up to `to`; not with from' })
  @ApiQuery({ name: 'timeZone', required: false, type: String, description: 'IANA time zone ISO weeks are cut in; default UTC' })
  @ApiData(AnswersInsightsSchema, { description: 'The figures' })
  @ApiResponse({ status: 400, description: 'A time, allTime or timeZone is not valid, or allTime is used with from' })
  @ApiResponse({ status: 403, description: 'Missing data_agent:diagnostics' })
  @ApiResponse({ status: 404, description: 'Ontology not found, or Answers is switched off' })
  @ApiResponse({ status: 429, description: 'Too many requests (TOO_MANY_REQUESTS); Retry-After says when to try again' })
  async insights(
    @Param('id', ParseUUIDPipe) id: string,
    @Query() query: AnswersInsightsQueryDto,
    @CurrentUser('id') userId: string,
    @Res({ passthrough: true }) res: FastifyReply,
  ) {
    await countDiagnosticsDownload(this.insightsLimiter, userId, res, TOO_MANY);
    return this.service.insights(id, query);
  }

  @Get(':messageId')
  @Auth({ access: { type: 'ontology', level: 'edit', param: 'id' } })
  @ApiOperation({
    summary: 'Get one answer with its conversation',
    description:
      'The question, the answer as the chat shows it, its feedback, its review, the other answers of the chat, the verified query saved from it ' +
      'and whether its query can be saved as one. An administrator (`data_agent:diagnostics`) reads any answer. A reviewer (`ontologies:write`) ' +
      'reads an answer that has feedback or a review, and sees only such answers in `conversation`. ' +
      'While dataAgent.diagnostics.enabled is off only the access of a reviewer remains. ' +
      'For both, an answer older than dataAgent.diagnostics.retentionDays (0: no limit) is 404 ANSWER_OUTSIDE_HISTORY and is left out of `conversation`, ' +
      'unless its review keeps it (keepTraces). ' +
      `${ANSWER_VIEW_RATE_LIMIT} per user per minute. Audited as data_agent.answer_viewed (ids only).`,
  })
  @ApiParam({ name: 'id', type: String, format: 'uuid' })
  @ApiParam({ name: 'messageId', type: String, format: 'uuid' })
  @ApiData(AnswerDetailSchema, { description: 'The answer' })
  @ApiResponse({ status: 403, description: 'Neither data_agent:diagnostics nor ontologies:write, or a reviewer opened an answer without feedback or a review' })
  @ApiResponse({
    status: 404,
    description: 'No such finished answer on this ontology (a benchmark trial chat counts as none), Answers is switched off, or the answer is older than the history (ANSWER_OUTSIDE_HISTORY)',
  })
  @ApiResponse({ status: 429, description: 'Too many requests (TOO_MANY_REQUESTS); Retry-After says when to try again' })
  async getAnswer(
    @Param('id', ParseUUIDPipe) id: string,
    @Param('messageId', ParseUUIDPipe) messageId: string,
    @CurrentUser() user: RequestUser | AuthenticatedUser,
    @Res({ passthrough: true }) res: FastifyReply,
  ) {
    await countDiagnosticsDownload(this.viewLimiter, user.id, res, TOO_MANY);
    // `@Auth()` without a permission sets only the JWT user
    return this.service.getAnswer(id, messageId, 'permissions' in user ? user : toRequestUser(user));
  }
}
