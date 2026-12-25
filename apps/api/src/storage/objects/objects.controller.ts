import {
  Controller,
  Post,
  Get,
  Delete,
  Patch,
  Param,
  Body,
  Query,
  Req,
  BadRequestException,
  HttpCode,
  HttpStatus,
} from '@nestjs/common';
import {
  ApiOperation,
  ApiResponse,
  ApiBody,
  ApiConsumes,
  ApiParam,
  ApiQuery,
} from '@nestjs/swagger';
import { FastifyRequest } from 'fastify';
import { ZodValidationPipe } from 'nestjs-zod';

import { Auth } from '../../auth/decorators/auth.decorator';
import { CurrentUser } from '../../auth/decorators/current-user.decorator';
import { ObjectsService } from './objects.service';
import {
  InitUploadDto,
  InitUploadResponseDto,
  initUploadSchema,
} from './dto/init-upload.dto';
import {
  CompleteUploadDto,
} from './dto/complete-upload.dto';
import {
  ObjectResponseDto,
  UploadStatusResponseDto,
} from './dto/object-response.dto';
import {
  ObjectListQueryDto,
  ObjectListResponseDto,
  objectListQuerySchema,
} from './dto/object-list-query.dto';
import {
  UpdateMetadataDto,
} from './dto/update-metadata.dto';
import {
  DownloadUrlResponseDto,
} from './dto/download-url-response.dto';
import { ApiTag } from '../../openapi/api-tags';
import { ApiBareData, ApiNoData } from '../../openapi/response-schema';
import { DownloadUrlSchema, StartedUploadSchema, StorageObjectPageSchema, StorageObjectSchema, UploadStatusSchema } from '../storage.responses';
import { ParseUUIDPipe } from '../../common/pipes/parse-uuid.pipe';

@ApiTag('FILES')
@Controller('storage/objects')
@Auth()
export class ObjectsController {
  constructor(private readonly objectsService: ObjectsService) {}

  /**
   * List user's storage objects
   */
  @Get()
  @ApiOperation({
    summary: 'List files',
    description: 'Get paginated list of user\'s storage objects with filtering and sorting',
  })
  @ApiQuery({ name: 'page', required: false, type: Number, description: 'Page number (default: 1)' })
  @ApiQuery({ name: 'pageSize', required: false, type: Number, description: 'Items per page (default: 20, max: 100)' })
  @ApiQuery({ name: 'status', required: false, enum: ['pending', 'uploading', 'processing', 'ready', 'failed'], description: 'Filter by status' })
  @ApiQuery({ name: 'sortBy', required: false, enum: ['createdAt', 'name', 'size'], description: 'Sort field (default: createdAt)' })
  @ApiQuery({ name: 'sortOrder', required: false, enum: ['asc', 'desc'], description: 'Sort order (default: desc)' })
  @ApiBareData(StorageObjectPageSchema, { description: 'List retrieved successfully' })
  async list(
    @Query(new ZodValidationPipe(objectListQuerySchema)) query: ObjectListQueryDto,
    @CurrentUser('id') userId: string,
  ): Promise<{ data: ObjectListResponseDto }> {
    const result = await this.objectsService.list(query, userId);
    return { data: result };
  }

  /**
   * Get single object by ID
   */
  @Get(':id')
  @ApiOperation({
    summary: 'Get the metadata of a file',
    description: 'Get metadata for a specific storage object',
  })
  @ApiParam({ name: 'id', type: String, format: 'uuid', description: 'Object ID' })
  @ApiBareData(StorageObjectSchema, { description: 'Object retrieved successfully' })
  @ApiResponse({
    status: 404,
    description: 'Object not found',
  })
  @ApiResponse({
    status: 403,
    description: 'Access denied - you do not own this object',
  })
  async getById(
    @Param('id', ParseUUIDPipe) id: string,
    @CurrentUser('id') userId: string,
  ): Promise<{ data: ObjectResponseDto }> {
    const result = await this.objectsService.getById(id, userId);
    return { data: result };
  }

