import { BadRequestException, Body, Controller, Get, HttpCode, HttpStatus, Param, Post, Query, Req, Res } from '@nestjs/common';
import { ApiBody, ApiConsumes, ApiOperation, ApiParam, ApiQuery, ApiResponse } from '@nestjs/swagger';
import type { FastifyReply, FastifyRequest } from 'fastify';
import { ZodValidationException } from 'nestjs-zod';
import { Auth } from '../../auth/decorators/auth.decorator';
import { CurrentUser } from '../../auth/decorators/current-user.decorator';
import type { RequestUser } from '../../auth/interfaces/authenticated-user.interface';
import { AcceptsLargeBody } from '../../common/body-limit/large-body';
import { PERMISSIONS } from '../../common/constants/roles.constants';
import { ParseUUIDPipe } from '../../common/pipes/parse-uuid.pipe';
import { ExcelJobKindQueryDto } from '../../excel-jobs/excel-job-kind.dto';
import { ExcelJobSchema, ExcelJobStartedSchema } from '../../excel-jobs/excel-jobs.responses';
import { sendWorkbook, XLSX_CONTENT_TYPE } from '../../excel-jobs/workbook-download';
import { assertWorkbook, ExcelImportDto, readParts, readWorkbookUpload, WORKBOOK_UPLOAD_SCHEMA } from '../../excel-jobs/workbook-upload';
import { ApiTag } from '../../openapi/api-tags';
import { ApiData, ApiDownload } from '../../openapi/response-schema';
import { ModelFromFileService } from '../interchange/model-from-file.service';
import { ExcelNewImportDto, excelNewCheckSchema } from './excel-new-model.dto';
import { SemanticModelExcelImportService } from './semantic-model-excel-import.service';
import { type NewModelCreator, SemanticModelExcelNewModelService } from './semantic-model-excel-new-model.service';
import { SemanticModelExcelService } from './semantic-model-excel.service';

const JOB_DESCRIPTION =
  '{ jobId, kind, progress, report, file }. Steps of an export: read_content, write_workbook, store_file; of a check: read_file, ' +
  'check_rows, check_document, look_up_tables, compare; of an import: read_file, check_document, look_up_tables, save. ' +
  'report: of a check or an import (docs/specs/EXCEL-WORKBOOKS.md, "The report of a check"). ' +
  'Codes: workbook_unreadable, workbook_too_large, workbook_too_complex, workbook_process_stopped, workbook_too_slow, ' +
  'workbook_not_knecta, workbook_wrong_kind, version_stale, subject_deleting, import_refused, write_too_slow, interrupted, internal';
const NO_JOB = 'EXCEL_JOB_NOT_FOUND: no such job of yours on this model';
const NO_NEW_JOB = 'EXCEL_JOB_NOT_FOUND: no such job of yours for a new model';

/** XL.4 (#1261): the Excel workbook of a semantic model (`docs/specs/EXCEL-WORKBOOKS.md`). */
@ApiTag('MODEL_DOCUMENTS')
@Controller('semantic-models')
export class SemanticModelExcelController {
  constructor(
    private readonly service: SemanticModelExcelService,
    private readonly importer: SemanticModelExcelImportService,
    private readonly newModels: SemanticModelExcelNewModelService,
    private readonly fromFile: ModelFromFileService,
  ) {}

  // ─── A new model from a workbook (#1263). Static paths: before any `:id` one ───

