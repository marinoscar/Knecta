import {
  Controller,
  Get,
  Post,
  Patch,
  Delete,
  Param,
  Query,
  Body,
  HttpCode,
  HttpStatus,
  Headers,
  Res,
} from '@nestjs/common';
import type { FastifyReply } from 'fastify';
import { RunStatus } from '@prisma/client';
import {
  ApiOperation,
  ApiResponse,
  ApiParam,
  ApiQuery,
  ApiHeader,
  ApiBody,
} from '@nestjs/swagger';
import { TOKEN_BUDGET_429 } from '../ai-usage/token-budget.exception';
import { validate } from 'nestjs-zod';

import { SemanticModelsService } from './semantic-models.service';
import { AccessService } from '../access/access.service';
import { Auth } from '../auth/decorators/auth.decorator';
import { AcceptsLargeBody, LARGE_BODY_413, LARGE_BODY_DESCRIPTION } from '../common/body-limit/large-body';
import { CurrentUser } from '../auth/decorators/current-user.decorator';
import type { RequestUser } from '../auth/interfaces/authenticated-user.interface';
import { PERMISSIONS } from '../common/constants/roles.constants';
import { ParseUUIDPipe } from '../common/pipes/parse-uuid.pipe';
import { ModelQueryDto } from './dto/model-query.dto';
import { SemanticModelRunsQueryDto } from './dto/runs-query.dto';
import { UpdateModelDto } from './dto/update-model.dto';
import { CreateRunDto } from './dto/create-run.dto';
import { ValidateModelDto } from './dto/validate-model.dto';
import { parseModelVersion } from './elements/semantic-model-elements.service';
import { ExportModelQueryDto } from './dto/export-model-query.dto';
import { ImportModelDto, ImportNewModelDto, ValidateStoredModelDto, validateStoredModelSchema } from './dto/import-model.dto';
import { SemanticModelInterchangeService } from './interchange/semantic-model-interchange.service';
import { ModelFromFileService } from './interchange/model-from-file.service';
import { ApiTag } from '../openapi/api-tags';
import { ApiBareData, ApiData, ApiDownload, openObject } from '../openapi/response-schema';
import { LlmTraceSchema, ModelImportResultSchema, ModelValidateResultSchema, ModelValidationSchema, NewModelFromFileSchema, SemanticModelDeletingSchema, SemanticModelDetailSchema, SemanticModelPageSchema, SemanticModelRunDetailSchema, SemanticModelRunPageSchema, SemanticModelRunSchema, SemanticModelRunSummarySchema, SemanticModelUpdatedSchema, SemanticModelYamlSchema } from './semantic-models.responses';
import { RequestBudget } from '../common/decorators/request-budget.decorator';


/** What the reads of runs add to the stored run. */
const RUN_SUMMARY_DESCRIPTION =
  'Each run carries `sources` ([{ key, connectionId, connectionName, dbType, databaseName }], in the order of its tables; `key` is that of ' +
  'the source of its model, null without one; `connectionName` and `dbType` are null when the connection was deleted) and `contextSummary` ' +
  '({ parts, files, characters }: counts, never the text; `parts` and `files` are null when the run recorded its context as one text only).';

@ApiTag('SEMANTIC_MODELS')
@Controller('semantic-models')
export class SemanticModelsController {
  constructor(
    private readonly service: SemanticModelsService,
    private readonly interchange: SemanticModelInterchangeService,
    private readonly fromFile: ModelFromFileService,
    private readonly access: AccessService,
  ) {}

  @Get()
  @Auth({ permissions: [PERMISSIONS.SEMANTIC_MODELS_READ], access: 'in-service' })
  @ApiOperation({ summary: 'List semantic models' })
  @ApiQuery({ name: 'page', required: false, type: Number })
  @ApiQuery({ name: 'pageSize', required: false, type: Number })
  @ApiQuery({ name: 'search', required: false, type: String })
  @ApiQuery({ name: 'status', required: false, enum: ['draft', 'generating', 'ready', 'failed', 'deleting'] })
  @ApiQuery({ name: 'connectionId', required: false, type: String })
  @ApiQuery({ name: 'sortBy', required: false, enum: ['name', 'status', 'createdAt', 'updatedAt'] })
  @ApiQuery({ name: 'sortOrder', required: false, enum: ['asc', 'desc'] })
  @ApiData(SemanticModelPageSchema, { description: 'Paginated list of semantic models, each with its `deletion` (null unless it is being deleted); `connectionId` keeps the models with any source on that connection' })
  async list(
    @Query() query: ModelQueryDto,
    @CurrentUser() user: RequestUser,
  ) {
    return this.access.withAccessPage(user, 'semantic_model', await this.service.list(query, user));
  }

