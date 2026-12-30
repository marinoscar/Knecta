import { Prisma } from '@prisma/client';
import request from 'supertest';
import {
  TestContext,
  createTestApp,
  closeTestApp,
} from './helpers/test-app.helper';
import { resetPrismaMock } from './mocks/prisma.mock';
import { setupBaseMocks } from './fixtures/mock-setup.helper';
import {
  createMockAdminUser,
  createMockContributorUser,
  createMockViewerUser,
  authHeader,
} from './helpers/auth-mock.helper';
import {
  createMockConnection,
  createMockSemanticModel,
  createMockSemanticModelRun,
} from './fixtures/test-data.factory';
import { randomBytes } from 'crypto';
import { AgentService } from '../src/semantic-models/agent/agent.service';

describe('Semantic Models (Integration)', () => {
  let context: TestContext;

  beforeAll(async () => {
    // Set encryption key for tests
    // A run starts only with a provider (#1370); no model is called
    process.env.OPENAI_API_KEY = randomBytes(32).toString('base64');
    jest.spyOn(AgentService.prototype, 'createAgentGraph').mockReturnValue(new Promise(() => undefined) as never);
    process.env.ENCRYPTION_KEY = randomBytes(32).toString('base64');
    context = await createTestApp({ useMockDatabase: true });
  });

  afterAll(async () => {
    await closeTestApp(context);
  });

  beforeEach(async () => {
    resetPrismaMock();
    setupBaseMocks();
  });

  // ==========================================================================
  // GET /api/semantic-models
  // ==========================================================================

  describe('GET /api/semantic-models', () => {
    it('should return 401 if not authenticated', async () => {
      await request(context.app.getHttpServer())
        .get('/api/semantic-models')
        .expect(401);
    });

    it('should return 403 for user without semantic_models:read permission', async () => {
      const viewer = await createMockViewerUser(context);

      await request(context.app.getHttpServer())
        .get('/api/semantic-models')
        .set(authHeader(viewer.accessToken))
        .expect(403);
    });

    it('should return empty list when no models', async () => {
      const contributor = await createMockContributorUser(context);

      context.prismaMock.semanticModel.findMany.mockResolvedValue([]);
      context.prismaMock.semanticModel.count.mockResolvedValue(0);

      const response = await request(context.app.getHttpServer())
        .get('/api/semantic-models')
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

      const mockConnection = createMockConnection({
        id: '123e4567-e89b-12d3-a456-426614174001',
        name: 'Test DB',
        createdByUserId: contributor.id,
      });

      const mockModels = [
        createMockSemanticModel({
          id: 'sm-uuid-1',
          name: 'Model 1',
          connectionId: mockConnection.id,
          createdByUserId: contributor.id,
        }),
        createMockSemanticModel({
          id: 'sm-uuid-2',
          name: 'Model 2',
          connectionId: mockConnection.id,
          createdByUserId: contributor.id,
        }),
      ];

      // Include connection in response
      const modelsWithConnection = mockModels.map((model) => ({
        ...model,
        connection: mockConnection,
      }));

      context.prismaMock.semanticModel.findMany.mockResolvedValue(
        modelsWithConnection,
      );
      context.prismaMock.semanticModel.count.mockResolvedValue(2);

      const response = await request(context.app.getHttpServer())
        .get('/api/semantic-models')
        .set(authHeader(contributor.accessToken))
        .expect(200);

      expect(response.body.data.items).toHaveLength(2);
      expect(response.body.data.total).toBe(2);
      expect(response.body.data.items[0]).toHaveProperty('status');
      expect(response.body.data.items[0]).toHaveProperty('connection');
      expect(response.body.data.items[0].connection).toHaveProperty('name');
      expect(response.body.data.items[0].connection).toHaveProperty('dbType');
    });

    it('should filter by status', async () => {
      const contributor = await createMockContributorUser(context);

      const mockModels = [
        createMockSemanticModel({
          id: 'sm-uuid-1',
          name: 'Ready Model',
          connectionId: 'conn-uuid-1',
          status: 'ready',
          createdByUserId: contributor.id,
        }),
      ];

      context.prismaMock.semanticModel.findMany.mockResolvedValue(mockModels);
      context.prismaMock.semanticModel.count.mockResolvedValue(1);

      await request(context.app.getHttpServer())
        .get('/api/semantic-models?status=ready')
        .set(authHeader(contributor.accessToken))
        .expect(200);

      // Verify the mock was called with status filter
      expect(context.prismaMock.semanticModel.findMany).toHaveBeenCalledWith(
        expect.objectContaining({
          where: expect.objectContaining({
            status: 'ready',
          }),
        }),
      );
    });

    it('should search by name', async () => {
      const contributor = await createMockContributorUser(context);

      const mockModels = [
        createMockSemanticModel({
          id: 'sm-uuid-1',
          name: 'Sales Model',
          connectionId: 'conn-uuid-1',
          createdByUserId: contributor.id,
        }),
      ];

      context.prismaMock.semanticModel.findMany.mockResolvedValue(mockModels);
      context.prismaMock.semanticModel.count.mockResolvedValue(1);

      await request(context.app.getHttpServer())
        .get('/api/semantic-models?search=Sales')
        .set(authHeader(contributor.accessToken))
        .expect(200);

      // Verify the mock was called with search filter (OR condition for name and description)
      expect(context.prismaMock.semanticModel.findMany).toHaveBeenCalledWith(
        expect.objectContaining({
          where: expect.objectContaining({
            OR: expect.arrayContaining([
              expect.objectContaining({
                name: expect.objectContaining({
                  contains: 'Sales',
                }),
              }),
            ]),
          }),
        }),
      );
    });

  });

  // ==========================================================================
  // GET /api/semantic-models/:id
  // ==========================================================================

  describe('GET /api/semantic-models/:id', () => {
    it('should return 401 if not authenticated', async () => {
      await request(context.app.getHttpServer())
        .get('/api/semantic-models/123e4567-e89b-12d3-a456-426614174001')
        .expect(401);
    });

    it('should return 200 with model and connection info', async () => {
      const contributor = await createMockContributorUser(context);

      const mockConnection = createMockConnection({
        id: '123e4567-e89b-12d3-a456-426614174001',
        name: 'Test DB',
        createdByUserId: contributor.id,
      });

      const mockModel = createMockSemanticModel({
        id: '123e4567-e89b-12d3-a456-426614174011',
        name: 'Sales Model',
        connectionId: mockConnection.id,
        createdByUserId: contributor.id,
      });

      // Include connection in response
      const modelWithConnection = {
        ...mockModel,
        connection: mockConnection,
      };

      context.prismaMock.semanticModel.findUnique.mockResolvedValue(
        modelWithConnection,
      );

      const response = await request(context.app.getHttpServer())
        .get('/api/semantic-models/123e4567-e89b-12d3-a456-426614174011')
        .set(authHeader(contributor.accessToken))
        .expect(200);

      expect(response.body.data).toHaveProperty('id', '123e4567-e89b-12d3-a456-426614174011');
      expect(response.body.data).toHaveProperty('name', 'Sales Model');
      expect(response.body.data).toHaveProperty('status');
      expect(response.body.data).toHaveProperty('lastRun', null);
      expect(response.body.data.connection).toEqual({ name: 'Test DB', dbType: 'postgresql' });
    });

    it('should return 404 for non-existent model', async () => {
      const contributor = await createMockContributorUser(context);

      context.prismaMock.semanticModel.findUnique.mockResolvedValue(null);

      await request(context.app.getHttpServer())
        .get('/api/semantic-models/123e4567-e89b-12d3-a456-426614174999')
        .set(authHeader(contributor.accessToken))
        .expect(404);
    });

  });

  // ==========================================================================
  // PATCH /api/semantic-models/:id
  // ==========================================================================

  describe('PATCH /api/semantic-models/:id', () => {
    beforeEach(() => {
      // SMQ.5: a new document reconciles the element rows
      context.prismaMock.semanticModelElement.count.mockResolvedValue(0);
      context.prismaMock.semanticModelElement.findMany.mockResolvedValue([]);
      context.prismaMock.semanticModelElement.createMany.mockImplementation(async ({ data }: any) => ({ count: data.length }));
      context.prismaMock.ontology.findMany.mockResolvedValue([]);
    });

    it('should return 401 if not authenticated', async () => {
      await request(context.app.getHttpServer())
        .patch('/api/semantic-models/123e4567-e89b-12d3-a456-426614174011')
        .send({ name: 'Updated' })
        .expect(401);
    });

    it('should return 403 without write permission', async () => {
      const viewer = await createMockViewerUser(context);

      await request(context.app.getHttpServer())
        .patch('/api/semantic-models/123e4567-e89b-12d3-a456-426614174011')
        .set(authHeader(viewer.accessToken))
        .send({ name: 'Updated' })
        .expect(403);
    });

    it('should return 200 and update name and description', async () => {
      const contributor = await createMockContributorUser(context);

      const existingModel = createMockSemanticModel({
        id: '123e4567-e89b-12d3-a456-426614174011',
        name: 'Old Name',
        description: 'Old description',
        connectionId: '123e4567-e89b-12d3-a456-426614174001',
        createdByUserId: contributor.id,
      });

      const updatedModel = {
        ...existingModel,
        name: 'New Name',
        description: 'New description',
      };

      context.prismaMock.semanticModel.findUnique.mockResolvedValue(
        existingModel,
      );
      context.prismaMock.semanticModel.update.mockResolvedValue(updatedModel);
      context.prismaMock.auditEvent.create.mockResolvedValue({} as any);

      const response = await request(context.app.getHttpServer())
        .patch('/api/semantic-models/123e4567-e89b-12d3-a456-426614174011')
        .set(authHeader(contributor.accessToken))
        .send({ name: 'New Name', description: 'New description' })
        .expect(200);

      expect(response.body.data).toHaveProperty('name', 'New Name');
      expect(response.body.data).toHaveProperty(
        'description',
        'New description',
      );
    });

    it('should return 404 for non-existent model', async () => {
      const contributor = await createMockContributorUser(context);

      context.prismaMock.semanticModel.findUnique.mockResolvedValue(null);

      await request(context.app.getHttpServer())
        .patch('/api/semantic-models/123e4567-e89b-12d3-a456-426614174999')
        .set(authHeader(contributor.accessToken))
        .send({ name: 'Updated' })
        .expect(404);
    });

    it('should update model JSON and recompute stats', async () => {
      const contributor = await createMockContributorUser(context);

      const existingModel = createMockSemanticModel({
        id: '123e4567-e89b-12d3-a456-426614174011',
        name: 'Test Model',
        description: 'Test',
        connectionId: '123e4567-e89b-12d3-a456-426614174001',
        createdByUserId: contributor.id,
        modelVersion: 1,
        tableCount: 0,
        fieldCount: 0,
        relationshipCount: 0,
        metricCount: 0,
      });

      // Valid OSI model with 2 datasets, 3 fields, 1 relationship, 1 metric
      const validModel = {
        semantic_model: [
          {
            name: 'Test Model',
            description: 'Test',
            datasets: [
              {
                name: 'orders',
                source: 'public.orders',
                fields: [
                  {
                    name: 'id',
                    expression: {
                      dialects: [
                        { dialect: 'ANSI_SQL', expression: 'orders.id' },
                      ],
                    },
                  },
                  {
                    name: 'total',
                    expression: {
                      dialects: [
                        { dialect: 'ANSI_SQL', expression: 'orders.total' },
                      ],
                    },
                  },
                  {
                    // SMQ.2: relationship columns must name fields
                    name: 'customer_id',
                    expression: {
                      dialects: [
                        { dialect: 'ANSI_SQL', expression: 'orders.customer_id' },
                      ],
                    },
                  },
                ],
              },
              {
                name: 'customers',
                source: 'public.customers',
                fields: [
                  {
                    name: 'id',
                    expression: {
                      dialects: [
                        { dialect: 'ANSI_SQL', expression: 'customers.id' },
                      ],
                    },
                  },
                ],
              },
            ],
            relationships: [
              {
                name: 'orders_customers',
                from: 'orders',
                to: 'customers',
                from_columns: ['customer_id'],
                to_columns: ['id'],
              },
            ],
            metrics: [
              {
                name: 'total_revenue',
                expression: {
                  dialects: [
                    {
                      dialect: 'ANSI_SQL',
                      expression: 'SUM(orders.total)',
                    },
                  ],
                },
                description: 'Total revenue',
              },
            ],
          },
        ],
      };

      const updatedModel = {
        ...existingModel,
        model: validModel,
        modelVersion: 2,
        tableCount: 2,
        fieldCount: 3,
        relationshipCount: 1,
        metricCount: 1,
      };

      context.prismaMock.semanticModel.findUnique.mockResolvedValue(
        existingModel,
      );
      context.prismaMock.semanticModel.update.mockResolvedValue(updatedModel);
      context.prismaMock.auditEvent.create.mockResolvedValue({} as any);

      const response = await request(context.app.getHttpServer())
        .patch('/api/semantic-models/123e4567-e89b-12d3-a456-426614174011')
        .set(authHeader(contributor.accessToken))
        .send({ model: validModel })
        .expect(200);

      expect(response.body.data).toHaveProperty('modelVersion', 2);
      expect(response.body.data).toHaveProperty('tableCount', 2);
      expect(response.body.data).toHaveProperty('fieldCount', 3);
      expect(response.body.data).toHaveProperty('relationshipCount', 1);
      expect(response.body.data).toHaveProperty('metricCount', 1);
      expect(response.body.data.model).toBeDefined();

      // SMQ.5: one element row per element of the new document, origin user
      const created = context.prismaMock.semanticModelElement.createMany.mock.calls.flatMap((c: any[]) => c[0].data);
      expect(created.map((r: any) => `${r.kind}:${r.key}`)).toEqual(
        expect.arrayContaining(['dataset:orders', 'metric:total_revenue']),
      );
      expect(created.find((r: any) => r.key === 'total_revenue')).toMatchObject({ origin: 'user', reviewStatus: 'needs_review' });
    });

    it('should answer 409 MODEL_VERSION_STALE when If-Match names an old version', async () => {
      const contributor = await createMockContributorUser(context);
      context.prismaMock.semanticModel.findUnique.mockResolvedValue(
        createMockSemanticModel({
          id: '123e4567-e89b-12d3-a456-426614174011',
          connectionId: '123e4567-e89b-12d3-a456-426614174001',
          modelVersion: 4,
        }),
      );
      const response = await request(context.app.getHttpServer())
        .patch('/api/semantic-models/123e4567-e89b-12d3-a456-426614174011')
        .set(authHeader(contributor.accessToken))
        .set('If-Match', '3')
        .send({ name: 'x' })
        .expect(409);
      expect(response.body.code).toBe('MODEL_VERSION_STALE');
      expect(context.prismaMock.semanticModel.update).not.toHaveBeenCalled();
    });

    it('should return 422 when model has fatal validation issues', async () => {
      const contributor = await createMockContributorUser(context);

      const existingModel = createMockSemanticModel({
        id: '123e4567-e89b-12d3-a456-426614174011',
        name: 'Test Model',
        connectionId: '123e4567-e89b-12d3-a456-426614174001',
        createdByUserId: contributor.id,
      });

      context.prismaMock.semanticModel.findUnique.mockResolvedValue(
        existingModel,
      );
      context.prismaMock.auditEvent.create.mockResolvedValue({} as any);

      // Invalid model: missing semantic_model array
      const invalidModel = {
        bad: 'data',
      };

      const response = await request(context.app.getHttpServer())
        .patch('/api/semantic-models/123e4567-e89b-12d3-a456-426614174011')
        .set(authHeader(contributor.accessToken))
        .send({ model: invalidModel })
        .expect(422);

      expect(response.body.message).toBe('Semantic model validation failed');
      expect(response.body.details).toBeDefined();
      expect(response.body.details.fatalIssues).toBeDefined();
      expect(Array.isArray(response.body.details.fatalIssues)).toBe(true);
      expect(response.body.details.fatalIssues.length).toBeGreaterThan(0);
    });

    it('should auto-fix minor issues and return fixedIssues', async () => {
      const contributor = await createMockContributorUser(context);

      const existingModel = createMockSemanticModel({
        id: '123e4567-e89b-12d3-a456-426614174011',
        name: 'Test Model',
        connectionId: '123e4567-e89b-12d3-a456-426614174001',
        createdByUserId: contributor.id,
        modelVersion: 1,
      });

      // Valid model but missing ai_context (will be auto-fixed)
      const modelWithoutContext = {
        semantic_model: [
          {
            name: 'Test Model',
            datasets: [
              {
                name: 'orders',
                source: 'public.orders',
                fields: [
                  {
                    name: 'id',
                    expression: {
                      dialects: [
                        { dialect: 'ANSI_SQL', expression: 'orders.id' },
                      ],
                    },
                  },
                ],
              },
            ],
            relationships: [],
            metrics: [],
          },
        ],
      };

      const updatedModel = {
        ...existingModel,
        model: modelWithoutContext,
        modelVersion: 2,
        tableCount: 1,
        fieldCount: 1,
        relationshipCount: 0,
        metricCount: 0,
      };

      context.prismaMock.semanticModel.findUnique.mockResolvedValue(
        existingModel,
      );
      context.prismaMock.semanticModel.update.mockResolvedValue(updatedModel);
      context.prismaMock.auditEvent.create.mockResolvedValue({} as any);

      const response = await request(context.app.getHttpServer())
        .patch('/api/semantic-models/123e4567-e89b-12d3-a456-426614174011')
        .set(authHeader(contributor.accessToken))
        .send({ model: modelWithoutContext })
        .expect(200);

      expect(response.body.data).toHaveProperty('modelVersion', 2);
      expect(response.body.data.validation).toBeDefined();
      expect(response.body.data.validation.fixedIssues).toBeDefined();
      expect(Array.isArray(response.body.data.validation.fixedIssues)).toBe(
        true,
      );
    });

    it('should still update name/description without model', async () => {
      const contributor = await createMockContributorUser(context);

      const existingModel = createMockSemanticModel({
        id: '123e4567-e89b-12d3-a456-426614174011',
        name: 'Old Name',
        description: 'Old description',
        connectionId: '123e4567-e89b-12d3-a456-426614174001',
        createdByUserId: contributor.id,
        tableCount: 5,
        fieldCount: 20,
        modelVersion: 1,
      });

      const updatedModel = {
        ...existingModel,
        name: 'New Name',
        // description stays the same
        // stats should NOT be reset
      };

      context.prismaMock.semanticModel.findUnique.mockResolvedValue(
        existingModel,
      );
      context.prismaMock.semanticModel.update.mockResolvedValue(updatedModel);
      context.prismaMock.auditEvent.create.mockResolvedValue({} as any);

      const response = await request(context.app.getHttpServer())
        .patch('/api/semantic-models/123e4567-e89b-12d3-a456-426614174011')
        .set(authHeader(contributor.accessToken))
        .send({ name: 'New Name' })
        .expect(200);

      expect(response.body.data).toHaveProperty('name', 'New Name');
      // Verify stats are preserved
      expect(response.body.data).toHaveProperty('tableCount', 5);
      expect(response.body.data).toHaveProperty('fieldCount', 20);
      // Verify version did NOT increment
      expect(response.body.data).toHaveProperty('modelVersion', 1);
      // Verify no validation feedback
      expect(response.body.data.validation).toBeUndefined();
    });
  });

  // ==========================================================================
  // DELETE /api/semantic-models/:id
  // ==========================================================================

  describe('DELETE /api/semantic-models/:id', () => {
    it('should return 401 if not authenticated', async () => {
      await request(context.app.getHttpServer())
        .delete('/api/semantic-models/123e4567-e89b-12d3-a456-426614174011')
        .expect(401);
    });

    it('should return 403 without delete permission', async () => {
      const viewer = await createMockViewerUser(context);

      await request(context.app.getHttpServer())
        .delete('/api/semantic-models/123e4567-e89b-12d3-a456-426614174011')
        .set(authHeader(viewer.accessToken))
        .expect(403);
    });

    /** A model without rows of its own that can be deleted; the stored deletion follows the writes. */
    function deletable() {
      const model = createMockSemanticModel({ id: '123e4567-e89b-12d3-a456-426614174011', name: 'To Delete', connectionId: '123e4567-e89b-12d3-a456-426614174001' });
      const deletion: any = { startedAt: new Date(), stoppedAt: null, updatedAt: new Date(), errorCode: null };
      const prisma = context.prismaMock;
      prisma.semanticModel.findUnique.mockImplementation((async () => ({ ...model, ...(deletion.status ? { deletion } : {}) })) as any);
      prisma.semanticModel.update.mockImplementation((async ({ data }: any) => Object.assign(model, data)) as any);
      prisma.semanticModel.delete.mockResolvedValue(model);
      prisma.semanticModelRun.findFirst.mockResolvedValue(null);
      prisma.semanticModelRun.findMany.mockResolvedValue([]);
      prisma.ontology.findMany.mockResolvedValue([]);
      prisma.semanticModelDeletion.create.mockImplementation((async ({ data }: any) => Object.assign(deletion, data)) as any);
      prisma.semanticModelDeletion.updateMany.mockImplementation((async ({ data }: any) => (Object.assign(deletion, data), { count: 1 })) as any);
      const tables = [
        prisma.semanticModelElement, prisma.changeItem, prisma.changeSnapshot, prisma.changeVersion, prisma.changeBlob,
        prisma.semanticModelRun, prisma.llmTrace, prisma.semanticModelContextPart, prisma.excelJob,
        prisma.semanticModelEvidenceClaim, prisma.semanticModelEvidenceRead,
      ];
      for (const table of tables as any[]) {
        table.count.mockResolvedValue(0);
        table.findMany.mockResolvedValue([]);
      }
      prisma.auditEvent.create.mockResolvedValue({} as any);
      return { id: model.id as string, deletion };
    }
    const until = async (done: () => boolean) => {
      while (!done()) await new Promise((resolve) => setTimeout(resolve, 5));
    };
    const audited = () => context.prismaMock.auditEvent.create.mock.calls.map(([{ data }]: any) => data.action);

    it('should return 202 with the model in `deleting` and delete it in the background (#826)', async () => {
      const contributor = await createMockContributorUser(context);
      const { id } = deletable();

      const response = await request(context.app.getHttpServer())
        .delete(`/api/semantic-models/${id}`)
        .set(authHeader(contributor.accessToken))
        .expect(202);

      expect(response.body.data).toMatchObject({
        id,
        status: 'deleting',
        deletion: { kind: 'semantic_model_deletion', status: 'running', stepCount: 4, canCancel: false, canRetry: false },
      });
      await until(() => context.prismaMock.semanticModel.delete.mock.calls.length > 0);
      expect(context.prismaMock.semanticModel.delete).toHaveBeenCalledWith({ where: { id }, select: { name: true } });
      await until(() => audited().includes('semantic_model.deleted'));
      expect(audited()).toEqual(['semantic_model.deletion_started', 'semantic_model.deleted']);
    });

    it.each([
      ['P2003', new Prisma.PrismaClientKnownRequestError('fk', { code: 'P2003', clientVersion: 'x' })],
      ['23001 of PostgreSQL 18', new Prisma.PrismaClientUnknownRequestError('PostgresError { code: "23001", message: "violates RESTRICT" }', { clientVersion: 'x' })],
    ])('stops, and can be continued, when a foreign key refuses the last step (%s)', async (_code, error) => {
      const contributor = await createMockContributorUser(context);
      const { id, deletion } = deletable();
      context.prismaMock.semanticModel.delete.mockRejectedValueOnce(error);
      const server = context.app.getHttpServer();

      await request(server).delete(`/api/semantic-models/${id}`).set(authHeader(contributor.accessToken)).expect(202);
      await until(() => deletion.status === 'stopped');

      const read = await request(server).get(`/api/semantic-models/${id}`).set(authHeader(contributor.accessToken)).expect(200);
      expect(read.body.data.deletion).toMatchObject({ status: 'stopped', errorCode: 'database_error', stepIndex: 4, canRetry: true });

      context.prismaMock.semanticModelDeletion.findUnique.mockImplementation((async () => ({ ...deletion })) as any);
      const goesOn = await request(server)
        .post(`/api/semantic-models/${id}/deletion/continue`)
        .set(authHeader(contributor.accessToken))
        .expect(202);
      expect(goesOn.body.data).toMatchObject({ status: 'deleting', deletion: { status: 'running', errorCode: null } });
      await until(() => audited().includes('semantic_model.deleted'));
      expect(audited()).toEqual([
        'semantic_model.deletion_started',
        'semantic_model.deletion_stopped',
        'semantic_model.deletion_continued',
        'semantic_model.deleted',
      ]);
    });

    describe('while ontologies use the model (#746)', () => {
      const id = '123e4567-e89b-12d3-a456-426614174011';
      const ontologies = [
        { id: '123e4567-e89b-12d3-a456-426614174021', name: 'Finanzas' },
        { id: '123e4567-e89b-12d3-a456-426614174022', name: 'Operaciones' },
      ];
      const inUse = {
        code: 'SEMANTIC_MODEL_IN_USE',
        message: 'The semantic model is used by 2 ontologies. Delete them first.',
        details: { ontologies },
      };
      const remove = async () => {
        const contributor = await createMockContributorUser(context);
        context.prismaMock.semanticModel.findUnique.mockResolvedValue(createMockSemanticModel({ id, name: 'In use' }));
        return request(context.app.getHttpServer()).delete(`/api/semantic-models/${id}`).set(authHeader(contributor.accessToken));
      };

      it('answers 409 with the ontologies and deletes nothing', async () => {
        context.prismaMock.ontology.findMany.mockResolvedValue(ontologies);

        const response = await remove();

        expect(response.status).toBe(409);
        expect(response.body).toMatchObject(inUse);
        expect(context.prismaMock.semanticModel.delete).not.toHaveBeenCalled();
        expect(context.prismaMock.auditEvent.create).not.toHaveBeenCalled();
      });
    });

    it('should return 404 for non-existent model', async () => {
      const contributor = await createMockContributorUser(context);

      context.prismaMock.semanticModel.findUnique.mockResolvedValue(null);

      await request(context.app.getHttpServer())
        .delete('/api/semantic-models/123e4567-e89b-12d3-a456-426614174999')
        .set(authHeader(contributor.accessToken))
        .expect(404);
    });
  });

  // ==========================================================================
  // POST /api/semantic-models/validate
  // ==========================================================================

  describe('POST /api/semantic-models/validate', () => {
    it('should return 401 if not authenticated', async () => {
      await request(context.app.getHttpServer())
        .post('/api/semantic-models/validate')
        .send({ model: {} })
        .expect(401);
    });

    it('should return 403 without write permission', async () => {
      const viewer = await createMockViewerUser(context);

      await request(context.app.getHttpServer())
        .post('/api/semantic-models/validate')
        .set(authHeader(viewer.accessToken))
        .send({ model: {} })
        .expect(403);
    });

    it('should return validation result for a valid model', async () => {
      const contributor = await createMockContributorUser(context);

      const validModel = {
        semantic_model: [
          {
            name: 'Test Model',
            description: 'Test',
            datasets: [
              {
                name: 'orders',
                source: 'public.orders',
                fields: [
                  {
                    name: 'id',
                    expression: {
                      dialects: [
                        { dialect: 'ANSI_SQL', expression: 'orders.id' },
                      ],
                    },
                  },
                ],
              },
            ],
            relationships: [],
            metrics: [],
          },
        ],
      };

      const response = await request(context.app.getHttpServer())
        .post('/api/semantic-models/validate')
        .set(authHeader(contributor.accessToken))
        .send({ model: validModel })
        .expect(200);

      expect(response.body.data).toHaveProperty('isValid', true);
      expect(response.body.data).toHaveProperty('fatalIssues');
      expect(Array.isArray(response.body.data.fatalIssues)).toBe(true);
      expect(response.body.data.fatalIssues).toHaveLength(0);
      expect(response.body.data).toHaveProperty('fixedIssues');
      expect(response.body.data).toHaveProperty('warnings');
    });

    it('should return validation errors for invalid model', async () => {
      const contributor = await createMockContributorUser(context);

      const invalidModel = {
        bad: 'data',
      };

      const response = await request(context.app.getHttpServer())
        .post('/api/semantic-models/validate')
        .set(authHeader(contributor.accessToken))
        .send({ model: invalidModel })
        .expect(200);

      expect(response.body.data).toHaveProperty('isValid', false);
      expect(response.body.data).toHaveProperty('fatalIssues');
      expect(Array.isArray(response.body.data.fatalIssues)).toBe(true);
      expect(response.body.data.fatalIssues.length).toBeGreaterThan(0);
    });
  });

  // ==========================================================================
  // GET /api/semantic-models/:id/yaml
  // ==========================================================================

  describe('GET /api/semantic-models/:id/yaml', () => {
    it('should return 200 with YAML string', async () => {
      const contributor = await createMockContributorUser(context);

      const mockModel = createMockSemanticModel({
        id: '123e4567-e89b-12d3-a456-426614174011',
        name: 'Sales Model',
        connectionId: '123e4567-e89b-12d3-a456-426614174001',
        createdByUserId: contributor.id,
        model: {
          semantic_model: [
            {
              name: 'sales',
              datasets: [{ name: 'orders', columns: ['id', 'total'] }],
              relationships: [],
              metrics: [],
            },
          ],
        },
      });

      context.prismaMock.semanticModel.findUnique.mockResolvedValue(mockModel);

      const response = await request(context.app.getHttpServer())
        .get('/api/semantic-models/123e4567-e89b-12d3-a456-426614174011/yaml')
        .set(authHeader(contributor.accessToken))
        .expect(200);

      expect(response.body.data).toHaveProperty('yaml');
      expect(typeof response.body.data.yaml).toBe('string');
      expect(response.body.data.yaml).toContain('semantic_model');
    });

    it('should return 404 for non-existent model', async () => {
      const contributor = await createMockContributorUser(context);

      context.prismaMock.semanticModel.findUnique.mockResolvedValue(null);

      await request(context.app.getHttpServer())
        .get('/api/semantic-models/123e4567-e89b-12d3-a456-426614174999/yaml')
        .set(authHeader(contributor.accessToken))
        .expect(404);
    });
  });

  // ==========================================================================
  // GET /api/semantic-models/:id/export (SMQ.17)
  // ==========================================================================

  describe('GET /api/semantic-models/:id/export', () => {
    const id = '123e4567-e89b-12d3-a456-426614174012';
    const storedModel = () =>
      createMockSemanticModel({
        id,
        name: 'Sales Model',
        connectionId: '123e4567-e89b-12d3-a456-426614174001',
        model: {
          semantic_model: [
            {
              name: 'sales',
              datasets: [
                {
                  name: 'orders',
                  source: 'shop.public.orders',
                  fields: [
                    {
                      name: 'id',
                      label: 'Order id',
                      expression: { dialects: [{ dialect: 'ANSI_SQL', expression: 'id' }] },
                      ai_context: { data_type: 'integer' },
                    },
                  ],
                },
              ],
              metrics: [{ name: 'orders', expression: { dialects: [{ dialect: 'ANSI_SQL', expression: 'COUNT(*)::int' }] } }],
            },
          ],
        },
      });

    it('should return 401 if not authenticated', async () => {
      await request(context.app.getHttpServer()).get(`/api/semantic-models/${id}/export?spec=0.3`).expect(401);
    });

    it('should export the Ossie 0.3 development shape as JSON with headers that say so', async () => {
      const contributor = await createMockContributorUser(context);
      context.prismaMock.semanticModel.findUnique.mockResolvedValue(storedModel());

      const response = await request(context.app.getHttpServer())
        .get(`/api/semantic-models/${id}/export?spec=0.3&format=json`)
        .set(authHeader(contributor.accessToken))
        .expect(200);

      expect(response.headers['content-type']).toContain('application/json');
      expect(response.headers['content-disposition']).toBe('attachment; filename="Sales_Model.ossie-0.3.json"');
      expect(response.headers['x-ossie-spec-version']).toBe('0.3.0.dev0');
      expect(response.headers['x-ossie-spec-status']).toBe('development');
      expect(response.headers['x-ossie-schema-valid']).toBe('true');
      expect(response.headers['x-ossie-lossy-mappings']).toBe('1');
      const doc = JSON.parse(response.text);
      expect(doc.version).toBe('0.3.0.dev0');
      expect(doc).not.toHaveProperty('semantic_model');
      expect(doc.datasets[0].fields[0]).toMatchObject({ name: 'id', display_name: 'Order id', datatype: 'Integer', expression: { sql: 'id' } });
      expect(doc.metrics[0].expression).toEqual({ nonportable_dialects: [{ dialect: 'ANSI_SQL', expression: 'COUNT(*)::int' }] });
    });

    it('should export the stored 0.1.1 shape as YAML by default', async () => {
      const contributor = await createMockContributorUser(context);
      context.prismaMock.semanticModel.findUnique.mockResolvedValue(storedModel());

      const response = await request(context.app.getHttpServer())
        .get(`/api/semantic-models/${id}/export`)
        .set(authHeader(contributor.accessToken))
        .expect(200);

      expect(response.headers['content-type']).toContain('application/yaml');
      expect(response.headers['content-disposition']).toBe('attachment; filename="Sales_Model.yaml"');
      expect(response.headers['x-ossie-spec-version']).toBe('0.1.1');
      expect(response.headers['x-ossie-spec-status']).toBe('released');
      expect(response.headers['x-ossie-lossy-mappings']).toBeUndefined();
      expect(response.text).toContain('semantic_model');
    });

    it('should return 400 for an unknown spec', async () => {
      const contributor = await createMockContributorUser(context);
      context.prismaMock.semanticModel.findUnique.mockResolvedValue(storedModel());

      await request(context.app.getHttpServer())
        .get(`/api/semantic-models/${id}/export?spec=0.2`)
        .set(authHeader(contributor.accessToken))
        .expect(400);
    });

    it('should return 404 for non-existent model', async () => {
      const contributor = await createMockContributorUser(context);
      context.prismaMock.semanticModel.findUnique.mockResolvedValue(null);

      await request(context.app.getHttpServer())
        .get(`/api/semantic-models/${id}/export?spec=0.3`)
        .set(authHeader(contributor.accessToken))
        .expect(404);
    });
  });

  // ==========================================================================
  // POST /api/semantic-models/runs
  // ==========================================================================

  describe('POST /api/semantic-models/runs', () => {
    it('should return 401 if not authenticated', async () => {
      await request(context.app.getHttpServer())
        .post('/api/semantic-models/runs')
        .send({
          connectionId: 'conn-uuid-1',
          databaseName: 'testdb',
          selectedSchemas: ['public'],
          name: 'Test Model',
        })
        .expect(401);
    });

    it('should return 403 without generate permission', async () => {
      const viewer = await createMockViewerUser(context);

      await request(context.app.getHttpServer())
        .post('/api/semantic-models/runs')
        .set(authHeader(viewer.accessToken))
        .send({
          connectionId: 'conn-uuid-1',
          databaseName: 'testdb',
          selectedSchemas: ['public'],
          name: 'Test Model',
        })
        .expect(403);
    });

    it('should return 201 and create a new run', async () => {
      const contributor = await createMockContributorUser(context);

      const mockConnection = createMockConnection({
        id: '123e4567-e89b-12d3-a456-426614174001',
        name: 'Test DB',
        createdByUserId: contributor.id,
        lastTestResult: true,
      });

      const mockRun = createMockSemanticModelRun({
        id: '123e4567-e89b-12d3-a456-426614174021',
        connectionId: mockConnection.id,
        databaseName: 'testdb',
        selectedSchemas: ['public'],
        selectedTables: ['public.users'],
        status: 'pending',
        createdByUserId: contributor.id,
      });

      context.prismaMock.dataConnection.findMany.mockResolvedValue([mockConnection]);
      context.prismaMock.semanticModelRun.findMany.mockResolvedValue([]);
      context.prismaMock.semanticModelRun.create.mockResolvedValue(mockRun);
      context.prismaMock.auditEvent.create.mockResolvedValue({} as any);

      const response = await request(context.app.getHttpServer())
        .post('/api/semantic-models/runs')
        .set(authHeader(contributor.accessToken))
        .send({
          connectionId: '123e4567-e89b-12d3-a456-426614174001',
          databaseName: 'testdb',
          selectedSchemas: ['public'],
          selectedTables: ['public.users'],
          name: 'Test Semantic Model',
        })
        .expect(201);

      expect(response.body.data).toHaveProperty('id', '123e4567-e89b-12d3-a456-426614174021');
      expect(response.body.data).toHaveProperty('status', 'pending');
      expect(context.prismaMock.semanticModelRun.create).toHaveBeenCalled();

      // Verify createdByUserId is passed (system-level resource)
      expect(context.prismaMock.semanticModelRun.create).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({
            createdByUserId: contributor.id,
          }),
        }),
      );

      // Verify ownerId is NOT used (regression guard)
      expect(context.prismaMock.semanticModelRun.create).not.toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({
            ownerId: expect.anything(),
          }),
        }),
      );
    });

    it('should return 400 for validation errors (missing connectionId)', async () => {
      const contributor = await createMockContributorUser(context);

      await request(context.app.getHttpServer())
        .post('/api/semantic-models/runs')
        .set(authHeader(contributor.accessToken))
        .send({
          // Missing connectionId
          databaseName: 'testdb',
          selectedSchemas: ['public'],
          name: 'Test Model',
        })
        .expect(400);
    });

    it('should return 400 for validation errors (missing databaseName)', async () => {
      const contributor = await createMockContributorUser(context);

      await request(context.app.getHttpServer())
        .post('/api/semantic-models/runs')
        .set(authHeader(contributor.accessToken))
        .send({
          connectionId: '123e4567-e89b-12d3-a456-426614174001',
          // Missing databaseName
          selectedSchemas: ['public'],
          name: 'Test Model',
        })
        .expect(400);
    });

    it('should return 404 if connection doesn\'t exist', async () => {
      const contributor = await createMockContributorUser(context);

      context.prismaMock.dataConnection.findMany.mockResolvedValue([]);

      await request(context.app.getHttpServer())
        .post('/api/semantic-models/runs')
        .set(authHeader(contributor.accessToken))
        .send({
          connectionId: '123e4567-e89b-12d3-a456-426614174999',
          databaseName: 'testdb',
          selectedSchemas: ['public'],
          selectedTables: ['public.users'],
          name: 'Test Model',
        })
        .expect(404);
    });
  });

  describe('GET /api/semantic-models/:id lastRun (SMQ.2)', () => {
    it('should return outcome and failed tables of the newest run', async () => {
      const contributor = await createMockContributorUser(context);
      const mockConnection = createMockConnection({ id: '123e4567-e89b-12d3-a456-426614174001', createdByUserId: contributor.id });
      const mockModel = createMockSemanticModel({
        id: '123e4567-e89b-12d3-a456-426614174011',
        connectionId: mockConnection.id,
        createdByUserId: contributor.id,
      });
      context.prismaMock.semanticModel.findUnique.mockResolvedValue({ ...mockModel, connection: mockConnection });
      const failed = [{ table: 'public.orders', reasonCode: 'llm_error', message: 'timeout' }];
      context.prismaMock.semanticModelRun.findFirst.mockResolvedValue({
        id: '123e4567-e89b-12d3-a456-426614174021',
        report: { version: 1, outcome: 'completed_with_warnings', datasets: { selected: 2, generated: 1, failed } },
      } as any);

      const response = await request(context.app.getHttpServer())
        .get('/api/semantic-models/123e4567-e89b-12d3-a456-426614174011')
        .set(authHeader(contributor.accessToken))
        .expect(200);

      expect(context.prismaMock.semanticModelRun.findFirst).toHaveBeenCalledWith(
        expect.objectContaining({ where: { semanticModelId: '123e4567-e89b-12d3-a456-426614174011' }, orderBy: { createdAt: 'desc' } }),
      );
      expect(response.body.data.lastRun).toEqual({
        id: '123e4567-e89b-12d3-a456-426614174021',
        outcome: 'completed_with_warnings',
        failedTables: failed,
      });
    });

    it('should return a null outcome for a run without a report', async () => {
      const contributor = await createMockContributorUser(context);
      const mockModel = createMockSemanticModel({ id: '123e4567-e89b-12d3-a456-426614174011', createdByUserId: contributor.id });
      context.prismaMock.semanticModel.findUnique.mockResolvedValue({ ...mockModel, connection: null });
      context.prismaMock.semanticModelRun.findFirst.mockResolvedValue({ id: 'run-old', report: null } as any);

      const response = await request(context.app.getHttpServer())
        .get('/api/semantic-models/123e4567-e89b-12d3-a456-426614174011')
        .set(authHeader(contributor.accessToken))
        .expect(200);

      expect(response.body.data.lastRun).toEqual({ id: 'run-old', outcome: null, failedTables: [] });
    });
  });

  // ==========================================================================
  // GET /api/semantic-models/runs/:runId
  // ==========================================================================

  describe('GET /api/semantic-models/runs/:runId', () => {
    beforeEach(() => {
      // The names of the run's connections (#646)
      context.prismaMock.dataConnection.findMany.mockResolvedValue([]);
    });

    it('should return 200 with run status', async () => {
      const contributor = await createMockContributorUser(context);

      const mockRun = createMockSemanticModelRun({
        id: '123e4567-e89b-12d3-a456-426614174021',
        connectionId: '123e4567-e89b-12d3-a456-426614174001',
        databaseName: 'testdb',
        status: 'pending',
        createdByUserId: contributor.id,
      });

      context.prismaMock.semanticModelRun.findUnique.mockResolvedValue(mockRun);

      const response = await request(context.app.getHttpServer())
        .get('/api/semantic-models/runs/123e4567-e89b-12d3-a456-426614174021')
        .set(authHeader(contributor.accessToken))
        .expect(200);

      expect(response.body.data).toHaveProperty('id', '123e4567-e89b-12d3-a456-426614174021');
      expect(response.body.data).toHaveProperty('status', 'pending');
    });

    it('should return the run report (SMQ.2)', async () => {
      const contributor = await createMockContributorUser(context);
      const report = {
        version: 1,
        outcome: 'completed_with_warnings',
        datasets: { selected: 2, generated: 1, failed: [{ table: 'public.orders', reasonCode: 'invalid_response', message: 'x' }] },
        relationships: { kept: 0, rejected: 0 },
        metrics: { kept: 0, rejected: 0 },
        validation: { fatal: [], warnings: [], autoFixes: [] },
        review: { ran: true, findings: [] },
        phases: [],
      };
      context.prismaMock.semanticModelRun.findUnique.mockResolvedValue(
        { ...createMockSemanticModelRun({ connectionId: '123e4567-e89b-12d3-a456-426614174001', id: '123e4567-e89b-12d3-a456-426614174021', status: 'completed', createdByUserId: contributor.id }), report },
      );

      const response = await request(context.app.getHttpServer())
        .get('/api/semantic-models/runs/123e4567-e89b-12d3-a456-426614174021')
        .set(authHeader(contributor.accessToken))
        .expect(200);

      expect(response.body.data.report).toEqual(report);
    });

    it('should return report null for a run recorded before reports existed', async () => {
      const contributor = await createMockContributorUser(context);
      const run: any = createMockSemanticModelRun({ id: '123e4567-e89b-12d3-a456-426614174021', status: 'completed', createdByUserId: contributor.id });
      delete run.report;
      context.prismaMock.semanticModelRun.findUnique.mockResolvedValue(run);

      const response = await request(context.app.getHttpServer())
        .get('/api/semantic-models/runs/123e4567-e89b-12d3-a456-426614174021')
        .set(authHeader(contributor.accessToken))
        .expect(200);

      expect(response.body.data).toHaveProperty('report', null);
    });

    it('should return 404 for non-existent run', async () => {
      const contributor = await createMockContributorUser(context);

      context.prismaMock.semanticModelRun.findUnique.mockResolvedValue(null);

      await request(context.app.getHttpServer())
        .get('/api/semantic-models/runs/123e4567-e89b-12d3-a456-426614174999')
        .set(authHeader(contributor.accessToken))
        .expect(404);
    });
  });

  // ==========================================================================
  // POST /api/semantic-models/runs/:runId/cancel
  // ==========================================================================

  describe('POST /api/semantic-models/runs/:runId/cancel', () => {
    it('should return 202 and cancel a running run', async () => {
      const contributor = await createMockContributorUser(context);

      const mockRun = createMockSemanticModelRun({
        id: '123e4567-e89b-12d3-a456-426614174021',
        connectionId: '123e4567-e89b-12d3-a456-426614174001',
        status: 'executing',
        createdByUserId: contributor.id,
      });

      const cancelledRun = {
        ...mockRun,
        status: 'cancelled',
      };

      context.prismaMock.semanticModelRun.findUnique.mockResolvedValue(mockRun);
      context.prismaMock.semanticModelRun.update.mockImplementation(async () => {
        context.prismaMock.semanticModelRun.findUnique.mockResolvedValue(cancelledRun);
        return cancelledRun;
      });
      context.prismaMock.auditEvent.create.mockResolvedValue({} as any);

      const response = await request(context.app.getHttpServer())
        .post('/api/semantic-models/runs/123e4567-e89b-12d3-a456-426614174021/cancel')
        .set(authHeader(contributor.accessToken))
        .expect(202);

      expect(response.body.data).toHaveProperty('status', 'cancelled');
    });

    it('should return 409 for already completed run and change nothing', async () => {
      const contributor = await createMockContributorUser(context);

      const mockRun = createMockSemanticModelRun({
        id: '123e4567-e89b-12d3-a456-426614174021',
        connectionId: '123e4567-e89b-12d3-a456-426614174001',
        status: 'completed',
        createdByUserId: contributor.id,
      });

      context.prismaMock.semanticModelRun.findUnique.mockResolvedValue(mockRun);
      // No live run meets the condition of the write
      context.prismaMock.semanticModelRun.update.mockRejectedValue(
        new Prisma.PrismaClientKnownRequestError('No record found', { code: 'P2025', clientVersion: 'test' }),
      );

      const response = await request(context.app.getHttpServer())
        .post('/api/semantic-models/runs/123e4567-e89b-12d3-a456-426614174021/cancel')
        .set(authHeader(contributor.accessToken))
        .expect(409);
      expect(response.body.code).toBe('RUN_ENDED');
      expect(context.prismaMock.auditEvent.create).not.toHaveBeenCalled();
    });
  });

  // ==========================================================================
  // GET /api/llm/providers
  // ==========================================================================

  describe('GET /api/llm/providers', () => {
    it('should return available providers based on config', async () => {
      const contributor = await createMockContributorUser(context);

      const response = await request(context.app.getHttpServer())
        .get('/api/llm/providers')
        .set(authHeader(contributor.accessToken))
        .expect(200);

      expect(response.body.data).toHaveProperty('providers');
      expect(Array.isArray(response.body.data.providers)).toBe(true);
    });

    it('should return 200 for viewer with llm_providers:read permission', async () => {
      const viewer = await createMockViewerUser(context);

      const response = await request(context.app.getHttpServer())
        .get('/api/llm/providers')
        .set(authHeader(viewer.accessToken))
        .expect(200);

      expect(response.body.data).toHaveProperty('providers');
    });
  });
});
