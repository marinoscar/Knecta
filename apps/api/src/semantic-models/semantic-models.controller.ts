import {
  Controller,
  Get,
  Post,
  Patch,
  Delete,
  Param,
  Query,
  Body,
  ParseUUIDPipe,
  HttpCode,
  HttpStatus,
  Headers,
  Res,
} from '@nestjs/common';
import type { FastifyReply } from 'fastify';
import {
  ApiTags,
  ApiOperation,
  ApiResponse,
  ApiParam,
  ApiQuery,
  ApiHeader,
  ApiProduces,
} from '@nestjs/swagger';

import { SemanticModelsService } from './semantic-models.service';
import { Auth } from '../auth/decorators/auth.decorator';
import { CurrentUser } from '../auth/decorators/current-user.decorator';
import { PERMISSIONS } from '../common/constants/roles.constants';
import { ModelQueryDto } from './dto/model-query.dto';
import { UpdateModelDto } from './dto/update-model.dto';
import { CreateRunDto } from './dto/create-run.dto';
import { ValidateModelDto } from './dto/validate-model.dto';
import { parseModelVersion } from './elements/semantic-model-elements.service';
import { ExportModelQueryDto } from './dto/export-model-query.dto';

@ApiTags('Semantic Models')
@Controller('semantic-models')
export class SemanticModelsController {
  constructor(private readonly service: SemanticModelsService) {}

  @Get()
  @Auth({ permissions: [PERMISSIONS.SEMANTIC_MODELS_READ] })
  @ApiOperation({ summary: 'List semantic models' })
  @ApiQuery({ name: 'page', required: false, type: Number })
  @ApiQuery({ name: 'pageSize', required: false, type: Number })
  @ApiQuery({ name: 'search', required: false, type: String })
  @ApiQuery({ name: 'status', required: false, enum: ['draft', 'generating', 'ready', 'failed'] })
  @ApiQuery({ name: 'connectionId', required: false, type: String })
  @ApiQuery({ name: 'sortBy', required: false, enum: ['name', 'status', 'createdAt', 'updatedAt'] })
  @ApiQuery({ name: 'sortOrder', required: false, enum: ['asc', 'desc'] })
  @ApiResponse({ status: 200, description: 'Paginated list of semantic models' })
  async list(
    @Query() query: ModelQueryDto,
  ) {
    return this.service.list(query);
  }

  @Post('runs')
  @Auth({ permissions: [PERMISSIONS.SEMANTIC_MODELS_GENERATE] })
  @ApiOperation({ summary: 'Create a new semantic model run' })
  @ApiResponse({ status: 201, description: 'Run created' })
  @ApiResponse({ status: 400, description: 'Invalid request data' })
  async createRun(
    @Body() dto: CreateRunDto,
    @CurrentUser('id') userId: string,
  ) {
    return this.service.createRun(dto, userId);
  }

  @Get('runs/:runId')
  @Auth({ permissions: [PERMISSIONS.SEMANTIC_MODELS_READ] })
  @ApiOperation({ summary: 'Get semantic model run by ID' })
  @ApiParam({ name: 'runId', type: String, format: 'uuid' })
  @ApiResponse({ status: 200, description: 'Run found' })
  @ApiResponse({ status: 404, description: 'Run not found' })
  async getRun(
    @Param('runId', ParseUUIDPipe) runId: string,
  ) {
    return this.service.getRun(runId);
  }

  @Get('runs/:runId/traces')
  @Auth({ permissions: [PERMISSIONS.SEMANTIC_MODELS_READ] })
  @ApiOperation({
    summary: 'Get the LLM traces of a semantic model run',
    description:
      'One entry per LLM call of the generation run, in call order: phase, purpose, provider, model, ' +
      'reasoning effort, prompts, response, tokens and timing. Prompts can hold sample values from the warehouse.',
  })
  @ApiParam({ name: 'runId', type: String, format: 'uuid' })
  @ApiResponse({ status: 200, description: 'LLM traces returned' })
  @ApiResponse({ status: 403, description: 'Missing semantic_models:read' })
  @ApiResponse({ status: 404, description: 'Run not found' })
  async getRunTraces(
    @Param('runId', ParseUUIDPipe) runId: string,
  ) {
    const traces = await this.service.getRunTraces(runId);
    return { data: traces };
  }

