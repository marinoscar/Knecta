import {
  Injectable,
  Logger,
  HttpException,
  NotFoundException,
  ForbiddenException,
  BadRequestException,
  PayloadTooLargeException,
  UnsupportedMediaTypeException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { EventEmitter2 } from '@nestjs/event-emitter';
import { Inject } from '@nestjs/common';
import { Readable } from 'stream';
import { randomUUID } from 'crypto';

import { PrismaService } from '../../prisma/prisma.service';
import { Prisma } from '@prisma/client';
import { STORAGE_PROVIDER } from '../providers/storage-provider.interface';
import type { StorageProvider } from '../providers/storage-provider.interface';
import {
  InitUploadDto,
  InitUploadResponseDto,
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
} from './dto/object-list-query.dto';
import {
  UpdateMetadataDto,
} from './dto/update-metadata.dto';
import {
  DownloadUrlResponseDto,
} from './dto/download-url-response.dto';
import {
  OBJECT_UPLOADED_EVENT,
  ObjectUploadedEvent,
} from '../processing/events/object-uploaded.event';

import {
  FILE_TYPE_HEAD_BYTES,
  FileTypeRefusal,
  detectFileType,
  isMimeTypeAllowed,
  normalizeMimeType,
  resolveDeclaredFileType,
} from './file-type';
import {
  SIMPLE_UPLOAD_MAX_BYTES,
  UploadPolicy,
  toUploadPolicy,
} from './upload-policy';
import { totalPagesOf } from '../../common/utils/paging';

export interface MultipartFile {
  filename: string;
  /** The type the client declared. Never stored: the stored type comes from the content. */
  mimetype: string;
  /** The file stream; `truncated` is set by the multipart parser when it cut the file at its size limit. */
  file: Readable & { truncated?: boolean };
}

/** Marks the stream error raised when an upload passes the size limit while it is being stored. */
class UploadSizeExceededError extends Error {
  constructor() {
    super('Upload exceeds the size limit');
  }
}

function toBuffer(chunk: unknown): Buffer {
  return Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk as string | Uint8Array);
}

@Injectable()
export class ObjectsService {
  private readonly logger = new Logger(ObjectsService.name);

  constructor(
    private readonly prisma: PrismaService,
    @Inject(STORAGE_PROVIDER)
    private readonly storageProvider: StorageProvider,
    private readonly config: ConfigService,
    private readonly eventEmitter: EventEmitter2,
  ) {}

  /**
   * Initialize a resumable multipart upload
   */
  async initUpload(
    dto: InitUploadDto,
    userId: string,
  ): Promise<InitUploadResponseDto> {
    const { name, size } = dto;
    const policy = this.uploadPolicy();

    // Size and type are refused before anything is created. No content exists
    // yet: the type is the one the extension names, the declared type must
    // agree with it, and completeUpload checks the content against it.
    if (size > policy.maxFileSize) {
      throw this.tooLarge(policy.maxFileSize, size);
    }
    const claimed = resolveDeclaredFileType(name, dto.mimeType);
    if (!claimed.ok) {
      throw this.typeNotAllowed(claimed.reason, policy);
    }
    if (!isMimeTypeAllowed(claimed.mimeType, policy.allowedMimeTypes)) {
      throw this.typeNotAllowed('not_allowed', policy, claimed.mimeType);
    }
    const mimeType = claimed.mimeType;

    // Get configuration
    const partSize = this.config.get<number>('storage.partSize', 10485760); // 10MB default
    const minPartSize = 5 * 1024 * 1024; // 5MB S3 minimum

    // Validate part size
    if (partSize < minPartSize) {
      throw new BadRequestException(
        `Part size must be at least ${minPartSize} bytes`,
      );
    }

    // Calculate total parts
    const totalParts = Math.ceil(size / partSize);

    if (totalParts > 10000) {
      throw new BadRequestException(
        'File too large for multipart upload (exceeds 10,000 parts)',
      );
    }

    const storageKey = this.newStorageKey(claimed.extension);

    this.logger.log(
      `Initializing upload: ${size} bytes, ${mimeType}, ${totalParts} parts`,
    );

    // Initialize multipart upload with storage provider
    const { uploadId } = await this.storageProvider.initMultipartUpload(
      storageKey,
      { mimeType },
    );

    // Create StorageObject record
    const storageObject = await this.prisma.storageObject.create({
      data: {
        name,
        size: BigInt(size),
        mimeType,
        storageKey,
        storageProvider: 's3',
        bucket: this.storageProvider.getBucket(),
        status: 'pending',
        s3UploadId: uploadId,
        uploadedById: userId,
      },
    });

    // Generate presigned URLs for first batch (up to 10 parts)
    const urlBatchSize = Math.min(10, totalParts);
    const presignedUrls = await Promise.all(
      Array.from({ length: urlBatchSize }, (_, i) => i + 1).map(
        async (partNumber) => ({
          partNumber,
          url: await this.storageProvider.getSignedUploadUrl(
            storageKey,
            uploadId,
            partNumber,
          ),
        }),
      ),
    );

    this.logger.log(
      `Upload initialized: ${storageObject.id}, uploadId: ${uploadId}`,
    );

    return {
      objectId: storageObject.id,
      uploadId,
      partSize,
      totalParts,
      presignedUrls,
    };
  }

