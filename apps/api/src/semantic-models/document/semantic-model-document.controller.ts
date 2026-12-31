import { BadRequestException, Body, Controller, Get, HttpCode, HttpStatus, Param, Post, Query, Req } from '@nestjs/common';
import { ApiBody, ApiConsumes, ApiOperation, ApiParam, ApiQuery, ApiResponse } from '@nestjs/swagger';
import type { FastifyRequest } from 'fastify';
import { ZodValidationException } from 'nestjs-zod';
import { Auth } from '../../auth/decorators/auth.decorator';
import { CurrentUser } from '../../auth/decorators/current-user.decorator';
import type { RequestUser } from '../../auth/interfaces/authenticated-user.interface';
import { AcceptsLargeBody } from '../../common/body-limit/large-body';
import { PERMISSIONS } from '../../common/constants/roles.constants';
import { ParseUUIDPipe } from '../../common/pipes/parse-uuid.pipe';
import { ExcelJobKindQueryDto } from '../../excel-jobs/excel-job-kind.dto';
import { ExcelJobSchema, ExcelJobStartedSchema } from '../../excel-jobs/excel-jobs.responses';
import { readParts } from '../../excel-jobs/workbook-upload';
import { ApiTag } from '../../openapi/api-tags';
import { ApiData } from '../../openapi/response-schema';
import { ExcelNewImportDto, excelNewCheckSchema } from '../excel/excel-new-model.dto';
import type { NewModelCreator } from '../excel/semantic-model-excel-new-model.service';
import { ModelFromFileService } from '../interchange/model-from-file.service';
import { DocumentImportDto, assertDocumentFile, documentCheckSchema } from './document-upload';
import { SemanticModelDocumentImportService } from './semantic-model-document-import.service';
import { SemanticModelDocumentNewModelService } from './semantic-model-document-new-model.service';

const JOB_DESCRIPTION =
  '{ jobId, kind, progress, report, file (null) }; progress.kind is document_check or document_import. Steps of a check: read_file, ' +
  'check_document, look_up_tables (counts datasets), compare; of an import: read_file, check_document, look_up_tables, save. ' +
  'report: of a check or an import (docs/specs/EXCEL-WORKBOOKS.md, "YAML and JSON documents of a semantic model"). ' +
  'Codes: document_unreadable, document_too_complex, document_process_stopped, document_too_slow, source_unavailable, version_stale, ' +
  'subject_deleting, import_refused, write_too_slow, interrupted, internal';
const NO_JOB = 'EXCEL_JOB_NOT_FOUND: no such job of yours on this model';
const NO_NEW_JOB = 'EXCEL_JOB_NOT_FOUND: no such job of yours for a new model';
const RUNNING = 'EXCEL_JOB_RUNNING: a job of yours here runs (details.jobId), or 2 file jobs of yours run (details.jobId null)';
const FILE = { type: 'string' as const, format: 'binary', description: 'The semantic model document (.yaml, .yml or .json), at most 10 MB' };

/** OSL.14 (#1536): a YAML or JSON semantic model document, checked and imported in the background. */
@ApiTag('MODEL_DOCUMENT_JOBS')
@Controller('semantic-models')
export class SemanticModelDocumentController {
  constructor(
    private readonly importer: SemanticModelDocumentImportService,
    private readonly newModels: SemanticModelDocumentNewModelService,
    private readonly fromFile: ModelFromFileService,
  ) {}

  // ─── A new model. Static paths: before any `:id` one ───