  @Post('runs')
  @ApiTag('MODEL_RUNS')
  @Auth({ permissions: [PERMISSIONS.SEMANTIC_MODELS_GENERATE, PERMISSIONS.CONNECTIONS_READ], access: 'in-service' })
  @AcceptsLargeBody()
  @ApiOperation({
    summary: 'Start a run that generates a semantic model',
    description:
      'The run works in the background from this request on; follow it with GET /runs/{runId}. ' +
      'Send `{ draftId }` alone to start from a draft of yours: its name, description, tables and context become those of the run, and the draft ' +
      'is deleted with the start; a refused run leaves it as it was. A file that could not be read is left out of what the run reads and stays in its `contextParts`. ' +
      'Without a draft, name the model in `name`. ' +
      'Name the tables in `selection`: 1 to 2,000 references from at most 20 connections. The older fields connectionId, ' +
      'databaseName, selectedSchemas and selectedTables (`schema.table`) are deprecated and converted; send one form only. ' +
      'Every connection must have been tested successfully (one made by a data import need not) and be able to list its tables. ' +
      'Each table is read on its own connection and all of them become one model. A connection that cannot be read fails its own tables only. ' +
      'The generation context is given as `contextParts` ([{ kind: text|file|sql, title, text }], read in order), or as one text in `context` or ' +
      '`instructions` (the older name): at most one of the three. Every AI step reads all of it, first in its prompt, or of a large one the typed text, the general sections of the files and the sections about its tables. It becomes the ' +
      `generation context of the model. ${LARGE_BODY_DESCRIPTION} ` +
      'The name must be one no semantic model has, compared trimmed and without case.',
  })
  @ApiData(SemanticModelRunSchema, { status: 201, description: 'The run, which has started, with its `selection` and `progress`; `contextParts` is answered by GET /runs/{runId} only' })
  @ApiResponse({ status: 400, description: 'Invalid request data, both `selection` and the older fields, more than one of contextParts, context and instructions, another field with draftId, or DRAFT_INCOMPLETE: the draft has no name or no tables (details.missing)' })
  @ApiResponse({ status: 403, description: 'Missing semantic_models:generate or connections:read' })
  @ApiResponse({ status: 404, description: 'A connection does not exist or you have no access to it, the data import does not exist or is not yours, or DRAFT_NOT_FOUND: the draft is gone, or another person\'s' })
  @ApiResponse({
    status: 409,
    description:
      'SEMANTIC_MODEL_NAME_TAKEN: a semantic model already has the name; or RUN_IN_PROGRESS (details: { runId }): you already started a run ' +
      'with this name and it is still running; LLM_NOT_CONFIGURED: there is no AI provider; CONTEXT_FILE_READING: a file of the draft is still being read; DRAFT_CHANGED: the draft changed ' +
      'while its run was checked, try again. No run is created',
  })
  @ApiResponse({ status: 413, description: LARGE_BODY_413 })
  @ApiResponse({
    status: 422,
    description:
      'SOURCE_NOT_DISCOVERABLE (details: { connectionId, reason: not_tested|no_discovery }) or ' +
      'SELECTION_TOO_LARGE (details: { limit: tables|connections, max }), or ' +
      'CONTEXT_EXCEEDS_MODEL_WINDOW (details: { generalTokens, budgetTokens, window }): the typed text and the sections of the files that name no ' +
      'table are too large for a call of a model whose window is known. No run is created',
  })
  @ApiResponse({ status: 429, description: TOKEN_BUDGET_429 })
  @ApiResponse({ status: 503, description: 'BULK_TIMEOUT: storing the run with its context took too long; no run is created' })
  async createRun(
    @Body() dto: CreateRunDto,
    @CurrentUser() user: RequestUser,
  ) {
    return this.service.createRun(dto, user);
  }