  /**
   * Get upload status and progress
   */
  async getUploadStatus(
    objectId: string,
    userId: string,
  ): Promise<UploadStatusResponseDto> {
    const storageObject = await this.prisma.storageObject.findUnique({
      where: { id: objectId },
      include: { chunks: true },
    });

    if (!storageObject) {
      throw new NotFoundException('Upload not found');
    }

    // Check ownership
    if (storageObject.uploadedById !== userId) {
      throw new ForbiddenException('You do not own this upload');
    }

    const uploadedParts = storageObject.chunks
      .map((chunk) => chunk.partNumber)
      .sort((a, b) => a - b);

    const uploadedBytes = storageObject.chunks.reduce(
      (sum, chunk) => sum + chunk.size,
      BigInt(0),
    );

    const partSize = this.config.get<number>('storage.partSize', 10485760);
    const totalParts = Math.ceil(Number(storageObject.size) / partSize);

    return {
      objectId: storageObject.id,
      status: storageObject.status,
      uploadedParts,
      totalParts,
      uploadedBytes: uploadedBytes.toString(),
      totalBytes: storageObject.size.toString(),
    };
  }

  /**
   * Complete multipart upload
   */
  async completeUpload(
    objectId: string,
    dto: CompleteUploadDto,
    userId: string,
  ): Promise<ObjectResponseDto> {
    const storageObject = await this.prisma.storageObject.findUnique({
      where: { id: objectId },
      include: { chunks: true },
    });

    if (!storageObject) {
      throw new NotFoundException('Upload not found');
    }

    // Check ownership
    if (storageObject.uploadedById !== userId) {
      throw new ForbiddenException('You do not own this upload');
    }

    if (!storageObject.s3UploadId) {
      throw new BadRequestException('Upload ID not found');
    }

    const { parts } = dto;

    this.logger.log(`Completing upload ${objectId} with ${parts.length} parts`);

    // Record chunks in database
    await Promise.all(
      parts.map((part) =>
        this.prisma.storageObjectChunk.upsert({
          where: {
            objectId_partNumber: {
              objectId,
              partNumber: part.partNumber,
            },
          },
          create: {
            objectId,
            partNumber: part.partNumber,
            eTag: part.eTag,
            size: BigInt(0), // We don't know exact part size from client
          },
          update: {
            eTag: part.eTag,
          },
        }),
      ),
    );

    // Complete upload with storage provider
    await this.storageProvider.completeMultipartUpload(
      storageObject.storageKey,
      storageObject.s3UploadId,
      parts,
    );

    // The object exists in storage now. Check what was really uploaded before
    // the row becomes usable; a refused upload is removed from both.
    let verified: { size: number; mimeType: string };
    try {
      verified = await this.verifyCompletedUpload(storageObject);
    } catch (error) {
      await this.discardUpload(storageObject, userId, error);
      throw error;
    }

    // Update status to processing, with the size and type that were verified
    const updated = await this.prisma.storageObject.update({
      where: { id: objectId },
      data: {
        status: 'processing',
        size: BigInt(verified.size),
        mimeType: verified.mimeType,
      },
    });

    // Emit event for post-processing
    this.eventEmitter.emit(
      OBJECT_UPLOADED_EVENT,
      new ObjectUploadedEvent(updated),
    );

    // Create audit event
    await this.createAuditEvent(userId, 'storage:upload:complete', objectId, {
      name: updated.name,
      size: updated.size.toString(),
      mimeType: updated.mimeType,
      partsCount: parts.length,
    });

    this.logger.log(`Upload completed: ${objectId}`);

    return this.mapToResponseDto(updated);
  }