  @Post('excel/check')
  @AcceptsLargeBody()
  @HttpCode(HttpStatus.ACCEPTED)
  @Auth({ permissions: [PERMISSIONS.SEMANTIC_MODELS_WRITE, PERMISSIONS.CONNECTIONS_READ], access: 'in-service' })
  @ApiOperation({
    summary: 'Check a workbook for a new model',
    description:
      'Reads the workbook in the background and checks it as a new semantic model would be: nothing is created. ' +
      'Follow the job with `GET excel/jobs/{jobId}`: its `report` lists what would be added, the rows that need fixing and, in `unmapped`, ' +
      'the sources of the file that have no connection yet. Say which connection each is in `sourceMap` (or `defaultSource`, for `unmapped` ' +
      'with the key ""), and check the same file again with `checkJobId` in place of `file`.',
  })
  @ApiConsumes('multipart/form-data')
  @ApiBody({
    schema: {
      type: 'object',
      required: ['name'],
      properties: {
        file: { type: 'string', format: 'binary', description: 'An .xlsx workbook, at most 10 MB. Either this or `checkJobId`.' },
        checkJobId: { type: 'string', format: 'uuid', description: 'Your completed check whose file is checked again.' },
        name: { type: 'string', maxLength: 255, description: 'The name of the new model: one no semantic model has.' },
        sourceMap: { type: 'string', description: 'JSON: `{ "<database or source key>": { "connectionId": "<uuid>", "database": "<name>"|null } }`' },
        defaultSource: { type: 'string', description: 'JSON: `{ "connectionId": "<uuid>", "database": "<name>"|null }`' },
      },
    },
  })
  @ApiData(ExcelJobStartedSchema, { status: 202, description: 'The job that checks the file' })
  @ApiResponse({ status: 400, description: 'A field is not valid, the file is not an .xlsx workbook, or there is both or neither of `file` and `checkJobId`' })
  @ApiResponse({ status: 404, description: 'EXCEL_JOB_NOT_FOUND: no such check of yours; or a chosen connection is not known, or you have no access to it' })
  @ApiResponse({ status: 409, description: 'SEMANTIC_MODEL_NAME_TAKEN, CHECK_NOT_COMPLETED, or EXCEL_JOB_RUNNING (`details.jobId`): you have a new model job running, or 2 Excel jobs (details.jobId null)' })
  @ApiResponse({ status: 413, description: 'The workbook is larger than 10 MB' })
  @ApiResponse({ status: 422, description: 'SOURCE_NOT_DISCOVERABLE: the tables of a chosen connection cannot be listed' })
  @ApiResponse({ status: 429, description: 'More than 10 checks of new models in one minute' })
  async checkNewModel(@Req() req: FastifyRequest, @CurrentUser() user: RequestUser) {
    await this.newModels.assertMayCheck(user.id);
    const { file, fields } = await readParts(req);
    const parsed = excelNewCheckSchema.safeParse(fields);
    if (!parsed.success) throw new ZodValidationException(parsed.error);
    const { checkJobId, ...choices } = parsed.data;
    if (!file === !checkJobId) throw new BadRequestException('Send either a file or a checkJobId');
    if (file) assertWorkbook(file);
    return this.newModels.check({ file, checkJobId, choices }, user, this.createModel);
  }

  @Post('excel/import')
  @HttpCode(HttpStatus.ACCEPTED)
  @Auth({ permissions: [PERMISSIONS.SEMANTIC_MODELS_WRITE, PERMISSIONS.CONNECTIONS_READ], access: 'in-service' })
  @ApiOperation({
    summary: 'Create a model from a checked workbook',
    description:
      'Starts a job that reads the checked file again and creates the semantic model, all or nothing. `name`, `sourceMap` and ' +
      '`defaultSource` are those of the check unless given. The job view has `semanticModelId` once the model exists.',
  })
  @ApiData(ExcelJobStartedSchema, { status: 202, description: 'The job that creates the model' })
  @ApiResponse({ status: 404, description: 'EXCEL_JOB_NOT_FOUND: no such check of yours; or a chosen connection is not known, or you have no access to it' })
  @ApiResponse({
    status: 409,
    description: 'CHECK_NOT_COMPLETED, CHECK_HAS_PROBLEMS, SEMANTIC_MODEL_NAME_TAKEN, or EXCEL_JOB_RUNNING (`details.jobId`; null when 2 Excel jobs of yours run)',
  })
  @ApiResponse({ status: 422, description: 'SOURCE_NOT_DISCOVERABLE: the tables of a chosen connection cannot be listed' })
  @ApiResponse({ status: 429, description: 'More than 10 imports of new models in one minute' })
  async importNewModel(@Body() body: ExcelNewImportDto, @CurrentUser() user: RequestUser) {
    return this.newModels.import(body, user, this.createModel);
  }

  /** A new model from a file is a person's action: only their request gets here. */
  private readonly createModel: NewModelCreator = (read, request, person, hooks) => this.fromFile.createFromRead(read, request, person, hooks);

