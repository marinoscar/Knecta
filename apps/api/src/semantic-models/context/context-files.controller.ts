import { BadRequestException, Controller, Delete, Get, HttpCode, HttpStatus, Param, Post, Query, Req } from '@nestjs/common';
import { ApiBody, ApiConsumes, ApiOperation, ApiParam, ApiResponse } from '@nestjs/swagger';
import type { FastifyRequest } from 'fastify';
import { createZodDto } from 'nestjs-zod';
import { z } from 'zod';
import { Auth } from '../../auth/decorators/auth.decorator';
import { CurrentUser } from '../../auth/decorators/current-user.decorator';
import { AcceptsLargeBody, CONTEXT_FILE_BODY_LIMIT } from '../../common/body-limit/large-body';
import { RequestBudget } from '../../common/decorators/request-budget.decorator';
import { PERMISSIONS } from '../../common/constants/roles.constants';
import { ParseUUIDPipe } from '../../common/pipes/parse-uuid.pipe';
import { ApiTag } from '../../openapi/api-tags';
import { ApiData } from '../../openapi/response-schema';
import { ContextFileSchema, ContextFileStartedSchema } from '../semantic-models.responses';
import { ContextFilesService } from './context-files.service';

const DRAFT_404 = 'DRAFT_NOT_FOUND, also for a draft of another person';

class UploadContextFileQueryDto extends createZodDto(
  z.object({
    staged: z.enum(['true', 'false']).default('false').describe('true: the file waits until the context is saved with its id'),
  }),
) {}

/** SCE.3 (#1337): the files of a generation context. */
@ApiTag('MODEL_CONTEXT')
@Controller('semantic-models/:id/context/files')
export class ContextFilesController {
  constructor(private readonly service: ContextFilesService) {}

  @Post()
  @AcceptsLargeBody(CONTEXT_FILE_BODY_LIMIT)
  @HttpCode(HttpStatus.ACCEPTED)
  @Auth({ permissions: [PERMISSIONS.SEMANTIC_MODELS_WRITE], access: { type: 'semantic_model', level: 'edit', param: 'id' } })
  @ApiOperation({
    summary: 'Add a context file',
    description:
      'Multipart field `file`: .pdf (at most 50 MB, or less by semanticModel.context.files.maxPdfMb), or .md, .txt, .csv, .yaml, .yml, .json or .sql ' +
      '(at most 20 MB). A PDF is told by its content, the other types by the name. The file is read in the background, one file of a person after ' +
      'the other: poll GET context/files/{fileId}. Knecta keeps the text, not the file. A file that cannot be read stays in the list as ' +
      '`unreadable` with its reason and is no part of what the AI reads. Without `staged` the file joins the end of the context once it is read, ' +
      'which raises the model version (audited semantic_model.context_file_added with ids, codes and counts only). With `staged=true` it waits, ' +
      'seen by you alone, until PUT context lists its id; it is deleted after 24 hours if that does not happen. 60 files per user per minute.',
  })
  @ApiParam({ name: 'id', type: String, format: 'uuid' })
  @ApiConsumes('multipart/form-data')
  @ApiBody({ schema: { type: 'object', required: ['file'], properties: { file: { type: 'string', format: 'binary' } } } })
  @ApiData(ContextFileStartedSchema, { status: 202, description: 'The file has arrived and waits to be read' })
  @ApiResponse({ status: 400, description: 'No multipart body, no file in the field `file`, or a file that did not arrive whole' })
  @ApiResponse({ status: 404, description: 'Model not found' })
  @ApiResponse({ status: 409, description: 'CONTEXT_FILE_LIMIT: the model has 50 files, with those still read that will join and those you uploaded and did not save (details.maxFiles); SEMANTIC_MODEL_DELETING' })
  @ApiResponse({ status: 413, description: 'PAYLOAD_TOO_LARGE: over the limit of its type (details.maxMb)' })
  @ApiResponse({ status: 422, description: 'UNSUPPORTED_TYPE: not one of the types above, or a .pdf file that is no PDF' })
  @ApiResponse({ status: 429, description: 'RATE_LIMITED: over 60 files per minute (details.retryAfterSeconds)' })
  async upload(
    @Param('id', ParseUUIDPipe) id: string,
    @Query() query: UploadContextFileQueryDto,
    @Req() req: FastifyRequest,
    @CurrentUser('id') userId: string,
  ) {
    return this.service.upload({ kind: 'model', id }, req, userId, { staged: query.staged === 'true' });
  }

  @Get(':fileId')
  @Auth({ permissions: [PERMISSIONS.SEMANTIC_MODELS_READ], access: { type: 'semantic_model', level: 'use', param: 'id' } })
  @ApiOperation({
    summary: 'Get a context file',
    description:
      'How far a file is read, or how it was read, without its text. `readStatus` is null while it waits (every step of `progress` waits) or is ' +
      'read; then it is `read`, `partial` (some pages have no text) or `unreadable` with a `readCode`. A file that is not saved yet is seen by ' +
      'the person who uploaded it only. `progress` is null 24 hours after the reading ended.',
  })
  @ApiParam({ name: 'id', type: String, format: 'uuid' })
  @ApiParam({ name: 'fileId', type: String, format: 'uuid' })
  @ApiData(ContextFileSchema, { description: 'The file, without its text' })
  @ApiResponse({ status: 404, description: 'CONTEXT_FILE_NOT_FOUND' })
  async get(@Param('id', ParseUUIDPipe) id: string, @Param('fileId', ParseUUIDPipe) fileId: string, @CurrentUser('id') userId: string) {
    return this.service.get({ kind: 'model', id }, fileId, userId);
  }