  @Post('document/check')
  @AcceptsLargeBody()
  @HttpCode(HttpStatus.ACCEPTED)
  @Auth({ permissions: [PERMISSIONS.SEMANTIC_MODELS_WRITE, PERMISSIONS.CONNECTIONS_READ], access: 'in-service' })
  @ApiOperation({
    summary: 'Check a YAML or JSON file for a new model',
    description:
      'Reads the Ossie document in the background and checks it as `POST import` does: nothing is created. Follow the job with ' +
      '`GET document/jobs/{jobId}`. Its report lists, in `unmapped`, the sources of the file that have no connection yet: say which ' +
      'connection each is in `sourceMap` (or `defaultSource`, for the key ""), and check the same file again with `checkJobId` in place of `file`.',
  })
  @ApiConsumes('multipart/form-data')
  @ApiBody({
    schema: {
      type: 'object',
      required: ['name'],
      properties: {
        file: { ...FILE, description: `${FILE.description}. Either this or \`checkJobId\`.` },
        checkJobId: { type: 'string', format: 'uuid', description: 'Your completed check whose file is checked again.' },
        name: { type: 'string', maxLength: 255, description: 'The name of the new model: one no semantic model has.' },
        sourceMap: { type: 'string', description: 'JSON: `{ "<database or source key>": { "connectionId": "<uuid>", "database": "<name>"|null } }`' },
        defaultSource: { type: 'string', description: 'JSON: `{ "connectionId": "<uuid>", "database": "<name>"|null }`' },
      },
    },
  })
  @ApiData(ExcelJobStartedSchema, { status: 202, description: 'The job that checks the file' })
  @ApiResponse({ status: 400, description: 'A field is not valid, the file is not .yaml, .yml or .json, or there is both or neither of `file` and `checkJobId`' })
  @ApiResponse({ status: 404, description: 'EXCEL_JOB_NOT_FOUND: no such check of yours; or a chosen connection is not known, or you have no access to it' })
  @ApiResponse({ status: 409, description: `SEMANTIC_MODEL_NAME_TAKEN, CHECK_NOT_COMPLETED or ${RUNNING}` })
  @ApiResponse({ status: 413, description: 'The file is larger than 10 MB' })
  @ApiResponse({ status: 422, description: 'SOURCE_NOT_DISCOVERABLE: the tables of a chosen connection cannot be listed' })
  @ApiResponse({ status: 429, description: 'More than 10 checks of new models in one minute' })
  async checkNewModel(@Req() req: FastifyRequest, @CurrentUser() user: RequestUser) {
    await this.newModels.assertMayCheck(user.id);
    const { file, fields } = await readParts(req, 'file');
    const parsed = excelNewCheckSchema.safeParse(fields);
    if (!parsed.success) throw new ZodValidationException(parsed.error);
    const { checkJobId, ...choices } = parsed.data;
    if (!file === !checkJobId) throw new BadRequestException('Send either a file or a checkJobId');
    if (file) assertDocumentFile(file);
    return this.newModels.check({ file, checkJobId, choices }, user, this.createModel);
  }

  @Post('document/import')
  @HttpCode(HttpStatus.ACCEPTED)
  @Auth({ permissions: [PERMISSIONS.SEMANTIC_MODELS_WRITE, PERMISSIONS.CONNECTIONS_READ], access: 'in-service' })
  @ApiOperation({
    summary: 'Create a model from a checked YAML or JSON file',
    description:
      'Starts a job that reads the checked file again and creates the semantic model, all or nothing. `name`, `sourceMap` and ' +
      '`defaultSource` are those of the check unless given. The job view has `semanticModelId` once the model exists.',
  })
  @ApiData(ExcelJobStartedSchema, { status: 202, description: 'The job that creates the model' })
  @ApiResponse({ status: 404, description: 'EXCEL_JOB_NOT_FOUND: no such check of yours; or a chosen connection is not known, or you have no access to it' })
  @ApiResponse({ status: 409, description: `CHECK_NOT_COMPLETED, CHECK_HAS_PROBLEMS, SEMANTIC_MODEL_NAME_TAKEN or ${RUNNING}` })
  @ApiResponse({ status: 422, description: 'SOURCE_NOT_DISCOVERABLE: the tables of a chosen connection cannot be listed' })
  @ApiResponse({ status: 429, description: 'More than 10 imports of new models in one minute' })
  async importNewModel(@Body() body: ExcelNewImportDto, @CurrentUser() user: RequestUser) {
    return this.newModels.import(body, user, this.createModel);
  }

  /** A new model from a file is a person's action: only their request gets here. */
  private readonly createModel: NewModelCreator = (read, request, person, hooks) => this.fromFile.createFromRead(read, request, person, hooks);

  // Before `:jobId`, which would take it
  @Get('document/jobs/latest')
  @Auth({ permissions: [PERMISSIONS.SEMANTIC_MODELS_READ] })
  @ApiOperation({
    summary: 'Get your latest new model file job',
    description: 'Your own latest check or import of a new model from a YAML or JSON file, of one kind if `kind` is given. Deleted 24 hours after it ended.',
  })
  @ApiQuery({ name: 'kind', required: false, enum: ['export', 'check', 'import'] })
  @ApiData(ExcelJobSchema, { description: JOB_DESCRIPTION })
  @ApiResponse({ status: 404, description: NO_NEW_JOB })
  async latestNewModelJob(@Query() query: ExcelJobKindQueryDto, @CurrentUser('id') userId: string) {
    return this.newModels.latest(query.kind, userId);
  }