  /**
   * Get signed download URL
   */
  @Get(':id/download')
  @ApiOperation({
    summary: 'Get a signed download URL',
    description: 'Generate a signed URL for downloading a storage object',
  })
  @ApiParam({ name: 'id', type: String, format: 'uuid', description: 'Object ID' })
  @ApiQuery({ name: 'expiresIn', required: false, type: Number, description: 'URL expiration in seconds (default: 3600)' })
  @ApiBareData(DownloadUrlSchema, { description: 'Download URL generated successfully' })
  @ApiResponse({
    status: 400,
    description: 'Object is not ready for download',
  })
  @ApiResponse({
    status: 404,
    description: 'Object not found',
  })
  @ApiResponse({
    status: 403,
    description: 'Access denied - you do not own this object',
  })
  async getDownloadUrl(
    @Param('id', ParseUUIDPipe) id: string,
    @Query('expiresIn') expiresIn: number | undefined,
    @CurrentUser('id') userId: string,
  ): Promise<{ data: DownloadUrlResponseDto }> {
    const result = await this.objectsService.getDownloadUrl(id, userId, expiresIn);
    return { data: result };
  }

  /**
   * Delete storage object
   */
  @Delete(':id')
  @HttpCode(HttpStatus.NO_CONTENT)
  @ApiOperation({
    summary: 'Delete a file',
    description: 'Delete a storage object from both storage and database',
  })
  @ApiParam({ name: 'id', type: String, format: 'uuid', description: 'Object ID' })
  @ApiResponse({
    status: 204,
    description: 'Object deleted successfully',
  })
  @ApiResponse({
    status: 404,
    description: 'Object not found',
  })
  @ApiResponse({
    status: 403,
    description: 'Access denied - you do not own this object',
  })
  async deleteObject(
    @Param('id', ParseUUIDPipe) id: string,
    @CurrentUser('id') userId: string,
  ): Promise<void> {
    await this.objectsService.delete(id, userId);
  }

  /**
   * Update object metadata
   */
  @Patch(':id/metadata')
  @ApiOperation({
    summary: 'Update the metadata of a file',
    description: 'Update metadata for a storage object (merges with existing metadata)',
  })
  @ApiParam({ name: 'id', type: String, format: 'uuid', description: 'Object ID' })
  @ApiBareData(StorageObjectSchema, { description: 'Metadata updated successfully' })
  @ApiResponse({
    status: 404,
    description: 'Object not found',
  })
  @ApiResponse({
    status: 403,
    description: 'Access denied - you do not own this object',
  })
  async updateMetadata(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: UpdateMetadataDto,
    @CurrentUser('id') userId: string,
  ): Promise<{ data: ObjectResponseDto }> {
    const result = await this.objectsService.updateMetadata(id, dto, userId);
    return { data: result };
  }

  /**
   * Initialize resumable multipart upload
   */
  @Post('upload/init')
  @ApiOperation({
    summary: 'Start a resumable upload',
    description:
      'Start a multipart upload for large files. The declared size must be within MAX_FILE_SIZE. ' +
      'The type is the one the file extension names; the declared `mimeType` must agree with it ' +
      '(or be `application/octet-stream`) and the type must be on ALLOWED_MIME_TYPES. ' +
      'The content is checked when the upload is completed.',
  })
  @ApiBody({
    schema: {
      type: 'object',
      required: ['name', 'size', 'mimeType'],
      properties: {
        name: { type: 'string', maxLength: 255, example: 'orders.csv' },
        size: { type: 'integer', minimum: 1, description: 'Size of the file in bytes' },
        mimeType: { type: 'string', example: 'text/csv' },
      },
    },
  })
  @ApiBareData(StartedUploadSchema, { status: 201, description: 'Upload initialized successfully' })
  @ApiResponse({
    status: 413,
    description: 'FILE_TOO_LARGE - the declared size is over the limit (`details.maxBytes`)',
  })
  @ApiResponse({
    status: 415,
    description:
      'FILE_TYPE_NOT_ALLOWED - the extension names no known type, the declared type does not agree with it, ' +
      'or the type is not allowed (`details.reason`, `details.allowedTypes`)',
  })
  async initUpload(
    @Body(new ZodValidationPipe(initUploadSchema)) dto: InitUploadDto,
    @CurrentUser('id') userId: string,
  ): Promise<{ data: InitUploadResponseDto }> {
    const result = await this.objectsService.initUpload(dto, userId);
    return { data: result };
  }

