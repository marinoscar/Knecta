import { Body, Controller, Delete, Get, HttpCode, HttpException, HttpStatus, Param, Post, Put, Query, Res } from '@nestjs/common';
import { ApiBody, ApiOperation, ApiParam, ApiQuery, ApiResponse } from '@nestjs/swagger';
import type { FastifyReply } from 'fastify';
import { Auth } from '../../auth/decorators/auth.decorator';
import { CurrentUser } from '../../auth/decorators/current-user.decorator';
import type { RequestUser } from '../../auth/interfaces/authenticated-user.interface';
import { PERMISSIONS } from '../../common/constants/roles.constants';
import { ParseUUIDPipe } from '../../common/pipes/parse-uuid.pipe';
import { RateLimiter } from '../../oauth/rate-limiter';
import { DoctorAcknowledgementService } from './doctor-acknowledgement.service';
import { DoctorExportService } from './doctor-export.service';
import { DoctorReadService } from './doctor-read.service';
import { DoctorRunService } from './doctor-run.service';
import { DoctorScheduleService } from './doctor-schedule.service';
import {
  AcknowledgeFindingDto,
  DOCTOR_EXPORT_FORMATS,
  DoctorExportQueryDto,
  DoctorFindingsQueryDto,
  DoctorRunsQueryDto,
  DoctorScheduleDto,
  StartDoctorRunDto,
} from './dto/doctor.dto';
import { ApiTag } from '../../openapi/api-tags';
import { ApiData, ApiDownload, openObject } from '../../openapi/response-schema';
import { DoctorAcknowledgementSchema, DoctorFindingDetailSchema, DoctorFindingPageSchema, DoctorOverviewSchema, DoctorRunCancellingSchema, DoctorRunPageSchema, DoctorRunStartedSchema, DoctorRunSummarySchema, DoctorScheduleSchema } from './doctor.responses';

/** Exports per user per window, counted over all API processes. */
export const DOCTOR_EXPORT_RATE_LIMIT = 20;
export const DOCTOR_EXPORT_RATE_WINDOW_MS = 60 * 1000;

/**
 * The Ontology Doctor (OD.6, #574): start a check-up, follow it, read its
 * findings, acknowledge them (OD.11, #579), schedule check-ups (OD.13) and
 * download a report (OD.12). Every read needs
 * `ontologies:read`; the other routes need `ontologies:write`. A check-up
 * changes nothing but its own report.
 */
@ApiTag('ONTOLOGY_DOCTOR')
@Controller('ontologies/:id/doctor')
export class DoctorController {
  /** 20 exports per user per minute. */
  readonly exportLimiter = new RateLimiter('ontology-doctor.export', DOCTOR_EXPORT_RATE_LIMIT, DOCTOR_EXPORT_RATE_WINDOW_MS);

  constructor(
    private readonly runs: DoctorRunService,
    private readonly read: DoctorReadService,
    private readonly schedule: DoctorScheduleService,
    private readonly exports: DoctorExportService,
    private readonly acknowledgements: DoctorAcknowledgementService,
  ) {}

  @Get()
  @Auth({ permissions: [PERMISSIONS.ONTOLOGIES_READ], access: { type: 'ontology', level: 'use', param: 'id' } })
  @ApiOperation({
    summary: 'Get the latest check-up and the one in progress',
    description:
      '`{ enabled, latest, previousFailure, live, nextRunAt }`. `latest` is the latest completed run; `previousFailure` (`{ runId, tier, errorCode, finishedAt }`) is set when the newest ended run failed after it; `live` (`{ runId, tier, trigger, status, progress, startedAt }`) is the queued or running one, and `latest` and `live` have `progress`; `nextRunAt` is the next scheduled check-up, or null. The verdict and counts of `latest` leave out the findings acknowledged now. Requires ontologies:read.',
  })
  @ApiParam({ name: 'id', type: String, format: 'uuid' })
  @ApiData(DoctorOverviewSchema, { description: 'The overview' })
  @ApiResponse({ status: 403, description: 'Missing ontologies:read' })
  @ApiResponse({ status: 404, description: 'Ontology not found' })
  async overview(@Param('id', ParseUUIDPipe) id: string) {
    const overview = await this.read.getOverview(id);
    return { ...overview, nextRunAt: await this.schedule.nextRunAt(id) };
  }