  @Get('document/jobs/:jobId')
  @Auth({ permissions: [PERMISSIONS.SEMANTIC_MODELS_READ] })
  @ApiOperation({ summary: 'Get a new model file job', description: 'Only whoever started the job sees it. Deleted 24 hours after it ended.' })
  @ApiParam({ name: 'jobId', type: String, format: 'uuid' })
  @ApiData(ExcelJobSchema, { description: JOB_DESCRIPTION })
  @ApiResponse({ status: 404, description: NO_NEW_JOB })
  async newModelJob(@Param('jobId', ParseUUIDPipe) jobId: string, @CurrentUser('id') userId: string) {
    return this.newModels.job(jobId, userId);
  }

  @Post('document/jobs/:jobId/cancel')
  @HttpCode(HttpStatus.ACCEPTED)
  @Auth({ permissions: [PERMISSIONS.SEMANTIC_MODELS_READ] })
  @ApiOperation({ summary: 'Stop a new model file job', description: 'The job ends as cancelled shortly after. Not possible once it saves.' })
  @ApiParam({ name: 'jobId', type: String, format: 'uuid' })
  @ApiData(ExcelJobStartedSchema, { status: 202, description: 'The job, which is stopping (`canCancel` is false)' })
  @ApiResponse({ status: 404, description: NO_NEW_JOB })
  @ApiResponse({ status: 409, description: 'EXCEL_JOB_NOT_RUNNING: the job has ended, or is saving' })
  async cancelNewModelJob(@Param('jobId', ParseUUIDPipe) jobId: string, @CurrentUser('id') userId: string) {
    return this.newModels.cancel(jobId, userId);
  }

  // ─── An existing model ───

  @Post(':id/document/check')
  @AcceptsLargeBody()
  @HttpCode(HttpStatus.ACCEPTED)
  @Auth({ permissions: [PERMISSIONS.SEMANTIC_MODELS_WRITE], access: { type: 'semantic_model', level: 'edit', param: 'id' } })
  @ApiOperation({
    summary: 'Check a YAML or JSON file against a model',
    description:
      'Runs in the background what `POST :id/import` checks with `dryRun`: answers at once with the job; poll GET document/jobs/{jobId} ' +
      'for its report. Changes nothing. A check that finds problems completes, with report.valid false. At most 10 per user per minute.',
  })
  @ApiConsumes('multipart/form-data')
  @ApiBody({
    schema: {
      type: 'object',
      required: ['file'],
      properties: {
        file: FILE,
        mode: { type: 'string', enum: ['merge', 'replace'], default: 'merge' },
        sourceMap: { type: 'string', description: 'JSON: `{ "<database or source_key of the document>": "<source key of the model>" }`' },
      },
    },
  })
  @ApiParam({ name: 'id', type: String, format: 'uuid' })
  @ApiData(ExcelJobStartedSchema, { status: 202, description: 'The job, which has started' })
  @ApiResponse({ status: 400, description: 'No file, not .yaml, .yml or .json, or a field that is not valid' })
  @ApiResponse({ status: 404, description: 'Model not found' })
  @ApiResponse({ status: 409, description: `SEMANTIC_MODEL_DELETING or ${RUNNING}` })
  @ApiResponse({ status: 413, description: 'The file is larger than 10 MB' })
  @ApiResponse({ status: 429, description: 'RATE_LIMITED: over 10 checks per minute (details.retryAfterSeconds)' })
  async check(@Param('id', ParseUUIDPipe) id: string, @Req() req: FastifyRequest, @CurrentUser() user: RequestUser) {
    await this.importer.assertMayCheck(user.id);
    const { file, fields } = await readParts(req, 'file');
    const parsed = documentCheckSchema.safeParse(fields);
    if (!parsed.success) throw new ZodValidationException(parsed.error);
    if (!file) throw new BadRequestException('No file provided in the request');
    assertDocumentFile(file);
    return this.importer.check(id, file, parsed.data.mode, parsed.data.sourceMap, user);
  }

