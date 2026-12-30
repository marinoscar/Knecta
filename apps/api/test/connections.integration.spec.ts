import request from 'supertest';
import {
  TestContext,
  createTestApp,
  closeTestApp,
} from './helpers/test-app.helper';
import { resetPrismaMock, mockPrismaTransaction } from './mocks/prisma.mock';
import { Prisma } from '@prisma/client';
import { setupBaseMocks } from './fixtures/mock-setup.helper';
import {
  createMockTestUser,
  createMockAdminUser,
  createMockContributorUser,
  createMockViewerUser,
  authHeader,
} from './helpers/auth-mock.helper';
import { createMockConnection } from './fixtures/test-data.factory';
import { randomBytes } from 'crypto';

describe('Connections (Integration)', () => {
  let context: TestContext;

  beforeAll(async () => {
    // Set encryption key for tests
    process.env.ENCRYPTION_KEY = randomBytes(32).toString('base64');
    context = await createTestApp({ useMockDatabase: true });
  });

  afterAll(async () => {
    await closeTestApp(context);
  });

  beforeEach(async () => {
    resetPrismaMock();
    setupBaseMocks();
    // Nothing uses a connection unless a test says so
    context.prismaMock.semanticModel.findMany.mockResolvedValue([]);
    context.prismaMock.semanticModelRun.count.mockResolvedValue(0);
    // Nor did a data import make it
    context.prismaMock.dataImport.findMany.mockResolvedValue([]);
    mockPrismaTransaction();
  });

  describe('GET /api/connections', () => {
    it('should return 401 if not authenticated', async () => {
      await request(context.app.getHttpServer())
        .get('/api/connections')
        .expect(401);
    });

    it('should return 403 for user without connections:read permission', async () => {
      const viewer = await createMockViewerUser(context);

      await request(context.app.getHttpServer())
        .get('/api/connections')
        .set(authHeader(viewer.accessToken))
        .expect(403);
    });

    it('should return empty list when no connections', async () => {
      const contributor = await createMockContributorUser(context);

      context.prismaMock.dataConnection.findMany.mockResolvedValue([]);
      context.prismaMock.dataConnection.count.mockResolvedValue(0);

      const response = await request(context.app.getHttpServer())
        .get('/api/connections')
        .set(authHeader(contributor.accessToken))
        .expect(200);

      expect(response.body.data.items).toEqual([]);
      expect(response.body.data.total).toBe(0);
      expect(response.body.data).toHaveProperty('page');
      expect(response.body.data).toHaveProperty('pageSize');
      expect(response.body.data).toHaveProperty('totalPages');
    });

    it('should return paginated results', async () => {
      const contributor = await createMockContributorUser(context);

      const mockConnections = [
        createMockConnection({
          id: '123e4567-e89b-12d3-a456-426614174001',
          name: 'Connection 1',
          createdByUserId: contributor.id,
        }),
        createMockConnection({
          id: '123e4567-e89b-12d3-a456-426614174002',
          name: 'Connection 2',
          createdByUserId: contributor.id,
        }),
      ];

      context.prismaMock.dataConnection.findMany.mockResolvedValue(
        mockConnections,
      );
      context.prismaMock.dataConnection.count.mockResolvedValue(2);

      const response = await request(context.app.getHttpServer())
        .get('/api/connections')
        .set(authHeader(contributor.accessToken))
        .expect(200);

      expect(response.body.data.items).toHaveLength(2);
      expect(response.body.data.total).toBe(2);
      expect(response.body.data.items[0]).toHaveProperty('hasCredential');
      expect(response.body.data.items[0]).not.toHaveProperty('encryptedCredential');
    });

    it('should return all connections (no ownership filter)', async () => {
      const contributor = await createMockContributorUser(context);

      const mockConnections = [
        createMockConnection({
          id: '123e4567-e89b-12d3-a456-426614174001',
          name: 'System Connection',
          createdByUserId: contributor.id,
        }),
      ];

      context.prismaMock.dataConnection.findMany.mockResolvedValue(
        mockConnections,
      );
      context.prismaMock.dataConnection.count.mockResolvedValue(1);

      await request(context.app.getHttpServer())
        .get('/api/connections')
        .set(authHeader(contributor.accessToken))
        .expect(200);

      // Verify no ownership filter is applied (system-level)
      expect(context.prismaMock.dataConnection.findMany).toHaveBeenCalledWith(
        expect.objectContaining({
          where: {},
        }),
      );
    });
  });

  describe('GET /api/connections/:id', () => {
    it('should return 401 if not authenticated', async () => {
      await request(context.app.getHttpServer())
        .get('/api/connections/123e4567-e89b-12d3-a456-426614174000')
        .expect(401);
    });

    it('should return 403 for user without connections:read permission', async () => {
      const viewer = await createMockViewerUser(context);

      await request(context.app.getHttpServer())
        .get('/api/connections/123e4567-e89b-12d3-a456-426614174000')
        .set(authHeader(viewer.accessToken))
        .expect(403);
    });

    it('should return 200 with connection data', async () => {
      const contributor = await createMockContributorUser(context);

      const mockConnection = createMockConnection({
        id: '123e4567-e89b-12d3-a456-426614174001',
        name: 'Test DB',
        createdByUserId: contributor.id,
        encryptedCredential: 'encrypted-value',
      });

      context.prismaMock.dataConnection.findUnique.mockResolvedValue(
        mockConnection,
      );

      const response = await request(context.app.getHttpServer())
        .get('/api/connections/123e4567-e89b-12d3-a456-426614174001')
        .set(authHeader(contributor.accessToken))
        .expect(200);

      expect(response.body.data).toHaveProperty('id', '123e4567-e89b-12d3-a456-426614174001');
      expect(response.body.data).toHaveProperty('name', 'Test DB');
      expect(response.body.data).toHaveProperty('hasCredential', true);
      expect(response.body.data).not.toHaveProperty('encryptedCredential');
      expect(response.body.data).not.toHaveProperty('password');
    });

    it('should return 404 for non-existent connection', async () => {
      const contributor = await createMockContributorUser(context);

      context.prismaMock.dataConnection.findUnique.mockResolvedValue(null);

      await request(context.app.getHttpServer())
        .get('/api/connections/123e4567-e89b-12d3-a456-426614174999')
        .set(authHeader(contributor.accessToken))
        .expect(404);
    });
  });

  describe('POST /api/connections', () => {
    it('should return 401 if not authenticated', async () => {
      await request(context.app.getHttpServer())
        .post('/api/connections')
        .send({
          name: 'Test DB',
          dbType: 'postgresql',
          host: 'localhost',
          port: 5432,
        })
        .expect(401);
    });

    it('should return 403 for viewer (no connections:write)', async () => {
      const viewer = await createMockViewerUser(context);

      await request(context.app.getHttpServer())
        .post('/api/connections')
        .set(authHeader(viewer.accessToken))
        .send({
          name: 'Test DB',
          dbType: 'postgresql',
          host: 'localhost',
          port: 5432,
        })
        .expect(403);
    });

    it('should return 201 with created connection', async () => {
      const contributor = await createMockContributorUser(context);

      const mockConnection = createMockConnection({
        id: '123e4567-e89b-12d3-a456-426614174003',
        name: 'New DB',
        dbType: 'postgresql',
        host: 'localhost',
        port: 5432,
        createdByUserId: contributor.id,
      });

      context.prismaMock.dataConnection.create.mockResolvedValue(
        mockConnection,
      );
      context.prismaMock.auditEvent.create.mockResolvedValue({} as any);

      const response = await request(context.app.getHttpServer())
        .post('/api/connections')
        .set(authHeader(contributor.accessToken))
        .send({
          name: 'New DB',
          dbType: 'postgresql',
          host: 'localhost',
          port: 5432,
          username: 'testuser',
          password: 'secret',
          useSsl: false,
        })
        .expect(201);

      expect(response.body.data).toHaveProperty('id');
      expect(response.body.data).toHaveProperty('name', 'New DB');
      expect(response.body.data).toHaveProperty('hasCredential');
      expect(response.body.data).not.toHaveProperty('password');
      expect(context.prismaMock.dataConnection.create).toHaveBeenCalled();

      // Verify createdByUserId is passed (system-level resource)
      expect(context.prismaMock.dataConnection.create).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({
            createdByUserId: contributor.id,
            ownerUserId: contributor.id,
          }),
        }),
      );

      // Verify ownerId is NOT used (regression guard)
      expect(context.prismaMock.dataConnection.create).not.toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({
            ownerId: expect.anything(),
          }),
        }),
      );
    });

    it('should validate required fields', async () => {
      const contributor = await createMockContributorUser(context);

      await request(context.app.getHttpServer())
        .post('/api/connections')
        .set(authHeader(contributor.accessToken))
        .send({
          // Missing name, dbType, host, port
        })
        .expect(400);
    });

    it('should not return password in response (only hasCredential)', async () => {
      const contributor = await createMockContributorUser(context);

      const mockConnection = createMockConnection({
        id: '123e4567-e89b-12d3-a456-426614174003',
        name: 'Secure DB',
        createdByUserId: contributor.id,
        encryptedCredential: 'encrypted-password',
      });

      context.prismaMock.dataConnection.create.mockResolvedValue(
        mockConnection,
      );
      context.prismaMock.auditEvent.create.mockResolvedValue({} as any);

      const response = await request(context.app.getHttpServer())
        .post('/api/connections')
        .set(authHeader(contributor.accessToken))
        .send({
          name: 'Secure DB',
          dbType: 'postgresql',
          host: 'localhost',
          port: 5432,
          password: 'my-secret-password',
        })
        .expect(201);

      expect(response.body.data).toHaveProperty('hasCredential', true);
      expect(response.body.data).not.toHaveProperty('password');
      expect(response.body.data).not.toHaveProperty('encryptedCredential');
    });
  });

  describe('PATCH /api/connections/:id', () => {
    it('should return 401 if not authenticated', async () => {
      await request(context.app.getHttpServer())
        .patch('/api/connections/123e4567-e89b-12d3-a456-426614174000')
        .send({ name: 'Updated' })
        .expect(401);
    });

    it('should return 403 for viewer (no connections:write)', async () => {
      const viewer = await createMockViewerUser(context);

      await request(context.app.getHttpServer())
        .patch('/api/connections/123e4567-e89b-12d3-a456-426614174000')
        .set(authHeader(viewer.accessToken))
        .send({ name: 'Updated' })
        .expect(403);
    });

    it('should return 200 with updated connection', async () => {
      const contributor = await createMockContributorUser(context);

      const existingConnection = createMockConnection({
        id: '123e4567-e89b-12d3-a456-426614174001',
        name: 'Old Name',
        createdByUserId: contributor.id,
      });

      const updatedConnection = {
        ...existingConnection,
        name: 'New Name',
      };

      context.prismaMock.dataConnection.findUnique.mockResolvedValue(
        existingConnection,
      );
      context.prismaMock.dataConnection.update.mockResolvedValue(
        updatedConnection,
      );
      context.prismaMock.auditEvent.create.mockResolvedValue({} as any);

      const response = await request(context.app.getHttpServer())
        .patch('/api/connections/123e4567-e89b-12d3-a456-426614174001')
        .set(authHeader(contributor.accessToken))
        .send({ name: 'New Name' })
        .expect(200);

      expect(response.body.data).toHaveProperty('name', 'New Name');
    });

    it('should preserve credential when password not provided', async () => {
      const contributor = await createMockContributorUser(context);

      const existingConnection = createMockConnection({
        id: '123e4567-e89b-12d3-a456-426614174001',
        name: 'DB',
        createdByUserId: contributor.id,
        encryptedCredential: 'existing-encrypted',
      });

      context.prismaMock.dataConnection.findUnique.mockResolvedValue(
        existingConnection,
      );
      context.prismaMock.dataConnection.update.mockResolvedValue(
        existingConnection,
      );
      context.prismaMock.auditEvent.create.mockResolvedValue({} as any);

      await request(context.app.getHttpServer())
        .patch('/api/connections/123e4567-e89b-12d3-a456-426614174001')
        .set(authHeader(contributor.accessToken))
        .send({ name: 'Updated Name' })
        .expect(200);

      // Verify update was called without encryptedCredential field
      expect(context.prismaMock.dataConnection.update).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.not.objectContaining({
            encryptedCredential: expect.anything(),
          }),
        }),
      );
    });

    it('should return 404 for non-existent connection', async () => {
      const contributor = await createMockContributorUser(context);

      context.prismaMock.dataConnection.findUnique.mockResolvedValue(null);

      await request(context.app.getHttpServer())
        .patch('/api/connections/123e4567-e89b-12d3-a456-426614174999')
        .set(authHeader(contributor.accessToken))
        .send({ name: 'Updated' })
        .expect(404);
    });
  });

  describe('the settings of a connection, for a person who is no administrator (#1443)', () => {
    const id = '123e4567-e89b-12d3-a456-426614174001';
    const patch = (token: string, body: object) => request(context.app.getHttpServer()).patch(`/api/connections/${id}`).set(authHeader(token)).send(body);
    async function arrange(over: object) {
      const contributor = await createMockContributorUser(context);
      const stored = { ...createMockConnection({ id, createdByUserId: contributor.id, encryptedCredential: 'enc' }), ...over };
      context.prismaMock.dataConnection.findUnique.mockResolvedValue(stored as any);
      context.prismaMock.dataConnection.update.mockImplementation((async ({ data }: any) => ({ ...stored, ...data })) as any);
      context.prismaMock.auditEvent.create.mockResolvedValue({} as any);
      return contributor;
    }

    it('answers 400 CONNECTION_PASSWORD_REQUIRED to a new address without the password, and writes nothing', async () => {
      const contributor = await arrange({ host: 'db.example.com' });
      const refused = await patch(contributor.accessToken, { host: 'new.example.com' }).expect(400);
      expect(refused.body).toMatchObject({ code: 'CONNECTION_PASSWORD_REQUIRED', message: expect.stringContaining('Enter the password again') });
      expect(context.prismaMock.dataConnection.update).not.toHaveBeenCalled();

      await patch(contributor.accessToken, { host: 'db.example.com', name: 'Mine' }).expect(200);
      await patch(contributor.accessToken, { host: 'new.example.com', password: 'mine' }).expect(200);
      const admin = await createMockAdminUser(context);
      await patch(admin.accessToken, { host: 'other.example.com' }).expect(200);
    });

    it('answers 403 to other settings for the connection of a data import; its name and description stay open', async () => {
      const options = { bucket: 'b', pathPrefix: 'data-imports/i1/tables/r1', region: 'us-east-1' };
      const contributor = await arrange({ dbType: 's3', options });
      const refused = await patch(contributor.accessToken, { name: 'x', password: 'p', options: { ...options, region: 'eu-west-1' } }).expect(403);
      expect(refused.body.code).toBe('CONNECTION_CREATION_RESTRICTED');
      expect(context.prismaMock.dataConnection.update).not.toHaveBeenCalled();

      await patch(contributor.accessToken, { name: 'Mine', description: 'd', options }).expect(200);
      const admin = await createMockAdminUser(context);
      await patch(admin.accessToken, { options: { ...options, region: 'eu-west-1' } }).expect(200);
    });
  });

  describe('DELETE /api/connections/:id', () => {
    it('should return 401 if not authenticated', async () => {
      await request(context.app.getHttpServer())
        .delete('/api/connections/123e4567-e89b-12d3-a456-426614174000')
        .expect(401);
    });

    it('should return 403 for viewer (no connections:delete)', async () => {
      const viewer = await createMockViewerUser(context);

      await request(context.app.getHttpServer())
        .delete('/api/connections/123e4567-e89b-12d3-a456-426614174000')
        .set(authHeader(viewer.accessToken))
        .expect(403);
    });

    it('should return 204 on success', async () => {
      const contributor = await createMockContributorUser(context);

      const mockConnection = createMockConnection({
        id: '123e4567-e89b-12d3-a456-426614174001',
        name: 'To Delete',
        createdByUserId: contributor.id,
      });

      context.prismaMock.dataConnection.findUnique.mockResolvedValue(
        mockConnection,
      );
      context.prismaMock.semanticModel.findMany.mockResolvedValue([]);
      context.prismaMock.semanticModelRun.count.mockResolvedValue(0);
      context.prismaMock.dataConnection.delete.mockResolvedValue(
        mockConnection,
      );
      context.prismaMock.auditEvent.create.mockResolvedValue({} as any);

      await request(context.app.getHttpServer())
        .delete('/api/connections/123e4567-e89b-12d3-a456-426614174001')
        .set(authHeader(contributor.accessToken))
        .expect(204);

      expect(context.prismaMock.dataConnection.delete).toHaveBeenCalledWith({
        where: { id: '123e4567-e89b-12d3-a456-426614174001' },
      });
    });

    it('should return 404 for non-existent connection', async () => {
      const contributor = await createMockContributorUser(context);

      context.prismaMock.dataConnection.findUnique.mockResolvedValue(null);

      await request(context.app.getHttpServer())
        .delete('/api/connections/123e4567-e89b-12d3-a456-426614174999')
        .set(authHeader(contributor.accessToken))
        .expect(404);
    });
  });

  describe('POST /api/connections/test', () => {
    it('should return 401 if not authenticated', async () => {
      await request(context.app.getHttpServer())
        .post('/api/connections/test')
        .send({
          dbType: 'postgresql',
          host: 'localhost',
          port: 5432,
        })
        .expect(401);
    });

    it('should return 403 for viewer (no connections:test)', async () => {
      const viewer = await createMockViewerUser(context);

      await request(context.app.getHttpServer())
        .post('/api/connections/test')
        .set(authHeader(viewer.accessToken))
        .send({
          dbType: 'postgresql',
          host: 'localhost',
          port: 5432,
        })
        .expect(403);
    });

    it('should return test result for new connection', async () => {
      const contributor = await createMockContributorUser(context);

      // Note: In real integration, this will attempt to connect and fail
      // The response status depends on the driver's behavior
      // For this test, we just verify the endpoint accepts the request
      const response = await request(context.app.getHttpServer())
        .post('/api/connections/test')
        .set(authHeader(contributor.accessToken))
        .send({
          dbType: 'postgresql',
          host: 'invalid-host-that-will-fail',
          port: 5432,
          username: 'testuser',
          password: 'testpass',
        });

      // POST methods return 201 by default in NestJS
      // The driver will attempt connection and return the result
      expect(response.status).toBe(201);
      expect(response.body.data).toHaveProperty('success');
      expect(response.body.data).toHaveProperty('message');
    });
  });

  describe('POST /api/connections/:id/test', () => {
    it('should return 401 if not authenticated', async () => {
      await request(context.app.getHttpServer())
        .post('/api/connections/123e4567-e89b-12d3-a456-426614174000/test')
        .expect(401);
    });

    it('should return 403 for viewer (no connections:test)', async () => {
      const viewer = await createMockViewerUser(context);

      await request(context.app.getHttpServer())
        .post('/api/connections/123e4567-e89b-12d3-a456-426614174000/test')
        .set(authHeader(viewer.accessToken))
        .expect(403);
    });

    it('should test existing connection', async () => {
      const contributor = await createMockContributorUser(context);

      const mockConnection = createMockConnection({
        id: '123e4567-e89b-12d3-a456-426614174001',
        name: 'Test DB',
        createdByUserId: contributor.id,
        encryptedCredential: null,
      });

      context.prismaMock.dataConnection.findUnique.mockResolvedValue(
        mockConnection,
      );
      context.prismaMock.dataConnection.update.mockResolvedValue(
        mockConnection,
      );
      context.prismaMock.auditEvent.create.mockResolvedValue({} as any);

      const response = await request(context.app.getHttpServer())
        .post('/api/connections/123e4567-e89b-12d3-a456-426614174001/test')
        .set(authHeader(contributor.accessToken));

      // POST methods return 201 by default in NestJS
      // The driver will attempt connection and return the result
      expect(response.status).toBe(201);
      expect(response.body.data).toHaveProperty('success');
      expect(response.body.data).toHaveProperty('message');

      // Verify test results were saved
      expect(context.prismaMock.dataConnection.update).toHaveBeenCalledWith(
        expect.objectContaining({
          where: { id: '123e4567-e89b-12d3-a456-426614174001' },
          data: expect.objectContaining({
            lastTestedAt: expect.any(Date),
            lastTestResult: expect.any(Boolean),
            lastTestMessage: expect.any(String),
          }),
        }),
      );
    });

    it('should return 400 for invalid UUID format', async () => {
      const contributor = await createMockContributorUser(context);

      const response = await request(context.app.getHttpServer())
        .post('/api/connections/nonexistent/test')
        .set(authHeader(contributor.accessToken));

      // ParseUUIDPipe validates UUID format and returns 400 for invalid format
      expect(response.status).toBe(400);
    });

    it('should return 404 for valid UUID that does not exist', async () => {
      const contributor = await createMockContributorUser(context);

      context.prismaMock.dataConnection.findUnique.mockResolvedValue(null);

      await request(context.app.getHttpServer())
        .post('/api/connections/123e4567-e89b-12d3-a456-426614174999/test')
        .set(authHeader(contributor.accessToken))
        .expect(404);
    });
  });

  // ─── #637: optional database, discovery capability, delete in use ─────────

  describe('optional fields, capabilities and delete in use (#637)', () => {
    const id = '123e4567-e89b-12d3-a456-426614174001';

    async function arrange(overrides: Record<string, unknown> = {}) {
      const contributor = await createMockContributorUser(context);
      const connection = createMockConnection({ id, createdByUserId: contributor.id, ...overrides });
      context.prismaMock.dataConnection.findUnique.mockResolvedValue(connection);
      context.prismaMock.dataConnection.update.mockResolvedValue(connection);
      context.prismaMock.dataConnection.delete.mockResolvedValue(connection);
      context.prismaMock.auditEvent.create.mockResolvedValue({} as any);
      return { contributor, connection };
    }

    const patch = (token: string, body: object) =>
      request(context.app.getHttpServer()).patch(`/api/connections/${id}`).set(authHeader(token)).send(body);
    const remove = (token: string) =>
      request(context.app.getHttpServer()).delete(`/api/connections/${id}`).set(authHeader(token));
    const written = () => context.prismaMock.dataConnection.update.mock.calls[0][0].data;

    it.each([
      ['null', null],
      ['a blank string', '   '],
    ])('clears databaseName, description and username sent as %s', async (_label, value) => {
      const { contributor } = await arrange();

      await patch(contributor.accessToken, { databaseName: value, description: value, username: value }).expect(200);

      expect(written()).toMatchObject({ databaseName: null, description: null, username: null });
    });

    it('leaves absent fields unchanged (undefined is not written)', async () => {
      const { contributor } = await arrange();

      await patch(contributor.accessToken, { name: 'Renamed' }).expect(200);

      expect(written().databaseName).toBeUndefined();
      expect(written().description).toBeUndefined();
      expect(written().username).toBeUndefined();
      expect(written()).not.toHaveProperty('encryptedCredential');
    });

    it.each([
      ['postgresql', true],
      ['snowflake', true],
      ['s3', true],
      ['azure_blob', true],
      ['mysql', false],
      ['sqlserver', false],
      ['databricks', false],
    ])('reports capabilities.discovery for %s as %s on get and list', async (dbType, discovery) => {
      const { contributor, connection } = await arrange({ dbType });
      context.prismaMock.dataConnection.findMany.mockResolvedValue([connection]);
      context.prismaMock.dataConnection.count.mockResolvedValue(1);

      const one = await request(context.app.getHttpServer())
        .get(`/api/connections/${id}`)
        .set(authHeader(contributor.accessToken))
        .expect(200);
      const list = await request(context.app.getHttpServer())
        .get('/api/connections')
        .set(authHeader(contributor.accessToken))
        .expect(200);

      expect(one.body.data.capabilities).toEqual({ discovery });
      expect(list.body.data.items[0].capabilities).toEqual({ discovery });
    });

    it('answers 409 CONNECTION_IN_USE with the models and deletes nothing', async () => {
      const { contributor } = await arrange();
      const models = [{ id: 'm1', name: 'Sales' }, { id: 'm2', name: 'Stock' }];
      context.prismaMock.semanticModel.findMany.mockResolvedValue(models as any);

      const response = await remove(contributor.accessToken).expect(409);

      expect(response.body.code).toBe('CONNECTION_IN_USE');
      expect(response.body.details.semanticModels).toEqual(models);
      expect(context.prismaMock.dataConnection.delete).not.toHaveBeenCalled();
      expect(context.prismaMock.semanticModelRun.deleteMany).not.toHaveBeenCalled();
      expect(context.prismaMock.auditEvent.create).not.toHaveBeenCalled();
    });

    it('answers 409 while a live run without a model uses the connection', async () => {
      const { contributor } = await arrange();
      context.prismaMock.semanticModelRun.count.mockResolvedValue(1);

      const response = await remove(contributor.accessToken).expect(409);

      expect(response.body.details).toEqual({ semanticModels: [], activeRuns: 1 });
      expect(context.prismaMock.dataConnection.delete).not.toHaveBeenCalled();
    });

    it('is not blocked by ended runs without a model, and removes them with it', async () => {
      const { contributor } = await arrange();

      await remove(contributor.accessToken).expect(204);

      expect(context.prismaMock.semanticModelRun.deleteMany).toHaveBeenCalledWith({
        where: { connectionId: id, semanticModelId: null, status: { notIn: ['pending', 'planning', 'executing'] } },
      });
      expect(context.prismaMock.dataConnection.delete).toHaveBeenCalledWith({ where: { id } });
    });

    it.each([
      ['P2003', new Prisma.PrismaClientKnownRequestError('fk', { code: 'P2003', clientVersion: 'test' })],
      ['SQLSTATE 23001 (PostgreSQL 18)', new Prisma.PrismaClientUnknownRequestError('code: "23001"', { clientVersion: 'test' })],
    ])('maps a race reported as %s to 409', async (_label, error) => {
      const { contributor } = await arrange();
      context.prismaMock.semanticModel.findMany
        .mockResolvedValueOnce([])
        .mockResolvedValue([{ id: 'm1', name: 'Late model' }] as any);
      context.prismaMock.dataConnection.delete.mockRejectedValue(error);

      const response = await remove(contributor.accessToken).expect(409);

      expect(response.body.code).toBe('CONNECTION_IN_USE');
      expect(response.body.details.semanticModels).toEqual([{ id: 'm1', name: 'Late model' }]);
      expect(context.prismaMock.auditEvent.create).not.toHaveBeenCalled();
    });
  });
});
