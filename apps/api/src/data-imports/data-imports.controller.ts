import {
  Controller,
  Get,
  Post,
  Patch,
  Delete,
  Param,
  Query,
  Body,
  Req,
  Res,
  BadRequestException,
  HttpCode,
  HttpStatus,
} from '@nestjs/common';
import {
  ApiOperation,
  ApiParam,
  ApiQuery,
  ApiResponse,
  ApiConsumes,
  ApiBody,
} from '@nestjs/swagger';
import { FastifyReply, FastifyRequest } from 'fastify';

import { Auth } from '../auth/decorators/auth.decorator';
import { CurrentUser } from '../auth/decorators/current-user.decorator';
import type { RequestUser } from '../auth/interfaces/authenticated-user.interface';
import { PERMISSIONS } from '../common/constants/roles.constants';
import { ParseUUIDPipe } from '../common/pipes/parse-uuid.pipe';
import { DataImportsService } from './data-imports.service';
import {
  UpdateImportDto,
  ImportQueryDto,
  PreviewRequestDto,
  RunQueryDto,
  CreateImportRunDto,
} from './dto';
import { ApiTag } from '../openapi/api-tags';
import { ApiBareData } from '../openapi/response-schema';
import { DataImportDetailSchema, DataImportPageSchema, DataImportRunPageSchema, DataImportRunSchema, DataImportSchema, ImportParseResultSchema, SheetPreviewSchema } from './data-imports.responses';

/** Aborted when the client leaves before its answer. */
function whileWaiting(reply: FastifyReply): AbortSignal {
  const left = new AbortController();
  reply.raw.once('close', () => {
    if (!reply.raw.writableEnded) left.abort(new BadRequestException('The client closed the request'));
  });
  return left.signal;
}

@ApiTag('DATA_IMPORTS')
@Controller('data-imports')
export class DataImportsController {
  constructor(private readonly service: DataImportsService) {}

  // ============================================================================
  // UPLOAD — static route, must come before /:id
  // ============================================================================

  @Post('upload')
  @Auth({ permissions: [PERMISSIONS.DATA_IMPORTS_WRITE] })
  @ApiConsumes('multipart/form-data')
  @ApiBody({
    description: 'CSV or Excel file to import (max 100 MB)',
    schema: {
      type: 'object',
      required: ['file'],
      properties: {
        file: { type: 'string', format: 'binary' },
        name: { type: 'string' },
      },
    },
  })
  @ApiOperation({ summary: 'Upload a CSV or Excel file', description: 'Creates a data import from the file. Once the file is stored the import is kept, also when the client leaves or the file cannot be read: parseResult then has error and errorCode.' })
  @ApiBareData(DataImportSchema, { status: 201, description: 'Import created' })
  @ApiResponse({ status: 400, description: 'Invalid file type or size' })
  async upload(
    @Req() req: FastifyRequest,
    @CurrentUser('id') userId: string,
    @Res({ passthrough: true }) reply: FastifyReply,
  ) {
    const signal = whileWaiting(reply);
    const data = await req.file();

    if (!data) {
      throw new BadRequestException('No file provided in the request');
    }

    // Buffer the stream
    const chunks: Buffer[] = [];
    await new Promise<void>((resolve, reject) => {
      data.file.on('data', (chunk: Buffer) => chunks.push(chunk));
      data.file.on('end', resolve);
      data.file.on('error', reject);
    });
    const buffer = Buffer.concat(chunks);

    const result = await this.service.upload(
      { buffer, filename: data.filename, mimetype: data.mimetype },
      userId,
      signal,
    );

    return { data: result };
  }

  // ============================================================================
  // RUNS — static routes MUST come before parameterized /:id routes
  // ============================================================================

  @Post('runs')
  @Auth({ permissions: [PERMISSIONS.DATA_IMPORTS_WRITE] })
  @ApiOperation({
    summary: 'Create an import run',
    description: 'Starts the import in the background and answers at once; no other request is needed. Follow it with GET runs/{runId}.',
  })
  @ApiBareData(DataImportRunSchema, { status: 201, description: 'Run created and started' })
  @ApiResponse({ status: 400, description: 'Invalid request or import not in a runnable state' })
  @ApiResponse({ status: 404, description: 'Import not found, or another person\'s' })
  @ApiResponse({ status: 409, description: 'IMPORT_RUN_IN_PROGRESS: a run of this import is live; its id is in details.runId' })
  async createRun(
    @Body() dto: CreateImportRunDto,
    @CurrentUser() user: RequestUser,
  ) {
    const run = await this.service.createRun(dto, user);
    return { data: run };
  }