  @Post(':id/document/import')
  @HttpCode(HttpStatus.ACCEPTED)
  @Auth({ permissions: [PERMISSIONS.SEMANTIC_MODELS_WRITE], access: { type: 'semantic_model', level: 'edit', param: 'id' } })
  @ApiOperation({
    summary: 'Import a checked YAML or JSON file',
    description:
      'Applies the file of one completed check, in the background, on the model version that check read, as `POST :id/import` does: ' +
      'added and changed elements go back to review. Audited as semantic_model.imported (ids and counts). At most 10 per user per minute.',
  })
  @ApiParam({ name: 'id', type: String, format: 'uuid' })
  @ApiData(ExcelJobStartedSchema, { status: 202, description: 'The job, which has started' })
  @ApiResponse({ status: 404, description: 'Model not found, or EXCEL_JOB_NOT_FOUND: no such check of yours on this model' })
  @ApiResponse({
    status: 409,
    description: `CHECK_NOT_COMPLETED, CHECK_HAS_PROBLEMS, WORKBOOK_OUTDATED, MODEL_VERSION_STALE, SEMANTIC_MODEL_DELETING or ${RUNNING}`,
  })
  @ApiResponse({ status: 429, description: 'RATE_LIMITED: over 10 imports per minute (details.retryAfterSeconds)' })
  async import(@Param('id', ParseUUIDPipe) id: string, @Body() body: DocumentImportDto, @CurrentUser() user: RequestUser) {
    return this.importer.import(id, body, user);
  }

  // Before `:jobId`, which would take it
  @Get(':id/document/jobs/latest')
  @Auth({ permissions: [PERMISSIONS.SEMANTIC_MODELS_READ], access: { type: 'semantic_model', level: 'use', param: 'id' } })
  @ApiOperation({ summary: 'Get your latest file job', description: 'Your own latest YAML or JSON check or import on the model, of one kind if `kind` is given.' })
  @ApiParam({ name: 'id', type: String, format: 'uuid' })
  @ApiQuery({ name: 'kind', required: false, enum: ['export', 'check', 'import'] })
  @ApiData(ExcelJobSchema, { description: JOB_DESCRIPTION })
  @ApiResponse({ status: 404, description: NO_JOB })
  async latest(@Param('id', ParseUUIDPipe) id: string, @Query() query: ExcelJobKindQueryDto, @CurrentUser('id') userId: string) {
    return this.importer.latest(id, query.kind, userId);
  }

  @Get(':id/document/jobs/:jobId')
  @Auth({ permissions: [PERMISSIONS.SEMANTIC_MODELS_READ], access: { type: 'semantic_model', level: 'use', param: 'id' } })
  @ApiOperation({ summary: 'Get a file job', description: 'Only whoever started the job sees it. Deleted 24 hours after it ended.' })
  @ApiParam({ name: 'id', type: String, format: 'uuid' })
  @ApiParam({ name: 'jobId', type: String, format: 'uuid' })
  @ApiData(ExcelJobSchema, { description: JOB_DESCRIPTION })
  @ApiResponse({ status: 404, description: NO_JOB })
  async job(@Param('id', ParseUUIDPipe) id: string, @Param('jobId', ParseUUIDPipe) jobId: string, @CurrentUser('id') userId: string) {
    return this.importer.job(id, jobId, userId);
  }

  @Post(':id/document/jobs/:jobId/cancel')
  @HttpCode(HttpStatus.ACCEPTED)
  @Auth({ permissions: [PERMISSIONS.SEMANTIC_MODELS_READ], access: { type: 'semantic_model', level: 'use', param: 'id' } })
  @ApiOperation({ summary: 'Stop a file job', description: 'The job ends as cancelled shortly after. Not possible once it saves.' })
  @ApiParam({ name: 'id', type: String, format: 'uuid' })
  @ApiParam({ name: 'jobId', type: String, format: 'uuid' })
  @ApiData(ExcelJobStartedSchema, { status: 202, description: 'The job, which is stopping (`canCancel` is false)' })
  @ApiResponse({ status: 404, description: NO_JOB })
  @ApiResponse({ status: 409, description: 'EXCEL_JOB_NOT_RUNNING: the job has ended, or is saving' })
  async cancel(@Param('id', ParseUUIDPipe) id: string, @Param('jobId', ParseUUIDPipe) jobId: string, @CurrentUser('id') userId: string) {
    return this.importer.cancel(id, jobId, userId);
  }
}