  @Get('schedule')
  @Auth({ permissions: [PERMISSIONS.ONTOLOGIES_READ], access: { type: 'ontology', level: 'use', param: 'id' } })
  @ApiOperation({
    summary: 'Get the check-up schedule',
    description:
      '`{ quickEnabled, fullEnabled, onChangeEnabled, emailEnabled, emailAvailable, quickTime, quickTimeZone, fullWeekday, fullTime, fullTimeZone, nextQuickAt, nextFullAt }`. The times are system settings, each a clock time in its time zone (`fullWeekday` is a weekday in `fullTimeZone`; 0 is Sunday). `nextQuickAt` and `nextFullAt` are null when that check-up is not scheduled. `emailAvailable` is false when the deployment cannot send an email; `emailEnabled` then has no effect. Requires ontologies:read.',
  })
  @ApiParam({ name: 'id', type: String, format: 'uuid' })
  @ApiData(DoctorScheduleSchema, { description: 'The schedule' })
  @ApiResponse({ status: 403, description: 'Missing ontologies:read' })
  @ApiResponse({ status: 404, description: 'Ontology not found' })
  async getSchedule(@Param('id', ParseUUIDPipe) id: string) {
    return this.schedule.getSchedule(id);
  }

  @Put('schedule')
  @Auth({ permissions: [PERMISSIONS.ONTOLOGIES_WRITE], access: { type: 'ontology', level: 'edit', param: 'id' } })
  @ApiOperation({
    summary: 'Change the check-up schedule',
    description: 'All four switches are required. Returns the schedule. Requires ontologies:write. A change is audited as ontology.doctor_schedule_changed.',
  })
  @ApiParam({ name: 'id', type: String, format: 'uuid' })
  @ApiBody({ type: DoctorScheduleDto })
  @ApiData(DoctorScheduleSchema, { description: 'The schedule after the change' })
  @ApiResponse({ status: 400, description: 'Invalid body' })
  @ApiResponse({ status: 403, description: 'Missing ontologies:write' })
  @ApiResponse({ status: 404, description: 'Ontology not found' })
  async putSchedule(@Param('id', ParseUUIDPipe) id: string, @Body() dto: DoctorScheduleDto, @CurrentUser('id') userId: string) {
    return this.schedule.putSchedule(id, dto, userId);
  }

  @Post('runs')
  @Auth({ permissions: [PERMISSIONS.ONTOLOGIES_WRITE], access: { type: 'ontology', level: 'edit', param: 'id' } })
  @HttpCode(HttpStatus.ACCEPTED)
  @ApiOperation({
    summary: 'Start a check-up',
    description:
      'Runs in the background: poll GET /api/ontologies/{id}/doctor/runs/{runId} until the status is completed, failed or cancelled. The quick check-up reads the catalog of the warehouse and stored state and runs no query on warehouse data. The full examination (tier full) does the same, then proves the relationships and dry-runs the metrics and active verified queries with read-only queries on the warehouse. Neither changes anything. One run per ontology at a time. Requires ontologies:write. Audited as ontology.doctor_run_started and ontology.doctor_run_completed.',
  })
  @ApiParam({ name: 'id', type: String, format: 'uuid' })
  @ApiBody({ required: false, schema: { type: 'object', properties: { tier: { type: 'string', enum: ['quick', 'full'], default: 'quick' } } } })
  @ApiData(DoctorRunStartedSchema, { status: 202, description: '`{ runId, status: "queued" }`' })
  @ApiResponse({ status: 400, description: 'Invalid body' })
  @ApiResponse({ status: 403, description: 'Missing ontologies:write, or DOCTOR_DISABLED: switched off in system settings' })
  @ApiResponse({ status: 404, description: 'Ontology not found' })
  @ApiResponse({ status: 409, description: 'DOCTOR_RUNNING: a check-up of this ontology is live; ONTOLOGY_BUILDING: its graph is being built; ONTOLOGY_NO_SEMANTIC_MODEL: it has business concepts only' })
  async start(@Param('id', ParseUUIDPipe) id: string, @Body() dto: StartDoctorRunDto, @CurrentUser('id') userId: string) {
    return this.runs.startRun(id, { tier: dto.tier, trigger: 'manual', userId });
  }