  @Get('runs/:runId')
  @ApiTag('MODEL_RUNS')
  @Auth({ permissions: [PERMISSIONS.SEMANTIC_MODELS_READ], access: 'in-service' })
  @ApiOperation({
    summary: 'Get a run',
    description:
      'The run with its generation context, as one text in `instructions` and as `contextParts` ([{ id, kind: text|file|sql, title, text, fileName, readStatus, readCode, … }], ' +
      'null when the run stored none; a file that could not be read is listed with its `readCode`). The lists of runs leave `contextParts` out. ' +
      RUN_SUMMARY_DESCRIPTION,
  })
  @ApiParam({ name: 'runId', type: String, format: 'uuid' })
  @ApiData(SemanticModelRunDetailSchema, { description: 'The run, with its `progress`' })
  @ApiResponse({ status: 404, description: 'Run not found' })
  async getRun(
    @Param('runId', ParseUUIDPipe) runId: string,
    @CurrentUser() user: RequestUser,
  ) {
    return this.service.getRunWithContext(runId, user);
  }

  @Get('runs/:runId/traces')
  @ApiTag('MODEL_RUNS')
  @Auth({ permissions: [PERMISSIONS.SEMANTIC_MODELS_READ], access: 'in-service' })
  @ApiOperation({
    summary: 'List the LLM traces of a run',
    description:
      'One entry per LLM call of the generation run, in call order: phase, purpose, provider, model, ' +
      'reasoning effort, prompts, response, tokens and timing. Prompts can hold sample values from the warehouse.',
  })
  @ApiParam({ name: 'runId', type: String, format: 'uuid' })
  @ApiBareData(LlmTraceSchema.array(), { description: 'LLM traces returned' })
  @ApiResponse({ status: 403, description: 'Missing semantic_models:read, or ACCESS_LEVEL_REQUIRED: it needs "edit" on the semantic model of the run' })
  @ApiResponse({ status: 404, description: 'Run not found' })
  async getRunTraces(
    @Param('runId', ParseUUIDPipe) runId: string,
    @CurrentUser() user: RequestUser,
  ) {
    const traces = await this.service.getRunTraces(runId, user);
    return { data: traces };
  }

  @Post('runs/:runId/cancel')
  @ApiTag('MODEL_RUNS')
  @Auth({ permissions: [PERMISSIONS.SEMANTIC_MODELS_GENERATE], access: 'in-service' })
  @HttpCode(HttpStatus.ACCEPTED)
  @ApiOperation({ summary: 'Cancel a run', description: 'The run is cancelled at once and saves no model; its work stops shortly after.' })
  @ApiParam({ name: 'runId', type: String, format: 'uuid' })
  @ApiData(SemanticModelRunSchema, { status: 202, description: 'The run, which is cancelled' })
  @ApiResponse({ status: 404, description: 'Run not found' })
  @ApiResponse({ status: 409, description: 'RUN_ENDED: the run has already ended, and stays as it is' })
  async cancelRun(
    @Param('runId', ParseUUIDPipe) runId: string,
    @CurrentUser() user: RequestUser,
  ) {
    return this.service.cancelRun(runId, user);
  }

  @Get('runs')
  @ApiTag('MODEL_RUNS')
  @Auth({ permissions: [PERMISSIONS.SEMANTIC_MODELS_READ], access: 'in-service' })
  @ApiOperation({ summary: 'List the runs of the semantic models you have access to', description: `With your own runs that have no semantic model yet; an administrator gets every run. ${RUN_SUMMARY_DESCRIPTION}` })
  @ApiQuery({ name: 'page', required: false, type: Number, description: 'Default 1' })
  @ApiQuery({ name: 'pageSize', required: false, type: Number, description: 'Default 20' })
  @ApiQuery({ name: 'status', required: false, enum: RunStatus })
  @ApiData(SemanticModelRunPageSchema, { description: 'Paginated list of runs' })
  @ApiResponse({ status: 400, description: 'Invalid page, pageSize or status' })
  async listAllRuns(@Query() query: SemanticModelRunsQueryDto, @CurrentUser() user: RequestUser) {
    return this.service.listAllRuns(query, user);
  }

