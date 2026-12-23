import { Body, Controller, Delete, Get, HttpCode, HttpStatus, Param, ParseUUIDPipe, Post, Put, Query } from '@nestjs/common';
import { ApiBody, ApiOperation, ApiParam, ApiQuery, ApiResponse, ApiTags } from '@nestjs/swagger';
import { Auth } from '../../auth/decorators/auth.decorator';
import { CurrentUser } from '../../auth/decorators/current-user.decorator';
import type { RequestUser } from '../../auth/interfaces/authenticated-user.interface';
import { PERMISSIONS } from '../../common/constants/roles.constants';
import { DoctorAcknowledgementService } from './doctor-acknowledgement.service';
import { DoctorReadService } from './doctor-read.service';
import { DoctorRunService } from './doctor-run.service';
import { DoctorScheduleService } from './doctor-schedule.service';
import { AcknowledgeFindingDto, DoctorFindingsQueryDto, DoctorRunsQueryDto, DoctorScheduleDto, StartDoctorRunDto } from './dto/doctor.dto';

/**
 * The Ontology Doctor (OD.6, #574): start a check-up, follow it, read its
 * findings, acknowledge them (OD.11, #579) and set the schedule (OD.13, #581).
 * Every read needs `ontologies:read`; the other routes need
 * `ontologies:write`. A check-up changes nothing but its own report.
 */
@ApiTags('Ontology Doctor')
@Controller('ontologies/:id/doctor')
export class DoctorController {
  constructor(
    private readonly runs: DoctorRunService,
    private readonly read: DoctorReadService,
    private readonly schedule: DoctorScheduleService,
    private readonly acknowledgements: DoctorAcknowledgementService,
  ) {}

  @Get()
  @Auth({ permissions: [PERMISSIONS.ONTOLOGIES_READ] })
  @ApiOperation({
    summary: 'The latest check-up of an ontology and the one in progress',
    description:
      '`{ enabled, latest, previousFailure, live, nextRunAt }`. `latest` is the latest completed run; `previousFailure` is set when the newest ended run failed after it; `live` is the queued or running one; `nextRunAt` is the next scheduled check-up, or null. The verdict and counts of `latest` leave out the findings acknowledged now. Requires ontologies:read.',
  })
  @ApiParam({ name: 'id', type: String, format: 'uuid' })
  @ApiResponse({ status: 200, description: 'The overview' })
  @ApiResponse({ status: 403, description: 'Missing ontologies:read' })
  @ApiResponse({ status: 404, description: 'Ontology not found' })
  async overview(@Param('id', ParseUUIDPipe) id: string) {
    const overview = await this.read.getOverview(id);
    return { ...overview, nextRunAt: await this.schedule.nextRunAt(id) };
  }

  @Get('schedule')
  @Auth({ permissions: [PERMISSIONS.ONTOLOGIES_READ] })
  @ApiOperation({
    summary: 'The check-up switches of an ontology and its next check-ups',
    description:
      '`{ quickEnabled, fullEnabled, onChangeEnabled, emailEnabled, emailAvailable, quickTimeUtc, fullWeekday, fullTimeUtc, nextQuickAt, nextFullAt }`. The times are system settings (UTC; weekday 0 is Sunday). `nextQuickAt` and `nextFullAt` are null when that check-up is not scheduled. `emailAvailable` is false when the deployment cannot send an email; `emailEnabled` then has no effect. Requires ontologies:read.',
  })
  @ApiParam({ name: 'id', type: String, format: 'uuid' })
  @ApiResponse({ status: 200, description: 'The schedule' })
  @ApiResponse({ status: 403, description: 'Missing ontologies:read' })
  @ApiResponse({ status: 404, description: 'Ontology not found' })
  async getSchedule(@Param('id', ParseUUIDPipe) id: string) {
    return this.schedule.getSchedule(id);
  }