  /**
   * Abort multipart upload
   */
  async abortUpload(objectId: string, userId: string): Promise<void> {
    const storageObject = await this.prisma.storageObject.findUnique({
      where: { id: objectId },
    });

    if (!storageObject) {
      throw new NotFoundException('Upload not found');
    }

    // Check ownership
    if (storageObject.uploadedById !== userId) {
      throw new ForbiddenException('You do not own this upload');
    }

    if (!storageObject.s3UploadId) {
      throw new BadRequestException('Upload ID not found');
    }

    this.logger.log(`Aborting upload ${objectId}`);

    // Abort with storage provider
    await this.storageProvider.abortMultipartUpload(
      storageObject.storageKey,
      storageObject.s3UploadId,
    );

    // Delete database records
    await this.prisma.storageObject.delete({
      where: { id: objectId },
    });

    // Create audit event
    await this.createAuditEvent(userId, 'storage:upload:abort', objectId, {
      name: storageObject.name,
      status: storageObject.status,
    });

    this.logger.log(`Upload aborted: ${objectId}`);
  }

  /**
   * Simple upload for smaller files
   *
   * The type is determined from the leading bytes before anything is stored,
   * and the size is counted while the content goes to storage. A refused
   * upload leaves no object in storage and no row.
   */
  async simpleUpload(
    file: MultipartFile,
    userId: string,
  ): Promise<ObjectResponseDto> {
    const { filename, mimetype, file: stream } = file;
    const policy = this.uploadPolicy();
    const iterator = stream[Symbol.asyncIterator]();

    // Leading bytes, read before anything is stored
    const headChunks: Buffer[] = [];
    let headLength = 0;
    let ended = false;
    while (headLength < FILE_TYPE_HEAD_BYTES) {
      const next = await iterator.next();
      if (next.done) {
        ended = true;
        break;
      }
      const chunk = toBuffer(next.value);
      headChunks.push(chunk);
      headLength += chunk.length;
    }
    const head = Buffer.concat(headChunks);

    const detected = detectFileType(
      head.subarray(0, FILE_TYPE_HEAD_BYTES),
      filename,
      mimetype,
    );
    let refusal: HttpException | null = null;
    if (!detected.ok) {
      refusal = this.typeNotAllowed(detected.reason, policy);
    } else if (!isMimeTypeAllowed(detected.mimeType, policy.allowedMimeTypes)) {
      refusal = this.typeNotAllowed('not_allowed', policy, detected.mimeType);
    } else if (head.length > policy.maxFileSize) {
      refusal = this.tooLarge(policy.maxFileSize);
    }
    if (refusal || !detected.ok) {
      // Read the rest of the request so the response can be sent; nothing is kept.
      if (!ended) await this.drain(iterator);
      this.logger.warn(
        `Simple upload refused before storing: declared ${normalizeMimeType(mimetype) || 'none'}`,
      );
      throw refusal ?? new UnsupportedMediaTypeException();
    }

    const mimeType = detected.mimeType;
    const storageKey = this.newStorageKey(detected.extension);
    const maxFileSize = policy.maxFileSize;

    // The content as it goes to storage: the leading bytes, then the rest,
    // counted. Passing the limit fails the stream, which fails the upload.
    let size = head.length;
    const body = Readable.from(
      (async function* () {
        if (head.length > 0) yield head;
        if (ended) return;
        for (;;) {
          const next = await iterator.next();
          if (next.done) return;
          const chunk = toBuffer(next.value);
          size += chunk.length;
          if (size > maxFileSize) throw new UploadSizeExceededError();
          yield chunk;
        }
      })(),
      { objectMode: false },
    );

    this.logger.log(`Simple upload starting: ${mimeType}`);

    // Upload to storage
    let result: { bucket: string };
    try {
      result = await this.storageProvider.upload(storageKey, body, { mimeType });
    } catch (error) {
      const overLimit =
        error instanceof UploadSizeExceededError || size > maxFileSize;
      await this.drain(iterator);
      await this.removeFromStorage(storageKey);
      if (overLimit) {
        this.logger.warn(`Simple upload refused: over ${maxFileSize} bytes`);
        throw this.tooLarge(maxFileSize);
      }
      throw error;
    }

    // The multipart parser cuts a file at its own limit instead of failing:
    // a cut file is not the file that was sent, so it is not kept.
    if (stream.truncated) {
      await this.removeFromStorage(storageKey);
      this.logger.warn(
        `Simple upload refused: cut at the simple upload limit of ${SIMPLE_UPLOAD_MAX_BYTES} bytes`,
      );
      throw this.tooLarge(Math.min(maxFileSize, SIMPLE_UPLOAD_MAX_BYTES));
    }

    let storageObject;
    try {
      storageObject = await this.prisma.storageObject.create({
        data: {
          name: filename,
          size: BigInt(size),
          mimeType,
          storageKey,
          storageProvider: 's3',
          bucket: result.bucket,
          status: 'processing',
          uploadedById: userId,
        },
      });
    } catch (error) {
      await this.removeFromStorage(storageKey);
      throw error;
    }

    // Emit event for post-processing
    this.eventEmitter.emit(
      OBJECT_UPLOADED_EVENT,
      new ObjectUploadedEvent(storageObject),
    );

    // Create audit event
    await this.createAuditEvent(userId, 'storage:upload:complete', storageObject.id, {
      name: storageObject.name,
      size: storageObject.size.toString(),
      mimeType: storageObject.mimeType,
      uploadType: 'simple',
    });

    this.logger.log(
      `Simple upload completed: ${storageObject.id}, ${size} bytes, ${mimeType}`,
    );

    return this.mapToResponseDto(storageObject);
  }