  @Get('runs/:runId')
  @Auth({ permissions: [PERMISSIONS.DATA_IMPORTS_READ] })
  @ApiOperation({
    summary: 'Get an import run',
    description:
      'Poll it to follow a run. progress has its steps, percent and end; phase, tablesDone, tablesTotal and code in it are deprecated.',
  })
  @ApiParam({ name: 'runId', type: String, format: 'uuid' })
  @ApiBareData(DataImportRunSchema, { description: 'Run found' })
  @ApiResponse({ status: 404, description: 'Run not found, or of another person\'s import' })
  async getRun(@Param('runId', ParseUUIDPipe) runId: string, @CurrentUser() user: RequestUser) {
    const run = await this.service.getRun(runId, user);
    return { data: run };
  }

  @Post('runs/:runId/cancel')
  @Auth({ permissions: [PERMISSIONS.DATA_IMPORTS_WRITE] })
  @HttpCode(HttpStatus.ACCEPTED)
  @ApiOperation({
    summary: 'Cancel an import run',
    description: 'Only a live run. It ends at once, also while the file is being read.',
  })
  @ApiParam({ name: 'runId', type: String, format: 'uuid' })
  @ApiBareData(DataImportRunSchema, { status: 202, description: 'Run cancelled' })
  @ApiResponse({ status: 404, description: 'Run not found, or of another person\'s import' })
  @ApiResponse({ status: 409, description: 'IMPORT_RUN_NOT_LIVE: the run has already ended' })
  async cancelRun(@Param('runId', ParseUUIDPipe) runId: string, @CurrentUser() user: RequestUser) {
    const run = await this.service.cancelRun(runId, user);
    return { data: run };
  }

  @Delete('runs/:runId')
  @Auth({ permissions: [PERMISSIONS.DATA_IMPORTS_DELETE] })
  @HttpCode(HttpStatus.NO_CONTENT)
  @ApiOperation({ summary: 'Delete a failed or cancelled import run' })
  @ApiParam({ name: 'runId', type: String, format: 'uuid' })
  @ApiResponse({ status: 204, description: 'Run deleted' })
  @ApiResponse({ status: 400, description: 'Only failed or cancelled runs can be deleted' })
  @ApiResponse({ status: 404, description: 'Run not found, or of another person\'s import' })
  async deleteRun(@Param('runId', ParseUUIDPipe) runId: string, @CurrentUser() user: RequestUser) {
    await this.service.deleteRun(runId, user);
  }

  // ============================================================================
  // LIST
  // ============================================================================

  @Get()
  @Auth({ permissions: [PERMISSIONS.DATA_IMPORTS_READ] })
  @ApiOperation({ summary: 'List data imports', description: 'Your own imports; an administrator sees all. Each with liveRun: its live run, or null.' })
  @ApiQuery({ name: 'page', required: false, type: Number })
  @ApiQuery({ name: 'pageSize', required: false, type: Number })
  @ApiQuery({ name: 'search', required: false, type: String })
  @ApiQuery({
    name: 'status',
    required: false,
    enum: ['draft', 'pending', 'importing', 'ready', 'partial', 'failed'],
  })
  @ApiQuery({
    name: 'sortBy',
    required: false,
    enum: ['name', 'createdAt', 'status', 'sourceFileType'],
  })
  @ApiQuery({ name: 'sortOrder', required: false, enum: ['asc', 'desc'] })
  @ApiBareData(DataImportPageSchema, { description: 'Paginated list of data imports' })
  async list(@Query() query: ImportQueryDto, @CurrentUser() user: RequestUser) {
    const result = await this.service.list(query, user);
    return { data: result };
  }

  // ============================================================================
  // INDIVIDUAL IMPORT — parameterized routes (:id) come after all static routes
  // ============================================================================

  @Get(':id')
  @Auth({ permissions: [PERMISSIONS.DATA_IMPORTS_READ] })
  @ApiOperation({ summary: 'Get a data import', description: 'liveRun is its live run, as GET runs/{runId} returns it, or null.' })
  @ApiParam({ name: 'id', type: String, format: 'uuid' })
  @ApiBareData(DataImportDetailSchema, { description: 'Import found' })
  @ApiResponse({ status: 404, description: 'Import not found, or another person\'s' })
  async getById(@Param('id', ParseUUIDPipe) id: string, @CurrentUser() user: RequestUser) {
    const item = await this.service.getById(id, user);
    return { data: item };
  }