  @Post('runs/:runId/cancel')
  @Auth({ permissions: [PERMISSIONS.SEMANTIC_MODELS_GENERATE] })
  @ApiOperation({ summary: 'Cancel a semantic model run' })
  @ApiParam({ name: 'runId', type: String, format: 'uuid' })
  @ApiResponse({ status: 200, description: 'Run cancelled' })
  @ApiResponse({ status: 404, description: 'Run not found' })
  @ApiResponse({ status: 400, description: 'Run cannot be cancelled' })
  async cancelRun(
    @Param('runId', ParseUUIDPipe) runId: string,
    @CurrentUser('id') userId: string,
  ) {
    return this.service.cancelRun(runId, userId);
  }

  @Get('runs')
  @Auth({ permissions: [PERMISSIONS.SEMANTIC_MODELS_READ] })
  @ApiOperation({ summary: 'List all runs' })
  @ApiQuery({ name: 'page', required: false, type: Number })
  @ApiQuery({ name: 'pageSize', required: false, type: Number })
  @ApiQuery({ name: 'status', required: false, type: String })
  @ApiResponse({ status: 200, description: 'Paginated list of runs' })
  async listAllRuns(
    @Query('page') page?: string,
    @Query('pageSize') pageSize?: string,
    @Query('status') status?: string,
  ) {
    return this.service.listAllRuns({
      page: page ? parseInt(page, 10) : undefined,
      pageSize: pageSize ? parseInt(pageSize, 10) : undefined,
      status,
    });
  }

  @Delete('runs/:runId')
  @Auth({ permissions: [PERMISSIONS.SEMANTIC_MODELS_DELETE] })
  @ApiOperation({ summary: 'Delete a failed or cancelled run' })
  @ApiParam({ name: 'runId', type: String, format: 'uuid' })
  @ApiResponse({ status: 204, description: 'Run deleted' })
  @ApiResponse({ status: 404, description: 'Run not found' })
  @ApiResponse({ status: 400, description: 'Only failed or cancelled runs can be deleted' })
  @HttpCode(HttpStatus.NO_CONTENT)
  async deleteRun(
    @Param('runId', ParseUUIDPipe) runId: string,
    @CurrentUser('id') userId: string,
  ) {
    await this.service.deleteRun(runId, userId);
  }

  @Post('validate')
  @HttpCode(HttpStatus.OK)
  @Auth({ permissions: [PERMISSIONS.SEMANTIC_MODELS_WRITE] })
  @ApiOperation({
    summary: 'Validate a semantic model structure and its Ossie conformance',
    description:
      'Runs the structural checks, normalizes the document (root version, Knecta values into custom_extensions) and validates it against the vendored official Ossie 0.1.1 JSON Schema. Nothing is saved.',
  })
  @ApiResponse({
    status: 200,
    description:
      '{ isValid, fatalIssues, fixedIssues, warnings, specVersion, specValid, problems: [{ pointer (JSON Pointer), message }], truncated, normalization }',
  })
  async validate(
    @Body() dto: ValidateModelDto,
  ) {
    return this.service.validateModel(dto.model);
  }

  @Get(':id')
  @Auth({ permissions: [PERMISSIONS.SEMANTIC_MODELS_READ] })
  @ApiOperation({ summary: 'Get semantic model by ID' })
  @ApiParam({ name: 'id', type: String, format: 'uuid' })
  @ApiResponse({
    status: 200,
    description:
      'Model found, with specVersion, specValid, specProblems and specValidatedAt (the Ossie schema result of the last validation; null before the first)',
  })
  @ApiResponse({ status: 404, description: 'Model not found' })
  async getById(
    @Param('id', ParseUUIDPipe) id: string,
  ) {
    return this.service.getById(id);
  }

  @Patch(':id')
  @Auth({ permissions: [PERMISSIONS.SEMANTIC_MODELS_WRITE] })
  @ApiOperation({ summary: 'Update a semantic model' })
  @ApiParam({ name: 'id', type: String, format: 'uuid' })
  @ApiResponse({ status: 200, description: 'Model updated' })
  @ApiResponse({ status: 404, description: 'Model not found' })
  @ApiResponse({ status: 400, description: 'Invalid request data' })
  @ApiResponse({
    status: 422,
    description:
      'Model validation failed: structural fatalIssues, or code OSSIE_SCHEMA_INVALID with details.problems = [{ pointer, message }]',
  })
  @ApiResponse({ status: 409, description: 'If-Match names a model version that is no longer current' })
  @ApiHeader({ name: 'If-Match', required: false, description: 'Optional model version; 409 MODEL_VERSION_STALE when it is no longer current' })
  async update(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: UpdateModelDto,
    @CurrentUser('id') userId: string,
    @Headers('if-match') ifMatch?: string,
  ) {
    return this.service.update(id, dto, userId, parseModelVersion(ifMatch));
  }