  /**
   * List user's objects with pagination and filtering
   */
  async list(
    query: ObjectListQueryDto,
    userId: string,
  ): Promise<ObjectListResponseDto> {
    const { page, pageSize, status, sortBy, sortOrder } = query;

    const skip = (page - 1) * pageSize;
    const take = pageSize;

    const where = {
      uploadedById: userId,
      ...(status && { status }),
    };

    // Build orderBy clause
    const orderBy: any = {};
    if (sortBy === 'createdAt') {
      orderBy.createdAt = sortOrder;
    } else if (sortBy === 'name') {
      orderBy.name = sortOrder;
    } else if (sortBy === 'size') {
      orderBy.size = sortOrder;
    }

    const [items, totalItems] = await Promise.all([
      this.prisma.storageObject.findMany({
        where,
        orderBy,
        skip,
        take,
      }),
      this.prisma.storageObject.count({ where }),
    ]);

    const totalPages = totalPagesOf(totalItems, pageSize);

    return {
      items: items.map((item) => this.mapToResponseDto(item)),
      total: totalItems,
      page,
      pageSize,
      totalPages,
      meta: {
        page,
        pageSize,
        totalItems,
        totalPages,
      },
    };
  }

  /**
   * Get object by ID with ownership check
   */
  async getById(id: string, userId: string): Promise<ObjectResponseDto> {
    const object = await this.getObjectWithAuthCheck(id, userId);
    return this.mapToResponseDto(object);
  }

  /**
   * Get signed download URL for an object
   */
  async getDownloadUrl(
    id: string,
    userId: string,
    expiresIn?: number,
  ): Promise<DownloadUrlResponseDto> {
    const object = await this.getObjectWithAuthCheck(id, userId);

    // Verify status is ready
    if (object.status !== 'ready') {
      throw new BadRequestException(
        `Object is not ready for download. Current status: ${object.status}`,
      );
    }

    const defaultExpiry = this.config.get<number>(
      'storage.signedUrlExpiry',
      3600,
    );
    const expiry = expiresIn || defaultExpiry;

    const url = await this.storageProvider.getSignedDownloadUrl(
      object.storageKey,
      { expiresIn: expiry },
    );

    this.logger.log(`Generated download URL for object ${id}, expires in ${expiry}s`);

    return {
      url,
      expiresIn: expiry,
    };
  }

  /**
   * Delete object from storage and database
   */
  async delete(id: string, userId: string): Promise<void> {
    const object = await this.getObjectWithAuthCheck(id, userId);

    this.logger.log(`Deleting object ${id} from storage and database`);

    // Delete from storage provider
    await this.storageProvider.delete(object.storageKey);

    // Delete from database (cascade deletes chunks)
    await this.prisma.storageObject.delete({
      where: { id },
    });

    // Create audit event
    await this.createAuditEvent(userId, 'storage:object:delete', id, {
      name: object.name,
      size: object.size.toString(),
      mimeType: object.mimeType,
    });

    this.logger.log(`Object deleted: ${id}`);
  }