  @Put('schedule')
  @Auth({ permissions: [PERMISSIONS.ONTOLOGIES_WRITE] })
  @ApiOperation({
    summary: 'Change the check-up switches of an ontology',
    description: 'All four switches are required. Returns the schedule. Requires ontologies:write. A change is audited as ontology.doctor_schedule_changed.',
  })
  @ApiParam({ name: 'id', type: String, format: 'uuid' })
  @ApiBody({ type: DoctorScheduleDto })
  @ApiResponse({ status: 200, description: 'The schedule after the change' })
  @ApiResponse({ status: 400, description: 'Invalid body' })
  @ApiResponse({ status: 403, description: 'Missing ontologies:write' })
  @ApiResponse({ status: 404, description: 'Ontology not found' })
  async putSchedule(@Param('id', ParseUUIDPipe) id: string, @Body() dto: DoctorScheduleDto, @CurrentUser('id') userId: string) {
    return this.schedule.putSchedule(id, dto, userId);
  }

  @Post('runs')
  @Auth({ permissions: [PERMISSIONS.ONTOLOGIES_WRITE] })
  @HttpCode(HttpStatus.ACCEPTED)
  @ApiOperation({
    summary: 'Start a check-up',
    description:
      'Runs in the background: poll GET /api/ontologies/{id}/doctor/runs/{runId} until the status is completed, failed or cancelled. The quick check-up reads the catalog of the warehouse and stored state; it runs no query on warehouse data and changes nothing. One run per ontology at a time. Requires ontologies:write. Audited as ontology.doctor_run_started and ontology.doctor_run_completed.',
  })
  @ApiParam({ name: 'id', type: String, format: 'uuid' })
  @ApiBody({ required: false, schema: { type: 'object', properties: { tier: { type: 'string', enum: ['quick', 'full'], default: 'quick' } } } })
  @ApiResponse({ status: 202, description: '`{ runId, status: "queued" }`' })
  @ApiResponse({ status: 400, description: 'Invalid body, or TIER_NOT_AVAILABLE: the full examination is not available yet' })
  @ApiResponse({ status: 403, description: 'Missing ontologies:write, or DOCTOR_DISABLED: switched off in system settings' })
  @ApiResponse({ status: 404, description: 'Ontology not found' })
  @ApiResponse({ status: 409, description: 'DOCTOR_RUNNING: a check-up of this ontology is live; ONTOLOGY_BUILDING: its graph is being built' })
  async start(@Param('id', ParseUUIDPipe) id: string, @Body() dto: StartDoctorRunDto, @CurrentUser('id') userId: string) {
    return this.runs.startRun(id, { tier: dto.tier, trigger: 'manual', userId });
  }

  @Get('runs')
  @Auth({ permissions: [PERMISSIONS.ONTOLOGIES_READ] })
  @ApiOperation({
    summary: 'List the check-ups of an ontology, newest first',
    description:
      '`startedBy` is the person who started the run, or `{ id: null, name: "Schedule" }`. The verdict and counts of the latest completed run leave out the findings acknowledged now; older runs are as recorded. Requires ontologies:read.',
  })
  @ApiParam({ name: 'id', type: String, format: 'uuid' })
  @ApiQuery({ name: 'page', required: false, type: Number })
  @ApiQuery({ name: 'pageSize', required: false, type: Number, description: '1-100, default 50' })
  @ApiResponse({ status: 200, description: '`{ items, total, page, pageSize }`' })
  @ApiResponse({ status: 403, description: 'Missing ontologies:read' })
  @ApiResponse({ status: 404, description: 'Ontology not found' })
  async listRuns(@Param('id', ParseUUIDPipe) id: string, @Query() query: DoctorRunsQueryDto) {
    return this.read.listRuns(id, query);
  }

  @Get('runs/:runId')
  @Auth({ permissions: [PERMISSIONS.ONTOLOGIES_READ] })
  @ApiOperation({ summary: 'One check-up with its layers and progress', description: 'Requires ontologies:read.' })
  @ApiParam({ name: 'id', type: String, format: 'uuid' })
  @ApiParam({ name: 'runId', type: String, format: 'uuid' })
  @ApiResponse({ status: 200, description: 'The run; `progress` is null once it has ended' })
  @ApiResponse({ status: 403, description: 'Missing ontologies:read' })
  @ApiResponse({ status: 404, description: 'Run not found' })
  async getRun(@Param('id', ParseUUIDPipe) id: string, @Param('runId', ParseUUIDPipe) runId: string) {
    return this.read.getRun(id, runId);
  }

