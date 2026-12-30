import { Controller, Get, HttpCode, HttpStatus, Param, Post, Res } from '@nestjs/common';
import { ApiOperation, ApiParam, ApiResponse } from '@nestjs/swagger';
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
import { UsageEnabledGuard } from './usage-enabled.guard';
import { UsageRebuildSchema } from './usage-rebuild.responses';
import { UsageRebuildService } from './usage-rebuild.service';

/** Rebuilds started per user per minute. */
export const USAGE_REBUILD_RATE_LIMIT = 5;

const JOB_DESCRIPTION =
  'The rebuild. One step, read_answers (done of total answers). Codes: rebuild_failed (no record could be written), interrupted, internal';
const FORBIDDEN = 'Missing data_agent:diagnostics';
const OFF = 'dataAgent.usage.enabled or dataAgent.diagnostics.enabled is off';

/**
 * Rebuild of the usage records of an ontology (QU.4, #1055;
 * docs/specs/QUESTION-USAGE.md). Declared before `AnswersController`, whose
 * `:messageId` would take the path. Not reachable through MCP.
 */
@ApiTag('ANSWERS')
@Controller('ontologies/:id/answers/usage/rebuild')
export class AnswerUsageJobsController {
  readonly startLimiter = new RateLimiter('usage.rebuild', USAGE_REBUILD_RATE_LIMIT, 60_000);

  constructor(private readonly rebuilds: UsageRebuildService) {}

  @Post()
  @HttpCode(HttpStatus.ACCEPTED)
  @Auth({ permissions: [PERMISSIONS.DATA_AGENT_DIAGNOSTICS], guards: [DiagnosticsEnabledGuard, UsageEnabledGuard], access: { type: 'ontology', level: 'use', param: 'id' } })
  @ApiOperation({
    summary: 'Rebuild the question usage of an ontology',
    description:
      'Runs in the background: answers at once with the job, also when there is nothing to do; poll GET usage/rebuild/{jobId}. Reads every stored answer, ' +
      'oldest first, and records those without a usage record, with one of an older version, or with one written while the semantic model could not be read. ' +
      'Answers older than dataAgent.usage.retentionDays are skipped, benchmark chats and answers still being written are not read. Calls no AI model. ' +
      'One running rebuild per ontology; switching usage off stops it. ' +
      `${USAGE_REBUILD_RATE_LIMIT} per user per minute. Audited as data_agent.usage_rebuild_started (ids only).`,
  })
  @ApiParam({ name: 'id', type: String, format: 'uuid' })
  @ApiData(UsageRebuildSchema, { status: 202, description: 'The rebuild, which has started' })
  @ApiResponse({ status: 403, description: FORBIDDEN })
  @ApiResponse({ status: 404, description: `Ontology not found, or ${OFF}` })
  @ApiResponse({ status: 409, description: 'USAGE_REBUILD_RUNNING: a rebuild of this ontology runs (details.jobId); or ONTOLOGY_DELETING' })
  @ApiResponse({ status: 429, description: 'Too many requests (TOO_MANY_REQUESTS); Retry-After says when to try again' })
  async start(@Param('id', ParseUUIDPipe) id: string, @CurrentUser('id') userId: string, @Res({ passthrough: true }) res: FastifyReply) {
    await countDiagnosticsDownload(this.startLimiter, userId, res, 'Too many usage rebuilds; try again later');
    return this.rebuilds.start(id, userId);
  }

  // Before `:jobId`, which would take it
  @Get('latest')
  @Auth({ permissions: [PERMISSIONS.DATA_AGENT_DIAGNOSTICS], guards: [DiagnosticsEnabledGuard, UsageEnabledGuard], access: { type: 'ontology', level: 'use', param: 'id' } })
  @ApiOperation({
    summary: 'Get the latest usage rebuild of an ontology',
    description: 'Running or ended, whoever started it. A rebuild is deleted 30 days after it ended.',
  })
  @ApiParam({ name: 'id', type: String, format: 'uuid' })
  @ApiData(UsageRebuildSchema, { description: JOB_DESCRIPTION })
  @ApiResponse({ status: 403, description: FORBIDDEN })
  @ApiResponse({ status: 404, description: `USAGE_REBUILD_NOT_FOUND: the ontology has none; or ${OFF}` })
  async latest(@Param('id', ParseUUIDPipe) id: string) {
    return this.rebuilds.latest(id);
  }

  @Get(':jobId')
  @Auth({ permissions: [PERMISSIONS.DATA_AGENT_DIAGNOSTICS], guards: [DiagnosticsEnabledGuard, UsageEnabledGuard], access: { type: 'ontology', level: 'use', param: 'id' } })
  @ApiOperation({ summary: 'Get a usage rebuild', description: 'Its progress and counts. A rebuild is deleted 30 days after it ended.' })
  @ApiParam({ name: 'id', type: String, format: 'uuid' })
  @ApiParam({ name: 'jobId', type: String, format: 'uuid' })
  @ApiData(UsageRebuildSchema, { description: JOB_DESCRIPTION })
  @ApiResponse({ status: 403, description: FORBIDDEN })
  @ApiResponse({ status: 404, description: `USAGE_REBUILD_NOT_FOUND: no such rebuild of this ontology; or ${OFF}` })
  async get(@Param('id', ParseUUIDPipe) id: string, @Param('jobId', ParseUUIDPipe) jobId: string) {
    return this.rebuilds.get(id, jobId);
  }

  @Post(':jobId/cancel')
  @HttpCode(HttpStatus.ACCEPTED)
  @Auth({ permissions: [PERMISSIONS.DATA_AGENT_DIAGNOSTICS], guards: [DiagnosticsEnabledGuard, UsageEnabledGuard], access: { type: 'ontology', level: 'use', param: 'id' } })
  @ApiOperation({
    summary: 'Stop a usage rebuild',
    description: 'It ends as cancelled after the answers it is at (200 at most); the records it wrote stay.',
  })
  @ApiParam({ name: 'id', type: String, format: 'uuid' })
  @ApiParam({ name: 'jobId', type: String, format: 'uuid' })
  @ApiData(UsageRebuildSchema, { status: 202, description: 'The rebuild, which is stopping (`canCancel` is false)' })
  @ApiResponse({ status: 403, description: FORBIDDEN })
  @ApiResponse({ status: 404, description: `USAGE_REBUILD_NOT_FOUND: no such rebuild of this ontology; or ${OFF}` })
  @ApiResponse({ status: 409, description: 'USAGE_REBUILD_NOT_RUNNING: it has already ended' })
  async cancel(@Param('id', ParseUUIDPipe) id: string, @Param('jobId', ParseUUIDPipe) jobId: string) {
    return this.rebuilds.cancel(id, jobId);
  }
}