  @Delete(':id')
  @Auth({ permissions: [PERMISSIONS.SEMANTIC_MODELS_DELETE] })
  @HttpCode(HttpStatus.NO_CONTENT)
  @ApiOperation({ summary: 'Delete a semantic model' })
  @ApiParam({ name: 'id', type: String, format: 'uuid' })
  @ApiResponse({ status: 204, description: 'Model deleted' })
  @ApiResponse({ status: 404, description: 'Model not found' })
  async delete(
    @Param('id', ParseUUIDPipe) id: string,
    @CurrentUser('id') userId: string,
  ) {
    await this.service.delete(id, userId);
  }

  @Get(':id/yaml')
  @Auth({ permissions: [PERMISSIONS.SEMANTIC_MODELS_READ] })
  @ApiOperation({ summary: 'Export semantic model as YAML' })
  @ApiParam({ name: 'id', type: String, format: 'uuid' })
  @ApiResponse({
    status: 200,
    description: '{ yaml, name, specVersion, specValid, problems }: the normalized Ossie document and its schema result',
  })
  @ApiResponse({ status: 404, description: 'Model not found' })
  @ApiResponse({ status: 400, description: 'No model data to export' })
  async exportYaml(
    @Param('id', ParseUUIDPipe) id: string,
  ) {
    return this.service.exportYaml(id);
  }

  @Get(':id/export')
  @Auth({ permissions: [PERMISSIONS.SEMANTIC_MODELS_READ] })
  @ApiOperation({
    summary: 'Export a semantic model as an Ossie document (semantic_models:read)',
    description:
      'format=yaml (default) or json; spec=0.1.1 (default, the stored shape) or 0.3 (Ossie 0.3.0.dev0, an unreleased development ' +
      'version, produced by the export adapter). Sent as an attachment. Response headers: X-Ossie-Spec-Version, ' +
      'X-Ossie-Spec-Status (released or development), X-Ossie-Schema-Valid (true or false against the pinned schema of that ' +
      'version) and, for 0.3, X-Ossie-Lossy-Mappings (how many mappings could not carry information portably).',
  })
  @ApiParam({ name: 'id', type: String, format: 'uuid' })
  @ApiQuery({ name: 'format', required: false, enum: ['yaml', 'json'] })
  @ApiQuery({ name: 'spec', required: false, enum: ['0.1.1', '0.3'] })
  @ApiProduces('application/yaml', 'application/json')
  @ApiResponse({ status: 200, description: 'The Ossie document' })
  @ApiResponse({ status: 400, description: 'No model data to export, or an invalid format or spec' })
  @ApiResponse({ status: 404, description: 'Model not found' })
  async exportDocument(
    @Param('id', ParseUUIDPipe) id: string,
    @Query() query: ExportModelQueryDto,
    @Res() res: FastifyReply,
  ) {
    const out = await this.service.exportDocument(id, query);
    res
      .header('Content-Type', out.contentType)
      .header('Content-Disposition', `attachment; filename="${out.fileName}"`)
      .header('X-Ossie-Spec-Version', out.specVersion)
      .header('X-Ossie-Spec-Status', out.developmentVersion ? 'development' : 'released')
      .header('X-Ossie-Schema-Valid', String(out.schemaValid));
    if (query.spec === '0.3') res.header('X-Ossie-Lossy-Mappings', String(out.lossyMappings));
    res.send(out.body);
  }

  @Get(':id/runs')
  @Auth({ permissions: [PERMISSIONS.SEMANTIC_MODELS_READ] })
  @ApiOperation({ summary: 'List runs for a semantic model' })
  @ApiParam({ name: 'id', type: String, format: 'uuid' })
  @ApiResponse({ status: 200, description: 'List of runs' })
  @ApiResponse({ status: 404, description: 'Model not found' })
  async listRuns(
    @Param('id', ParseUUIDPipe) id: string,
  ) {
    return this.service.listRuns(id);
  }
}