  @Get('runs')
  @Auth({ permissions: [PERMISSIONS.ONTOLOGIES_READ], access: { type: 'ontology', level: 'use', param: 'id' } })
  @ApiOperation({
    summary: 'List check-ups',
    description:
      '`startedBy` is the person who started the run, or `{ id: null, name: "Schedule" }`. The verdict and counts of the latest completed run leave out the findings acknowledged now; older runs are as recorded. Requires ontologies:read.',
  })
  @ApiParam({ name: 'id', type: String, format: 'uuid' })
  @ApiQuery({ name: 'page', required: false, type: Number })
  @ApiQuery({ name: 'pageSize', required: false, type: Number, description: '1-100, default 50' })
  @ApiData(DoctorRunPageSchema, { description: '`{ items, total, page, pageSize, totalPages }`' })
  @ApiResponse({ status: 403, description: 'Missing ontologies:read' })
  @ApiResponse({ status: 404, description: 'Ontology not found' })
  async listRuns(@Param('id', ParseUUIDPipe) id: string, @Query() query: DoctorRunsQueryDto) {
    return this.read.listRuns(id, query);
  }

  @Get('runs/:runId')
  @Auth({ permissions: [PERMISSIONS.ONTOLOGIES_READ], access: { type: 'ontology', level: 'use', param: 'id' } })
  @ApiOperation({ summary: 'Get a check-up', description: 'Requires ontologies:read.' })
  @ApiParam({ name: 'id', type: String, format: 'uuid' })
  @ApiParam({ name: 'runId', type: String, format: 'uuid' })
  @ApiData(DoctorRunSummarySchema, { description: 'The run; `progress` has its steps, also once it has ended' })
  @ApiResponse({ status: 403, description: 'Missing ontologies:read' })
  @ApiResponse({ status: 404, description: 'Run not found' })
  async getRun(@Param('id', ParseUUIDPipe) id: string, @Param('runId', ParseUUIDPipe) runId: string) {
    return this.read.getRun(id, runId);
  }

  @Post('runs/:runId/cancel')
  @Auth({ permissions: [PERMISSIONS.ONTOLOGIES_WRITE], access: { type: 'ontology', level: 'edit', param: 'id' } })
  @HttpCode(HttpStatus.ACCEPTED)
  @ApiOperation({
    summary: 'Cancel a live check-up',
    description: 'The run ends as cancelled and keeps no findings. Requires ontologies:write.',
  })
  @ApiParam({ name: 'id', type: String, format: 'uuid' })
  @ApiParam({ name: 'runId', type: String, format: 'uuid' })
  @ApiData(DoctorRunCancellingSchema, { status: 202, description: '`{ runId, status: "cancelling" }`' })
  @ApiResponse({ status: 403, description: 'Missing ontologies:write' })
  @ApiResponse({ status: 404, description: 'Run not found' })
  @ApiResponse({ status: 409, description: 'DOCTOR_NOT_LIVE: the run has already ended' })
  async cancel(@Param('id', ParseUUIDPipe) id: string, @Param('runId', ParseUUIDPipe) runId: string) {
    return this.runs.cancelRun(id, runId);
  }