  @Get(':id/preview')
  @Auth({ permissions: [PERMISSIONS.DATA_IMPORTS_READ] })
  @ApiOperation({ summary: 'Get the detected structure of a file' })
  @ApiParam({ name: 'id', type: String, format: 'uuid' })
  @ApiBareData(ImportParseResultSchema.nullable(), { description: 'Parse result' })
  @ApiResponse({ status: 404, description: 'Import not found, or another person\'s' })
  async getPreview(@Param('id', ParseUUIDPipe) id: string, @CurrentUser() user: RequestUser) {
    const result = await this.service.getPreview(id, user);
    return { data: result };
  }

  @Post(':id/preview')
  @Auth({ permissions: [PERMISSIONS.DATA_IMPORTS_READ] })
  @ApiOperation({ summary: 'Preview rows of an Excel sheet and range' })
  @ApiParam({ name: 'id', type: String, format: 'uuid' })
  @ApiBareData(SheetPreviewSchema, { status: 201, description: 'Sheet preview data' })
  @ApiResponse({ status: 400, description: 'Not an Excel file or invalid request' })
  @ApiResponse({ status: 404, description: 'Import not found, or another person\'s' })
  @ApiResponse({ status: 422, description: 'FILE_TOO_COMPLEX: reading the file needs more memory than allowed. FILE_READER_STOPPED: the process that read the file stopped; try again. FILE_READ_TOO_SLOW: over 40 seconds. FILE_UNREADABLE: not a workbook that can be read. SHEET_NOT_FOUND: the file has no such sheet' })
  async getSheetPreview(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: PreviewRequestDto,
    @CurrentUser() user: RequestUser,
    @Res({ passthrough: true }) reply: FastifyReply,
  ) {
    const result = await this.service.getSheetPreview(id, dto, user, whileWaiting(reply));
    return { data: result };
  }

  @Patch(':id')
  @Auth({ permissions: [PERMISSIONS.DATA_IMPORTS_WRITE] })
  @ApiOperation({ summary: 'Update the name or parsing settings of a data import' })
  @ApiParam({ name: 'id', type: String, format: 'uuid' })
  @ApiBareData(DataImportSchema, { description: 'Import updated' })
  @ApiResponse({ status: 400, description: 'Invalid request data' })
  @ApiResponse({ status: 404, description: 'Import not found, or another person\'s' })
  async update(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: UpdateImportDto,
    @CurrentUser() user: RequestUser,
  ) {
    const updated = await this.service.update(id, dto, user);
    return { data: updated };
  }

  @Delete(':id')
  @Auth({ permissions: [PERMISSIONS.DATA_IMPORTS_DELETE] })
  @HttpCode(HttpStatus.NO_CONTENT)
  @ApiOperation({ summary: 'Delete a data import and its resources', description: 'With its files, and with its connection when that is yours and no semantic model uses it.' })
  @ApiParam({ name: 'id', type: String, format: 'uuid' })
  @ApiResponse({ status: 204, description: 'Import deleted' })
  @ApiResponse({ status: 404, description: 'Import not found, or another person\'s' })
  async delete(@Param('id', ParseUUIDPipe) id: string, @CurrentUser() user: RequestUser) {
    await this.service.delete(id, user);
  }

  @Get(':id/runs')
  @Auth({ permissions: [PERMISSIONS.DATA_IMPORTS_READ] })
  @ApiOperation({ summary: 'List the runs of a data import', description: 'Newest first, each as GET runs/{runId} returns it.' })
  @ApiParam({ name: 'id', type: String, format: 'uuid' })
  @ApiQuery({ name: 'page', required: false, type: Number })
  @ApiQuery({ name: 'pageSize', required: false, type: Number })
  @ApiQuery({ name: 'status', required: false, type: String })
  @ApiBareData(DataImportRunPageSchema, { description: 'Paginated list of runs' })
  @ApiResponse({ status: 404, description: 'Import not found, or another person\'s' })
  async listRuns(
    @Param('id', ParseUUIDPipe) id: string,
    @Query() query: RunQueryDto,
    @CurrentUser() user: RequestUser,
  ) {
    const result = await this.service.listRuns(id, query, user);
    return { data: result };
  }
}