  // Before `:jobId`, which would take it
  @Get('excel/jobs/latest')
  @Auth({ permissions: [PERMISSIONS.SEMANTIC_MODELS_READ] })
  @ApiOperation({
    summary: 'Get your latest new model Excel job',
    description: 'Your own latest check or import of a new model, of one kind if `kind` is given. A job is deleted 24 hours after it ended.',
  })
  @ApiQuery({ name: 'kind', required: false, enum: ['export', 'check', 'import'] })
  @ApiData(ExcelJobSchema, { description: JOB_DESCRIPTION })
  @ApiResponse({ status: 404, description: NO_NEW_JOB })
  async latestNewModelJob(@Query() query: ExcelJobKindQueryDto, @CurrentUser('id') userId: string) {
    return this.newModels.latest(query.kind, userId);
  }

  @Get('excel/jobs/:jobId')
  @Auth({ permissions: [PERMISSIONS.SEMANTIC_MODELS_READ] })
  @ApiOperation({ summary: 'Get a new model Excel job', description: 'Only whoever started the job sees it. A job is deleted 24 hours after it ended.' })
  @ApiParam({ name: 'jobId', type: String, format: 'uuid' })
  @ApiData(ExcelJobSchema, { description: JOB_DESCRIPTION })
  @ApiResponse({ status: 404, description: NO_NEW_JOB })
  async newModelJob(@Param('jobId', ParseUUIDPipe) jobId: string, @CurrentUser('id') userId: string) {
    return this.newModels.job(jobId, userId);
  }

  @Post('excel/jobs/:jobId/cancel')
  @HttpCode(HttpStatus.ACCEPTED)
  @Auth({ permissions: [PERMISSIONS.SEMANTIC_MODELS_READ] })
  @ApiOperation({ summary: 'Stop a new model Excel job', description: 'The job ends as cancelled shortly after. Not possible once it saves.' })
  @ApiParam({ name: 'jobId', type: String, format: 'uuid' })
  @ApiData(ExcelJobStartedSchema, { status: 202, description: 'The job, which is stopping (`canCancel` is false)' })
  @ApiResponse({ status: 404, description: NO_NEW_JOB })
  @ApiResponse({ status: 409, description: 'EXCEL_JOB_NOT_RUNNING: the job has ended, or is saving' })
  async cancelNewModelJob(@Param('jobId', ParseUUIDPipe) jobId: string, @CurrentUser('id') userId: string) {
    return this.newModels.cancel(jobId, userId);
  }

  @Get('excel/template')
  @Auth({ permissions: [PERMISSIONS.SEMANTIC_MODELS_READ] })
  @ApiOperation({
    summary: 'Download a blank semantic model workbook',
    description: 'The sheets of an export with a small example, without ids or a version. Sent as an attachment; no job.',
  })
  @ApiDownload({ [XLSX_CONTENT_TYPE]: 'binary' }, { description: 'knecta-semantic-model-template.xlsx' })
  async template(@Res() res: FastifyReply) {
    sendWorkbook(res, await this.service.template());
  }

  @Post(':id/excel/export')
  @HttpCode(HttpStatus.ACCEPTED)
  @Auth({ permissions: [PERMISSIONS.SEMANTIC_MODELS_READ], access: { type: 'semantic_model', level: 'use', param: 'id' } })
  @ApiOperation({
    summary: 'Export a semantic model as an Excel workbook',
    description:
      'Runs in the background: answers at once with the job; poll GET excel/jobs/{jobId}, then download its file, kept for 24 hours. ' +
      'Changes nothing on the model, apart from the review rows of a model that has none yet. One running Excel job per person and model. ' +
      'At most 10 per user per minute. Audited as semantic_model.exported (format xlsx and counts; never content) when the job completes.',
  })
  @ApiParam({ name: 'id', type: String, format: 'uuid' })
  @ApiData(ExcelJobStartedSchema, { status: 202, description: 'The job, which has started' })
  @ApiResponse({ status: 404, description: 'Model not found' })
  @ApiResponse({ status: 409, description: 'MODEL_EMPTY, SEMANTIC_MODEL_DELETING, or EXCEL_JOB_RUNNING: a job of yours on this model runs (details.jobId), or 2 Excel jobs of yours run (details.jobId null)' })
  @ApiResponse({ status: 429, description: 'RATE_LIMITED: over 10 exports per minute (details.retryAfterSeconds)' })
  async export(@Param('id', ParseUUIDPipe) id: string, @CurrentUser('id') userId: string) {
    return this.service.export(id, userId);
  }