  @Delete('runs/:runId')
  @ApiTag('MODEL_RUNS')
  @Auth({ permissions: [PERMISSIONS.SEMANTIC_MODELS_DELETE], access: 'in-service' })
  @ApiOperation({ summary: 'Delete a failed or cancelled run' })
  @ApiParam({ name: 'runId', type: String, format: 'uuid' })
  @ApiResponse({ status: 204, description: 'Run deleted' })
  @ApiResponse({ status: 404, description: 'Run not found' })
  @ApiResponse({ status: 400, description: 'Only failed or cancelled runs can be deleted' })
  @HttpCode(HttpStatus.NO_CONTENT)
  async deleteRun(
    @Param('runId', ParseUUIDPipe) runId: string,
    @CurrentUser() user: RequestUser,
  ) {
    await this.service.deleteRun(runId, user);
  }

  @Post('validate')
  @ApiTag('MODEL_DOCUMENTS')
  @HttpCode(HttpStatus.OK)
  @Auth({ permissions: [PERMISSIONS.SEMANTIC_MODELS_WRITE] })
  @ApiOperation({
    summary: 'Validate a semantic model sent in the request',
    description:
      'Runs the structural checks, normalizes the document (root version, Knecta values into custom_extensions) and validates it against the vendored official Ossie 0.1.1 JSON Schema. Nothing is saved.',
  })
  @ApiData(ModelValidationSchema, { description: '{ isValid, fatalIssues, fixedIssues, warnings, specVersion, specValid, problems: [{ pointer (JSON Pointer), message }], truncated, normalization }' })
  async validate(
    @Body() dto: ValidateModelDto,
  ) {
    return this.service.validateModel(dto.model);
  }

  @Get(':id')
  @Auth({ permissions: [PERMISSIONS.SEMANTIC_MODELS_READ], access: { type: 'semantic_model', level: 'use', param: 'id' } })
  @ApiOperation({ summary: 'Get a semantic model' })
  @ApiParam({ name: 'id', type: String, format: 'uuid' })
  @ApiData(SemanticModelDetailSchema, { description: 'Model found, with its sources, its `deletion` (null unless it is being deleted), and specVersion, specValid, specProblems and specValidatedAt (the Ossie schema result of the last validation; null before the first)' })
  @ApiResponse({ status: 404, description: 'Model not found' })
  async getById(
    @Param('id', ParseUUIDPipe) id: string,
    @CurrentUser() user: RequestUser,
  ) {
    return this.service.getForPerson(id, user);
  }

  @Patch(':id')
  @RequestBudget()
  @Auth({ permissions: [PERMISSIONS.SEMANTIC_MODELS_WRITE], access: { type: 'semantic_model', level: 'edit', param: 'id' } })
  @ApiOperation({ summary: 'Update a semantic model' })
  @ApiParam({ name: 'id', type: String, format: 'uuid' })
  @ApiData(SemanticModelUpdatedSchema, { description: 'Model updated' })
  @ApiResponse({ status: 403, description: 'CONNECTION_ACCESS_REQUIRED (details.sourceKeys): it changes more than texts of a dataset whose connection you may not use. Nothing is changed' })
  @ApiResponse({ status: 404, description: 'Model not found' })
  @ApiResponse({ status: 400, description: 'Invalid request data' })
  @ApiResponse({
    status: 422,
    description:
      'Model validation failed: structural fatalIssues, or code OSSIE_SCHEMA_INVALID with details.problems = [{ pointer, message }]',
  })
  @ApiResponse({ status: 409, description: 'MODEL_VERSION_STALE: If-Match names a model version that is no longer current. SEMANTIC_MODEL_DELETING: the model is being deleted' })
  @ApiHeader({ name: 'If-Match', required: false, description: 'Optional model version; 409 MODEL_VERSION_STALE when it is no longer current' })
  async update(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: UpdateModelDto,
    @CurrentUser() user: RequestUser,
    @Headers('if-match') ifMatch?: string,
  ) {
    return this.access.withAccess(user, 'semantic_model', await this.service.update(id, dto, user, parseModelVersion(ifMatch)));
  }