  /**
   * Update object metadata
   */
  async updateMetadata(
    id: string,
    dto: UpdateMetadataDto,
    userId: string,
  ): Promise<ObjectResponseDto> {
    const object = await this.getObjectWithAuthCheck(id, userId);

    // Merge new metadata with existing
    const existingMetadata = (object.metadata as Record<string, unknown>) || {};
    const mergedMetadata = {
      ...existingMetadata,
      ...dto.metadata,
    };

    // Update in database
    const updated = await this.prisma.storageObject.update({
      where: { id },
      data: { metadata: mergedMetadata as Prisma.InputJsonValue },
    });

    // Create audit event
    await this.createAuditEvent(userId, 'storage:object:metadata:update', id, {
      name: object.name,
      metadataChanges: dto.metadata,
    });

    this.logger.log(`Updated metadata for object ${id}`);

    return this.mapToResponseDto(updated);
  }

  /**
   * The upload limits in force (`MAX_FILE_SIZE`, `ALLOWED_MIME_TYPES`)
   */
  private uploadPolicy(): UploadPolicy {
    return toUploadPolicy(
      this.config.get<unknown>('storage.maxFileSize'),
      this.config.get<unknown>('storage.allowedMimeTypes'),
    );
  }

  /** A storage key with a random name; the extension is the one of the determined type. */
  private newStorageKey(extension: string): string {
    return `uploads/${Date.now()}/${randomUUID()}${extension}`;
  }

  private tooLarge(maxBytes: number, sizeBytes?: number): PayloadTooLargeException {
    return new PayloadTooLargeException({
      code: 'FILE_TOO_LARGE',
      message: `The file is larger than the limit of ${maxBytes} bytes`,
      details: { maxBytes, ...(sizeBytes !== undefined && { sizeBytes }) },
    });
  }

  private typeNotAllowed(
    reason: FileTypeRefusal | 'not_allowed' | 'content_mismatch',
    policy: UploadPolicy,
    detectedType?: string,
  ): UnsupportedMediaTypeException {
    const messages: Record<typeof reason, string> = {
      not_allowed: 'This file type is not allowed',
      unknown_content: 'The content of the file is not of a known file type',
      unknown_extension: 'The file name does not have the extension of a known file type',
      extension_mismatch: 'The content of the file does not match its extension',
      declared_mismatch: 'The declared type of the file does not match its extension',
      not_text: 'The file is not a text file',
      content_mismatch: 'The content of the file is not of the type the upload was started with',
    };
    return new UnsupportedMediaTypeException({
      code: 'FILE_TYPE_NOT_ALLOWED',
      message: messages[reason],
      details: {
        reason,
        ...(detectedType && { detectedType }),
        allowedTypes: policy.allowedMimeTypes,
      },
    });
  }

  /**
   * Check a completed resumable upload against what was declared at init:
   * the real size (limit, and equal to the declared size) and the content's
   * leading bytes (the type the upload was started with, still allowed).
   * Throws the refusal; a check that cannot run (storage does not answer)
   * throws too, it never passes.
   */
  private async verifyCompletedUpload(storageObject: {
    name: string;
    size: bigint;
    mimeType: string;
    storageKey: string;
  }): Promise<{ size: number; mimeType: string }> {
    const policy = this.uploadPolicy();
    const { storageKey } = storageObject;

    const size = await this.storageProvider.getSize(storageKey);
    if (size === null) {
      throw new BadRequestException({
        code: 'UPLOAD_NOT_FOUND',
        message: 'The uploaded file was not found in storage',
      });
    }
    if (size > policy.maxFileSize) {
      throw this.tooLarge(policy.maxFileSize, size);
    }
    const declaredSize = Number(storageObject.size);
    if (size !== declaredSize) {
      throw new BadRequestException({
        code: 'FILE_SIZE_MISMATCH',
        message: 'The uploaded file does not have the size the upload was started with',
        details: { declaredBytes: declaredSize, sizeBytes: size },
      });
    }

    const head = await this.storageProvider.readHead(
      storageKey,
      Math.min(FILE_TYPE_HEAD_BYTES, size),
    );
    // The stored type is the one init resolved, so it always agrees with the extension.
    const detected = detectFileType(head, storageObject.name, storageObject.mimeType);
    if (!detected.ok) {
      throw this.typeNotAllowed(detected.reason, policy);
    }
    if (detected.mimeType !== storageObject.mimeType) {
      throw this.typeNotAllowed('content_mismatch', policy, detected.mimeType);
    }
    if (!isMimeTypeAllowed(detected.mimeType, policy.allowedMimeTypes)) {
      throw this.typeNotAllowed('not_allowed', policy, detected.mimeType);
    }

    return { size, mimeType: detected.mimeType };
  }

