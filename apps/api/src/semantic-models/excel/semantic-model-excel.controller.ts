import { BadRequestException, Body, Controller, Get, HttpCode, HttpStatus, Param, PayloadTooLargeException, Post, Query, Req, Res } from '@nestjs/common';
import { ApiBody, ApiConsumes, ApiOperation, ApiParam, ApiQuery, ApiResponse } from '@nestjs/swagger';
import type { FastifyReply, FastifyRequest } from 'fastify';
import { createZodDto } from 'nestjs-zod';
import { z } from 'zod';
import { Auth } from '../../auth/decorators/auth.decorator';
import { CurrentUser } from '../../auth/decorators/current-user.decorator';
import { AcceptsLargeBody } from '../../common/body-limit/large-body';
import { PERMISSIONS } from '../../common/constants/roles.constants';
import { MAX_FILE_BYTES } from '../../common/excel/workbook.types';
import { ParseUUIDPipe } from '../../common/pipes/parse-uuid.pipe';
import { ExcelJobKindQueryDto } from '../../excel-jobs/excel-job-kind.dto';
import { ExcelJobSchema, ExcelJobStartedSchema } from '../../excel-jobs/excel-jobs.responses';
import { sendWorkbook, XLSX_CONTENT_TYPE } from '../../excel-jobs/workbook-download';
import { ApiTag } from '../../openapi/api-tags';
import { ApiData, ApiDownload } from '../../openapi/response-schema';
import { SemanticModelExcelImportService } from './semantic-model-excel-import.service';
import { SemanticModelExcelService } from './semantic-model-excel.service';

const JOB_DESCRIPTION =
  '{ jobId, kind, progress, report, file }. Steps of an export: read_content, write_workbook, store_file; of a check: read_file, ' +
  'check_rows, check_document, look_up_tables, compare; of an import: read_file, check_document, look_up_tables, save. ' +
  'report: of a check or an import (docs/specs/EXCEL-WORKBOOKS.md, "The report of a check"). ' +
  'Codes: workbook_unreadable, workbook_too_large, workbook_too_complex, workbook_process_stopped, workbook_too_slow, ' +
  'workbook_not_knecta, workbook_wrong_kind, version_stale, subject_deleting, import_refused, write_too_slow, interrupted, internal';
const NO_JOB = 'EXCEL_JOB_NOT_FOUND: no such job of yours on this model';

export class ExcelImportDto extends createZodDto(z.object({ checkJobId: z.string().uuid(), acceptOutdated: z.boolean().optional() })) {}

/** The file and the `mode` of a check, in any order of the parts. */
async function readUpload(req: FastifyRequest): Promise<{ file: { bytes: Buffer; name: string }; mode: 'merge' | 'replace' }> {
  if (!req.isMultipart?.()) throw new BadRequestException('Send the workbook as multipart/form-data, in the field file');
  let file: { bytes: Buffer; name: string } | undefined;
  let mode: unknown = 'merge';
  try {
    for await (const part of req.parts({ limits: { fileSize: MAX_FILE_BYTES, files: 1 } })) {
      if (part.type === 'file') file = { bytes: await part.toBuffer(), name: part.filename };
      else if (part.fieldname === 'mode') mode = part.value;
    }
  } catch (error) {
    if ((error as { code?: string }).code !== 'FST_REQ_FILE_TOO_LARGE') throw error;
    throw new PayloadTooLargeException('The workbook is larger than 10 MB');
  }
  if (!file) throw new BadRequestException('No file provided in the request');
  // An .xlsx file is a zip archive
  if (!file.name.toLowerCase().endsWith('.xlsx') || file.bytes.subarray(0, 4).toString('latin1') !== 'PK\x03\x04') {
    throw new BadRequestException('Only an Excel workbook (.xlsx) can be imported');
  }
  if (mode !== 'merge' && mode !== 'replace') throw new BadRequestException('mode must be merge or replace');
  return { file, mode };
}

/** XL.4 (#1261): the Excel workbook of a semantic model (`docs/specs/EXCEL-WORKBOOKS.md`). */
@ApiTag('MODEL_DOCUMENTS')
@Controller('semantic-models')
export class SemanticModelExcelController {
  constructor(
    private readonly service: SemanticModelExcelService,
    private readonly importer: SemanticModelExcelImportService,
  ) {}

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

  @Post(':id/excel/check')
  @AcceptsLargeBody()
  @HttpCode(HttpStatus.ACCEPTED)
  @Auth({ permissions: [PERMISSIONS.SEMANTIC_MODELS_WRITE] })
  @ApiConsumes('multipart/form-data')
  @ApiBody({
    schema: {
      type: 'object',
      required: ['file'],
      properties: {
        file: { type: 'string', format: 'binary', description: 'The workbook (.xlsx, at most 10 MB)' },
        mode: { type: 'string', enum: ['merge', 'replace'], default: 'merge' },
      },
    },
  })
  @ApiOperation({
    summary: 'Check an edited Excel workbook',
    description:
      'Runs in the background: answers at once with the job; poll GET excel/jobs/{jobId} for its report: what the file would change, ' +
      'the rows that need fixing and, for a file of an older version, who changed the model since. Changes nothing on the model, apart ' +
      'from the review rows of a model that has none yet. A check that finds problems completes, with report.valid false. ' +
      'At most 10 per user per minute.',
  })
  @ApiParam({ name: 'id', type: String, format: 'uuid' })
  @ApiData(ExcelJobStartedSchema, { status: 202, description: 'The job, which has started' })
  @ApiResponse({ status: 400, description: 'No file, not an .xlsx file, or a mode that is neither merge nor replace' })
  @ApiResponse({ status: 404, description: 'Model not found' })
  @ApiResponse({ status: 409, description: 'SEMANTIC_MODEL_DELETING, or EXCEL_JOB_RUNNING: a job of yours on this model runs (details.jobId)' })
  @ApiResponse({ status: 413, description: 'The file is larger than 10 MB' })
  @ApiResponse({ status: 429, description: 'RATE_LIMITED: over 10 checks per minute (details.retryAfterSeconds)' })
  async check(@Param('id', ParseUUIDPipe) id: string, @Req() req: FastifyRequest, @CurrentUser('id') userId: string) {
    this.importer.assertMayCheck(userId);
    const { file, mode } = await readUpload(req);
    return this.importer.check(id, file, mode, userId);
  }

  @Post(':id/excel/import')
  @HttpCode(HttpStatus.ACCEPTED)
  @Auth({ permissions: [PERMISSIONS.SEMANTIC_MODELS_WRITE] })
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
      'SEMANTIC_MODEL_DELETING or EXCEL_JOB_RUNNING',
  })
  @ApiResponse({ status: 429, description: 'RATE_LIMITED: over 10 imports per minute (details.retryAfterSeconds)' })
  async import(@Param('id', ParseUUIDPipe) id: string, @Body() body: ExcelImportDto, @CurrentUser('id') userId: string) {
    return this.importer.import(id, body, userId);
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