  @Delete(':id')
  @Auth({ permissions: [PERMISSIONS.SEMANTIC_MODELS_DELETE], access: { type: 'semantic_model', level: 'owner', param: 'id' } })
  @HttpCode(HttpStatus.ACCEPTED)
  @ApiOperation({
    summary: 'Delete a semantic model in the background',
    description:
      'For a model that no ontology uses. Takes it out of use, answers at once with status "deleting" and its `deletion`, and deletes the review, the runs with their traces and the rest in four steps; ' +
      'poll GET /api/semantic-models/{id} until it answers 404. It cannot be stopped or undone. A step that fails is tried again, then the deletion is "stopped" and can be continued. ' +
      'While it is being deleted, every other write of the model answers 409 SEMANTIC_MODEL_DELETING. Requires semantic_models:delete. ' +
      'Audited as semantic_model.deletion_started, and semantic_model.deleted when it ends.',
  })
  @ApiParam({ name: 'id', type: String, format: 'uuid' })
  @ApiData(SemanticModelDeletingSchema, { status: 202, description: 'Deletion started; status is deleting' })
  @ApiResponse({ status: 404, description: 'Model not found' })
  @ApiResponse({
    status: 409,
    description:
      'Nothing is deleted. SEMANTIC_MODEL_IN_USE: `details.ontologies` lists the ontologies on the model that you have access to, of any status (`id`, `name`); `details.hidden` counts the others. ' +
      'RUN_IN_PROGRESS: a run of the model is pending or running (`details.runId`). SEMANTIC_MODEL_DELETING: it is being deleted already',
  })
  async delete(
    @Param('id', ParseUUIDPipe) id: string,
    @CurrentUser() user: RequestUser,
  ) {
    return this.access.withAccess(user, 'semantic_model', await this.service.delete(id, user));
  }

  @Post(':id/deletion/continue')
  @Auth({ permissions: [PERMISSIONS.SEMANTIC_MODELS_DELETE], access: { type: 'semantic_model', level: 'owner', param: 'id' } })
  @HttpCode(HttpStatus.ACCEPTED)
  @ApiOperation({
    summary: 'Continue a semantic model deletion that stopped',
    description:
      'Goes on in the background at the first step that is not done, and answers at once with the model and its `deletion`. ' +
      'Audited as semantic_model.deletion_continued.',
  })
  @ApiParam({ name: 'id', type: String, format: 'uuid' })
  @ApiData(SemanticModelDeletingSchema, { status: 202, description: 'Deletion continued; status is deleting' })
  @ApiResponse({ status: 404, description: 'Model not found, or it is not being deleted' })
  @ApiResponse({ status: 409, description: 'DELETION_RUNNING: the deletion is running' })
  async continueDeletion(
    @Param('id', ParseUUIDPipe) id: string,
    @CurrentUser() user: RequestUser,
  ) {
    return this.access.withAccess(user, 'semantic_model', await this.service.continueDeletion(id, user.id));
  }

  @Get(':id/yaml')
  @ApiTag('MODEL_DOCUMENTS')
  @Auth({ permissions: [PERMISSIONS.SEMANTIC_MODELS_READ], access: { type: 'semantic_model', level: 'use', param: 'id' } })
  @ApiOperation({
    summary: 'Get a semantic model for the YAML editor',
    description: 'Delegates to the export code (stored Ossie 0.1.1 shape) and answers JSON. Not audited; downloads use GET /:id/export.',
  })
  @ApiParam({ name: 'id', type: String, format: 'uuid' })
  @ApiData(SemanticModelYamlSchema, { description: '{ yaml, name, specVersion, specValid, problems }: the normalized Ossie document and its schema result' })
  @ApiResponse({ status: 404, description: 'Model not found' })
  @ApiResponse({ status: 400, description: 'No model data to export' })
  async exportYaml(
    @Param('id', ParseUUIDPipe) id: string,
  ) {
    return this.service.exportYaml(id);
  }

