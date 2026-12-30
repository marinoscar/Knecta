import request from 'supertest';
import { Prisma } from '@prisma/client';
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
  createMockOntology,
  createMockSemanticModel,
} from './fixtures/test-data.factory';
import { randomBytes } from 'crypto';
import { OntologiesService } from '../src/ontologies/ontologies.service';
import { NeoOntologyService } from '../src/ontologies/neo-ontology.service';
import { JoinPathResolverService } from '../src/ontologies/join-paths/join-path-resolver.service';
import { ValueIndexService } from '../src/ontologies/value-index/value-index.service';

/**
 * A create, a rebuild and a retry answer at once and build in the background
 * (#535, #696). The audit event is a build's last write.
 */
async function waitForBuild(context: TestContext): Promise<void> {
  const running: Set<string> = (context.module.get(OntologiesService) as any).runningBuilds;
  for (let i = 0; i < 200 && running.size > 0; i++) await new Promise((resolve) => setTimeout(resolve, 10));
  expect(running.size).toBe(0);
}

import { OntologyDeletionService } from '../src/ontologies/deletion/ontology-deletion.service';

describe('Ontologies (Integration)', () => {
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
    // Every build holds its claim (#772)
    context.prismaMock.ontologyBuild.updateMany.mockResolvedValue({ count: 1 });
  });

  // ==========================================================================
  // GET /api/ontologies
  // ==========================================================================

  describe('GET /api/ontologies', () => {
    it('should return 401 if not authenticated', async () => {
      await request(context.app.getHttpServer())
        .get('/api/ontologies')
        .expect(401);
    });

    it('should return empty list when no ontologies', async () => {
      const contributor = await createMockContributorUser(context);

      context.prismaMock.ontology.findMany.mockResolvedValue([]);
      context.prismaMock.ontology.count.mockResolvedValue(0);

      const response = await request(context.app.getHttpServer())
        .get('/api/ontologies')
        .set(authHeader(contributor.accessToken))
        .expect(200);

      expect(response.body.data.items).toEqual([]);
      expect(response.body.data.total).toBe(0);
      expect(response.body.data).toHaveProperty('page');
      expect(response.body.data).toHaveProperty('pageSize');
      expect(response.body.data).toHaveProperty('totalPages');
    });

    it('should return paginated ontologies', async () => {
      const contributor = await createMockContributorUser(context);

      const mockSemanticModel = createMockSemanticModel({
        id: '11111111-1111-1111-1111-111111111111',
        name: 'Test Model',
        connectionId: '33333333-3333-3333-3333-333333333333',
        createdByUserId: contributor.id,
      });

      const mockOntologies = [
        createMockOntology({
          id: '44444444-4444-4444-4444-444444444444',
          name: 'Ontology 1',
          semanticModelId: mockSemanticModel.id,
          createdByUserId: contributor.id,
        }),
        createMockOntology({
          id: '55555555-5555-5555-5555-555555555555',
          name: 'Ontology 2',
          semanticModelId: mockSemanticModel.id,
          createdByUserId: contributor.id,
        }),
      ];

      // Include semantic model in response
      const ontologiesWithModel = mockOntologies.map((ont) => ({
        ...ont,
        semanticModel: {
          name: mockSemanticModel.name,
          status: mockSemanticModel.status,
        },
      }));

      context.prismaMock.ontology.findMany.mockResolvedValue(
        ontologiesWithModel,
      );
      context.prismaMock.ontology.count.mockResolvedValue(2);

      const response = await request(context.app.getHttpServer())
        .get('/api/ontologies')
        .set(authHeader(contributor.accessToken))
        .expect(200);

      expect(response.body.data.items).toHaveLength(2);
      expect(response.body.data.total).toBe(2);
      expect(response.body.data.items[0]).toHaveProperty('status');
      expect(response.body.data.items[0]).toHaveProperty('semanticModel');
      expect(response.body.data.items[0].semanticModel).toHaveProperty('name');
      expect(response.body.data.items[0].semanticModel).toHaveProperty(
        'status',
      );
    });

    it('should filter by status', async () => {
      const contributor = await createMockContributorUser(context);

      const mockOntologies = [
        createMockOntology({
          id: '44444444-4444-4444-4444-444444444444',
          name: 'Ready Ontology',
          semanticModelId: '11111111-1111-1111-1111-111111111111',
          status: 'ready',
          createdByUserId: contributor.id,
        }),
      ];

      context.prismaMock.ontology.findMany.mockResolvedValue(mockOntologies);
      context.prismaMock.ontology.count.mockResolvedValue(1);

      await request(context.app.getHttpServer())
        .get('/api/ontologies?status=ready')
        .set(authHeader(contributor.accessToken))
        .expect(200);

      // Verify the mock was called with status filter
      expect(context.prismaMock.ontology.findMany).toHaveBeenCalledWith(
        expect.objectContaining({
          where: { AND: [{ status: 'ready' }, expect.anything()] },
        }),
      );
    });

    it('should search by name', async () => {
      const contributor = await createMockContributorUser(context);

      const mockOntologies = [
        createMockOntology({
          id: '44444444-4444-4444-4444-444444444444',
          name: 'Sales Ontology',
          semanticModelId: '11111111-1111-1111-1111-111111111111',
          createdByUserId: contributor.id,
        }),
      ];

      context.prismaMock.ontology.findMany.mockResolvedValue(mockOntologies);
      context.prismaMock.ontology.count.mockResolvedValue(1);

      await request(context.app.getHttpServer())
        .get('/api/ontologies?search=Sales')
        .set(authHeader(contributor.accessToken))
        .expect(200);

      // Verify the mock was called with search filter (OR condition for name and description)
      expect(context.prismaMock.ontology.findMany).toHaveBeenCalledWith(
        expect.objectContaining({
          where: {
            AND: [
              {
                OR: expect.arrayContaining([
                  expect.objectContaining({
                    name: expect.objectContaining({
                      contains: 'Sales',
                    }),
                  }),
                ]),
              },
              expect.anything(),
            ],
          },
        }),
      );
    });


    it('marks an ontology a benchmark suite owns with benchmarkSuiteKey (BM.29, #300)', async () => {
      const contributor = await createMockContributorUser(context);
      const base = { semanticModelId: '66666666-6666-4666-8666-666666666666', semanticModel: { name: 'M', status: 'ready' } };
      context.prismaMock.ontology.findMany.mockResolvedValue([
        {
          ...createMockOntology({ id: '55555555-5555-5555-5555-555555555551', name: 'Fixture gold' }),
          ...base,
          benchmarkSuiteInstalls: [{ suiteKey: 'knecta-fixture' }],
          benchmarkGeneratedInstalls: [],
        },
        {
          ...createMockOntology({ id: '55555555-5555-5555-5555-555555555552', name: 'Fixture generated' }),
          ...base,
          benchmarkSuiteInstalls: [],
          benchmarkGeneratedInstalls: [{ suiteKey: 'bird-minidev' }],
        },
        {
          ...createMockOntology({ id: '55555555-5555-5555-5555-555555555553', name: 'Sales' }),
          ...base,
          benchmarkSuiteInstalls: [],
          benchmarkGeneratedInstalls: [],
        },
      ]);
      context.prismaMock.ontology.count.mockResolvedValue(3);

      const response = await request(context.app.getHttpServer())
        .get('/api/ontologies')
        .set(authHeader(contributor.accessToken))
        .expect(200);

      expect(response.body.data.items.map((o: any) => o.benchmarkSuiteKey)).toEqual(['knecta-fixture', 'bird-minidev', null]);
      // Read-only: the list loads the suite installs' keys and nothing else of them.
      expect(context.prismaMock.ontology.findMany).toHaveBeenCalledWith(
        expect.objectContaining({
          include: expect.objectContaining({
            benchmarkSuiteInstalls: { select: { suiteKey: true }, take: 1 },
            benchmarkGeneratedInstalls: { select: { suiteKey: true }, take: 1 },
          }),
        }),
      );
    });
  });

  // ==========================================================================
  // GET /api/ontologies/:id
  // ==========================================================================

  describe('GET /api/ontologies/:id', () => {
    it('should return 401 if not authenticated', async () => {
      await request(context.app.getHttpServer())
        .get('/api/ontologies/123e4567-e89b-12d3-a456-426614174001')
        .expect(401);
    });

    it('should return 404 for non-existent ontology', async () => {
      const contributor = await createMockContributorUser(context);

      context.prismaMock.ontology.findUnique.mockResolvedValue(null);

      await request(context.app.getHttpServer())
        .get('/api/ontologies/123e4567-e89b-12d3-a456-426614174999')
        .set(authHeader(contributor.accessToken))
        .expect(404);
    });

    it('should return ontology details', async () => {
      const contributor = await createMockContributorUser(context);

      const mockSemanticModel = createMockSemanticModel({
        id: '11111111-1111-1111-1111-111111111111',
        name: 'Test Model',
        connectionId: '33333333-3333-3333-3333-333333333333',
        createdByUserId: contributor.id,
      });

      const mockOntology = createMockOntology({
        id: '123e4567-e89b-12d3-a456-426614174001',
        name: 'Test Ontology',
        description: 'Test description',
        semanticModelId: mockSemanticModel.id,
        createdByUserId: contributor.id,
      });

      // Include semantic model in response
      const ontologyWithModel = {
        ...mockOntology,
        semanticModel: {
          name: mockSemanticModel.name,
          status: mockSemanticModel.status,
        },
      };

      context.prismaMock.ontology.findUnique.mockResolvedValue(
        ontologyWithModel,
      );

      const response = await request(context.app.getHttpServer())
        .get('/api/ontologies/123e4567-e89b-12d3-a456-426614174001')
        .set(authHeader(contributor.accessToken))
        .expect(200);

      expect(response.body.data).toHaveProperty(
        'id',
        '123e4567-e89b-12d3-a456-426614174001',
      );
      expect(response.body.data).toHaveProperty('name', 'Test Ontology');
      expect(response.body.data).toHaveProperty('description');
      expect(response.body.data).toHaveProperty('status');
      expect(response.body.data).toHaveProperty('nodeCount');
      expect(response.body.data).toHaveProperty('relationshipCount');
      expect(response.body.data.semanticModel).toEqual({
        id: mockSemanticModel.id,
        name: mockSemanticModel.name,
        status: mockSemanticModel.status,
      });
    });

  });

  // ==========================================================================
  // POST /api/ontologies
  // ==========================================================================

  describe('POST /api/ontologies', () => {
    it('should return 401 if not authenticated', async () => {
      await request(context.app.getHttpServer())
        .post('/api/ontologies')
        .send({
          name: 'Test Ontology',
          semanticModelId: '11111111-1111-1111-1111-111111111111',
        })
        .expect(401);
    });

    it('should return 403 for viewer without write permission', async () => {
      const viewer = await createMockViewerUser(context);

      await request(context.app.getHttpServer())
        .post('/api/ontologies')
        .set(authHeader(viewer.accessToken))
        .send({
          name: 'Test Ontology',
          semanticModelId: '11111111-1111-1111-1111-111111111111',
        })
        .expect(403);
    });

    it('should return 400 if semantic model not found', async () => {
      const contributor = await createMockContributorUser(context);

      context.prismaMock.semanticModel.findUnique.mockResolvedValue(null);

      await request(context.app.getHttpServer())
        .post('/api/ontologies')
        .set(authHeader(contributor.accessToken))
        .send({
          name: 'Test Ontology',
          semanticModelId: '123e4567-e89b-12d3-a456-426614174999',
        })
        .expect(404);
      expect(context.prismaMock.ontology.create).not.toHaveBeenCalled();
    });

    it('should return 400 if semantic model not ready', async () => {
      const contributor = await createMockContributorUser(context);

      const mockSemanticModel = createMockSemanticModel({
        id: '11111111-1111-1111-1111-111111111111',
        name: 'Test Model',
        connectionId: '33333333-3333-3333-3333-333333333333',
        status: 'generating', // Not ready
        createdByUserId: contributor.id,
      });

      context.prismaMock.semanticModel.findUnique.mockResolvedValue(
        mockSemanticModel,
      );

      await request(context.app.getHttpServer())
        .post('/api/ontologies')
        .set(authHeader(contributor.accessToken))
        .send({
          name: 'Test Ontology',
          semanticModelId: '11111111-1111-1111-1111-111111111111',
        })
        .expect(400);
      expect(context.prismaMock.ontology.create).not.toHaveBeenCalled();
    });

    it('answers 404 when the semantic model is deleted while the ontology is created (#746)', async () => {
      const contributor = await createMockContributorUser(context);
      const model = createMockSemanticModel({ status: 'ready', model: { semantic_model: [{ name: 'm', datasets: [] }] } });
      context.prismaMock.semanticModel.findUnique.mockResolvedValueOnce({ ...model, sources: [] }).mockResolvedValue(null);
      context.prismaMock.ontology.create.mockRejectedValue(
        new Prisma.PrismaClientKnownRequestError('fk', { code: 'P2003', clientVersion: 'x' }),
      );

      const response = await request(context.app.getHttpServer())
        .post('/api/ontologies')
        .set(authHeader(contributor.accessToken))
        .send({ name: 'Operaciones', semanticModelId: model.id });

      expect(response.status).toBe(404);
    });

    it('should create ontology successfully', async () => {
      const contributor = await createMockContributorUser(context);

      const mockSemanticModel = createMockSemanticModel({
        id: '11111111-1111-1111-1111-111111111111',
        name: 'Test Model',
        connectionId: '33333333-3333-3333-3333-333333333333',
        status: 'ready',
        createdByUserId: contributor.id,
        model: {
          semantic_model: [
            {
              name: 'Test',
              datasets: [
                {
                  name: 'users',
                  source: 'db.public.users',
                  description: 'User table',
                  fields: [
                    {
                      name: 'id',
                      expression: {
                        dialects: [{ dialect: 'ANSI_SQL', expression: 'id' }],
                      },
                    },
                  ],
                },
              ],
              relationships: [],
            },
          ],
        },
      });

      const mockOntology = createMockOntology({
        id: '44444444-4444-4444-4444-444444444444',
        name: 'Test Ontology',
        description: 'Test description',
        semanticModelId: mockSemanticModel.id,
        status: 'ready',
        nodeCount: 25,
        relationshipCount: 30,
        createdByUserId: contributor.id,
      });

      const ontologyWithModel = {
        ...mockOntology,
        semanticModel: {
          name: mockSemanticModel.name,
          status: mockSemanticModel.status,
        },
      };

      context.prismaMock.semanticModel.findUnique.mockResolvedValue(
        mockSemanticModel,
      );

      // First create call returns with status 'creating'
      context.prismaMock.ontology.create.mockResolvedValue({
        ...mockOntology,
        status: 'creating',
        nodeCount: null,
        relationshipCount: null,
      } as any);

      context.prismaMock.ontology.findUnique.mockResolvedValue({ status: 'creating' } as any);
      // Update call returns with status 'ready' and counts
      context.prismaMock.ontology.update.mockResolvedValue(
        ontologyWithModel as any,
      );

      context.prismaMock.auditEvent.create.mockResolvedValue({} as any);

      // Mock NeoOntologyService.loadGraph
      const mockNeoOntologyService =
        context.module.get(NeoOntologyService) as any;
      if (mockNeoOntologyService && mockNeoOntologyService.loadGraph) {
        mockNeoOntologyService.loadGraph.mockResolvedValue({
          nodeCount: 25,
          relationshipCount: 30,
        });
      }

      const response = await request(context.app.getHttpServer())
        .post('/api/ontologies')
        .set(authHeader(contributor.accessToken))
        .send({
          name: 'Test Ontology',
          description: 'Test description',
          semanticModelId: '11111111-1111-1111-1111-111111111111',
        })
        .expect(201);

      expect(response.body.data).toHaveProperty('id');
      expect(response.body.data).toHaveProperty('name', 'Test Ontology');
      // The request answers before the build: the row is still `creating`.
      expect(response.body.data).toHaveProperty('status', 'creating');
      expect(response.body.data.nodeCount).toBeNull();
      expect(context.prismaMock.ontology.create).toHaveBeenCalled();

      await waitForBuild(context);
      expect(context.prismaMock.ontology.update).toHaveBeenCalledWith(
        expect.objectContaining({
          where: { id: mockOntology.id },
          data: expect.objectContaining({ status: 'ready', nodeCount: 25, relationshipCount: 30 }),
        }),
      );

      // Verify createdByUserId is passed (system-level resource)
      expect(context.prismaMock.ontology.create).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({
            createdByUserId: contributor.id,
          }),
        }),
      );

      // Verify ownerId is NOT used (regression guard)
      expect(context.prismaMock.ontology.create).not.toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({
            ownerId: expect.anything(),
          }),
        }),
      );
    });

    it('answers 201 while the graph is still being built (#535)', async () => {
      const contributor = await createMockContributorUser(context);
      const semanticModelId = '11111111-1111-1111-1111-111111111111';
      const row = createMockOntology({
        id: '44444444-4444-4444-4444-444444444444',
        name: 'Ventas de María Fernández',
        semanticModelId,
        status: 'creating',
        createdByUserId: contributor.id,
      });
      context.prismaMock.semanticModel.findUnique.mockResolvedValue(
        createMockSemanticModel({
          id: semanticModelId,
          status: 'ready',
          createdByUserId: contributor.id,
          model: { semantic_model: [{ name: 'Test', datasets: [], relationships: [] }] },
        }),
      );
      context.prismaMock.ontology.findUnique.mockResolvedValue({ status: 'creating' } as any);
      context.prismaMock.ontology.create.mockResolvedValue(row as any);
      context.prismaMock.ontology.update.mockResolvedValue({ ...row, status: 'ready' } as any);
      context.prismaMock.auditEvent.create.mockResolvedValue({} as any);
      let release!: (counts: { nodeCount: number; relationshipCount: number }) => void;
      const loadGraph = (context.module.get(NeoOntologyService) as any).loadGraph;
      loadGraph.mockReturnValueOnce(new Promise((resolve) => (release = resolve)));

      const response = await request(context.app.getHttpServer())
        .post('/api/ontologies')
        .set(authHeader(contributor.accessToken))
        .send({ name: row.name, semanticModelId })
        .expect(201);

      expect(response.body.data).toHaveProperty('status', 'creating');
      expect(context.prismaMock.ontology.update).not.toHaveBeenCalled();

      release({ nodeCount: 1, relationshipCount: 0 });
      await waitForBuild(context);
      expect(context.prismaMock.ontology.update).toHaveBeenCalledWith(
        expect.objectContaining({ data: expect.objectContaining({ status: 'ready' }) }),
      );
    });

    it('should handle Neo4j failure gracefully', async () => {
      const contributor = await createMockContributorUser(context);

      const mockSemanticModel = createMockSemanticModel({
        id: '11111111-1111-1111-1111-111111111111',
        name: 'Test Model',
        connectionId: '33333333-3333-3333-3333-333333333333',
        status: 'ready',
        createdByUserId: contributor.id,
        model: {
          semantic_model: [
            {
              name: 'Test',
              datasets: [],
              relationships: [],
            },
          ],
        },
      });

      const mockOntology = createMockOntology({
        id: '44444444-4444-4444-4444-444444444444',
        name: 'Test Ontology',
        semanticModelId: mockSemanticModel.id,
        status: 'failed',
        errorMessage: 'Neo4j connection failed',
        nodeCount: null,
        relationshipCount: null,
        createdByUserId: contributor.id,
      });

      context.prismaMock.semanticModel.findUnique.mockResolvedValue(
        mockSemanticModel,
      );

      // First create call returns with status 'creating'
      context.prismaMock.ontology.create.mockResolvedValue({
        ...mockOntology,
        status: 'creating',
        errorMessage: null,
      } as any);

      context.prismaMock.ontology.findUnique.mockResolvedValue({ status: 'creating' } as any);
      // Update call returns with status 'failed'
      context.prismaMock.ontology.update.mockResolvedValue(mockOntology as any);

      context.prismaMock.auditEvent.create.mockResolvedValue({} as any);

      // Mock NeoOntologyService.loadGraph to throw error
      const mockNeoOntologyService =
        context.module.get(NeoOntologyService) as any;
      if (mockNeoOntologyService && mockNeoOntologyService.loadGraph) {
        mockNeoOntologyService.loadGraph.mockRejectedValue(
          new Error('Neo4j connection failed'),
        );
      }

      const response = await request(context.app.getHttpServer())
        .post('/api/ontologies')
        .set(authHeader(contributor.accessToken))
        .send({
          name: 'Test Ontology',
          semanticModelId: '11111111-1111-1111-1111-111111111111',
        })
        .expect(201);

      expect(response.body.data).toHaveProperty('status', 'creating');
      expect(response.body.data.nodeCount).toBeNull();
      expect(response.body.data.relationshipCount).toBeNull();

      // The background build records the failure on the row.
      await waitForBuild(context);
      expect(context.prismaMock.ontology.update).toHaveBeenCalledWith(
        expect.objectContaining({
          where: { id: mockOntology.id },
          data: { status: 'failed', errorMessage: 'Neo4j connection failed' },
        }),
      );
    });
  });

  // ==========================================================================
  // DELETE /api/ontologies/:id
  // ==========================================================================

  describe('DELETE /api/ontologies/:id', () => {
    it('should return 401 if not authenticated', async () => {
      await request(context.app.getHttpServer())
        .delete('/api/ontologies/123e4567-e89b-12d3-a456-426614174001')
        .expect(401);
    });

    it('should return 403 for viewer without delete permission', async () => {
      const viewer = await createMockViewerUser(context);

      await request(context.app.getHttpServer())
        .delete('/api/ontologies/123e4567-e89b-12d3-a456-426614174001')
        .set(authHeader(viewer.accessToken))
        .expect(403);
    });

    it('should return 404 for non-existent ontology', async () => {
      const contributor = await createMockContributorUser(context);

      context.prismaMock.ontology.findUnique.mockResolvedValue(null);

      await request(context.app.getHttpServer())
        .delete('/api/ontologies/123e4567-e89b-12d3-a456-426614174999')
        .set(authHeader(contributor.accessToken))
        .expect(404);
    });

    // The five steps, the resume and the races: ontology-deletion.service.spec.ts and the real-database specs
    it('answers 202 with the ontology in "deleting" and its deletion', async () => {
      const contributor = await createMockContributorUser(context);
      const start = jest
        .spyOn(context.module.get(OntologyDeletionService), 'start')
        .mockImplementation(async (_id, _userId, answer) => answer());
      const steps = [{ key: 'take_out_of_use', state: 'running', done: 0, total: null, errorCode: null }];
      context.prismaMock.ontology.findUnique.mockResolvedValue({
        ...createMockOntology({ id: '123e4567-e89b-12d3-a456-426614174001', status: 'deleting' as any }),
        deletion: { status: 'running', steps, errorCode: null, startedAt: new Date(), stoppedAt: null, startedByUser: null },
      });

      for (const send of [
        () => request(context.app.getHttpServer()).delete('/api/ontologies/123e4567-e89b-12d3-a456-426614174001'),
        () => request(context.app.getHttpServer()).post('/api/ontologies/123e4567-e89b-12d3-a456-426614174001/deletion/continue'),
      ]) {
        jest.spyOn(context.module.get(OntologyDeletionService), 'continue').mockImplementation(async (_id, _userId, answer) => answer());
        const response = await send().set(authHeader(contributor.accessToken)).expect(202);
        expect(response.body.data).toMatchObject({
          status: 'deleting',
          deletion: { status: 'running', percent: 0, stepIndex: 1, stepCount: 5, errorCode: null, startedBy: null, stoppedAt: null },
        });
        expect(response.body.data.deletion.steps).toHaveLength(5);
      }
      expect(start).toHaveBeenCalledWith('123e4567-e89b-12d3-a456-426614174001', contributor.id, expect.any(Function));
      jest.restoreAllMocks();
    });

    it('continue: 401, 403 without ontologies:delete, 404 without a deletion', async () => {
      const url = '/api/ontologies/123e4567-e89b-12d3-a456-426614174001/deletion/continue';
      await request(context.app.getHttpServer()).post(url).expect(401);
      const viewer = await createMockViewerUser(context);
      await request(context.app.getHttpServer()).post(url).set(authHeader(viewer.accessToken)).expect(403);
      const contributor = await createMockContributorUser(context);
      context.prismaMock.ontologyDeletion.findUnique.mockResolvedValue(null);
      await request(context.app.getHttpServer()).post(url).set(authHeader(contributor.accessToken)).expect(404);
    });
  });

  // ==========================================================================
  // POST /api/ontologies/:id/rebuild
  // ==========================================================================

  describe('POST /api/ontologies/:id/rebuild', () => {
    const ontologyId = '123e4567-e89b-12d3-a456-426614174001';
    const semanticModelId = '11111111-1111-1111-1111-111111111111';
    const url = `/api/ontologies/${ontologyId}/rebuild`;

    const readyModel = () =>
      createMockSemanticModel({
        id: semanticModelId,
        name: 'Test Model',
        connectionId: '33333333-3333-3333-3333-333333333333',
        status: 'ready',
        model: { semantic_model: [{ name: 'Test', datasets: [{ name: 'users', source: 'db.public.users' }] }] },
      });

    const neo = () => context.module.get(NeoOntologyService) as any;

    beforeEach(() => {
      neo().deleteGraph.mockClear();
      neo().loadGraph.mockClear();
    });

    it('should return 401 if not authenticated', async () => {
      await request(context.app.getHttpServer()).post(url).expect(401);
    });

    it('should return 403 for viewer without write permission', async () => {
      const viewer = await createMockViewerUser(context);
      await request(context.app.getHttpServer()).post(url).set(authHeader(viewer.accessToken)).expect(403);
      expect(neo().deleteGraph).not.toHaveBeenCalled();
    });

    it('should return 404 for non-existent ontology', async () => {
      const contributor = await createMockContributorUser(context);
      context.prismaMock.ontology.findUnique.mockResolvedValue(null);
      await request(context.app.getHttpServer()).post(url).set(authHeader(contributor.accessToken)).expect(404);
    });

    it('should return 400 when the linked semantic model is not ready', async () => {
      const contributor = await createMockContributorUser(context);
      context.prismaMock.ontology.findUnique.mockResolvedValue(
        createMockOntology({ id: ontologyId, semanticModelId, status: 'ready' }),
      );
      context.prismaMock.semanticModel.findUnique.mockResolvedValue({ ...readyModel(), status: 'generating' });

      await request(context.app.getHttpServer()).post(url).set(authHeader(contributor.accessToken)).expect(400);
      expect(context.prismaMock.ontology.updateMany).not.toHaveBeenCalled();
    });

    it('should return 409 when the graph is already being built', async () => {
      const contributor = await createMockContributorUser(context);
      context.prismaMock.ontology.findUnique.mockResolvedValue(
        createMockOntology({ id: ontologyId, semanticModelId, status: 'creating' }),
      );
      context.prismaMock.semanticModel.findUnique.mockResolvedValue(readyModel());

      const response = await request(context.app.getHttpServer()).post(url).set(authHeader(contributor.accessToken)).expect(409);
      expect(response.body.code).toBe('ONTOLOGY_BUILDING');
      expect(neo().deleteGraph).not.toHaveBeenCalled();
    });

    it('should answer 202 at once, then delete and reload the graph, set ready and audit ontology.rebuilt', async () => {
      const contributor = await createMockContributorUser(context);
      const existing = createMockOntology({
        id: ontologyId,
        name: 'Sales',
        semanticModelId,
        status: 'ready',
        nodeCount: 5,
        relationshipCount: 3,
      });
      context.prismaMock.ontology.findUnique.mockResolvedValue(existing);
      context.prismaMock.semanticModel.findUnique.mockResolvedValue(readyModel());
      context.prismaMock.ontology.updateMany.mockResolvedValue({ count: 1 });
      context.prismaMock.ontology.update.mockResolvedValue({
        ...existing,
        status: 'ready',
        nodeCount: 12,
        relationshipCount: 10,
        semanticModel: { name: 'Test Model', status: 'ready' },
      });
      context.prismaMock.auditEvent.create.mockResolvedValue({} as any);
      neo().deleteGraph.mockResolvedValue(undefined);
      neo().loadGraph.mockResolvedValue({ nodeCount: 12, relationshipCount: 10 });

      const response = await request(context.app.getHttpServer())
        .post(url)
        .set(authHeader(contributor.accessToken))
        .expect(202);

      expect(response.body.data).toMatchObject({
        id: ontologyId,
        status: 'creating',
        build: { kind: 'rebuild', status: 'running', percent: 0, stepIndex: 1, stepCount: 5, report: null },
      });
      expect(response.body.data).not.toHaveProperty('business');
      await waitForBuild(context);

      // Claimed atomically, then delete before create
      expect(context.prismaMock.ontology.updateMany).toHaveBeenCalledWith({
        where: { id: ontologyId },
        data: { status: 'creating', errorMessage: null },
      });
      expect(neo().deleteGraph).toHaveBeenCalledWith(ontologyId, { beforeBatch: expect.any(Function), inWrite: expect.any(Function) });
      expect(neo().loadGraph).toHaveBeenCalledWith(ontologyId, readyModel().model, expect.objectContaining({ sources: [] }));
      expect(neo().deleteGraph.mock.invocationCallOrder[0]).toBeLessThan(
        neo().loadGraph.mock.invocationCallOrder[0],
      );

      // Same row is kept (chats and preferences reference it)
      expect(context.prismaMock.ontology.delete).not.toHaveBeenCalled();
      expect(context.prismaMock.ontology.create).not.toHaveBeenCalled();

      expect(context.prismaMock.auditEvent.create).toHaveBeenCalledWith({
        data: expect.objectContaining({
          actorUserId: contributor.id,
          action: 'ontology.rebuilt',
          targetType: 'ontology',
          targetId: ontologyId,
          meta: expect.objectContaining({ status: 'ready', nodeCount: 12, relationshipCount: 10 }),
        }),
      });
    });

    it('should invalidate the cached join topology after rebuild', async () => {
      const contributor = await createMockContributorUser(context);
      const existing = createMockOntology({ id: ontologyId, semanticModelId, status: 'ready' });
      context.prismaMock.ontology.findUnique.mockResolvedValue(existing);
      context.prismaMock.semanticModel.findUnique.mockResolvedValue(readyModel());
      context.prismaMock.ontology.updateMany.mockResolvedValue({ count: 1 });
      context.prismaMock.ontology.update.mockResolvedValue({ ...existing, semanticModel: null });
      context.prismaMock.auditEvent.create.mockResolvedValue({} as any);
      neo().loadGraph.mockResolvedValue({ nodeCount: 1, relationshipCount: 0 });

      const invalidate = jest.spyOn(context.module.get(JoinPathResolverService), 'invalidate');
      try {
        await request(context.app.getHttpServer()).post(url).set(authHeader(contributor.accessToken)).expect(202);
        await waitForBuild(context);
        expect(invalidate).toHaveBeenCalledWith(ontologyId);
        expect(invalidate.mock.invocationCallOrder[0]).toBeGreaterThan(
          neo().loadGraph.mock.invocationCallOrder[0],
        );
      } finally {
        invalidate.mockRestore();
      }
    });

    it('should set failed and still audit when reloading fails', async () => {
      const contributor = await createMockContributorUser(context);
      const existing = createMockOntology({ id: ontologyId, semanticModelId, status: 'ready' });
      context.prismaMock.ontology.findUnique.mockResolvedValue(existing);
      context.prismaMock.semanticModel.findUnique.mockResolvedValue(readyModel());
      context.prismaMock.ontology.updateMany.mockResolvedValue({ count: 1 });
      context.prismaMock.ontology.update.mockResolvedValue({
        ...existing,
        status: 'failed',
        errorMessage: 'Neo4j down',
        semanticModel: { name: 'Test Model', status: 'ready' },
      });
      context.prismaMock.auditEvent.create.mockResolvedValue({} as any);
      neo().deleteGraph.mockResolvedValue(undefined);
      neo().loadGraph.mockRejectedValue(new Error('Neo4j down'));

      await request(context.app.getHttpServer()).post(url).set(authHeader(contributor.accessToken)).expect(202);
      await waitForBuild(context);

      expect(context.prismaMock.ontology.update).toHaveBeenCalledWith(
        expect.objectContaining({ data: { status: 'failed', errorMessage: 'Neo4j down' } }),
      );
      expect(context.prismaMock.auditEvent.create).toHaveBeenCalledWith({
        data: expect.objectContaining({ action: 'ontology.rebuilt', meta: expect.objectContaining({ status: 'failed' }) }),
      });
    });
  });

  describe('POST /api/ontologies/:id/build/retry', () => {
    const ontologyId = '123e4567-e89b-12d3-a456-426614174001';
    const semanticModelId = '11111111-1111-1111-1111-111111111111';
    const url = `/api/ontologies/${ontologyId}/build/retry`;
    const step = (key: string, state: string) => ({ key, state, done: 0, total: 0, errorCode: state === 'failed' ? 'graph_unavailable' : null });
    const steps = (...states: string[]) =>
      ['load_graph', 'embed_graph', 'seed_concepts', 'project_concepts', 'embed_concepts'].map((key, i) => step(key, states[i]));
    const stored = (status: string, build: object | null) => {
      context.prismaMock.ontology.findUnique.mockResolvedValue({
        ...createMockOntology({ id: ontologyId, semanticModelId, status }),
        build: build && { kind: 'create', report: null, startedAt: new Date(), finishedAt: new Date(), ...build },
      });
      context.prismaMock.semanticModel.findUnique.mockResolvedValue(
        createMockSemanticModel({
          id: semanticModelId,
          status: 'ready',
          model: { semantic_model: [{ name: 'Test', datasets: [{ name: 'users', source: 'db.public.users' }] }] },
        }),
      );
      context.prismaMock.auditEvent.create.mockResolvedValue({} as any);
    };
    const post = async (as = createMockContributorUser) =>
      request(context.app.getHttpServer()).post(url).set(authHeader((await as(context)).accessToken));

    it('needs a signed-in user with ontologies:write', async () => {
      await request(context.app.getHttpServer()).post(url).expect(401);
      expect((await post(createMockViewerUser)).status).toBe(403);
    });

    it('404 for an unknown ontology', async () => {
      context.prismaMock.ontology.findUnique.mockResolvedValue(null);
      expect((await post()).status).toBe(404);
    });

    it('202 and still ready when a later step failed', async () => {
      stored('ready', { status: 'partial', steps: steps('done', 'failed', 'done', 'done', 'done') });
      const response = await post();
      await waitForBuild(context);
      expect(response.status).toBe(202);
      expect(response.body.data).toMatchObject({ status: 'ready', build: { kind: 'retry', status: 'running', percent: 80, stepIndex: 2 } });
      expect(context.prismaMock.auditEvent.create).toHaveBeenCalledWith({
        data: expect.objectContaining({ action: 'ontology.build_retried', meta: { step: 'embed_graph', outcome: 'completed' } }),
      });
    });

    it.each([
      ['NOTHING_TO_RETRY', 'ready', { status: 'completed', steps: steps('done', 'done', 'done', 'done', 'done') }],
      ['ONTOLOGY_BUILDING', 'ready', { kind: 'retry', status: 'running', steps: steps('done', 'done', 'running', 'waiting', 'waiting') }],
    ])('409 %s', async (code, status, build) => {
      stored(status, build);
      const response = await post();
      expect(response.status).toBe(409);
      expect(response.body.code).toBe(code);
    });
  });

  // ==========================================================================
  // GET /api/ontologies/:id/graph
  // ==========================================================================

  // ==========================================================================
  // Value index (DA2.14): GET /api/ontologies/:id/values, POST .../values/refresh
  // ==========================================================================

  describe('value index endpoints', () => {
    const ontologyId = '123e4567-e89b-12d3-a456-426614174002';
    const statusUrl = `/api/ontologies/${ontologyId}/values`;
    const refreshUrl = `/api/ontologies/${ontologyId}/values/refresh`;
    const valueIndex = () => context.module.get(ValueIndexService);
    let build: jest.SpyInstance;

    beforeEach(() => {
      build = jest.spyOn(valueIndex(), 'build').mockResolvedValue({ fieldsIndexed: 0, fieldsSkipped: 0, valuesStored: 0, rangesRead: 0, rangesFailed: 0 });
      context.prismaMock.ontologyFieldValueStat.findMany.mockResolvedValue([
        {
          datasetName: 'customers',
          fieldName: 'state',
          indexed: true,
          distinctCount: 3,
          reasonSkipped: null,
          refreshedAt: new Date('2026-12-01T10:00:00Z'),
        },
      ]);
      context.prismaMock.ontologyFieldValue.count.mockResolvedValue(3);
      context.prismaMock.ontologyValueRefresh.updateMany.mockResolvedValue({ count: 1 });
    });

    afterEach(() => build.mockRestore());

    it('GET requires authentication', async () => {
      await request(context.app.getHttpServer()).get(statusUrl).expect(401);
    });

    it('GET returns the status to a viewer (ontologies:read) without any value', async () => {
      const viewer = await createMockViewerUser(context);
      context.prismaMock.ontology.findUnique.mockResolvedValue({ id: ontologyId });
      const response = await request(context.app.getHttpServer())
        .get(statusUrl)
        .set(authHeader(viewer.accessToken))
        .expect(200);
      expect(response.body.data).toMatchObject({
        ontologyId,
        enabled: true,
        state: 'idle',
        fieldsIndexed: 1,
        valuesStored: 3,
        lastRefreshedAt: '2026-12-01T10:00:00.000Z',
      });
      expect(response.body.data.fields[0]).toEqual(
        expect.objectContaining({ dataset: 'customers', field: 'state', indexed: true, distinctCount: 3 }),
      );
      expect(context.prismaMock.ontologyFieldValue.findMany).not.toHaveBeenCalled();
    });

    it('GET says whether the dates of a time field are stored, and shows no date of them (#854)', async () => {
      const viewer = await createMockViewerUser(context);
      context.prismaMock.ontology.findUnique.mockResolvedValue({ id: ontologyId });
      const at = new Date('2026-12-01T10:00:00Z');
      const row = { datasetName: 'orders', indexed: false, distinctCount: null, reasonSkipped: 'time', refreshedAt: at };
      context.prismaMock.ontologyFieldValueStat.findMany.mockResolvedValue([
        { ...row, fieldName: 'order_date', rangeMin: '2024-01-07', rangeMax: '2025-05-31', rangeRefreshedAt: at },
        { ...row, fieldName: 'ship_date', rangeMin: null, rangeMax: null, rangeRefreshedAt: null },
      ]);
      const response = await request(context.app.getHttpServer()).get(statusUrl).set(authHeader(viewer.accessToken)).expect(200);
      expect(response.body.data.fields).toEqual([
        { dataset: 'orders', field: 'order_date', indexed: false, distinctCount: null, reasonSkipped: 'time', refreshedAt: at.toISOString(), hasRange: true, rangeRefreshedAt: at.toISOString() },
        { dataset: 'orders', field: 'ship_date', indexed: false, distinctCount: null, reasonSkipped: 'time', refreshedAt: at.toISOString(), hasRange: false, rangeRefreshedAt: null },
      ]);
      expect(response.text).not.toMatch(/2024-01-07|2025-05-31/);
    });

    it('GET returns 404 for an unknown ontology', async () => {
      const viewer = await createMockViewerUser(context);
      context.prismaMock.ontology.findUnique.mockResolvedValue(null);
      await request(context.app.getHttpServer()).get(statusUrl).set(authHeader(viewer.accessToken)).expect(404);
    });

    it('POST refresh requires ontologies:write', async () => {
      await request(context.app.getHttpServer()).post(refreshUrl).expect(401);
      const viewer = await createMockViewerUser(context);
      await request(context.app.getHttpServer()).post(refreshUrl).set(authHeader(viewer.accessToken)).expect(403);
      expect(build).not.toHaveBeenCalled();
    });

    it('POST refresh starts a background build (202)', async () => {
      const contributor = await createMockContributorUser(context);
      context.prismaMock.ontology.findUnique.mockResolvedValue(createMockOntology({ id: ontologyId, status: 'ready' }));
      const response = await request(context.app.getHttpServer())
        .post(refreshUrl)
        .set(authHeader(contributor.accessToken))
        .expect(202);
      expect(response.body.data.ontologyId).toBe(ontologyId);
      expect(build).toHaveBeenCalledWith(ontologyId, expect.objectContaining({ id: ontologyId }));
    });

    it('POST refresh returns 400 when the ontology is not ready', async () => {
      const contributor = await createMockContributorUser(context);
      context.prismaMock.ontology.findUnique.mockResolvedValue(createMockOntology({ id: ontologyId, status: 'creating' }));
      await request(context.app.getHttpServer()).post(refreshUrl).set(authHeader(contributor.accessToken)).expect(400);
      expect(build).not.toHaveBeenCalled();
    });

    it('POST refresh returns 400 when the value index is switched off', async () => {
      const admin = await createMockAdminUser(context);
      context.prismaMock.ontology.findUnique.mockResolvedValue(createMockOntology({ id: ontologyId, status: 'ready' }));
      jest.spyOn(valueIndex(), 'getSettings').mockResolvedValueOnce({
        enabled: false,
        maxValuesPerField: 1000,
        maxFieldsPerOntology: 200,
        denyPatterns: [],
      });
      await request(context.app.getHttpServer()).post(refreshUrl).set(authHeader(admin.accessToken)).expect(400);
      expect(build).not.toHaveBeenCalled();
    });
  });

  describe('GET /api/ontologies/:id/graph', () => {
    it('should return 401 if not authenticated', async () => {
      await request(context.app.getHttpServer())
        .get('/api/ontologies/123e4567-e89b-12d3-a456-426614174001/graph')
        .expect(401);
    });

    it('should return graph data for ready ontology', async () => {
      const contributor = await createMockContributorUser(context);

      const mockOntology = createMockOntology({
        id: '123e4567-e89b-12d3-a456-426614174001',
        name: 'Test Ontology',
        semanticModelId: '11111111-1111-1111-1111-111111111111',
        status: 'ready',
        createdByUserId: contributor.id,
      });

      const mockGraph = {
        nodes: [
          {
            id: '1',
            label: 'Dataset',
            name: 'users',
            properties: { source: 'db.public.users' },
          },
          {
            id: '2',
            label: 'Field',
            name: 'id',
            properties: { expression: 'id' },
          },
        ],
        edges: [
          {
            id: '3',
            source: '1',
            target: '2',
            type: 'HAS_FIELD',
            properties: {},
          },
        ],
      };

      context.prismaMock.ontology.findUnique.mockResolvedValue(mockOntology);

      // Mock NeoOntologyService.getGraph
      const mockNeoOntologyService =
        context.module.get(NeoOntologyService) as any;
      if (mockNeoOntologyService && mockNeoOntologyService.getGraph) {
        mockNeoOntologyService.getGraph.mockResolvedValue(mockGraph);
      }

      const response = await request(context.app.getHttpServer())
        .get('/api/ontologies/123e4567-e89b-12d3-a456-426614174001/graph')
        .set(authHeader(contributor.accessToken))
        .expect(200);

      expect(response.body.data).toHaveProperty('nodes');
      expect(response.body.data).toHaveProperty('edges');
      expect(Array.isArray(response.body.data.nodes)).toBe(true);
      expect(Array.isArray(response.body.data.edges)).toBe(true);
      expect(response.body.data.nodes).toHaveLength(2);
      expect(response.body.data.edges).toHaveLength(1);
    });

    it('should return 400 for non-ready ontology', async () => {
      const contributor = await createMockContributorUser(context);

      const mockOntology = createMockOntology({
        id: '123e4567-e89b-12d3-a456-426614174001',
        name: 'Test Ontology',
        semanticModelId: '11111111-1111-1111-1111-111111111111',
        status: 'creating', // Not ready
        createdByUserId: contributor.id,
      });

      context.prismaMock.ontology.findUnique.mockResolvedValue(mockOntology);

      await request(context.app.getHttpServer())
        .get('/api/ontologies/123e4567-e89b-12d3-a456-426614174001/graph')
        .set(authHeader(contributor.accessToken))
        .expect(400);
    });

    it('should return 404 for non-existent ontology', async () => {
      const contributor = await createMockContributorUser(context);

      context.prismaMock.ontology.findUnique.mockResolvedValue(null);

      await request(context.app.getHttpServer())
        .get('/api/ontologies/123e4567-e89b-12d3-a456-426614174999/graph')
        .set(authHeader(contributor.accessToken))
        .expect(404);
    });
  });
});