  @Delete(':fileId')
  @RequestBudget()
  @HttpCode(HttpStatus.NO_CONTENT)
  @Auth({ permissions: [PERMISSIONS.SEMANTIC_MODELS_WRITE], access: { type: 'semantic_model', level: 'edit', param: 'id' } })
  @ApiOperation({
    summary: 'Remove a context file',
    description:
      'Takes back a file that is not saved yet, also while it is read, or takes a file out of the context, which raises the model version ' +
      '(audited semantic_model.context_file_removed with ids and counts only).',
  })
  @ApiParam({ name: 'id', type: String, format: 'uuid' })
  @ApiParam({ name: 'fileId', type: String, format: 'uuid' })
  @ApiResponse({ status: 204, description: 'Removed' })
  @ApiResponse({ status: 404, description: 'CONTEXT_FILE_NOT_FOUND' })
  @ApiResponse({ status: 409, description: 'SEMANTIC_MODEL_DELETING' })
  @ApiResponse({ status: 503, description: 'BULK_TIMEOUT: the write took too long and nothing was changed' })
  async remove(
    @Param('id', ParseUUIDPipe) id: string,
    @Param('fileId', ParseUUIDPipe) fileId: string,
    @CurrentUser('id') userId: string,
  ): Promise<void> {
    await this.service.remove({ kind: 'model', id }, fileId, userId);
  }
}

/** SCE.6 (#1340): the same for a draft of the wizard, which only its owner sees. */
@ApiTag('MODEL_DRAFTS')
@Controller('semantic-models/drafts/:id/context/files')
export class DraftContextFilesController {
  constructor(private readonly service: ContextFilesService) {}

  @Post()
  @AcceptsLargeBody(CONTEXT_FILE_BODY_LIMIT)
  @HttpCode(HttpStatus.ACCEPTED)
  @Auth({ permissions: [PERMISSIONS.SEMANTIC_MODELS_GENERATE] })
  @ApiOperation({
    summary: 'Add a file to the context of a draft',
    description:
      'As for a model: the same types, sizes and limits. The file is in the context of the draft at once, at its end, and is read in the background: ' +
      'poll GET context/files/{fileId}, or GET context for all of them. `staged` is refused: a draft is not saved yet. A run does not start while a file is read.',
  })
  @ApiParam({ name: 'id', type: String, format: 'uuid' })
  @ApiConsumes('multipart/form-data')
  @ApiBody({ schema: { type: 'object', required: ['file'], properties: { file: { type: 'string', format: 'binary' } } } })
  @ApiData(ContextFileStartedSchema, { status: 202, description: 'The file has arrived and waits to be read' })
  @ApiResponse({ status: 400, description: 'The query parameter `staged`, no multipart body, no file in the field `file`, or a file that did not arrive whole' })
  @ApiResponse({ status: 404, description: DRAFT_404 })
  @ApiResponse({ status: 409, description: 'CONTEXT_FILE_LIMIT: the draft has 50 files (details.maxFiles)' })
  @ApiResponse({ status: 413, description: 'PAYLOAD_TOO_LARGE: over the limit of its type (details.maxMb)' })
  @ApiResponse({ status: 422, description: 'UNSUPPORTED_TYPE: not a type Knecta reads, or a .pdf file that is no PDF' })
  @ApiResponse({ status: 429, description: 'RATE_LIMITED: over 60 files per minute (details.retryAfterSeconds)' })
  async upload(
    @Param('id', ParseUUIDPipe) id: string,
    @Req() req: FastifyRequest,
    @CurrentUser('id') userId: string,
  ) {
    // For a model only: a draft is unsaved as a whole
    if ((req.query as { staged?: unknown }).staged !== undefined) throw new BadRequestException('A draft takes no `staged`: it is not saved yet');
    return this.service.upload({ kind: 'draft', id }, req, userId, { staged: false });
  }

  @Get(':fileId')
  @Auth({ permissions: [PERMISSIONS.SEMANTIC_MODELS_GENERATE] })
  @ApiOperation({ summary: 'Get a file of a draft', description: 'As for a model: how far the file is read, or how it was read, without its text.' })
  @ApiParam({ name: 'id', type: String, format: 'uuid' })
  @ApiParam({ name: 'fileId', type: String, format: 'uuid' })
  @ApiData(ContextFileSchema, { description: 'The file, without its text' })
  @ApiResponse({ status: 404, description: `${DRAFT_404}; CONTEXT_FILE_NOT_FOUND` })
  async get(@Param('id', ParseUUIDPipe) id: string, @Param('fileId', ParseUUIDPipe) fileId: string, @CurrentUser('id') userId: string) {
    return this.service.get({ kind: 'draft', id }, fileId, userId);
  }

  @Delete(':fileId')
  @RequestBudget()
  @HttpCode(HttpStatus.NO_CONTENT)
  @Auth({ permissions: [PERMISSIONS.SEMANTIC_MODELS_GENERATE] })
  @ApiOperation({ summary: 'Remove a file from a draft', description: 'Also while it is read, which then stops.' })
  @ApiParam({ name: 'id', type: String, format: 'uuid' })
  @ApiParam({ name: 'fileId', type: String, format: 'uuid' })
  @ApiResponse({ status: 204, description: 'Removed' })
  @ApiResponse({ status: 404, description: `${DRAFT_404}; CONTEXT_FILE_NOT_FOUND` })
  @ApiResponse({ status: 503, description: 'BULK_TIMEOUT: the write took too long and nothing was changed' })
  async remove(
    @Param('id', ParseUUIDPipe) id: string,
    @Param('fileId', ParseUUIDPipe) fileId: string,
    @CurrentUser('id') userId: string,
  ): Promise<void> {
    await this.service.remove({ kind: 'draft', id }, fileId, userId);
  }
}
