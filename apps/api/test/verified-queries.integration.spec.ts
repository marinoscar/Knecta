import request from 'supertest';
import { randomBytes } from 'crypto';
import { TestContext, createTestApp, closeTestApp } from './helpers/test-app.helper';
import { resetPrismaMock } from './mocks/prisma.mock';
import { setupBaseMocks } from './fixtures/mock-setup.helper';
import { createMockContributorUser, createMockViewerUser, authHeader } from './helpers/auth-mock.helper';
import { EmbeddingService } from '../src/embedding/embedding.service';
import { DiscoveryService } from '../src/discovery/discovery.service';

/**
 * Verified queries API (DA2.15): /api/ontologies/:id/verified-queries.
 * Listing needs ontologies:read; create, edit, validate and delete need
 * ontologies:write.
 */
describe('Verified queries (Integration)', () => {
  let context: TestContext;
  const ontologyId = '44444444-4444-4444-8444-444444444444';
  const queryId = '66666666-6666-4666-8666-666666666666';
  const base = `/api/ontologies/${ontologyId}/verified-queries`;

  const ontologyRow = {
    id: ontologyId,
    semanticModel: {
      model: { semantic_model: [{ datasets: [{ name: 'sales', source: 'shop.public.sales', fields: [] }] }] },
      sources: [
        { key: 'shop', connectionId: '33333333-3333-4333-8333-333333333333', databaseName: 'shop', connection: { name: 'Shop', dbType: 'postgresql' } },
      ],
    },
  };
  const row = {
    id: queryId,
    ontologyId,
    question: 'Revenue by region',
    sql: 'SELECT region, SUM(amount) FROM sales GROUP BY region',
    notes: null,
    sourceMessageId: null,
    createdByUserId: null,
    status: 'active',
    lastValidatedAt: null,
    lastValidationError: null,
    createdAt: new Date(),
    updatedAt: new Date(),
    createdByUser: null,
  };

  let embedSpy: jest.SpyInstance;
  let dryRunSpy: jest.SpyInstance;

  beforeAll(async () => {
    process.env.ENCRYPTION_KEY = randomBytes(32).toString('base64');
    context = await createTestApp({ useMockDatabase: true });
  });

  afterAll(async () => {
    await closeTestApp(context);
  });

  beforeEach(() => {
    resetPrismaMock();
    setupBaseMocks();
    context.prismaMock.ontology.findUnique.mockResolvedValue(ontologyRow);
    context.prismaMock.dataAgentVerifiedQuery.findMany.mockResolvedValue([row]);
    context.prismaMock.dataAgentVerifiedQuery.findFirst.mockResolvedValue(row);
    context.prismaMock.dataAgentVerifiedQuery.create.mockImplementation(async ({ data }: any) => ({ ...row, ...data, id: queryId }));
    context.prismaMock.dataAgentVerifiedQuery.update.mockImplementation(async ({ data }: any) => ({ ...row, ...data }));
    context.prismaMock.dataAgentVerifiedQuery.delete.mockResolvedValue(row);
    context.prismaMock.auditEvent.create.mockResolvedValue({});

    const embeddingService = context.module.get(EmbeddingService);
    embedSpy = jest
      .spyOn(embeddingService, 'getProvider')
      .mockReturnValue({ generateEmbedding: jest.fn().mockResolvedValue([0.1, 0.2]) } as any);
    const discovery = context.module.get(DiscoveryService);
    dryRunSpy = jest.spyOn(discovery, 'validateQuery').mockResolvedValue({ data: { ok: true }, timings: { elapsedMs: 1 } } as any);
  });

  afterEach(() => {
    embedSpy.mockRestore();
    dryRunSpy.mockRestore();
  });

  const server = () => context.app.getHttpServer();
  const body = { question: 'Revenue by region', sql: 'SELECT region, SUM(amount) FROM sales GROUP BY region' };

  it('requires authentication', async () => {
    await request(server()).get(base).expect(401);
    await request(server()).post(base).send(body).expect(401);
  });

  it('lets a user with ontologies:read list, without the embedding', async () => {
    const viewer = await createMockViewerUser(context);
    const res = await request(server()).get(base).set(authHeader(viewer.accessToken)).expect(200);
    expect(res.body.data.items).toHaveLength(1);
    expect(res.body.data.items[0]).not.toHaveProperty('embedding');
    expect(context.prismaMock.dataAgentVerifiedQuery.findMany.mock.calls[0][0].select.embedding).toBeUndefined();
  });

  describe('without ontologies:write (viewer)', () => {
    it('refuses create, update, validate and delete with 403 and changes nothing', async () => {
      const viewer = await createMockViewerUser(context);
      const auth = authHeader(viewer.accessToken);
      await request(server()).post(base).set(auth).send(body).expect(403);
      await request(server()).patch(`${base}/${queryId}`).set(auth).send({ notes: 'x' }).expect(403);
      await request(server()).post(`${base}/${queryId}/validate`).set(auth).expect(403);
      await request(server()).delete(`${base}/${queryId}`).set(auth).expect(403);

      expect(context.prismaMock.dataAgentVerifiedQuery.create).not.toHaveBeenCalled();
      expect(context.prismaMock.dataAgentVerifiedQuery.update).not.toHaveBeenCalled();
      expect(context.prismaMock.dataAgentVerifiedQuery.delete).not.toHaveBeenCalled();
      expect(dryRunSpy).not.toHaveBeenCalled();
    });
  });

  describe('with ontologies:write (contributor)', () => {
    it('creates an active verified query after the dry run and audits it', async () => {
      const contributor = await createMockContributorUser(context);
      const res = await request(server()).post(base).set(authHeader(contributor.accessToken)).send(body).expect(201);
      expect(res.body.data.id).toBe(queryId);
      expect(dryRunSpy).toHaveBeenCalledWith(ontologyRow.semanticModel.sources[0].connectionId, body.sql, 'shop');
      expect(context.prismaMock.dataAgentVerifiedQuery.create.mock.calls[0][0].data).toMatchObject({
        status: 'active',
        createdByUserId: contributor.id,
        embedding: [0.1, 0.2],
      });
      expect(context.prismaMock.auditEvent.create).toHaveBeenCalledWith({
        data: expect.objectContaining({ action: 'verified_query.created', targetId: queryId }),
      });
    });

    it('returns 400 for SQL that is not read-only, and stores nothing', async () => {
      const contributor = await createMockContributorUser(context);
      const res = await request(server())
        .post(base)
        .set(authHeader(contributor.accessToken))
        .send({ question: 'Drop it', sql: 'DROP TABLE sales' })
        .expect(400);
      expect(res.body.details).toMatchObject({ stage: 'read_only' });
      expect(context.prismaMock.dataAgentVerifiedQuery.create).not.toHaveBeenCalled();
    });

    it('returns 400 when the dry run fails', async () => {
      const contributor = await createMockContributorUser(context);
      dryRunSpy.mockResolvedValue({ data: { ok: false, error: 'column "regoin" does not exist' }, timings: {} } as any);
      const res = await request(server())
        .post(base)
        .set(authHeader(contributor.accessToken))
        .send({ question: 'Revenue by region', sql: 'SELECT regoin FROM sales' })
        .expect(400);
      expect(res.body.details).toMatchObject({ stage: 'dry_run' });
      expect(context.prismaMock.dataAgentVerifiedQuery.create).not.toHaveBeenCalled();
    });

    it('returns 409 ANSWER_ALREADY_VERIFIED for a second save from one answer, with the id of the first (#1062)', async () => {
      const contributor = await createMockContributorUser(context);
      const sourceMessageId = '77777777-7777-4777-8777-777777777777';
      context.prismaMock.dataChatMessage.findFirst.mockResolvedValue({ id: sourceMessageId });
      const save = () => request(server()).post(base).set(authHeader(contributor.accessToken)).send({ ...body, sourceMessageId });

      // An active one saved from this answer exists
      const res = await save().expect(409);
      expect(res.body).toMatchObject({ code: 'ANSWER_ALREADY_VERIFIED', message: expect.any(String), details: { verifiedQueryId: queryId } });
      expect(context.prismaMock.dataAgentVerifiedQuery.findFirst.mock.calls[0][0].where).toEqual({ ontologyId, sourceMessageId, status: 'active' });
      expect(context.prismaMock.dataAgentVerifiedQuery.create).not.toHaveBeenCalled();
      expect(dryRunSpy).not.toHaveBeenCalled();
      expect(context.prismaMock.auditEvent.create).not.toHaveBeenCalledWith({ data: expect.objectContaining({ action: 'verified_query.created' }) });

      // None, or only a disabled one: the save goes through
      context.prismaMock.dataAgentVerifiedQuery.findFirst.mockResolvedValue(null);
      await save().expect(201);
      expect(context.prismaMock.dataAgentVerifiedQuery.create.mock.calls[0][0].data).toMatchObject({ sourceMessageId, status: 'active' });
    });

    it('validates the body', async () => {
      const contributor = await createMockContributorUser(context);
      await request(server()).post(base).set(authHeader(contributor.accessToken)).send({ question: 'x' }).expect(400);
      await request(server()).patch(`${base}/${queryId}`).set(authHeader(contributor.accessToken)).send({}).expect(400);
    });

    it('updates, validates and deletes', async () => {
      const contributor = await createMockContributorUser(context);
      const auth = authHeader(contributor.accessToken);
      await request(server()).patch(`${base}/${queryId}`).set(auth).send({ status: 'disabled' }).expect(200);
      const v = await request(server()).post(`${base}/${queryId}/validate`).set(auth).expect(200);
      expect(v.body.data.validation).toMatchObject({ ok: true });
      await request(server()).delete(`${base}/${queryId}`).set(auth).expect(204);
      expect(context.prismaMock.auditEvent.create.mock.calls.map((c: any[]) => c[0].data.action)).toEqual([
        'verified_query.updated',
        'verified_query.updated',
        'verified_query.deleted',
      ]);
    });

    it('404s for an unknown verified query', async () => {
      const contributor = await createMockContributorUser(context);
      context.prismaMock.dataAgentVerifiedQuery.findFirst.mockResolvedValue(null);
      await request(server()).delete(`${base}/${queryId}`).set(authHeader(contributor.accessToken)).expect(404);
    });
  });
});