  /**
   * Remove an upload that was refused after its content reached storage: the
   * object, then the row (chunks cascade). When the object cannot be removed
   * the row is kept as `failed`: no download is given for it, and its owner
   * can still see and delete it.
   */
  private async discardUpload(
    storageObject: { id: string; storageKey: string; size: bigint; mimeType: string },
    userId: string,
    cause: unknown,
  ): Promise<void> {
    const response = cause instanceof HttpException ? cause.getResponse() : null;
    const code =
      response && typeof response === 'object' && typeof (response as { code?: unknown }).code === 'string'
        ? (response as { code: string }).code
        : 'VERIFICATION_FAILED';

    this.logger.warn(
      `Upload ${storageObject.id} refused at completion: ${code} (declared ${storageObject.size} bytes, ${storageObject.mimeType})`,
    );

    try {
      const removed = await this.removeFromStorage(storageObject.storageKey);
      if (removed) {
        await this.prisma.storageObject.delete({ where: { id: storageObject.id } });
      } else {
        await this.prisma.storageObject.update({
          where: { id: storageObject.id },
          data: { status: 'failed' },
        });
      }
      await this.createAuditEvent(userId, 'storage:upload:rejected', storageObject.id, {
        code,
        declaredSize: storageObject.size.toString(),
        declaredMimeType: storageObject.mimeType,
        removedFromStorage: removed,
      });
    } catch (error) {
      // The refusal is what the caller gets; a failed clean-up must not replace it.
      this.logger.error(
        `Clean-up of refused upload ${storageObject.id} failed: ${error instanceof Error ? error.message : 'Unknown error'}`,
      );
    }
  }

  /** Delete an object from storage, best effort. False when storage did not confirm it. */
  private async removeFromStorage(storageKey: string): Promise<boolean> {
    try {
      await this.storageProvider.delete(storageKey);
      return true;
    } catch (error) {
      this.logger.error(
        `Failed to remove ${storageKey} from storage: ${error instanceof Error ? error.message : 'Unknown error'}`,
      );
      return false;
    }
  }

  /** Read a stream to its end and keep nothing. */
  private async drain(iterator: AsyncIterator<unknown>): Promise<void> {
    try {
      for (;;) {
        const next = await iterator.next();
        if (next.done) return;
      }
    } catch {
      // The stream is already broken; there is nothing left to read.
    }
  }

  /**
   * Helper method to get object with ownership check
   * @private
   */
  private async getObjectWithAuthCheck(
    id: string,
    userId: string,
  ): Promise<any> {
    const object = await this.prisma.storageObject.findUnique({
      where: { id },
    });

    if (!object) {
      throw new NotFoundException('Object not found');
    }

    // Check ownership
    if (object.uploadedById !== userId) {
      throw new ForbiddenException('You do not have access to this object');
    }

    return object;
  }

  /**
   * Map Prisma model to response DTO
   */
  private mapToResponseDto(obj: any): ObjectResponseDto {
    return {
      id: obj.id,
      name: obj.name,
      size: obj.size.toString(),
      mimeType: obj.mimeType,
      status: obj.status,
      metadata: obj.metadata as Record<string, unknown> | null,
      createdAt: obj.createdAt.toISOString(),
      updatedAt: obj.updatedAt.toISOString(),
    };
  }

  /**
   * Create audit event for storage operations
   */
  private async createAuditEvent(
    userId: string,
    action: string,
    objectId: string,
    meta?: Record<string, unknown>,
  ): Promise<void> {
    await this.prisma.auditEvent.create({
      data: {
        actorUserId: userId,
        action,
        targetType: 'storage_object',
        targetId: objectId,
        meta: (meta ?? undefined) as Prisma.InputJsonValue | undefined,
      },
    });
  }
}