  @Get('runs/:runId/findings')
  @Auth({ permissions: [PERMISSIONS.ONTOLOGIES_READ], access: { type: 'ontology', level: 'use', param: 'id' } })
  @ApiOperation({
    summary: 'List the findings of a check-up',
    description:
      'A finding that another one explains is not listed: its cause has `foldedCount`, and the finding route returns it under `folded`. `counts` is for the whole run; `groups` has only the business concepts that the findings of this page belong to (concept null = the whole ontology), each with its count over all pages under the severity, layer and acknowledged filters: collect them page by page. `isNew` marks a finding the previous completed run does not have. In the latest completed run a finding acknowledged now has `acknowledged` and is not in `counts`; an older run is as recorded. Findings hold ids, names, codes and counts, never a data value, question text or SQL. Requires ontologies:read.',
  })
  @ApiParam({ name: 'id', type: String, format: 'uuid' })
  @ApiParam({ name: 'runId', type: String, format: 'uuid' })
  @ApiQuery({ name: 'severity', required: false, isArray: true, enum: ['breaking', 'degraded', 'inconclusive', 'info'] })
  @ApiQuery({ name: 'layer', required: false, enum: ['warehouse', 'semantic_model', 'business_ontology', 'verified_queries'] })
  @ApiQuery({ name: 'concept', required: false, type: String, description: 'A business concept, or `~whole` for the findings of the whole ontology' })
  @ApiQuery({ name: 'acknowledged', required: false, enum: ['true', 'false'], description: 'Only the acknowledged findings, or only the others' })
  @ApiQuery({ name: 'page', required: false, type: Number })
  @ApiQuery({ name: 'pageSize', required: false, type: Number, description: '1-100, default 50' })
  @ApiData(DoctorFindingPageSchema, { description: '`{ items, total, page, pageSize, totalPages, counts, groups }`' })
  @ApiResponse({ status: 403, description: 'Missing ontologies:read' })
  @ApiResponse({ status: 404, description: 'Run not found' })
  async listFindings(
    @Param('id', ParseUUIDPipe) id: string,
    @Param('runId', ParseUUIDPipe) runId: string,
    @Query() query: DoctorFindingsQueryDto,
    @CurrentUser() user: RequestUser,
  ) {
    return this.read.listFindings(id, runId, query, user);
  }

  @Get('runs/:runId/findings/:findingId')
  @Auth({ permissions: [PERMISSIONS.ONTOLOGIES_READ], access: { type: 'ontology', level: 'use', param: 'id' } })
  @ApiOperation({
    summary: 'Get a finding and the findings folded under it',
    description:
      '`resolved` holds the current question of each verified query and the domain of each concept it names; what was deleted since is left out. Requires ontologies:read.',
  })
  @ApiParam({ name: 'id', type: String, format: 'uuid' })
  @ApiParam({ name: 'runId', type: String, format: 'uuid' })
  @ApiParam({ name: 'findingId', type: String, format: 'uuid' })
  @ApiData(DoctorFindingDetailSchema, { description: 'The finding' })
  @ApiResponse({ status: 403, description: 'Missing ontologies:read' })
  @ApiResponse({ status: 404, description: 'Run or finding not found' })
  async getFinding(
    @Param('id', ParseUUIDPipe) id: string,
    @Param('runId', ParseUUIDPipe) runId: string,
    @Param('findingId', ParseUUIDPipe) findingId: string,
    @CurrentUser() user: RequestUser,
  ) {
    return this.read.getFinding(id, runId, findingId, user);
  }

