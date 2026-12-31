import { Controller, Get, HttpCode, HttpStatus, Param, Post, Res } from '@nestjs/common';
import { ApiOperation, ApiParam, ApiResponse } from '@nestjs/swagger';
import type { FastifyReply } from 'fastify';
import { AccessService } from '../../access/access.service';
import { Auth } from '../../auth/decorators/auth.decorator';
import { CurrentUser } from '../../auth/decorators/current-user.decorator';
import type { RequestUser } from '../../auth/interfaces/authenticated-user.interface';
import { PERMISSIONS } from '../../common/constants/roles.constants';
import { ParseUUIDPipe } from '../../common/pipes/parse-uuid.pipe';
import { ExcelJobSchema, ExcelJobStartedSchema } from '../../excel-jobs/excel-jobs.responses';
import { sendAttachment } from '../../excel-jobs/workbook-download';
import { ApiTag } from '../../openapi/api-tags';
import { ApiData, ApiDownload } from '../../openapi/response-schema';
import type { MaySeeSemanticModel } from '../business/here-model';
import { OntologyPackageService } from './ontology-package.service';
import { PACKAGE_CONTENT_TYPE } from './package-format';

const READ: Parameters<typeof Auth>[0] = {
  permissions: [PERMISSIONS.ONTOLOGIES_READ, PERMISSIONS.SEMANTIC_MODELS_READ],
  access: { type: 'ontology' as const, level: 'use' as const, param: 'id' },
};
const JOB_DESCRIPTION =
  '{ jobId, kind, progress, report, file }. progress.kind is package_export; its steps are read_content, read_model (skipped as ' +
  'not_needed without a semantic model), write_package and store_file. Codes: package_too_large, package_model_no_access, ' +
  'subject_deleting, interrupted, internal. report is always null';
const NO_JOB = 'EXCEL_JOB_NOT_FOUND: no such package job of yours on this ontology';
const NO_MODEL_ACCESS = 'PACKAGE_MODEL_NO_ACCESS: you cannot use the semantic model of the ontology';

/** The export of an ontology with its semantic model as one file (OSL.10, #1513). */
@ApiTag('ONTOLOGY_PACKAGE')
@Controller('ontologies/:id/package')
export class OntologyPackageController {
  constructor(
    private readonly packages: OntologyPackageService,
    private readonly access: AccessService,
  ) {}

  private maySeeSemanticModel(user: RequestUser): MaySeeSemanticModel {
    return async (modelId) => (await this.access.levelOf(user, 'semantic_model', modelId)) !== null;
  }

  @Post('export')
  @HttpCode(HttpStatus.ACCEPTED)
  @Auth(READ)
  @ApiOperation({
    summary: 'Export the ontology package',
    description:
      'One .knecta.zip with the ontology, its data links and its semantic model, without data values or connection details. Runs in ' +
      'the background: answers at once with the job; poll GET package/jobs/{jobId}, then download its file, kept for 24 hours. ' +
      'At most 10 per user per minute. Audited as ontology.package_exported (ids, versions and counts) when the job completes.',
  })
  @ApiParam({ name: 'id', type: String, format: 'uuid' })
  @ApiData(ExcelJobStartedSchema, { status: 202, description: 'The job, which has started' })
  @ApiResponse({ status: 403, description: NO_MODEL_ACCESS })
  @ApiResponse({ status: 404, description: 'Ontology not found' })
  @ApiResponse({ status: 409, description: 'ONTOLOGY_DELETING, or EXCEL_JOB_RUNNING: a job of yours on this ontology runs (details.jobId), or 2 file jobs of yours run (details.jobId null)' })
  @ApiResponse({ status: 429, description: 'RATE_LIMITED: over 10 exports per minute (details.retryAfterSeconds)' })
  async export(@Param('id', ParseUUIDPipe) id: string, @CurrentUser() user: RequestUser) {
    return this.packages.export(id, user.id, this.maySeeSemanticModel(user));
  }

  // Before `:jobId`, which would take it
  @Get('jobs/latest')
  @Auth(READ)
  @ApiOperation({ summary: 'Get your latest package job', description: 'Your own latest package export of the ontology. A job is deleted 24 hours after it ended.' })
  @ApiParam({ name: 'id', type: String, format: 'uuid' })
  @ApiData(ExcelJobSchema, { description: JOB_DESCRIPTION })
  @ApiResponse({ status: 404, description: NO_JOB })
  async latest(@Param('id', ParseUUIDPipe) id: string, @CurrentUser('id') userId: string) {
    return this.packages.latest(id, userId);
  }

  @Get('jobs/:jobId')
  @Auth(READ)
  @ApiOperation({ summary: 'Get a package job', description: 'Only whoever started the job sees it. A job is deleted 24 hours after it ended.' })
  @ApiParam({ name: 'id', type: String, format: 'uuid' })
  @ApiParam({ name: 'jobId', type: String, format: 'uuid' })
  @ApiData(ExcelJobSchema, { description: JOB_DESCRIPTION })
  @ApiResponse({ status: 404, description: NO_JOB })
  async job(@Param('id', ParseUUIDPipe) id: string, @Param('jobId', ParseUUIDPipe) jobId: string, @CurrentUser('id') userId: string) {
    return this.packages.job(id, jobId, userId);
  }

  @Post('jobs/:jobId/cancel')
  @HttpCode(HttpStatus.ACCEPTED)
  @Auth(READ)
  @ApiOperation({ summary: 'Stop a package job', description: 'The job ends as cancelled shortly after. Possible at any step.' })
  @ApiParam({ name: 'id', type: String, format: 'uuid' })
  @ApiParam({ name: 'jobId', type: String, format: 'uuid' })
  @ApiData(ExcelJobStartedSchema, { status: 202, description: 'The job, which is stopping (`canCancel` is false)' })
  @ApiResponse({ status: 404, description: NO_JOB })
  @ApiResponse({ status: 409, description: 'EXCEL_JOB_NOT_RUNNING: the job has ended' })
  async cancel(@Param('id', ParseUUIDPipe) id: string, @Param('jobId', ParseUUIDPipe) jobId: string, @CurrentUser('id') userId: string) {
    return this.packages.cancel(id, jobId, userId);
  }

  @Get('jobs/:jobId/file')
  @Auth(READ)
  @ApiOperation({
    summary: 'Download the ontology package',
    description: 'The file of a completed export, sent as an attachment <ontology>.knecta.zip. Access is asked for again. Kept for 24 hours.',
  })
  @ApiParam({ name: 'id', type: String, format: 'uuid' })
  @ApiParam({ name: 'jobId', type: String, format: 'uuid' })
  @ApiDownload({ [PACKAGE_CONTENT_TYPE]: 'binary' }, { description: 'The package' })
  @ApiResponse({ status: 403, description: NO_MODEL_ACCESS })
  @ApiResponse({ status: 404, description: NO_JOB })
  @ApiResponse({ status: 409, description: 'EXCEL_FILE_NOT_READY: the job is no completed export' })
  async file(
    @Param('id', ParseUUIDPipe) id: string,
    @Param('jobId', ParseUUIDPipe) jobId: string,
    @CurrentUser() user: RequestUser,
    @Res() res: FastifyReply,
  ) {
    sendAttachment(res, await this.packages.file(id, jobId, user.id, this.maySeeSemanticModel(user)), PACKAGE_CONTENT_TYPE);
  }
}