  @Get(':id/export')
  @ApiTag('MODEL_DOCUMENTS')
  @Auth({ permissions: [PERMISSIONS.SEMANTIC_MODELS_READ], access: { type: 'semantic_model', level: 'use', param: 'id' } })
  @ApiOperation({
    summary: 'Export a semantic model as an Ossie document',
    description:
      'format=yaml (default) or json; spec=0.1.1 (default, the stored shape) or 0.3 (Ossie 0.3.0.dev0, an unreleased development ' +
      'version, produced by the export adapter). Sent as an attachment. Response headers: X-Ossie-Spec-Version, ' +
      'X-Ossie-Spec-Status (released or development), X-Ossie-Schema-Valid (true or false against the pinned schema of that ' +
      'version) and, for 0.3, X-Ossie-Lossy-Mappings (how many mappings could not carry information portably). ' +
      'A dataset whose query reads several sources of the model keeps its query as `source` in both versions and is lossy: it ' +
      'counts in X-Ossie-Lossy-Mappings, sent then for 0.1.1 too, and is named in X-Ossie-Lossy-Datasets (names URL-encoded, comma-separated). ' +
      'Audited as semantic_model.exported (ids, format, spec and counts; never the document).',
  })
  @ApiParam({ name: 'id', type: String, format: 'uuid' })
  @ApiQuery({ name: 'format', required: false, enum: ['yaml', 'json'] })
  @ApiQuery({ name: 'spec', required: false, enum: ['0.1.1', '0.3'] })
  @ApiDownload({ 'application/yaml': null, 'application/json': openObject('An Ossie document of the version asked for: its schema is that of the Ossie specification.') }, { description: 'The Ossie document' })
  @ApiResponse({ status: 400, description: 'No model data to export, or an invalid format or spec' })
  @ApiResponse({ status: 404, description: 'Model not found' })
  async exportDocument(
    @Param('id', ParseUUIDPipe) id: string,
    @Query() query: ExportModelQueryDto,
    @Res() res: FastifyReply,
    @CurrentUser('id') userId: string,
  ) {
    const out = await this.service.exportDocument(id, query, userId);
    res
      .header('Content-Type', out.contentType)
      .header('Content-Disposition', `attachment; filename="${out.fileName}"`)
      .header('X-Ossie-Spec-Version', out.specVersion)
      .header('X-Ossie-Spec-Status', out.developmentVersion ? 'development' : 'released')
      .header('X-Ossie-Schema-Valid', String(out.schemaValid));
    // #676: a dataset whose query reads several sources is lossy in both versions, and named
    if (query.spec === '0.3' || out.crossSourceQueryDatasets.length > 0) res.header('X-Ossie-Lossy-Mappings', String(out.lossyMappings));
    if (out.crossSourceQueryDatasets.length > 0) {
      res.header('X-Ossie-Lossy-Datasets', out.crossSourceQueryDatasets.map((name) => encodeURIComponent(name)).join(','));
    }
    res.send(out.body);
  }

  @Post('import')
  @RequestBudget()
  @ApiTag('MODEL_DOCUMENTS')
  @Auth({ permissions: [PERMISSIONS.SEMANTIC_MODELS_WRITE, PERMISSIONS.CONNECTIONS_READ], access: 'in-service' })
  @ApiOperation({
    summary: 'Create a semantic model from an Ossie document',
    description:
      'Makes a new model from a file, without a generation run. The document is checked as in an import that replaces a model: the structural ' +
      'validator, the pinned Ossie schema of its version (0.1.1, or 0.3.0.dev0, read in the 0.1.1 shape; `lossy` lists what is left out) and the ' +
      'rules of query datasets. `sourceMap` says which connection and database each source of the document is, by its source_key, else by the ' +
      'database its `source` names (letter case ignored; a name the document does not use is ignored); `defaultSource` is for datasets that name ' +
      'neither. Without it they go to the only source, when there is one. A `database` of null keeps the databases the document names; another ' +
      'database than the one a table dataset names is written into its `source` (`databasesChanged`), and a dataset query is never rewritten. ' +
      'Equal targets become one source of the model, which keeps the source key of the document where it can. Every table is looked up in the ' +
      'catalog: a missing one is a warning (SOURCE_NOT_FOUND), and one that a dataset query reads is a problem (QUERY_TABLE_NOT_FOUND). ' +
      'Nothing runs on the warehouse and no AI model is called. `dryRun` answers the same and writes nothing. Pointers go into the document as ' +
      'given. The elements start as imported, needs_review and not_checked. Audited as semantic_model.created_from_file (ids and counts).',
  })
  @ApiData(NewModelFromFileSchema, { status: 200, description: 'Dry run: what would be created, or the problems. Nothing is written' })
  @ApiData(NewModelFromFileSchema, { status: 201, description: 'The model was created' })
  @ApiResponse({ status: 400, description: 'Invalid request body, more than 100 entries in `sourceMap` or more than 20 connections' })
  @ApiResponse({ status: 404, description: 'A connection does not exist, or you have no access to it' })
  @ApiResponse({ status: 409, description: 'SEMANTIC_MODEL_NAME_TAKEN: a semantic model already has the name, compared trimmed and without case; on a dry run too' })
  @ApiResponse({ status: 413, description: 'The request body is over the 1 MiB limit' })
  @ApiResponse({
    status: 422,
    description:
      'IMPORT_UNREADABLE (not YAML or JSON, or not an object), IMPORT_TOO_LARGE, OSSIE_VERSION_UNSUPPORTED (neither 0.1.1 nor 0.3.0.dev0); ' +
      'IMPORT_INVALID, not on a dry run (details.problems = [{ source, severity, pointer, message, code?, element? }]). On a dry run too: ' +
      'IMPORT_SOURCE_UNMAPPED (details = { unmapped: [{ dataset, source }], names: [{ name, databases, datasets }], unnamed: [dataset] }: ' +
      '`names` are the source names of the document without a connection, `source` is empty for a query dataset); ' +
      'SOURCE_SEVERAL_DATABASES (details = { name, databases }: the name covers several databases, so it takes a `database` of null); ' +
      'SOURCE_NOT_DISCOVERABLE (details = { connectionId, reason: not_tested|no_discovery })',
  })
  @ApiResponse({ status: 503, description: 'BULK_TIMEOUT: the write took too long, nothing was created' })
  async createFromFile(
    @Body() dto: ImportNewModelDto,
    @CurrentUser() user: RequestUser,
    @Res({ passthrough: true }) res: FastifyReply,
  ) {
    const result = await this.fromFile.create(dto, user);
    res.status(result.dryRun ? HttpStatus.OK : HttpStatus.CREATED);
    return result;
  }