  /**
   * Get upload status and progress
   */
  @Get(':id/upload/status')
  @ApiOperation({
    summary: 'Get the progress of a resumable upload',
    description: 'Check progress of a resumable upload',
  })
  @ApiBareData(UploadStatusSchema, { description: 'Upload status retrieved' })
  @ApiResponse({ status: 404, description: 'Object not found' })
  async getUploadStatus(
    @Param('id') objectId: string,
    @CurrentUser('id') userId: string,
  ): Promise<{ data: UploadStatusResponseDto }> {
    const result = await this.objectsService.getUploadStatus(objectId, userId);
    return { data: result };
  }

  /**
   * Complete multipart upload
   */
  @Post(':id/upload/complete')
  @ApiOperation({
    summary: 'Complete a resumable upload',
    description:
      'Finalize a multipart upload after all parts are uploaded. The stored file is then checked: ' +
      'its size against MAX_FILE_SIZE and the size declared at init, and its leading bytes against ' +
      'the type the upload was started with. A refused upload is removed from storage and its record deleted.',
  })
  @ApiBareData(StorageObjectSchema, { status: 201, description: 'Upload completed successfully; `size` and `mimeType` are the verified ones' })
  @ApiResponse({
    status: 400,
    description:
      'FILE_SIZE_MISMATCH - the stored file does not have the declared size; ' +
      'UPLOAD_NOT_FOUND - no file was found in storage',
  })
  @ApiResponse({
    status: 413,
    description: 'FILE_TOO_LARGE - the stored file is over the limit',
  })
  @ApiResponse({
    status: 415,
    description: 'FILE_TYPE_NOT_ALLOWED - the content is not of the type the upload was started with, or the type is no longer allowed',
  })
  @ApiResponse({ status: 404, description: 'Object not found' })
  async completeUpload(
    @Param('id') objectId: string,
    @Body() dto: CompleteUploadDto,
    @CurrentUser('id') userId: string,
  ): Promise<{ data: ObjectResponseDto }> {
    const result = await this.objectsService.completeUpload(
      objectId,
      dto,
      userId,
    );
    return { data: result };
  }

  /**
   * Abort multipart upload
   */
  @Delete(':id/upload/abort')
  @ApiOperation({
    summary: 'Abort a resumable upload',
    description: 'Cancel an in-progress multipart upload',
  })
  @ApiNoData({ description: 'Upload aborted successfully' })
  @ApiResponse({ status: 404, description: 'Object not found' })
  async abortUpload(
    @Param('id') objectId: string,
    @CurrentUser('id') userId: string,
  ): Promise<void> {
    await this.objectsService.abortUpload(objectId, userId);
  }

  /**
   * Simple upload for smaller files (< 100MB)
   */
  @Post()
  @ApiOperation({
    summary: 'Upload a file in one request',
    description:
      'Direct upload for files up to 100MB (and MAX_FILE_SIZE when that is lower). ' +
      'The type is determined from the content: the leading bytes for images, PDF, zip-based and ' +
      'older Office files; for text formats such as CSV the content must be text and the extension ' +
      'and declared type must agree. The determined type is stored, not the declared one, and it ' +
      'must be on ALLOWED_MIME_TYPES. A refused file is not stored.',
  })
  @ApiConsumes('multipart/form-data')
  @ApiBody({
    description: 'File to upload',
    schema: {
      type: 'object',
      properties: {
        file: {
          type: 'string',
          format: 'binary',
        },
      },
    },
  })
  @ApiBareData(StorageObjectSchema, { status: 201, description: 'File uploaded successfully; `mimeType` is the determined type and `size` the stored size' })
  @ApiResponse({
    status: 400,
    description: 'No file provided',
  })
  @ApiResponse({
    status: 413,
    description: 'FILE_TOO_LARGE - the file is over the limit (`details.maxBytes`)',
  })
  @ApiResponse({
    status: 415,
    description:
      'FILE_TYPE_NOT_ALLOWED - the content is of no known type, does not match the extension or declared type, ' +
      'or the type is not allowed (`details.reason`, `details.allowedTypes`)',
  })
  async simpleUpload(
    @Req() req: FastifyRequest,
    @CurrentUser('id') userId: string,
  ): Promise<{ data: ObjectResponseDto }> {
    // Get multipart file from request
    const data = await req.file();

    if (!data) {
      throw new BadRequestException('No file provided');
    }

    const result = await this.objectsService.simpleUpload(
      {
        filename: data.filename,
        mimetype: data.mimetype,
        file: data.file,
      },
      userId,
    );

    return { data: result };
  }
}
