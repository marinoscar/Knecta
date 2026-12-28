import { Controller, Get, HttpCode, HttpStatus, Param, Post, Query, Res } from '@nestjs/common';
import { ApiOperation, ApiParam, ApiQuery, ApiResponse } from '@nestjs/swagger';
import type { FastifyReply } from 'fastify';
import { Auth } from '../../auth/decorators/auth.decorator';
import { CurrentUser } from '../../auth/decorators/current-user.decorator';
import { PERMISSIONS } from '../../common/constants/roles.constants';
import { ParseUUIDPipe } from '../../common/pipes/parse-uuid.pipe';
import { ExcelJobKindQueryDto } from '../../excel-jobs/excel-job-kind.dto';
import { ExcelJobSchema, ExcelJobStartedSchema } from '../../excel-jobs/excel-jobs.responses';
import { sendWorkbook, XLSX_CONTENT_TYPE } from '../../excel-jobs/workbook-download';
import { ApiTag } from '../../openapi/api-tags';
import { ApiData, ApiDownload } from '../../openapi/response-schema';
import { SemanticModelExcelService } from './semantic-model-excel.service';

const JOB_DESCRIPTION =
  '{ jobId, kind, progress, report, file }. Steps of an export: read_content, write_workbook, store_file. ' +
  'Codes: workbook_too_complex, workbook_process_stopped, workbook_too_slow, subject_deleting, interrupted, internal';
const NO_JOB = 'EXCEL_JOB_NOT_FOUND: no such job of yours on this model';

/** XL.4 (#1261): the Excel workbook of a semantic model (`docs/specs/EXCEL-WORKBOOKS.md`). */
@ApiTag('MODEL_DOCUMENTS')
@Controller('semantic-models')
export class SemanticModelExcelController {
  constructor(private readonly service: SemanticModelExcelService) {}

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
  @Auth({ permissions: [PERMISSIONS.SEMANTIC_MODELS_READ] })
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
  @ApiResponse({ status: 409, description: 'MODEL_EMPTY, SEMANTIC_MODEL_DELETING, or EXCEL_JOB_RUNNING: a job of yours on this model runs (details.jobId)' })
  @ApiResponse({ status: 429, description: 'RATE_LIMITED: over 10 exports per minute (details.retryAfterSeconds)' })
  async export(@Param('id', ParseUUIDPipe) id: string, @CurrentUser('id') userId: string) {
    return this.service.export(id, userId);
  }

  // Before `:jobId`, which would take it
  @Get(':id/excel/jobs/latest')
  @Auth({ permissions: [PERMISSIONS.SEMANTIC_MODELS_READ] })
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
  @Auth({ permissions: [PERMISSIONS.SEMANTIC_MODELS_READ] })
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
  @Auth({ permissions: [PERMISSIONS.SEMANTIC_MODELS_READ] })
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
  @Auth({ permissions: [PERMISSIONS.SEMANTIC_MODELS_READ] })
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