  @Post(':id/import')
  @RequestBudget()
  @ApiTag('MODEL_DOCUMENTS')
  @HttpCode(HttpStatus.OK)
  @Auth({ permissions: [PERMISSIONS.SEMANTIC_MODELS_WRITE], access: { type: 'semantic_model', level: 'edit', param: 'id' } })
  @ApiOperation({
    summary: 'Import an Ossie document into a semantic model',
    description:
      'Body { document (YAML or JSON text, or an object), format?: yaml|json, mode: replace|merge, dryRun?, sourceMap? }. ' +
      'replace makes the document the model; merge adds and updates datasets, fields, relationships and metrics by name and never removes one. ' +
      'The document is checked by the structural validator and the pinned Ossie schema of its version. A 0.3.0.dev0 document (a development version) ' +
      'is read in the 0.1.1 shape Knecta stores; lossy lists what 0.1.1 has no place for, which is left out ({ pointer, code, element, detail? }). ' +
      'Pointers go into the document as given, except those with document: result in a merge. dryRun returns the diff per kind ' +
      '({ added, changed, removed } element keys), problems and warnings and saves nothing. Applying needs If-Match (the model version): ' +
      '428 IF_MATCH_REQUIRED when absent, 409 MODEL_VERSION_STALE when stale, 422 IMPORT_INVALID with details.problems. Added and changed ' +
      'elements get origin imported, needs_review, not_checked. Each dataset goes to the source of the model its source_key, else its database, ' +
      'names; sourceMap ({ database or source_key of the document: source key of the model }) says so where they differ, and a dataset no ' +
      'source covers is 422 IMPORT_SOURCE_UNMAPPED with details.unmapped, also on a dry run. Every dataset source is looked up on the connection; a missing one is a ' +
      'warning (SOURCE_NOT_FOUND). impact says which concepts of ontologies on the model lose their data; no ontology is changed. ' +
      'An import that changes nothing keeps the model version. Audited as semantic_model.imported (ids and counts).',
  })
  @ApiParam({ name: 'id', type: String, format: 'uuid' })
  @ApiHeader({ name: 'If-Match', required: false, description: 'The model version; required unless dryRun' })
  @ApiData(ModelImportResultSchema, { description: '{ dryRun, mode, valid, problems, warnings, fixedIssues, diff: { dataset|field|relationship|metric: { added, changed, removed } }, ' +
      'counts, modelChanged, documentChanged, sources, sourceMapping? (dry run: [{ dataset, sourceKey }]), normalization, ' +
      'specVersion (0.1.1 or 0.3.0.dev0, of the document), lossy: [{ pointer, code, element: { kind, key } or null, detail? }] (empty for 0.1.1), ' +
      'impact: { concepts, verifiedQueries, ontologiesToRebuild, hidden }, modelVersion, elements? }' })
  @ApiResponse({ status: 400, description: 'Invalid request body, or an If-Match that is not a version' })
  @ApiResponse({ status: 403, description: 'CONNECTION_ACCESS_REQUIRED (details.sourceKeys): it changes more than texts of a dataset whose connection you may not use. Also on a dry run' })
  @ApiResponse({ status: 404, description: 'Model not found' })
  @ApiResponse({ status: 409, description: 'MODEL_VERSION_STALE, or SEMANTIC_MODEL_DELETING: the model is being deleted' })
  @ApiResponse({ status: 503, description: 'BULK_TIMEOUT: the write took too long, nothing changed' })
  @ApiResponse({ status: 413, description: 'The request body is over the 1 MiB limit' })
  @ApiResponse({
    status: 422,
    description:
      'IMPORT_UNREADABLE (not YAML or JSON, or not an object), IMPORT_TOO_LARGE, OSSIE_VERSION_UNSUPPORTED (neither 0.1.1 nor 0.3.0.dev0), ' +
      'IMPORT_INVALID; details.problems = [{ source, severity, pointer, message, element?, document?, line?, column? }]; ' +
      'IMPORT_SOURCE_UNMAPPED; details.unmapped = [{ dataset, source }]',
  })
  @ApiResponse({ status: 428, description: 'IF_MATCH_REQUIRED' })
  async importDocument(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: ImportModelDto,
    @CurrentUser() user: RequestUser,
    @Headers('if-match') ifMatch?: string,
  ) {
    return this.interchange.importDocument(id, dto, parseModelVersion(ifMatch), user);
  }

