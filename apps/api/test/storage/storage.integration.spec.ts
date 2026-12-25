import request from 'supertest';
import { ConfigService } from '@nestjs/config';
import {
  TestContext,
  createTestApp,
  closeTestApp,
} from '../helpers/test-app.helper';
import { resetPrismaMock } from '../mocks/prisma.mock';
import { setupBaseMocks } from '../fixtures/mock-setup.helper';
import {
  createMockTestUser,
  createMockAdminUser,
  authHeader,
} from '../helpers/auth-mock.helper';
import { STORAGE_PROVIDER } from '../../src/storage/providers/storage-provider.interface';
import { createMockStorageProvider } from '../mocks/storage-provider.mock';

describe('Storage Integration', () => {
  let context: TestContext;
  let mockStorageProvider: ReturnType<typeof createMockStorageProvider>;

  const mockStorageObjectId = '550e8400-e29b-41d4-a716-446655440000'; // Valid UUID

  const mockStorageObject = {
    id: mockStorageObjectId,
    name: 'test-file.pdf',
    size: BigInt(1024000),
    mimeType: 'application/pdf',
    storageKey: 'uploads/123456/uuid-123.pdf',
    storageProvider: 's3',
    bucket: 'test-bucket',
    status: 'ready',
    s3UploadId: null,
    uploadedById: 'user-123',
    metadata: null,
    createdAt: new Date(),
    updatedAt: new Date(),
  };

  beforeAll(async () => {
    mockStorageProvider = createMockStorageProvider();
    context = await createTestApp({ useMockDatabase: true });

    // Override storage provider with mock
    const storageProviderToken = context.module.get(STORAGE_PROVIDER, { strict: false });
    if (storageProviderToken) {
      Object.assign(storageProviderToken, mockStorageProvider);
    }
  });

  afterAll(async () => {
    await closeTestApp(context);
  });

  beforeEach(async () => {
    resetPrismaMock();
    setupBaseMocks();
    jest.clearAllMocks();
  });

  describe('POST /api/storage/objects/upload/init', () => {
    it('should initialize upload for authenticated user', async () => {
      const user = await createMockTestUser(context);

      const dto = {
        name: 'test.pdf',
        size: 52428800, // 50MB
        mimeType: 'application/pdf',
      };

      mockStorageProvider.initMultipartUpload.mockResolvedValue({
        uploadId: 'upload-123',
        key: 'uploads/123/uuid.pdf',
      });
      mockStorageProvider.getBucket.mockReturnValue('test-bucket');

      context.prismaMock.storageObject.create.mockResolvedValue({
        ...mockStorageObject,
        id: 'new-obj-id',
        name: dto.name,
        size: BigInt(dto.size),
        status: 'pending',
        s3UploadId: 'upload-123',
        uploadedById: user.id,
      });

      const response = await request(context.app.getHttpServer())
        .post('/api/storage/objects/upload/init')
        .set(authHeader(user.accessToken))
        .send(dto)
        .expect(201);

      expect(response.body.data).toMatchObject({
        objectId: 'new-obj-id',
        uploadId: 'upload-123',
        partSize: expect.any(Number),
        totalParts: expect.any(Number),
        presignedUrls: expect.any(Array),
      });
    });

    it('should return 401 for unauthenticated request', async () => {
      await request(context.app.getHttpServer())
        .post('/api/storage/objects/upload/init')
        .send({
          name: 'test.pdf',
          size: 1024000,
          mimeType: 'application/pdf',
        })
        .expect(401);
    });

    it('should validate request body', async () => {
      const user = await createMockTestUser(context);

      await request(context.app.getHttpServer())
        .post('/api/storage/objects/upload/init')
        .set(authHeader(user.accessToken))
        .send({
          // Missing required fields
          name: 'test.pdf',
        })
        .expect(400);
    });
  });

  describe('GET /api/storage/objects/:id/upload/status', () => {
    it('should return upload status', async () => {
      const user = await createMockTestUser(context);

      const chunks = [
        { partNumber: 1, size: BigInt(10485760), eTag: 'etag1' },
        { partNumber: 2, size: BigInt(10485760), eTag: 'etag2' },
      ];

      context.prismaMock.storageObject.findUnique.mockResolvedValue({
        ...mockStorageObject,
        uploadedById: user.id,
        status: 'pending',
        chunks,
      });

      const response = await request(context.app.getHttpServer())
        .get(`/api/storage/objects/${mockStorageObjectId}/upload/status`)
        .set(authHeader(user.accessToken))
        .expect(200);

      expect(response.body.data).toMatchObject({
        objectId: mockStorageObjectId,
        status: 'pending',
        uploadedParts: expect.any(Array),
        totalParts: expect.any(Number),
      });
    });

    it('should return 404 for non-existent object', async () => {
      const user = await createMockTestUser(context);

      context.prismaMock.storageObject.findUnique.mockResolvedValue(null);

      await request(context.app.getHttpServer())
        .get('/api/storage/objects/550e8400-e29b-41d4-a716-446655440001/upload/status')
        .set(authHeader(user.accessToken))
        .expect(404);
    });

    it('should return 403 for non-owner', async () => {
      const user = await createMockTestUser(context);
      const otherUserId = 'other-user-456';

      context.prismaMock.storageObject.findUnique.mockResolvedValue({
        ...mockStorageObject,
        uploadedById: otherUserId,
        chunks: [],
      });

      await request(context.app.getHttpServer())
        .get(`/api/storage/objects/${mockStorageObjectId}/upload/status`)
        .set(authHeader(user.accessToken))
        .expect(403);
    });
  });

  describe('POST /api/storage/objects/:id/upload/complete', () => {
    it('should complete upload', async () => {
      const user = await createMockTestUser(context);

      const dto = {
        parts: [
          { partNumber: 1, eTag: 'etag1' },
          { partNumber: 2, eTag: 'etag2' },
        ],
      };

      context.prismaMock.storageObject.findUnique.mockResolvedValue({
        ...mockStorageObject,
        uploadedById: user.id,
        status: 'pending',
        s3UploadId: 'upload-123',
        chunks: [],
      });
      context.prismaMock.storageObjectChunk.upsert.mockResolvedValue({});
      // The stored file has the declared size and is a PDF, as declared.
      mockStorageProvider.getSize.mockResolvedValue(Number(mockStorageObject.size));
      mockStorageProvider.readHead.mockResolvedValue(Buffer.from('%PDF-1.7\n'));
      mockStorageProvider.completeMultipartUpload.mockResolvedValue({
        key: 'key',
        bucket: 'bucket',
        location: 's3://bucket/key',
      });
      context.prismaMock.storageObject.update.mockResolvedValue({
        ...mockStorageObject,
        uploadedById: user.id,
        status: 'processing',
      });
      context.prismaMock.auditEvent.create.mockResolvedValue({});

      const response = await request(context.app.getHttpServer())
        .post(`/api/storage/objects/${mockStorageObjectId}/upload/complete`)
        .set(authHeader(user.accessToken))
        .send(dto)
        .expect(201);

      expect(response.body.data).toMatchObject({
        id: mockStorageObjectId,
        status: 'processing',
      });
    });

    it('should return 404 for non-existent object', async () => {
      const user = await createMockTestUser(context);

      context.prismaMock.storageObject.findUnique.mockResolvedValue(null);

      await request(context.app.getHttpServer())
        .post('/api/storage/objects/550e8400-e29b-41d4-a716-446655440001/upload/complete')
        .set(authHeader(user.accessToken))
        .send({
          parts: [{ partNumber: 1, eTag: 'etag1' }],
        })
        .expect(404);
    });

    it('should validate parts array', async () => {
      const user = await createMockTestUser(context);

      await request(context.app.getHttpServer())
        .post(`/api/storage/objects/${mockStorageObjectId}/upload/complete`)
        .set(authHeader(user.accessToken))
        .send({
          parts: 'invalid', // Should be array
        })
        .expect(400);
    });
  });

  describe('DELETE /api/storage/objects/:id/upload/abort', () => {
    it('should abort upload', async () => {
      const user = await createMockTestUser(context);

      context.prismaMock.storageObject.findUnique.mockResolvedValue({
        ...mockStorageObject,
        uploadedById: user.id,
        s3UploadId: 'upload-123',
      });
      mockStorageProvider.abortMultipartUpload.mockResolvedValue(undefined);
      context.prismaMock.storageObject.delete.mockResolvedValue({});
      context.prismaMock.auditEvent.create.mockResolvedValue({});

      await request(context.app.getHttpServer())
        .delete(`/api/storage/objects/${mockStorageObjectId}/upload/abort`)
        .set(authHeader(user.accessToken))
        .expect(200); // Note: Controller returns void but Fastify may default to 200
    });

    it('should return 404 for non-existent object', async () => {
      const user = await createMockTestUser(context);

      context.prismaMock.storageObject.findUnique.mockResolvedValue(null);

      await request(context.app.getHttpServer())
        .delete('/api/storage/objects/550e8400-e29b-41d4-a716-446655440001/upload/abort')
        .set(authHeader(user.accessToken))
        .expect(404);
    });
  });

  describe('GET /api/storage/objects', () => {
    it('should list user\'s objects', async () => {
      const user = await createMockTestUser(context);

      const mockObjects = [
        { ...mockStorageObject, id: 'obj-1', uploadedById: user.id },
        { ...mockStorageObject, id: 'obj-2', uploadedById: user.id },
      ];

      context.prismaMock.storageObject.findMany.mockResolvedValue(mockObjects);
      context.prismaMock.storageObject.count.mockResolvedValue(2);

      const response = await request(context.app.getHttpServer())
        .get('/api/storage/objects')
        .set(authHeader(user.accessToken))
        .expect(200);

      expect(response.body.data.items).toHaveLength(2);
      expect(response.body.data.meta).toMatchObject({
        page: 1,
        pageSize: 20,
        totalItems: 2,
        totalPages: 1,
      });
    });

    it('should support pagination', async () => {
      const user = await createMockTestUser(context);

      context.prismaMock.storageObject.findMany.mockResolvedValue([]);
      context.prismaMock.storageObject.count.mockResolvedValue(50);

      const response = await request(context.app.getHttpServer())
        .get('/api/storage/objects?page=2&pageSize=10')
        .set(authHeader(user.accessToken))
        .expect(200);

      expect(response.body.data.meta).toMatchObject({
        page: 2,
        pageSize: 10,
        totalItems: 50,
        totalPages: 5,
      });
    });

    it('should filter by status', async () => {
      const user = await createMockTestUser(context);

      context.prismaMock.storageObject.findMany.mockResolvedValue([
        { ...mockStorageObject, uploadedById: user.id, status: 'ready' },
      ]);
      context.prismaMock.storageObject.count.mockResolvedValue(1);

      const response = await request(context.app.getHttpServer())
        .get('/api/storage/objects?status=ready')
        .set(authHeader(user.accessToken))
        .expect(200);

      expect(response.body.data.items).toHaveLength(1);
    });
  });

  describe('GET /api/storage/objects/:id', () => {
    it('should return object metadata', async () => {
      const user = await createMockTestUser(context);

      context.prismaMock.storageObject.findUnique.mockResolvedValue({
        ...mockStorageObject,
        uploadedById: user.id,
      });

      const response = await request(context.app.getHttpServer())
        .get(`/api/storage/objects/${mockStorageObjectId}`)
        .set(authHeader(user.accessToken))
        .expect(200);

      expect(response.body.data).toMatchObject({
        id: mockStorageObjectId,
        name: mockStorageObject.name,
        mimeType: mockStorageObject.mimeType,
      });
    });

    it('should return 404 for non-existent object', async () => {
      const user = await createMockTestUser(context);

      context.prismaMock.storageObject.findUnique.mockResolvedValue(null);

      await request(context.app.getHttpServer())
        .get('/api/storage/objects/550e8400-e29b-41d4-a716-446655440001')
        .set(authHeader(user.accessToken))
        .expect(404);
    });
  });

  describe('GET /api/storage/objects/:id/download', () => {
    it('should return signed download URL', async () => {
      const user = await createMockTestUser(context);

      context.prismaMock.storageObject.findUnique.mockResolvedValue({
        ...mockStorageObject,
        uploadedById: user.id,
        status: 'ready',
      });
      mockStorageProvider.getSignedDownloadUrl.mockResolvedValue(
        'https://signed-url.com/download',
      );

      const response = await request(context.app.getHttpServer())
        .get(`/api/storage/objects/${mockStorageObjectId}/download`)
        .set(authHeader(user.accessToken))
        .expect(200);

      expect(response.body.data).toMatchObject({
        url: 'https://signed-url.com/download',
        expiresIn: expect.any(Number),
      });
    });

    it('should return 400 for non-ready objects', async () => {
      const user = await createMockTestUser(context);

      context.prismaMock.storageObject.findUnique.mockResolvedValue({
        ...mockStorageObject,
        uploadedById: user.id,
        status: 'processing',
      });

      await request(context.app.getHttpServer())
        .get(`/api/storage/objects/${mockStorageObjectId}/download`)
        .set(authHeader(user.accessToken))
        .expect(400);
    });
  });

  describe('DELETE /api/storage/objects/:id', () => {
    it('should delete object', async () => {
      const user = await createMockTestUser(context);

      context.prismaMock.storageObject.findUnique.mockResolvedValue({
        ...mockStorageObject,
        uploadedById: user.id,
      });
      mockStorageProvider.delete.mockResolvedValue(undefined);
      context.prismaMock.storageObject.delete.mockResolvedValue({});
      context.prismaMock.auditEvent.create.mockResolvedValue({});

      await request(context.app.getHttpServer())
        .delete(`/api/storage/objects/${mockStorageObjectId}`)
        .set(authHeader(user.accessToken))
        .expect(204);
    });

    it('should return 404 for non-existent object', async () => {
      const user = await createMockTestUser(context);

      context.prismaMock.storageObject.findUnique.mockResolvedValue(null);

      await request(context.app.getHttpServer())
        .delete('/api/storage/objects/550e8400-e29b-41d4-a716-446655440001')
        .set(authHeader(user.accessToken))
        .expect(404);
    });
  });

  describe('PATCH /api/storage/objects/:id/metadata', () => {
    it('should update metadata', async () => {
      const user = await createMockTestUser(context);

      const newMetadata = {
        custom: 'value',
        tags: ['tag1', 'tag2'],
      };

      context.prismaMock.storageObject.findUnique.mockResolvedValue({
        ...mockStorageObject,
        uploadedById: user.id,
        metadata: { existing: 'data' },
      });
      context.prismaMock.storageObject.update.mockResolvedValue({
        ...mockStorageObject,
        uploadedById: user.id,
        metadata: { existing: 'data', ...newMetadata },
      });
      context.prismaMock.auditEvent.create.mockResolvedValue({});

      const response = await request(context.app.getHttpServer())
        .patch(`/api/storage/objects/${mockStorageObjectId}/metadata`)
        .set(authHeader(user.accessToken))
        .send({ metadata: newMetadata })
        .expect(200);

      expect(response.body.data.metadata).toMatchObject({
        existing: 'data',
        custom: 'value',
      });
    });

    it('should merge with existing metadata', async () => {
      const user = await createMockTestUser(context);

      context.prismaMock.storageObject.findUnique.mockResolvedValue({
        ...mockStorageObject,
        uploadedById: user.id,
        metadata: { key1: 'value1' },
      });
      context.prismaMock.storageObject.update.mockResolvedValue({
        ...mockStorageObject,
        uploadedById: user.id,
        metadata: { key1: 'value1', key2: 'value2' },
      });
      context.prismaMock.auditEvent.create.mockResolvedValue({});

      await request(context.app.getHttpServer())
        .patch(`/api/storage/objects/${mockStorageObjectId}/metadata`)
        .set(authHeader(user.accessToken))
        .send({ metadata: { key2: 'value2' } })
        .expect(200);
    });
  });

  describe('Authentication', () => {
    it('should require authentication for all endpoints', async () => {
      // Test key endpoints without auth
      await request(context.app.getHttpServer())
        .get('/api/storage/objects')
        .expect(401);

      await request(context.app.getHttpServer())
        .post('/api/storage/objects/upload/init')
        .send({
          name: 'test.pdf',
          size: 1024000,
          mimeType: 'application/pdf',
        })
        .expect(401);

      await request(context.app.getHttpServer())
        .get(`/api/storage/objects/${mockStorageObjectId}`)
        .expect(401);

      await request(context.app.getHttpServer())
        .delete(`/api/storage/objects/${mockStorageObjectId}`)
        .expect(401);
    });
  });

  describe('Ownership validation', () => {
    it('should enforce ownership across all operations', async () => {
      const user = await createMockTestUser(context);
      const otherUserId = 'other-user-456';

      // Mock object owned by another user
      const otherUserObject = {
        ...mockStorageObject,
        uploadedById: otherUserId,
      };

      context.prismaMock.storageObject.findUnique.mockResolvedValue(otherUserObject);

      // Test various endpoints
      await request(context.app.getHttpServer())
        .get(`/api/storage/objects/${mockStorageObjectId}`)
        .set(authHeader(user.accessToken))
        .expect(403);

      await request(context.app.getHttpServer())
        .get(`/api/storage/objects/${mockStorageObjectId}/download`)
        .set(authHeader(user.accessToken))
        .expect(403);

      await request(context.app.getHttpServer())
        .delete(`/api/storage/objects/${mockStorageObjectId}`)
        .set(authHeader(user.accessToken))
        .expect(403);

      await request(context.app.getHttpServer())
        .patch(`/api/storage/objects/${mockStorageObjectId}/metadata`)
        .set(authHeader(user.accessToken))
        .send({ metadata: { key: 'value' } })
        .expect(403);
    });
  });
});