  @Get('runs/:runId/export')
  @Auth({ permissions: [PERMISSIONS.ONTOLOGIES_READ], access: { type: 'ontology', level: 'use', param: 'id' } })
  @ApiOperation({
    summary: 'Download a completed check-up as JSON or Markdown',
    description:
      'json: the versioned document `knecta.doctor.report/v1` (docs/specs/schemas/doctor-report-v1.schema.json) with every finding, folded ones included. md: the same report as text, by business concept. Sent as an attachment, not in the { data } envelope. It holds names, codes and counts only: no data value, question text or expression; a verified query is named by its id and a grant template keeps its `<role>` placeholder. 20 exports per user per minute. Requires ontologies:read. Audited as ontology.doctor_exported (run id, format, finding count).',
  })
  @ApiParam({ name: 'id', type: String, format: 'uuid' })
  @ApiParam({ name: 'runId', type: String, format: 'uuid' })
  @ApiQuery({ name: 'format', required: false, enum: DOCTOR_EXPORT_FORMATS, description: 'Default json' })
  @ApiDownload({ 'application/json': openObject('A knecta.doctor.report/v1 document. Its JSON Schema is docs/specs/schemas/doctor-report-v1.schema.json in the repository.'), 'text/markdown': null }, { description: 'The file' })
  @ApiResponse({ status: 400, description: 'Unknown format' })
  @ApiResponse({ status: 403, description: 'Missing ontologies:read' })
  @ApiResponse({ status: 404, description: 'Run not found' })
  @ApiResponse({ status: 409, description: 'DOCTOR_NOT_COMPLETED: the run is live, failed or was cancelled, so it has no result' })
  @ApiResponse({ status: 429, description: 'Too many exports (TOO_MANY_REQUESTS); Retry-After says when to try again' })
  async exportRun(
    @Param('id', ParseUUIDPipe) id: string,
    @Param('runId', ParseUUIDPipe) runId: string,
    @Query() query: DoctorExportQueryDto,
    @CurrentUser('id') userId: string,
    @Res() res: FastifyReply,
  ) {
    const limit = await this.exportLimiter.hit(userId);
    if (!limit.allowed) {
      res.header('Retry-After', String(limit.retryAfterSeconds));
      throw new HttpException({ code: 'TOO_MANY_REQUESTS', message: 'Too many exports; try again later' }, HttpStatus.TOO_MANY_REQUESTS);
    }
    const file = await this.exports.exportRun(id, runId, query.format, userId);
    return res
      .status(200)
      .header('Content-Type', file.contentType)
      .header('Content-Disposition', `attachment; filename="${file.filename}"`)
      .header('Cache-Control', 'no-store')
      .send(file.body);
  }

  @Put('acknowledgements/:fingerprint')
  @Auth({ permissions: [PERMISSIONS.ONTOLOGIES_WRITE], access: { type: 'ontology', level: 'edit', param: 'id' } })
  @ApiOperation({
    summary: 'Acknowledge a finding for a number of days',
    description:
      'Until then the finding does not count in the verdict and counts of the latest check-up. Replaces the acknowledgement it has. The finding must be in the latest completed run. No stored run changes. Requires ontologies:write. Audited as ontology.doctor_finding_acknowledged (fingerprint, code and days only).',
  })
  @ApiParam({ name: 'id', type: String, format: 'uuid' })
  @ApiParam({ name: 'fingerprint', type: String, description: 'The `fingerprint` of the finding (64 hex characters)' })
  @ApiBody({ schema: { type: 'object', required: ['days'], properties: { days: { type: 'integer', minimum: 1, maximum: 30 } } } })
  @ApiData(DoctorAcknowledgementSchema, { description: '`{ fingerprint, until }`' })
  @ApiResponse({ status: 400, description: '`days` is not a whole number from 1 to 30' })
  @ApiResponse({ status: 403, description: 'Missing ontologies:write' })
  @ApiResponse({ status: 404, description: 'Ontology not found, or its latest completed run has no such finding' })
  async acknowledge(
    @Param('id', ParseUUIDPipe) id: string,
    @Param('fingerprint') fingerprint: string,
    @Body() dto: AcknowledgeFindingDto,
    @CurrentUser('id') userId: string,
  ) {
    return this.acknowledgements.acknowledge(id, fingerprint, dto.days, userId);
  }

  @Delete('acknowledgements/:fingerprint')
  @Auth({ permissions: [PERMISSIONS.ONTOLOGIES_WRITE], access: { type: 'ontology', level: 'edit', param: 'id' } })
  @HttpCode(HttpStatus.NO_CONTENT)
  @ApiOperation({
    summary: 'Remove the acknowledgement of a finding',
    description: 'The finding counts again. Also 204 when it has none. Requires ontologies:write.',
  })
  @ApiParam({ name: 'id', type: String, format: 'uuid' })
  @ApiParam({ name: 'fingerprint', type: String, description: 'The `fingerprint` of the finding' })
  @ApiResponse({ status: 204, description: 'Removed' })
  @ApiResponse({ status: 403, description: 'Missing ontologies:write' })
  @ApiResponse({ status: 404, description: 'Ontology not found' })
  async removeAcknowledgement(@Param('id', ParseUUIDPipe) id: string, @Param('fingerprint') fingerprint: string): Promise<void> {
    await this.acknowledgements.remove(id, fingerprint);
  }
}