  @Post(':id/excel/check')
  @AcceptsLargeBody()
  @HttpCode(HttpStatus.ACCEPTED)
  @Auth({ permissions: [PERMISSIONS.SEMANTIC_MODELS_WRITE], access: { type: 'semantic_model', level: 'edit', param: 'id' } })
  @ApiConsumes('multipart/form-data')
  @ApiBody({ schema: WORKBOOK_UPLOAD_SCHEMA })
  @ApiOperation({
    summary: 'Check an edited Excel workbook',
    description:
      'Runs in the background: answers at once with the job; poll GET excel/jobs/{jobId} for its report: what the file would change, ' +
      'the rows that need fixing and, for a file of an older version, who changed the model since. Changes nothing on the model, apart ' +
      'from the review rows of a model that has none yet. A check that finds problems completes, with report.valid false. A row that ' +
      'changes more than texts of a connection you may not use is such a problem, `CONNECTION_ACCESS_REQUIRED`. ' +
      'At most 10 per user per minute.',
  })
  @ApiParam({ name: 'id', type: String, format: 'uuid' })
  @ApiData(ExcelJobStartedSchema, { status: 202, description: 'The job, which has started' })
  @ApiResponse({ status: 400, description: 'No file, not an .xlsx file, or a mode that is neither merge nor replace' })
  @ApiResponse({ status: 404, description: 'Model not found' })
  @ApiResponse({ status: 409, description: 'SEMANTIC_MODEL_DELETING, or EXCEL_JOB_RUNNING: a job of yours on this model runs (details.jobId), or 2 Excel jobs of yours run (details.jobId null)' })
  @ApiResponse({ status: 413, description: 'The file is larger than 10 MB' })
  @ApiResponse({ status: 429, description: 'RATE_LIMITED: over 10 checks per minute (details.retryAfterSeconds)' })
  async check(@Param('id', ParseUUIDPipe) id: string, @Req() req: FastifyRequest, @CurrentUser() user: RequestUser) {
    await this.importer.assertMayCheck(user.id);
    const { file, mode } = await readWorkbookUpload(req);
    return this.importer.check(id, file, mode, user);
  }

  @Post(':id/excel/import')
  @HttpCode(HttpStatus.ACCEPTED)
  @Auth({ permissions: [PERMISSIONS.SEMANTIC_MODELS_WRITE], access: { type: 'semantic_model', level: 'edit', param: 'id' } })
  @ApiOperation({
    summary: 'Import a checked Excel workbook',
    description:
      'Applies the file of one completed check, in the background, on the model version that check read; the file is read and checked ' +
      'again. One version of change history. A file of an older version needs acceptOutdated. Audited as semantic_model.imported ' +
      '(format xlsx and counts; never content). At most 10 per user per minute.',
  })
  @ApiParam({ name: 'id', type: String, format: 'uuid' })
  @ApiData(ExcelJobStartedSchema, { status: 202, description: 'The job, which has started' })
  @ApiResponse({ status: 404, description: 'Model not found, or EXCEL_JOB_NOT_FOUND: no such check of yours on this model' })
  @ApiResponse({
    status: 409,
    description:
      'CHECK_NOT_COMPLETED, CHECK_HAS_PROBLEMS, WORKBOOK_OUTDATED (details.fileVersion, currentVersion), MODEL_VERSION_STALE, ' +
      'SEMANTIC_MODEL_DELETING or EXCEL_JOB_RUNNING (also when 2 Excel jobs of yours run)',
  })
  @ApiResponse({ status: 429, description: 'RATE_LIMITED: over 10 imports per minute (details.retryAfterSeconds)' })
  async import(@Param('id', ParseUUIDPipe) id: string, @Body() body: ExcelImportDto, @CurrentUser() user: RequestUser) {
    return this.importer.import(id, body, user);
  }

