import { Test, TestingModule } from '@nestjs/testing';
import { ConfigService } from '@nestjs/config';
import { EventEmitter2 } from '@nestjs/event-emitter';
import {
  NotFoundException,
  ForbiddenException,
  BadRequestException,
} from '@nestjs/common';
import { Readable } from 'stream';

import { ObjectsService } from './objects.service';
import { PrismaService } from '../../prisma/prisma.service';
import { STORAGE_PROVIDER } from '../providers/storage-provider.interface';
import { createMockPrismaService, MockPrismaService } from '../../../test/mocks/prisma.mock';
import { createMockStorageProvider } from '../../../test/mocks/storage-provider.mock';
import { OBJECT_UPLOADED_EVENT } from '../processing/events/object-uploaded.event';

describe('ObjectsService', () => {
  let service: ObjectsService;
  let mockPrisma: MockPrismaService;
  let mockStorageProvider: ReturnType<typeof createMockStorageProvider>;
  let mockConfig: jest.Mocked<ConfigService>;
  let mockEventEmitter: jest.Mocked<EventEmitter2>;

  const testUserId = 'user-123';
  const otherUserId = 'user-456';

  const mockStorageObject = {
    id: 'obj-123',
    name: 'test-file.pdf',
    size: BigInt(1024000),
    mimeType: 'application/pdf',
    storageKey: 'uploads/123456/uuid-123.pdf',
    storageProvider: 's3',
    bucket: 'test-bucket',
    status: 'ready',
    s3UploadId: null,
    uploadedById: testUserId,
    metadata: null,
    createdAt: new Date(),
    updatedAt: new Date(),
  };

  beforeEach(async () => {
    mockPrisma = createMockPrismaService();
    mockStorageProvider = createMockStorageProvider();
    mockConfig = {
      get: jest.fn(),
    } as any;
    mockEventEmitter = {
      emit: jest.fn(),
    } as any;

    const module: TestingModule = await Test.createTestingModule({
      providers: [
        ObjectsService,
        { provide: PrismaService, useValue: mockPrisma },
        { provide: STORAGE_PROVIDER, useValue: mockStorageProvider },
        { provide: ConfigService, useValue: mockConfig },
        { provide: EventEmitter2, useValue: mockEventEmitter },
      ],
    }).compile();

    service = module.get<ObjectsService>(ObjectsService);
  });

  afterEach(() => {
    jest.clearAllMocks();
  });

  /** Only the part size is configured; the upload limits fall back to their defaults. */
  const usePartSize = (partSize: number, extra: Record<string, unknown> = {}) => {
    mockConfig.get.mockImplementation(((key: string, fallback?: unknown) => {
      if (key === 'storage.partSize') return partSize;
      return key in extra ? extra[key] : fallback;
    }) as any);
  };

  describe('initUpload', () => {
    it('should create object record and return presigned URLs', async () => {
      const dto = {
        name: 'test.pdf',
        size: 52428800, // 50MB
        mimeType: 'application/pdf',
      };

      usePartSize(10485760); // 10MB part size
      mockStorageProvider.initMultipartUpload.mockResolvedValue({
        uploadId: 'upload-123',
        key: 'uploads/123/uuid.pdf',
      });
      mockStorageProvider.getBucket.mockReturnValue('test-bucket');
      mockPrisma.storageObject.create.mockResolvedValue({
        ...mockStorageObject,
        id: 'new-obj-id',
        name: dto.name,
        size: BigInt(dto.size),
        status: 'pending',
        s3UploadId: 'upload-123',
      } as any);

      const result = await service.initUpload(dto, testUserId);

      expect(result.objectId).toBe('new-obj-id');
      expect(result.uploadId).toBe('upload-123');
      expect(result.partSize).toBe(10485760);
      expect(result.totalParts).toBe(5); // 50MB / 10MB
      expect(result.presignedUrls).toHaveLength(5); // First batch up to 10
      expect(mockStorageProvider.initMultipartUpload).toHaveBeenCalled();
      expect(mockPrisma.storageObject.create).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({
            name: dto.name,
            size: BigInt(dto.size),
            mimeType: dto.mimeType,
            status: 'pending',
            s3UploadId: 'upload-123',
            uploadedById: testUserId,
          }),
        }),
      );
    });

    it('should calculate correct part count for large files', async () => {
      const dto = {
        name: 'large.pdf',
        size: 104857600, // 100MB
        mimeType: 'application/pdf',
      };

      usePartSize(10485760); // 10MB part size
      mockStorageProvider.initMultipartUpload.mockResolvedValue({
        uploadId: 'upload-456',
        key: 'uploads/456/uuid.zip',
      });
      mockStorageProvider.getBucket.mockReturnValue('test-bucket');
      mockPrisma.storageObject.create.mockResolvedValue({
        ...mockStorageObject,
        id: 'new-obj-id',
      } as any);

      const result = await service.initUpload(dto, testUserId);

      expect(result.totalParts).toBe(10); // 100MB / 10MB
      expect(result.presignedUrls).toHaveLength(10); // First batch of 10
    });

    it('should generate unique storage key with timestamp and UUID', async () => {
      const dto = {
        name: 'test.pdf',
        size: 10485760,
        mimeType: 'application/pdf',
      };

      usePartSize(10485760);
      mockStorageProvider.initMultipartUpload.mockResolvedValue({
        uploadId: 'upload-789',
        key: 'test-key',
      });
      mockStorageProvider.getBucket.mockReturnValue('test-bucket');
      mockPrisma.storageObject.create.mockResolvedValue({
        ...mockStorageObject,
      } as any);

      await service.initUpload(dto, testUserId);

      expect(mockPrisma.storageObject.create).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({
            storageKey: expect.stringMatching(/^uploads\/\d+\/[a-f0-9-]+\.pdf$/),
          }),
        }),
      );
    });

    it('should throw BadRequestException for files exceeding 10,000 parts', async () => {
      const dto = {
        name: 'huge.pdf',
        size: 524288000000, // 500GB
        mimeType: 'application/pdf',
      };

      // The size limit (MAX_FILE_SIZE) is checked first; raise it so the part count is what refuses.
      usePartSize(10485760, { 'storage.maxFileSize': 1024 ** 4 }); // 10MB part size
      // 500GB / 10MB = 50,000 parts > 10,000 limit

      await expect(service.initUpload(dto, testUserId)).rejects.toThrow(
        BadRequestException,
      );
      await expect(service.initUpload(dto, testUserId)).rejects.toThrow(
        'File too large for multipart upload',
      );
    });

    it('should call storage provider initMultipartUpload', async () => {
      const dto = {
        name: 'test.pdf',
        size: 10485760,
        mimeType: 'application/pdf',
      };

      usePartSize(10485760);
      mockStorageProvider.initMultipartUpload.mockResolvedValue({
        uploadId: 'upload-123',
        key: 'test-key',
      });
      mockStorageProvider.getBucket.mockReturnValue('test-bucket');
      mockPrisma.storageObject.create.mockResolvedValue({
        ...mockStorageObject,
      } as any);

      await service.initUpload(dto, testUserId);

      expect(mockStorageProvider.initMultipartUpload).toHaveBeenCalledWith(
        expect.stringMatching(/^uploads\//),
        expect.objectContaining({
          mimeType: dto.mimeType,
        }),
      );
    });
  });

  describe('getUploadStatus', () => {
    it('should return upload status with chunk info', async () => {
      const chunks = [
        { partNumber: 1, size: BigInt(10485760), eTag: 'etag1' },
        { partNumber: 2, size: BigInt(10485760), eTag: 'etag2' },
        { partNumber: 3, size: BigInt(5242880), eTag: 'etag3' },
      ];

      mockPrisma.storageObject.findUnique.mockResolvedValue({
        ...mockStorageObject,
        status: 'pending',
        size: BigInt(26214400), // ~25MB - matches totalBytes expectation
        chunks,
      } as any);
      usePartSize(10485760); // 10MB part size

      const result = await service.getUploadStatus(mockStorageObject.id, testUserId);

      expect(result.objectId).toBe(mockStorageObject.id);
      expect(result.status).toBe('pending');
      expect(result.uploadedParts).toEqual([1, 2, 3]);
      expect(result.totalParts).toBe(3);
      expect(result.uploadedBytes).toBe('26214400');
      expect(result.totalBytes).toBe('26214400'); // Updated to match mock size
    });

    it('should throw NotFoundException for non-existent object', async () => {
      mockPrisma.storageObject.findUnique.mockResolvedValue(null);

      await expect(
        service.getUploadStatus('non-existent', testUserId),
      ).rejects.toThrow(NotFoundException);
      await expect(
        service.getUploadStatus('non-existent', testUserId),
      ).rejects.toThrow('Upload not found');
    });

    it('should throw ForbiddenException for non-owner', async () => {
      mockPrisma.storageObject.findUnique.mockResolvedValue({
        ...mockStorageObject,
        uploadedById: otherUserId,
        chunks: [],
      } as any);

      await expect(
        service.getUploadStatus(mockStorageObject.id, testUserId),
      ).rejects.toThrow(ForbiddenException);
      await expect(
        service.getUploadStatus(mockStorageObject.id, testUserId),
      ).rejects.toThrow('You do not own this upload');
    });
  });

  describe('completeUpload', () => {
    beforeEach(() => {
      // The stored file has the declared size and is a PDF, as declared.
      mockStorageProvider.getSize.mockResolvedValue(Number(mockStorageObject.size));
      mockStorageProvider.readHead.mockResolvedValue(Buffer.from('%PDF-1.7\n'));
    });

    it('should complete multipart upload and update status', async () => {
      const dto = {
        parts: [
          { partNumber: 1, eTag: 'etag1' },
          { partNumber: 2, eTag: 'etag2' },
        ],
      };

      mockPrisma.storageObject.findUnique.mockResolvedValue({
        ...mockStorageObject,
        status: 'pending',
        s3UploadId: 'upload-123',
        chunks: [],
      } as any);
      mockPrisma.storageObjectChunk.upsert.mockResolvedValue({} as any);
      mockStorageProvider.completeMultipartUpload.mockResolvedValue({
        key: mockStorageObject.storageKey,
        bucket: 'test-bucket',
        location: 's3://test-bucket/key',
        eTag: 'final-etag',
      });
      mockPrisma.storageObject.update.mockResolvedValue({
        ...mockStorageObject,
        status: 'processing',
      } as any);
      mockPrisma.auditEvent.create.mockResolvedValue({} as any);

      const result = await service.completeUpload(
        mockStorageObject.id,
        dto,
        testUserId,
      );

      expect(result.status).toBe('processing');
      expect(mockStorageProvider.completeMultipartUpload).toHaveBeenCalledWith(
        mockStorageObject.storageKey,
        'upload-123',
        dto.parts,
      );
      expect(mockPrisma.storageObject.update).toHaveBeenCalledWith({
        where: { id: mockStorageObject.id },
        data: {
          status: 'processing',
          size: mockStorageObject.size,
          mimeType: 'application/pdf',
        },
      });
    });

    it('should emit ObjectUploadedEvent', async () => {
      const dto = {
        parts: [{ partNumber: 1, eTag: 'etag1' }],
      };

      const updatedObject = {
        ...mockStorageObject,
        status: 'processing',
      };

      mockPrisma.storageObject.findUnique.mockResolvedValue({
        ...mockStorageObject,
        s3UploadId: 'upload-123',
        chunks: [],
      } as any);
      mockPrisma.storageObjectChunk.upsert.mockResolvedValue({} as any);
      mockStorageProvider.completeMultipartUpload.mockResolvedValue({
        key: 'key',
        bucket: 'bucket',
        location: 's3://bucket/key',
      });
      mockPrisma.storageObject.update.mockResolvedValue(updatedObject as any);
      mockPrisma.auditEvent.create.mockResolvedValue({} as any);

      await service.completeUpload(mockStorageObject.id, dto, testUserId);

      expect(mockEventEmitter.emit).toHaveBeenCalledWith(
        OBJECT_UPLOADED_EVENT,
        expect.objectContaining({
          object: updatedObject,
        }),
      );
    });

    it('should create audit event', async () => {
      const dto = {
        parts: [{ partNumber: 1, eTag: 'etag1' }],
      };

      mockPrisma.storageObject.findUnique.mockResolvedValue({
        ...mockStorageObject,
        s3UploadId: 'upload-123',
        chunks: [],
      } as any);
      mockPrisma.storageObjectChunk.upsert.mockResolvedValue({} as any);
      mockStorageProvider.completeMultipartUpload.mockResolvedValue({
        key: 'key',
        bucket: 'bucket',
        location: 's3://bucket/key',
      });
      mockPrisma.storageObject.update.mockResolvedValue({
        ...mockStorageObject,
        status: 'processing',
      } as any);
      mockPrisma.auditEvent.create.mockResolvedValue({} as any);

      await service.completeUpload(mockStorageObject.id, dto, testUserId);

      expect(mockPrisma.auditEvent.create).toHaveBeenCalledWith({
        data: expect.objectContaining({
          actorUserId: testUserId,
          action: 'storage:upload:complete',
          targetType: 'storage_object',
          targetId: mockStorageObject.id,
          meta: expect.objectContaining({
            partsCount: 1,
          }),
        }),
      });
    });

    it('should throw NotFoundException for non-existent object', async () => {
      const dto = {
        parts: [{ partNumber: 1, eTag: 'etag1' }],
      };

      mockPrisma.storageObject.findUnique.mockResolvedValue(null);

      await expect(
        service.completeUpload('non-existent', dto, testUserId),
      ).rejects.toThrow(NotFoundException);
    });

    it('should throw ForbiddenException for non-owner', async () => {
      const dto = {
        parts: [{ partNumber: 1, eTag: 'etag1' }],
      };

      mockPrisma.storageObject.findUnique.mockResolvedValue({
        ...mockStorageObject,
        uploadedById: otherUserId,
        s3UploadId: 'upload-123',
        chunks: [],
      } as any);

      await expect(
        service.completeUpload(mockStorageObject.id, dto, testUserId),
      ).rejects.toThrow(ForbiddenException);
    });

    it('should throw BadRequestException when uploadId is missing', async () => {
      const dto = {
        parts: [{ partNumber: 1, eTag: 'etag1' }],
      };

      mockPrisma.storageObject.findUnique.mockResolvedValue({
        ...mockStorageObject,
        s3UploadId: null,
        chunks: [],
      } as any);

      await expect(
        service.completeUpload(mockStorageObject.id, dto, testUserId),
      ).rejects.toThrow(BadRequestException);
      await expect(
        service.completeUpload(mockStorageObject.id, dto, testUserId),
      ).rejects.toThrow('Upload ID not found');
    });
  });

  describe('abortUpload', () => {
    it('should abort upload and delete records', async () => {
      mockPrisma.storageObject.findUnique.mockResolvedValue({
        ...mockStorageObject,
        s3UploadId: 'upload-123',
      } as any);
      mockStorageProvider.abortMultipartUpload.mockResolvedValue(undefined);
      mockPrisma.storageObject.delete.mockResolvedValue({} as any);
      mockPrisma.auditEvent.create.mockResolvedValue({} as any);

      await service.abortUpload(mockStorageObject.id, testUserId);

      expect(mockStorageProvider.abortMultipartUpload).toHaveBeenCalledWith(
        mockStorageObject.storageKey,
        'upload-123',
      );
      expect(mockPrisma.storageObject.delete).toHaveBeenCalledWith({
        where: { id: mockStorageObject.id },
      });
    });

    it('should call storage provider abortMultipartUpload', async () => {
      mockPrisma.storageObject.findUnique.mockResolvedValue({
        ...mockStorageObject,
        s3UploadId: 'upload-123',
      } as any);
      mockStorageProvider.abortMultipartUpload.mockResolvedValue(undefined);
      mockPrisma.storageObject.delete.mockResolvedValue({} as any);
      mockPrisma.auditEvent.create.mockResolvedValue({} as any);

      await service.abortUpload(mockStorageObject.id, testUserId);

      expect(mockStorageProvider.abortMultipartUpload).toHaveBeenCalledWith(
        mockStorageObject.storageKey,
        'upload-123',
      );
    });

    it('should create audit event', async () => {
      mockPrisma.storageObject.findUnique.mockResolvedValue({
        ...mockStorageObject,
        s3UploadId: 'upload-123',
      } as any);
      mockStorageProvider.abortMultipartUpload.mockResolvedValue(undefined);
      mockPrisma.storageObject.delete.mockResolvedValue({} as any);
      mockPrisma.auditEvent.create.mockResolvedValue({} as any);

      await service.abortUpload(mockStorageObject.id, testUserId);

      expect(mockPrisma.auditEvent.create).toHaveBeenCalledWith({
        data: expect.objectContaining({
          actorUserId: testUserId,
          action: 'storage:upload:abort',
          targetType: 'storage_object',
          targetId: mockStorageObject.id,
        }),
      });
    });

    it('should throw NotFoundException for non-existent object', async () => {
      mockPrisma.storageObject.findUnique.mockResolvedValue(null);

      await expect(
        service.abortUpload('non-existent', testUserId),
      ).rejects.toThrow(NotFoundException);
    });

    it('should throw ForbiddenException for non-owner', async () => {
      mockPrisma.storageObject.findUnique.mockResolvedValue({
        ...mockStorageObject,
        uploadedById: otherUserId,
        s3UploadId: 'upload-123',
      } as any);

      await expect(
        service.abortUpload(mockStorageObject.id, testUserId),
      ).rejects.toThrow(ForbiddenException);
    });
  });

  describe('simpleUpload', () => {
    it('should upload file and create record', async () => {
      const file = {
        filename: 'test.csv',
        mimetype: 'text/csv',
        file: Readable.from(['test content']),
      };

      mockStorageProvider.upload.mockResolvedValue({
        key: 'uploads/123/uuid.csv',
        bucket: 'test-bucket',
        location: 's3://test-bucket/uploads/123/uuid.csv',
        eTag: 'etag123',
      });
      mockPrisma.storageObject.create.mockResolvedValue({
        ...mockStorageObject,
        name: file.filename,
        mimeType: file.mimetype,
        status: 'processing',
      } as any);
      mockPrisma.auditEvent.create.mockResolvedValue({} as any);

      const result = await service.simpleUpload(file, testUserId);

      expect(result.name).toBe(file.filename);
      expect(result.mimeType).toBe(file.mimetype);
      expect(result.status).toBe('processing');
      expect(mockStorageProvider.upload).toHaveBeenCalled();
    });

    it('should emit ObjectUploadedEvent', async () => {
      const file = {
        filename: 'test.csv',
        mimetype: 'text/csv',
        file: Readable.from(['test content']),
      };

      const createdObject = {
        ...mockStorageObject,
        status: 'processing',
      };

      mockStorageProvider.upload.mockResolvedValue({
        key: 'key',
        bucket: 'bucket',
        location: 's3://bucket/key',
      });
      mockPrisma.storageObject.create.mockResolvedValue(createdObject as any);
      mockPrisma.auditEvent.create.mockResolvedValue({} as any);

      await service.simpleUpload(file, testUserId);

      expect(mockEventEmitter.emit).toHaveBeenCalledWith(
        OBJECT_UPLOADED_EVENT,
        expect.objectContaining({
          object: createdObject,
        }),
      );
    });

    it('should create audit event', async () => {
      const file = {
        filename: 'test.csv',
        mimetype: 'text/csv',
        file: Readable.from(['test content']),
      };

      mockStorageProvider.upload.mockResolvedValue({
        key: 'key',
        bucket: 'bucket',
        location: 's3://bucket/key',
      });
      mockPrisma.storageObject.create.mockResolvedValue({
        ...mockStorageObject,
        id: 'new-id',
      } as any);
      mockPrisma.auditEvent.create.mockResolvedValue({} as any);

      await service.simpleUpload(file, testUserId);

      expect(mockPrisma.auditEvent.create).toHaveBeenCalledWith({
        data: expect.objectContaining({
          actorUserId: testUserId,
          action: 'storage:upload:complete',
          targetType: 'storage_object',
          targetId: 'new-id',
          meta: expect.objectContaining({
            uploadType: 'simple',
          }),
        }),
      });
    });
  });

  describe('list', () => {
    it('should return paginated results', async () => {
      const query = {
        page: 1,
        pageSize: 20,
        sortBy: 'createdAt' as const,
        sortOrder: 'desc' as const,
      };

      const mockObjects = [
        { ...mockStorageObject, id: 'obj-1' },
        { ...mockStorageObject, id: 'obj-2' },
      ];

      mockPrisma.storageObject.findMany.mockResolvedValue(mockObjects as any);
      mockPrisma.storageObject.count.mockResolvedValue(2);

      const result = await service.list(query, testUserId);

      expect(result.items).toHaveLength(2);
      expect(result.meta.page).toBe(1);
      expect(result.meta.pageSize).toBe(20);
      expect(result.meta.totalItems).toBe(2);
      expect(result.meta.totalPages).toBe(1);
    });

    it('should filter by status', async () => {
      const query = {
        page: 1,
        pageSize: 20,
        status: 'ready' as const,
        sortBy: 'createdAt' as const,
        sortOrder: 'desc' as const,
      };

      mockPrisma.storageObject.findMany.mockResolvedValue([mockStorageObject] as any);
      mockPrisma.storageObject.count.mockResolvedValue(1);

      await service.list(query, testUserId);

      expect(mockPrisma.storageObject.findMany).toHaveBeenCalledWith(
        expect.objectContaining({
          where: expect.objectContaining({
            status: 'ready',
          }),
        }),
      );
    });

    it('should sort by specified field', async () => {
      const query = {
        page: 1,
        pageSize: 20,
        sortBy: 'name' as const,
        sortOrder: 'asc' as const,
      };

      mockPrisma.storageObject.findMany.mockResolvedValue([]);
      mockPrisma.storageObject.count.mockResolvedValue(0);

      await service.list(query, testUserId);

      expect(mockPrisma.storageObject.findMany).toHaveBeenCalledWith(
        expect.objectContaining({
          orderBy: { name: 'asc' },
        }),
      );
    });
  });

  describe('getById', () => {
    it('should return object metadata', async () => {
      mockPrisma.storageObject.findUnique.mockResolvedValue(mockStorageObject as any);

      const result = await service.getById(mockStorageObject.id, testUserId);

      expect(result.id).toBe(mockStorageObject.id);
      expect(result.name).toBe(mockStorageObject.name);
    });

    it('should throw NotFoundException for non-existent object', async () => {
      mockPrisma.storageObject.findUnique.mockResolvedValue(null);

      await expect(service.getById('non-existent', testUserId)).rejects.toThrow(
        NotFoundException,
      );
    });

    it('should throw ForbiddenException for non-owner', async () => {
      mockPrisma.storageObject.findUnique.mockResolvedValue({
        ...mockStorageObject,
        uploadedById: otherUserId,
      } as any);

      await expect(
        service.getById(mockStorageObject.id, testUserId),
      ).rejects.toThrow(ForbiddenException);
    });
  });

  describe('getDownloadUrl', () => {
    it('should return signed URL for ready objects', async () => {
      mockPrisma.storageObject.findUnique.mockResolvedValue({
        ...mockStorageObject,
        status: 'ready',
      } as any);
      mockConfig.get.mockReturnValue(3600);
      mockStorageProvider.getSignedDownloadUrl.mockResolvedValue(
        'https://signed-url.com/download',
      );

      const result = await service.getDownloadUrl(mockStorageObject.id, testUserId);

      expect(result.url).toBe('https://signed-url.com/download');
      expect(result.expiresIn).toBe(3600);
      expect(mockStorageProvider.getSignedDownloadUrl).toHaveBeenCalledWith(
        mockStorageObject.storageKey,
        { expiresIn: 3600 },
      );
    });

    it('should throw BadRequestException for non-ready objects', async () => {
      mockPrisma.storageObject.findUnique.mockResolvedValue({
        ...mockStorageObject,
        status: 'processing',
      } as any);

      await expect(
        service.getDownloadUrl(mockStorageObject.id, testUserId),
      ).rejects.toThrow(BadRequestException);
      await expect(
        service.getDownloadUrl(mockStorageObject.id, testUserId),
      ).rejects.toThrow('Object is not ready for download');
    });
  });

  describe('delete', () => {
    it('should delete from storage and database', async () => {
      mockPrisma.storageObject.findUnique.mockResolvedValue(mockStorageObject as any);
      mockStorageProvider.delete.mockResolvedValue(undefined);
      mockPrisma.storageObject.delete.mockResolvedValue({} as any);
      mockPrisma.auditEvent.create.mockResolvedValue({} as any);

      await service.delete(mockStorageObject.id, testUserId);

      expect(mockStorageProvider.delete).toHaveBeenCalledWith(
        mockStorageObject.storageKey,
      );
      expect(mockPrisma.storageObject.delete).toHaveBeenCalledWith({
        where: { id: mockStorageObject.id },
      });
    });

    it('should create audit event', async () => {
      mockPrisma.storageObject.findUnique.mockResolvedValue(mockStorageObject as any);
      mockStorageProvider.delete.mockResolvedValue(undefined);
      mockPrisma.storageObject.delete.mockResolvedValue({} as any);
      mockPrisma.auditEvent.create.mockResolvedValue({} as any);

      await service.delete(mockStorageObject.id, testUserId);

      expect(mockPrisma.auditEvent.create).toHaveBeenCalledWith({
        data: expect.objectContaining({
          actorUserId: testUserId,
          action: 'storage:object:delete',
          targetType: 'storage_object',
          targetId: mockStorageObject.id,
        }),
      });
    });
  });

  describe('updateMetadata', () => {
    it('should merge metadata and update record', async () => {
      const existingMetadata = { key1: 'value1' };
      const newMetadata = { key2: 'value2' };

      mockPrisma.storageObject.findUnique.mockResolvedValue({
        ...mockStorageObject,
        metadata: existingMetadata,
      } as any);
      mockPrisma.storageObject.update.mockResolvedValue({
        ...mockStorageObject,
        metadata: { ...existingMetadata, ...newMetadata },
      } as any);
      mockPrisma.auditEvent.create.mockResolvedValue({} as any);

      const result = await service.updateMetadata(
        mockStorageObject.id,
        { metadata: newMetadata },
        testUserId,
      );

      expect(mockPrisma.storageObject.update).toHaveBeenCalledWith({
        where: { id: mockStorageObject.id },
        data: {
          metadata: { ...existingMetadata, ...newMetadata },
        },
      });
    });

    it('should create audit event', async () => {
      const newMetadata = { key: 'value' };

      mockPrisma.storageObject.findUnique.mockResolvedValue(mockStorageObject as any);
      mockPrisma.storageObject.update.mockResolvedValue({
        ...mockStorageObject,
        metadata: newMetadata,
      } as any);
      mockPrisma.auditEvent.create.mockResolvedValue({} as any);

      await service.updateMetadata(
        mockStorageObject.id,
        { metadata: newMetadata },
        testUserId,
      );

      expect(mockPrisma.auditEvent.create).toHaveBeenCalledWith({
        data: expect.objectContaining({
          actorUserId: testUserId,
          action: 'storage:object:metadata:update',
          targetType: 'storage_object',
          targetId: mockStorageObject.id,
        }),
      });
    });
  });

  describe('upload limits (#783)', () => {
    const PNG_HEAD = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0]);

    /** The provider reads the whole body, as the real one does, and keeps it. */
    let stored: Buffer;
    beforeEach(() => {
      stored = Buffer.alloc(0);
      usePartSize(10485760);
      mockStorageProvider.upload.mockImplementation(async (key, body) => {
        const chunks: Buffer[] = [];
        for await (const chunk of body as Readable) chunks.push(chunk as Buffer);
        stored = Buffer.concat(chunks);
        return { key, bucket: 'test-bucket', location: `s3://test-bucket/${key}` };
      });
      mockPrisma.storageObject.create.mockImplementation((async ({ data }: any) => ({
        ...mockStorageObject,
        ...data,
      })) as any);
    });

    const limits = (maxFileSize?: number, allowedMimeTypes?: string[]) =>
      usePartSize(10485760, {
        ...(maxFileSize !== undefined && { 'storage.maxFileSize': maxFileSize }),
        ...(allowedMimeTypes && { 'storage.allowedMimeTypes': allowedMimeTypes }),
      });

    const file = (filename: string, mimetype: string, chunks: Array<Buffer | string>) => ({
      filename,
      mimetype,
      file: Readable.from(chunks.map((c) => Buffer.from(c as any))) as Readable & { truncated?: boolean },
    });

    const refusal = async (promise: Promise<unknown>) => {
      const error: any = await promise.then(
        () => {
          throw new Error('expected a refusal');
        },
        (e) => e,
      );
      return { status: error.getStatus?.(), ...error.getResponse?.() };
    };

    describe('simpleUpload', () => {
      it('stores the detected type, the real size and the canonical extension', async () => {
        await service.simpleUpload(file('photo.jpg', 'text/html', [PNG_HEAD]), testUserId);

        const { data } = mockPrisma.storageObject.create.mock.calls[0][0] as any;
        expect(data.mimeType).toBe('image/png');
        expect(data.size).toBe(BigInt(PNG_HEAD.length));
        expect(data.storageKey).toMatch(/^uploads\/\d+\/[0-9a-f-]{36}\.png$/);
        expect(mockStorageProvider.upload).toHaveBeenCalledWith(data.storageKey, expect.anything(), {
          mimeType: 'image/png',
        });
        expect(stored).toEqual(PNG_HEAD);
      });

      it('passes on the whole content when it is longer than the head', async () => {
        const chunks = ['a'.repeat(5000), 'b'.repeat(5000), 'c'.repeat(5000)];
        await service.simpleUpload(file('rows.csv', 'text/csv', chunks), testUserId);

        expect(stored.toString()).toBe(chunks.join(''));
        expect((mockPrisma.storageObject.create.mock.calls[0][0] as any).data.size).toBe(BigInt(15000));
      });

      it.each([
        ['unknown content', file('tool.exe', 'application/x-msdownload', ['MZ\0\0']), 'unknown_content'],
        ['a type that is not allowed', file('a.zip', 'application/zip', [Buffer.from([0x50, 0x4b, 3, 4])]), 'not_allowed'],
      ])('refuses %s with 415 before storing anything', async (_name, upload, reason) => {
        await expect(refusal(service.simpleUpload(upload, testUserId))).resolves.toMatchObject({
          status: 415,
          code: 'FILE_TYPE_NOT_ALLOWED',
          details: { reason },
        });
        expect(mockStorageProvider.upload).not.toHaveBeenCalled();
        expect(mockPrisma.storageObject.create).not.toHaveBeenCalled();
      });

      it('refuses with 413 before storing when the leading bytes are already over the limit', async () => {
        limits(10);
        await expect(
          refusal(service.simpleUpload(file('rows.csv', 'text/csv', ['x'.repeat(11)]), testUserId)),
        ).resolves.toMatchObject({ status: 413, code: 'FILE_TOO_LARGE', details: { maxBytes: 10 } });
        expect(mockStorageProvider.upload).not.toHaveBeenCalled();
      });

      it('accepts a file of exactly the limit', async () => {
        limits(9000);
        await service.simpleUpload(file('rows.csv', 'text/csv', ['x'.repeat(8192), 'y'.repeat(808)]), testUserId);
        expect(mockPrisma.storageObject.create).toHaveBeenCalled();
      });

      it('refuses with 413 while streaming, deletes the object and creates no row', async () => {
        limits(10000);
        await expect(
          refusal(service.simpleUpload(file('rows.csv', 'text/csv', ['x'.repeat(8192), 'y'.repeat(5000)]), testUserId)),
        ).resolves.toMatchObject({ status: 413, code: 'FILE_TOO_LARGE' });
        const key = mockStorageProvider.upload.mock.calls[0][0];
        expect(mockStorageProvider.delete).toHaveBeenCalledWith(key);
        expect(mockPrisma.storageObject.create).not.toHaveBeenCalled();
        expect(mockPrisma.auditEvent.create).not.toHaveBeenCalled();
      });

      it('refuses a stream the multipart parser cut, and deletes the object', async () => {
        const upload = file('rows.csv', 'text/csv', ['a,b\n']);
        upload.file.truncated = true;

        await expect(refusal(service.simpleUpload(upload, testUserId))).resolves.toMatchObject({
          status: 413,
          code: 'FILE_TOO_LARGE',
          details: { maxBytes: 100 * 1024 * 1024 },
        });
        expect(mockStorageProvider.delete).toHaveBeenCalledWith(mockStorageProvider.upload.mock.calls[0][0]);
        expect(mockPrisma.storageObject.create).not.toHaveBeenCalled();
      });

      it('deletes the object when the row cannot be created', async () => {
        mockPrisma.storageObject.create.mockRejectedValue(new Error('db down'));

        await expect(service.simpleUpload(file('rows.csv', 'text/csv', ['a,b\n']), testUserId)).rejects.toThrow(
          'db down',
        );
        expect(mockStorageProvider.delete).toHaveBeenCalledWith(mockStorageProvider.upload.mock.calls[0][0]);
      });

      it('rethrows a provider error as it is', async () => {
        const failure = new Error('s3 unavailable');
        mockStorageProvider.upload.mockRejectedValue(failure);

        await expect(service.simpleUpload(file('rows.csv', 'text/csv', ['a,b\n']), testUserId)).rejects.toBe(failure);
        expect(mockPrisma.storageObject.create).not.toHaveBeenCalled();
      });
    });

    describe('initUpload', () => {
      const nothingHappened = () => {
        expect(mockStorageProvider.initMultipartUpload).not.toHaveBeenCalled();
        expect(mockPrisma.storageObject.create).not.toHaveBeenCalled();
      };

      it('refuses a declared size over the limit with 413', async () => {
        limits(1000);
        await expect(
          refusal(service.initUpload({ name: 'a.pdf', size: 1001, mimeType: 'application/pdf' }, testUserId)),
        ).resolves.toMatchObject({
          status: 413,
          code: 'FILE_TOO_LARGE',
          details: { maxBytes: 1000, sizeBytes: 1001 },
        });
        nothingHappened();
      });

      it.each([
        ['tool.exe', 'application/octet-stream', 'unknown_extension'],
        ['a.pdf', 'image/png', 'declared_mismatch'],
        ['clip.mp4', 'video/mp4', 'not_allowed'],
      ])('refuses %s declared %s with 415', async (name, mimeType, reason) => {
        await expect(
          refusal(service.initUpload({ name, size: 100, mimeType }, testUserId)),
        ).resolves.toMatchObject({ status: 415, code: 'FILE_TYPE_NOT_ALLOWED', details: { reason } });
        nothingHappened();
      });

      it('stores text/csv for a .csv declared as octet-stream', async () => {
        await service.initUpload({ name: 'rows.csv', size: 100, mimeType: 'application/octet-stream' }, testUserId);

        expect((mockPrisma.storageObject.create.mock.calls[0][0] as any).data.mimeType).toBe('text/csv');
        expect(mockStorageProvider.initMultipartUpload).toHaveBeenCalledWith(expect.stringMatching(/\.csv$/), {
          mimeType: 'text/csv',
        });
      });
    });

    describe('completeUpload', () => {
      const pending = {
        ...mockStorageObject,
        status: 'pending',
        s3UploadId: 'upload-1',
        size: BigInt(100),
        chunks: [],
      };
      const dto = { parts: [{ partNumber: 1, eTag: 'e1' }] };

      beforeEach(() => {
        mockPrisma.storageObject.findUnique.mockResolvedValue(pending as any);
        mockPrisma.storageObject.update.mockResolvedValue(pending as any);
        mockStorageProvider.getSize.mockResolvedValue(100);
        mockStorageProvider.readHead.mockResolvedValue(Buffer.from('%PDF-1.7\n'));
      });

      it('records the verified size and type', async () => {
        await service.completeUpload(pending.id, dto, testUserId);

        expect(mockStorageProvider.readHead).toHaveBeenCalledWith(pending.storageKey, 100);
        expect(mockPrisma.storageObject.update).toHaveBeenCalledWith({
          where: { id: pending.id },
          data: { status: 'processing', size: BigInt(100), mimeType: 'application/pdf' },
        });
        expect(mockStorageProvider.delete).not.toHaveBeenCalled();
      });

      it.each<[string, () => void, number, string]>([
        ['the size is unknown', () => mockStorageProvider.getSize.mockResolvedValue(null), 400, 'UPLOAD_NOT_FOUND'],
        ['the file is over the limit', () => limits(50), 413, 'FILE_TOO_LARGE'],
        ['the size is not the declared one', () => mockStorageProvider.getSize.mockResolvedValue(99), 400, 'FILE_SIZE_MISMATCH'],
        ['the content is a PNG on a .pdf upload', () => mockStorageProvider.readHead.mockResolvedValue(PNG_HEAD), 415, 'FILE_TYPE_NOT_ALLOWED'],
        ['the content is unknown', () => mockStorageProvider.readHead.mockResolvedValue(Buffer.from('MZ\0\0')), 415, 'FILE_TYPE_NOT_ALLOWED'],
        ['the type is no longer allowed', () => limits(undefined, ['text/csv']), 415, 'FILE_TYPE_NOT_ALLOWED'],
      ])('removes the object and the row and audits when %s', async (_name, arrange, status, code) => {
        arrange();

        await expect(refusal(service.completeUpload(pending.id, dto, testUserId))).resolves.toMatchObject({
          status,
          code,
        });
        expect(mockStorageProvider.delete).toHaveBeenCalledWith(pending.storageKey);
        expect(mockPrisma.storageObject.delete).toHaveBeenCalledWith({ where: { id: pending.id } });
        expect(mockPrisma.storageObject.update).not.toHaveBeenCalled();
        expect(mockPrisma.auditEvent.create).toHaveBeenCalledWith({
          data: expect.objectContaining({
            actorUserId: testUserId,
            action: 'storage:upload:rejected',
            targetId: pending.id,
            meta: expect.objectContaining({ code, removedFromStorage: true }),
          }),
        });
        expect(mockEventEmitter.emit).not.toHaveBeenCalled();
      });

      it('keeps the row as failed when storage cannot delete the object', async () => {
        mockStorageProvider.getSize.mockResolvedValue(99);
        mockStorageProvider.delete.mockRejectedValue(new Error('no'));

        await expect(refusal(service.completeUpload(pending.id, dto, testUserId))).resolves.toMatchObject({
          code: 'FILE_SIZE_MISMATCH',
        });
        expect(mockPrisma.storageObject.delete).not.toHaveBeenCalled();
        expect(mockPrisma.storageObject.update).toHaveBeenCalledWith({
          where: { id: pending.id },
          data: { status: 'failed' },
        });
      });

      it('gives the caller the refusal even when the clean-up fails', async () => {
        mockStorageProvider.getSize.mockResolvedValue(99);
        mockPrisma.storageObject.delete.mockRejectedValue(new Error('db down'));

        await expect(refusal(service.completeUpload(pending.id, dto, testUserId))).resolves.toMatchObject({
          code: 'FILE_SIZE_MISMATCH',
        });
      });

      it.each(['getSize', 'readHead'] as const)('refuses the upload when %s throws', async (method) => {
        mockStorageProvider[method].mockRejectedValue(new Error('storage down'));

        await expect(service.completeUpload(pending.id, dto, testUserId)).rejects.toThrow('storage down');
        expect(mockPrisma.storageObject.update).not.toHaveBeenCalled();
        expect(mockStorageProvider.delete).toHaveBeenCalledWith(pending.storageKey);
        expect(mockPrisma.auditEvent.create).toHaveBeenCalledWith({
          data: expect.objectContaining({
            action: 'storage:upload:rejected',
            meta: expect.objectContaining({ code: 'VERIFICATION_FAILED' }),
          }),
        });
      });
    });
  });
});