describe('Storage upload limits (Integration, #783)', () => {
  /** The multipart parser's own limit for this app (main.ts uses 100 MB). */
  const PARSER_LIMIT = 40_000;
  const PNG = Buffer.from(
    'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==',
    'base64',
  );

  let context: TestContext;
  let storage: ReturnType<typeof createMockStorageProvider>;
  let stored: Buffer;
  let token: string;
  let userId: string;
  let maxFileSize: number | undefined;

  beforeAll(async () => {
    storage = createMockStorageProvider();
    context = await createTestApp({ useMockDatabase: true, multipart: { fileSize: PARSER_LIMIT } });
    Object.assign(context.module.get(STORAGE_PROVIDER, { strict: false }), storage);

    const config = context.module.get(ConfigService);
    const get = config.get.bind(config);
    jest.spyOn(config, 'get').mockImplementation(((key: string, ...rest: any[]) =>
      key === 'storage.maxFileSize' && maxFileSize !== undefined
        ? maxFileSize
        : (get as any)(key, ...rest)) as any);
  });

  afterAll(async () => {
    await closeTestApp(context);
  });

  beforeEach(async () => {
    resetPrismaMock();
    setupBaseMocks();
    maxFileSize = undefined;
    stored = Buffer.alloc(0);
    storage.upload.mockClear();
    storage.delete.mockClear();
    storage.initMultipartUpload.mockClear();
    storage.upload.mockImplementation(async (key, body) => {
      const chunks: Buffer[] = [];
      for await (const chunk of body as any) chunks.push(chunk);
      stored = Buffer.concat(chunks);
      return { key, bucket: 'test-bucket', location: `s3://test-bucket/${key}` };
    });
    context.prismaMock.storageObject.create.mockImplementation(async ({ data }: any) => ({
      id: '550e8400-e29b-41d4-a716-446655440000',
      metadata: null,
      createdAt: new Date(),
      updatedAt: new Date(),
      ...data,
    }));
    ({ accessToken: token, id: userId } = await createMockTestUser(context));
  });

  const send = (content: Buffer, filename: string, contentType: string) =>
    request(context.app.getHttpServer())
      .post('/api/storage/objects')
      .set(authHeader(token))
      .attach('file', content, { filename, contentType });

  it('uploads a small PNG', async () => {
    const res = await send(PNG, 'dot.png', 'image/png').expect(201);

    expect(res.body.data).toMatchObject({ mimeType: 'image/png', size: String(PNG.length), status: 'processing' });
    expect(stored).toEqual(PNG);
  });

  it('uploads a CSV declared the way Windows declares it', async () => {
    const csv = Buffer.from('a,b\n1,2\n');
    const res = await send(csv, 'rows.csv', 'application/vnd.ms-excel').expect(201);

    expect(res.body.data).toMatchObject({ mimeType: 'text/csv', size: String(csv.length) });
    expect(stored).toEqual(csv);
  });

  it('answers 415 with the code and stores nothing', async () => {
    const res = await send(Buffer.from('MZ\0\0rest'), 'tool.exe', 'application/x-msdownload').expect(415);

    expect(res.body).toMatchObject({ code: 'FILE_TYPE_NOT_ALLOWED', details: { reason: 'unknown_content' } });
    expect(storage.upload).not.toHaveBeenCalled();
    expect(context.prismaMock.storageObject.create).not.toHaveBeenCalled();
  });

  it('answers 413 for a file over MAX_FILE_SIZE', async () => {
    maxFileSize = 20_000;
    const res = await send(Buffer.alloc(30_000, 'a'), 'rows.csv', 'text/csv').expect(413);

    expect(res.body).toMatchObject({ code: 'FILE_TOO_LARGE', details: { maxBytes: 20_000 } });
    expect(context.prismaMock.storageObject.create).not.toHaveBeenCalled();
  });

  it('answers 413 for a file the multipart parser cuts at its own limit', async () => {
    const res = await send(Buffer.alloc(PARSER_LIMIT + 20_000, 'a'), 'rows.csv', 'text/csv').expect(413);

    expect(res.body.code).toBe('FILE_TOO_LARGE');
    expect(storage.delete).toHaveBeenCalledTimes(1);
    expect(context.prismaMock.storageObject.create).not.toHaveBeenCalled();
  });

  it.each([
    [{ name: 'a.pdf', size: 30_000, mimeType: 'application/pdf' }, 413, 'FILE_TOO_LARGE'],
    [{ name: 'tool.exe', size: 10, mimeType: 'application/octet-stream' }, 415, 'FILE_TYPE_NOT_ALLOWED'],
  ])('upload/init refuses %j with %i %s', async (body, status, code) => {
    maxFileSize = 20_000;
    const res = await request(context.app.getHttpServer())
      .post('/api/storage/objects/upload/init')
      .set(authHeader(token))
      .send(body)
      .expect(status);

    expect(res.body.code).toBe(code);
    expect(storage.initMultipartUpload).not.toHaveBeenCalled();
  });

  it.each([
    ['a stored file over the limit', 30_000, '%PDF-1.7\n', 413, 'FILE_TOO_LARGE'],
    ['content of another type', 100, 'GIF89a', 415, 'FILE_TYPE_NOT_ALLOWED'],
    ['a stored size that is not the declared one', 99, '%PDF-1.7\n', 400, 'FILE_SIZE_MISMATCH'],
  ])('upload/complete refuses %s', async (_name, size, head, status, code) => {
    maxFileSize = 20_000;
    context.prismaMock.storageObject.findUnique.mockResolvedValue({
      id: '550e8400-e29b-41d4-a716-446655440000',
      name: 'a.pdf',
      size: BigInt(100),
      mimeType: 'application/pdf',
      storageKey: 'uploads/1/a.pdf',
      status: 'pending',
      s3UploadId: 'upload-1',
      uploadedById: userId,
      chunks: [],
    });
    storage.getSize.mockResolvedValue(size);
    storage.readHead.mockResolvedValue(Buffer.from(head));

    const res = await request(context.app.getHttpServer())
      .post('/api/storage/objects/550e8400-e29b-41d4-a716-446655440000/upload/complete')
      .set(authHeader(token))
      .send({ parts: [{ partNumber: 1, eTag: 'e1' }] })
      .expect(status);

    expect(res.body.code).toBe(code);
    expect(storage.delete).toHaveBeenCalledWith('uploads/1/a.pdf');
    expect(context.prismaMock.storageObject.delete).toHaveBeenCalled();
  });
});