  // Before `:jobId`, which would take it
  @Get(':id/excel/jobs/latest')
  @Auth({ permissions: [PERMISSIONS.SEMANTIC_MODELS_READ], access: { type: 'semantic_model', level: 'use', param: 'id' } })
  @ApiOperation({
    summary: 'Get your latest Excel job',
    description: 'Your own latest job on the model, of one kind if `kind` is given. A job is deleted 24 hours after it ended.',
  })
  @ApiParam({ name: 'id', type: String, format: 'uuid' })
  @ApiQuery({ name: 'kind', required: false, enum: ['export', 'check', 'import'] })
  @ApiData(ExcelJobSchema, { description: JOB_DESCRIPTION })
  @ApiResponse({ status: 404, description: NO_JOB })
  async latest(@Param('id', ParseUUIDPipe) id: string, @Query() query: ExcelJobKindQueryDto, @CurrentUser('id') userId: string) {
    return this.service.latest(id, query.kind, userId);
  }

  @Get(':id/excel/jobs/:jobId')
  @Auth({ permissions: [PERMISSIONS.SEMANTIC_MODELS_READ], access: { type: 'semantic_model', level: 'use', param: 'id' } })
  @ApiOperation({ summary: 'Get an Excel job', description: 'Only whoever started the job sees it. A job is deleted 24 hours after it ended.' })
  @ApiParam({ name: 'id', type: String, format: 'uuid' })
  @ApiParam({ name: 'jobId', type: String, format: 'uuid' })
  @ApiData(ExcelJobSchema, { description: JOB_DESCRIPTION })
  @ApiResponse({ status: 404, description: NO_JOB })
  async job(@Param('id', ParseUUIDPipe) id: string, @Param('jobId', ParseUUIDPipe) jobId: string, @CurrentUser('id') userId: string) {
    return this.service.job(id, jobId, userId);
  }

  @Post(':id/excel/jobs/:jobId/cancel')
  @HttpCode(HttpStatus.ACCEPTED)
  @Auth({ permissions: [PERMISSIONS.SEMANTIC_MODELS_READ], access: { type: 'semantic_model', level: 'use', param: 'id' } })
  @ApiOperation({ summary: 'Stop an Excel job', description: 'The job ends as cancelled shortly after. Not possible once it saves.' })
  @ApiParam({ name: 'id', type: String, format: 'uuid' })
  @ApiParam({ name: 'jobId', type: String, format: 'uuid' })
  @ApiData(ExcelJobStartedSchema, { status: 202, description: 'The job, which is stopping (`canCancel` is false)' })
  @ApiResponse({ status: 404, description: NO_JOB })
  @ApiResponse({ status: 409, description: 'EXCEL_JOB_NOT_RUNNING: the job has ended, or is saving' })
  async cancel(@Param('id', ParseUUIDPipe) id: string, @Param('jobId', ParseUUIDPipe) jobId: string, @CurrentUser('id') userId: string) {
    return this.service.cancel(id, jobId, userId);
  }

  @Get(':id/excel/jobs/:jobId/file')
  @Auth({ permissions: [PERMISSIONS.SEMANTIC_MODELS_READ], access: { type: 'semantic_model', level: 'use', param: 'id' } })
  @ApiOperation({
    summary: 'Download the workbook of an export',
    description: 'The file of a completed export, sent as an attachment named after the model. Kept for 24 hours.',
  })
  @ApiParam({ name: 'id', type: String, format: 'uuid' })
  @ApiParam({ name: 'jobId', type: String, format: 'uuid' })
  @ApiDownload({ [XLSX_CONTENT_TYPE]: 'binary' }, { description: 'The workbook' })
  @ApiResponse({ status: 404, description: NO_JOB })
  @ApiResponse({ status: 409, description: 'EXCEL_FILE_NOT_READY: the job is no completed export' })
  async file(
    @Param('id', ParseUUIDPipe) id: string,
    @Param('jobId', ParseUUIDPipe) jobId: string,
    @CurrentUser('id') userId: string,
    @Res() res: FastifyReply,
  ) {
    sendWorkbook(res, await this.service.file(id, jobId, userId));
  }
}
