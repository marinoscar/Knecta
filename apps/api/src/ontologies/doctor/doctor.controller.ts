import { Body, Controller, Get, HttpCode, HttpStatus, Param, ParseUUIDPipe, Post, Query } from '@nestjs/common';
import { ApiBody, ApiOperation, ApiParam, ApiQuery, ApiResponse, ApiTags } from '@nestjs/swagger';
import { Auth } from '../../auth/decorators/auth.decorator';
import { CurrentUser } from '../../auth/decorators/current-user.decorator';
import type { RequestUser } from '../../auth/interfaces/authenticated-user.interface';
import { PERMISSIONS } from '../../common/constants/roles.constants';
import { DoctorReadService } from './doctor-read.service';
import { DoctorRunService } from './doctor-run.service';
import { DoctorFindingsQueryDto, DoctorRunsQueryDto, StartDoctorRunDto } from './dto/doctor.dto';

/**
 * The Ontology Doctor (OD.6, #574): start a check-up, follow it and read its
 * findings. Every read needs `ontologies:read`; starting and cancelling a run
 * need `ontologies:write`. A check-up changes nothing but its own report.
 */
@ApiTags('Ontology Doctor')
@Controller('ontologies/:id/doctor')
export class DoctorController {
  constructor(
    private readonly runs: DoctorRunService,
    private readonly read: DoctorReadService,
  ) {}

  @Get()
  @Auth({ permissions: [PERMISSIONS.ONTOLOGIES_READ] })
  @ApiOperation({
    summary: 'The latest check-up of an ontology and the one in progress',
    description:
      '`{ enabled, latest, previousFailure, live }`. `latest` is the latest completed run; `previousFailure` (`{ runId, tier, errorCode, finishedAt }`) is set when the newest ended run failed after it; `live` is the queued or running one. Requires ontologies:read.',
  })
  @ApiParam({ name: 'id', type: String, format: 'uuid' })
  @ApiResponse({ status: 200, description: 'The overview' })
  @ApiResponse({ status: 403, description: 'Missing ontologies:read' })
  @ApiResponse({ status: 404, description: 'Ontology not found' })
  async overview(@Param('id', ParseUUIDPipe) id: string) {
    return this.read.getOverview(id);
  }

  @Post('runs')
  @Auth({ permissions: [PERMISSIONS.ONTOLOGIES_WRITE] })
  @HttpCode(HttpStatus.ACCEPTED)
  @ApiOperation({
    summary: 'Start a check-up',
    description:
      'Runs in the background: poll GET /api/ontologies/{id}/doctor/runs/{runId} until the status is completed, failed or cancelled. The quick check-up reads the catalog of the warehouse and stored state and runs no query on warehouse data. The full examination (tier full) does the same, then proves the relationships and dry-runs the metrics and active verified queries with read-only queries on the warehouse. Neither changes anything. One run per ontology at a time. Requires ontologies:write. Audited as ontology.doctor_run_started and ontology.doctor_run_completed.',
  })
  @ApiParam({ name: 'id', type: String, format: 'uuid' })
  @ApiBody({ required: false, schema: { type: 'object', properties: { tier: { type: 'string', enum: ['quick', 'full'], default: 'quick' } } } })
  @ApiResponse({ status: 202, description: '`{ runId, status: "queued" }`' })
  @ApiResponse({ status: 400, description: 'Invalid body' })
  @ApiResponse({ status: 403, description: 'Missing ontologies:write, or DOCTOR_DISABLED: switched off in system settings' })
  @ApiResponse({ status: 404, description: 'Ontology not found' })
  @ApiResponse({ status: 409, description: 'DOCTOR_RUNNING: a check-up of this ontology is live; ONTOLOGY_BUILDING: its graph is being built' })
  async start(@Param('id', ParseUUIDPipe) id: string, @Body() dto: StartDoctorRunDto, @CurrentUser('id') userId: string) {
    return this.runs.startRun(id, { tier: dto.tier, trigger: 'manual', userId });
  }

  @Get('runs')
  @Auth({ permissions: [PERMISSIONS.ONTOLOGIES_READ] })
  @ApiOperation({ summary: 'List the check-ups of an ontology, newest first', description: 'Requires ontologies:read.' })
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
      'A finding that another one explains is not listed: its cause has `foldedCount`, and the finding route returns it under `folded`. `counts` is for the whole run; `groups` counts by business concept under the severity and layer filters (concept null = the whole ontology). Findings hold ids, names, codes and counts, never a data value, question text or SQL. Requires ontologies:read.',
  })
  @ApiParam({ name: 'id', type: String, format: 'uuid' })
  @ApiParam({ name: 'runId', type: String, format: 'uuid' })
  @ApiQuery({ name: 'severity', required: false, isArray: true, enum: ['breaking', 'degraded', 'inconclusive', 'info'] })
  @ApiQuery({ name: 'layer', required: false, enum: ['warehouse', 'semantic_model', 'business_ontology', 'verified_queries'] })
  @ApiQuery({ name: 'concept', required: false, type: String, description: 'A business concept, or `~whole` for the findings of the whole ontology' })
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
}