  @Post('runs/:runId/cancel')
  @Auth({ permissions: [PERMISSIONS.ONTOLOGIES_WRITE] })
  @HttpCode(HttpStatus.ACCEPTED)
  @ApiOperation({
    summary: 'Cancel a live check-up',
    description: 'The run ends as cancelled and keeps no findings. Requires ontologies:write.',
  })
  @ApiParam({ name: 'id', type: String, format: 'uuid' })
  @ApiParam({ name: 'runId', type: String, format: 'uuid' })
  @ApiResponse({ status: 202, description: '`{ runId, status: "cancelling" }`' })
  @ApiResponse({ status: 403, description: 'Missing ontologies:write' })
  @ApiResponse({ status: 404, description: 'Run not found' })
  @ApiResponse({ status: 409, description: 'DOCTOR_NOT_LIVE: the run has already ended' })
  async cancel(@Param('id', ParseUUIDPipe) id: string, @Param('runId', ParseUUIDPipe) runId: string) {
    return this.runs.cancelRun(id, runId);
  }

  @Get('runs/:runId/findings')
  @Auth({ permissions: [PERMISSIONS.ONTOLOGIES_READ] })
  @ApiOperation({
    summary: 'The findings of a check-up, the worst first',
    description:
      'A finding that another one explains is not listed: its cause has `foldedCount`, and the finding route returns it under `folded`. `counts` is for the whole run; `groups` counts by business concept under the severity, layer and acknowledged filters (concept null = the whole ontology). `isNew` marks a finding the previous completed run does not have. In the latest completed run a finding acknowledged now has `acknowledged` and is not in `counts`; an older run is as recorded. Findings hold ids, names, codes and counts, never a data value, question text or SQL. Requires ontologies:read.',
  })
  @ApiParam({ name: 'id', type: String, format: 'uuid' })
  @ApiParam({ name: 'runId', type: String, format: 'uuid' })
  @ApiQuery({ name: 'severity', required: false, isArray: true, enum: ['breaking', 'degraded', 'inconclusive', 'info'] })
  @ApiQuery({ name: 'layer', required: false, enum: ['warehouse', 'semantic_model', 'business_ontology', 'verified_queries'] })
  @ApiQuery({ name: 'concept', required: false, type: String, description: 'A business concept, or `~whole` for the findings of the whole ontology' })
  @ApiQuery({ name: 'acknowledged', required: false, enum: ['true', 'false'], description: 'Only the acknowledged findings, or only the others' })
  @ApiQuery({ name: 'page', required: false, type: Number })
  @ApiQuery({ name: 'pageSize', required: false, type: Number, description: '1-100, default 50' })
  @ApiResponse({ status: 200, description: '`{ items, total, page, pageSize, counts, groups }`' })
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
  @Auth({ permissions: [PERMISSIONS.ONTOLOGIES_READ] })
  @ApiOperation({
    summary: 'One finding with what it affects, the findings folded under it and its treatment',
    description:
      '`resolved` holds the current question of each verified query and the domain of each concept it names; what was deleted since is left out. Requires ontologies:read.',
  })
  @ApiParam({ name: 'id', type: String, format: 'uuid' })
  @ApiParam({ name: 'runId', type: String, format: 'uuid' })
  @ApiParam({ name: 'findingId', type: String, format: 'uuid' })
  @ApiResponse({ status: 200, description: 'The finding' })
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

  @Put('acknowledgements/:fingerprint')
  @Auth({ permissions: [PERMISSIONS.ONTOLOGIES_WRITE] })
  @ApiOperation({
    summary: 'Acknowledge a finding for a number of days',
    description:
      'Until then the finding does not count in the verdict and counts of the latest check-up. Replaces the acknowledgement it has. The finding must be in the latest completed run. No stored run changes. Requires ontologies:write. Audited as ontology.doctor_finding_acknowledged (fingerprint, code and days only).',
  })
  @ApiParam({ name: 'id', type: String, format: 'uuid' })
  @ApiParam({ name: 'fingerprint', type: String, description: 'The `fingerprint` of the finding (64 hex characters)' })
  @ApiBody({ schema: { type: 'object', required: ['days'], properties: { days: { type: 'integer', minimum: 1, maximum: 30 } } } })
  @ApiResponse({ status: 200, description: '`{ fingerprint, until }`' })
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
  @Auth({ permissions: [PERMISSIONS.ONTOLOGIES_WRITE] })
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