  @Post(':id/validate')
  @RequestBudget()
  @ApiTag('MODEL_DOCUMENTS')
  @HttpCode(HttpStatus.OK)
  @Auth({ permissions: [PERMISSIONS.SEMANTIC_MODELS_WRITE], access: { type: 'semantic_model', level: 'edit', param: 'id' } })
  @ApiOperation({
    summary: 'Validate a stored semantic model or a new text for it',
    description:
      'Without a document, checks the stored model and stores the Ossie result (specVersion, specValid, specProblems, specValidatedAt; ' +
      'the model version is unchanged). With { document, format? } (YAML or JSON text, or an object) checks that document and stores nothing. ' +
      'Returns ossie (the pinned schema of the document version, 0.1.1 or 0.3.0.dev0) and knecta (structural and reference checks, and dataset sources ' +
      'on the connections you may use; of a 0.3 document in the 0.1.1 shape it is read as), and lossy, what an import of a 0.3 document would leave out.',
  })
  @ApiParam({ name: 'id', type: String, format: 'uuid' })
  @ApiData(ModelValidateResultSchema, { description: '{ stored, modelVersion, validatedAt, ossie: { specVersion, valid, problems, truncated }, lossy: [{ pointer, code, element, detail? }], knecta: { valid, problems, warnings, fixedIssues, sources } }' })
  @ApiBody({ type: ValidateStoredModelDto, required: false })
  @ApiResponse({ status: 400, description: 'Invalid request body' })
  @ApiResponse({ status: 404, description: 'Model not found' })
  @ApiResponse({ status: 422, description: 'MODEL_EMPTY, or a given document that does not parse (IMPORT_UNREADABLE, IMPORT_TOO_LARGE, OSSIE_VERSION_UNSUPPORTED)' })
  async validateStored(
    @Param('id', ParseUUIDPipe) id: string,
    @CurrentUser() user: RequestUser,
    // The body is optional (no body validates the stored model), so it is parsed here
    @Body() body?: unknown,
  ) {
    const input = validate(body ?? {}, validateStoredModelSchema);
    return this.interchange.validate(id, input, user);
  }

  @Get(':id/runs')
  @ApiTag('MODEL_RUNS')
  @Auth({ permissions: [PERMISSIONS.SEMANTIC_MODELS_READ], access: { type: 'semantic_model', level: 'use', param: 'id' } })
  @ApiOperation({ summary: 'List the runs of a semantic model', description: RUN_SUMMARY_DESCRIPTION })
  @ApiParam({ name: 'id', type: String, format: 'uuid' })
  @ApiData(SemanticModelRunSummarySchema.array(), { description: 'List of runs' })
  @ApiResponse({ status: 404, description: 'Model not found' })
  async listRuns(
    @Param('id', ParseUUIDPipe) id: string,
    @CurrentUser() user: RequestUser,
  ) {
    return this.service.listRuns(id, user);
  }
}
