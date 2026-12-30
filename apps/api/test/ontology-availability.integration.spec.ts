import request from 'supertest';
import { randomUUID } from 'crypto';
import {
  TestContext,
  createTestApp,
  closeTestApp,
} from './helpers/test-app.helper';
import { resetPrismaMock } from './mocks/prisma.mock';
import { setupBaseMocks } from './fixtures/mock-setup.helper';
import {
  createMockContributorUser,
  createMockViewerUser,
  authHeader,
} from './helpers/auth-mock.helper';
import { createMockOntology } from './fixtures/test-data.factory';
import { DataAgentAgentService } from '../src/data-agent/agent/agent.service';

/**
 * BM.2 (#239): "Available in the Data Agent" switch.
 * docs/specs/BENCHMARKS.md §6.
 */
describe('Ontology availability in the Data Agent (Integration)', () => {
  let context: TestContext;

  const ontologyId = '44444444-4444-4444-4444-444444444444';
  const semanticModelId = '11111111-1111-1111-1111-111111111111';
  const url = `/api/ontologies/${ontologyId}`;

  const withModel = (o: any) => ({
    ...o,
    semanticModel: { name: 'Test Model', status: 'ready' },
  });

  beforeAll(async () => {
    process.env.ENCRYPTION_KEY = randomUUID().replace(/-/g, '');
    context = await createTestApp({ useMockDatabase: true });
  });

  afterAll(async () => {
    await closeTestApp(context);
  });

  beforeEach(() => {
    resetPrismaMock();
    setupBaseMocks();
    context.prismaMock.auditEvent.create.mockResolvedValue({} as any);
  });

  // ==========================================================================
  // PATCH /api/ontologies/:id
  // ==========================================================================

  describe('PATCH /api/ontologies/:id', () => {
    it('returns 401 without a token', async () => {
      await request(context.app.getHttpServer())
        .patch(url)
        .send({ dataAgentEnabled: false })
        .expect(401);
    });

    it('returns 403 without ontologies:write (viewer)', async () => {
      const viewer = await createMockViewerUser(context);
      await request(context.app.getHttpServer())
        .patch(url)
        .set(authHeader(viewer.accessToken))
        .send({ dataAgentEnabled: false })
        .expect(403);
      expect(context.prismaMock.ontology.update).not.toHaveBeenCalled();
      expect(context.prismaMock.auditEvent.create).not.toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({
            action: 'ontology.data_agent_availability_changed',
          }),
        }),
      );
    });

    it.each([
      ['an empty body', {}],
      ['a non-boolean value', { dataAgentEnabled: 'no' }],
      ['an unknown key', { dataAgentEnabled: false, name: 'renamed' }],
    ])('returns 400 for %s', async (_label, body) => {
      const contributor = await createMockContributorUser(context);
      await request(context.app.getHttpServer())
        .patch(url)
        .set(authHeader(contributor.accessToken))
        .send(body)
        .expect(400);
      expect(context.prismaMock.ontology.update).not.toHaveBeenCalled();
    });

    it('returns 400 for an id that is not a UUID', async () => {
      const contributor = await createMockContributorUser(context);
      await request(context.app.getHttpServer())
        .patch('/api/ontologies/not-a-uuid')
        .set(authHeader(contributor.accessToken))
        .send({ dataAgentEnabled: false })
        .expect(400);
    });

    it('returns 404 for an unknown ontology', async () => {
      const contributor = await createMockContributorUser(context);
      context.prismaMock.ontology.findUnique.mockResolvedValue(null);
      await request(context.app.getHttpServer())
        .patch(url)
        .set(authHeader(contributor.accessToken))
        .send({ dataAgentEnabled: false })
        .expect(404);
      expect(context.prismaMock.ontology.update).not.toHaveBeenCalled();
    });

    it.each([false, true])(
      'sets dataAgentEnabled=%s, returns the ontology and audits the change',
      async (value) => {
        const contributor = await createMockContributorUser(context);
        const existing = createMockOntology({
          id: ontologyId,
          semanticModelId,
          dataAgentEnabled: !value,
        });
        context.prismaMock.ontology.findUnique.mockResolvedValue(existing);
        context.prismaMock.ontology.update.mockResolvedValue(
          withModel({ ...existing, dataAgentEnabled: value }),
        );

        const response = await request(context.app.getHttpServer())
          .patch(url)
          .set(authHeader(contributor.accessToken))
          .send({ dataAgentEnabled: value })
          .expect(200);

        expect(response.body.data).toMatchObject({
          id: ontologyId,
          dataAgentEnabled: value,
        });
        expect(context.prismaMock.ontology.update).toHaveBeenCalledWith(
          expect.objectContaining({
            where: { id: ontologyId },
            data: { dataAgentEnabled: value },
          }),
        );
        expect(context.prismaMock.auditEvent.create).toHaveBeenCalledWith({
          data: {
            actorUserId: contributor.id,
            action: 'ontology.data_agent_availability_changed',
            targetType: 'ontology',
            targetId: ontologyId,
            meta: { dataAgentEnabled: value },
          },
        });
      },
    );
  });

  // ==========================================================================
  // GET /api/ontologies and /api/ontologies/:id
  // ==========================================================================

  describe('GET returns the field and filters by it', () => {
    it('GET /api/ontologies/:id returns dataAgentEnabled', async () => {
      const contributor = await createMockContributorUser(context);
      context.prismaMock.ontology.findUnique.mockResolvedValue(
        withModel(
          createMockOntology({ id: ontologyId, semanticModelId, dataAgentEnabled: false }),
        ),
      );
      const response = await request(context.app.getHttpServer())
        .get(url)
        .set(authHeader(contributor.accessToken))
        .expect(200);
      expect(response.body.data.dataAgentEnabled).toBe(false);
    });

    it('GET /api/ontologies returns the field on every item', async () => {
      const contributor = await createMockContributorUser(context);
      context.prismaMock.ontology.findMany.mockResolvedValue([
        withModel(createMockOntology({ id: ontologyId, semanticModelId })),
      ]);
      context.prismaMock.ontology.count.mockResolvedValue(1);
      const response = await request(context.app.getHttpServer())
        .get('/api/ontologies')
        .set(authHeader(contributor.accessToken))
        .expect(200);
      expect(response.body.data.items[0].dataAgentEnabled).toBe(true);
      // No filter unless asked
      expect(context.prismaMock.ontology.findMany).toHaveBeenCalledWith(
        expect.objectContaining({ where: { AND: [{}, expect.anything()] } }),
      );
    });

    it.each([
      ['true', true],
      ['false', false],
    ])('GET /api/ontologies?dataAgentEnabled=%s filters', async (raw, value) => {
      const contributor = await createMockContributorUser(context);
      context.prismaMock.ontology.findMany.mockResolvedValue([]);
      context.prismaMock.ontology.count.mockResolvedValue(0);
      await request(context.app.getHttpServer())
        .get(`/api/ontologies?dataAgentEnabled=${raw}&status=ready`)
        .set(authHeader(contributor.accessToken))
        .expect(200);
      expect(context.prismaMock.ontology.findMany).toHaveBeenCalledWith(
        expect.objectContaining({
          where: { AND: [{ status: 'ready', dataAgentEnabled: value }, expect.anything()] },
        }),
      );
      expect(context.prismaMock.ontology.count).toHaveBeenCalledWith({
        where: { AND: [{ status: 'ready', dataAgentEnabled: value }, expect.anything()] },
      });
    });

    it('GET /api/ontologies?dataAgentEnabled=maybe is 400', async () => {
      const contributor = await createMockContributorUser(context);
      await request(context.app.getHttpServer())
        .get('/api/ontologies?dataAgentEnabled=maybe')
        .set(authHeader(contributor.accessToken))
        .expect(400);
    });
  });

  // ==========================================================================
  // Data Agent on a switched-off ontology
  // ==========================================================================

  describe('Data Agent on a switched-off ontology', () => {
    const chatId = '66666666-6666-6666-6666-666666666666';
    const messageId = '77777777-7777-7777-7777-777777777777';

    const offOntology = () =>
      createMockOntology({
        id: ontologyId,
        semanticModelId,
        status: 'ready',
        dataAgentEnabled: false,
      });

    const chatFor = (ownerId: string) => ({
      id: chatId,
      name: 'Old chat',
      ontologyId,
      ownerId,
      llmProvider: null,
      webSearchEnabled: null,
      createdAt: new Date(),
      updatedAt: new Date(),
    });

    const expectNotAvailable = (body: any) => {
      expect(body).toMatchObject({
        statusCode: 409,
        code: 'ONTOLOGY_NOT_AVAILABLE',
      });
      expect(typeof body.message).toBe('string');
      expect(body).not.toHaveProperty('stack');
    };

    it('POST /api/data-agent/chats is refused with 409 ONTOLOGY_NOT_AVAILABLE', async () => {
      const contributor = await createMockContributorUser(context);
      context.prismaMock.ontology.findUnique.mockResolvedValue(offOntology());

      const response = await request(context.app.getHttpServer())
        .post('/api/data-agent/chats')
        .set(authHeader(contributor.accessToken))
        .send({ name: 'New chat', ontologyId })
        .expect(409);

      expectNotAvailable(response.body);
      expect(context.prismaMock.dataChat.create).not.toHaveBeenCalled();
    });

    it('POST /api/data-agent/chats still works when the ontology is switched on', async () => {
      const contributor = await createMockContributorUser(context);
      context.prismaMock.ontology.findUnique.mockResolvedValue(
        createMockOntology({ id: ontologyId, semanticModelId, status: 'ready' }),
      );
      context.prismaMock.dataChat.create.mockResolvedValue(chatFor(contributor.id) as any);

      await request(context.app.getHttpServer())
        .post('/api/data-agent/chats')
        .set(authHeader(contributor.accessToken))
        .send({ name: 'New chat', ontologyId })
        .expect(201);
    });

    it('POST /api/data-agent/chats/:id/messages is refused with 409 and writes nothing', async () => {
      const contributor = await createMockContributorUser(context);
      context.prismaMock.dataChat.findFirst.mockResolvedValue(chatFor(contributor.id) as any);
      context.prismaMock.ontology.findUnique.mockResolvedValue(offOntology());

      const response = await request(context.app.getHttpServer())
        .post(`/api/data-agent/chats/${chatId}/messages`)
        .set(authHeader(contributor.accessToken))
        .send({ content: 'What was revenue last month?' })
        .expect(409);

      expectNotAvailable(response.body);
      expect(context.prismaMock.$transaction).not.toHaveBeenCalled();
      expect(context.prismaMock.dataChatMessage.create).not.toHaveBeenCalled();
    });

    it('GET /api/data-agent/chats/:id still reads the chat and shows the switch', async () => {
      const contributor = await createMockContributorUser(context);
      context.prismaMock.dataChat.findFirst.mockResolvedValue({
        ...chatFor(contributor.id),
        messages: [],
        ontology: { name: 'Sales', status: 'ready', dataAgentEnabled: false },
      } as any);

      const response = await request(context.app.getHttpServer())
        .get(`/api/data-agent/chats/${chatId}`)
        .set(authHeader(contributor.accessToken))
        .expect(200);

      expect(response.body.data.id).toBe(chatId);
      expect(response.body.data.ontology).toEqual({
        name: 'Sales',
        status: 'ready',
        dataAgentEnabled: false,
      });
      expect(context.prismaMock.dataChat.findFirst).toHaveBeenCalledWith(
        expect.objectContaining({
          include: expect.objectContaining({
            ontology: {
              select: { name: true, status: true, dataAgentEnabled: true },
            },
          }),
        }),
      );
    });

    it('POST .../messages/:messageId/stream is refused with 409 before the stream opens', async () => {
      const contributor = await createMockContributorUser(context);
      const agent = context.module.get(DataAgentAgentService);
      const execute = jest.spyOn(agent, 'executeAgent');
      context.prismaMock.dataChat.findFirst.mockResolvedValue({
        ...chatFor(contributor.id),
        messages: [],
        ontology: { name: 'Sales', status: 'ready', dataAgentEnabled: false },
      } as any);
      context.prismaMock.ontology.findUnique.mockResolvedValue(offOntology());
      context.prismaMock.dataChatMessage.updateMany.mockResolvedValue({ count: 1 });

      const response = await request(context.app.getHttpServer())
        .post(`/api/data-agent/chats/${chatId}/messages/${messageId}/stream`)
        .set(authHeader(contributor.accessToken))
        .expect(409);

      expect(response.headers['content-type']).not.toContain('text/event-stream');
      expectNotAvailable(response.body);
      // #817: the message does not stay `generating`
      expect(context.prismaMock.dataChatMessage.update).toHaveBeenCalledWith(
        expect.objectContaining({ data: expect.objectContaining({ status: 'failed', metadata: { error: 'setup_failed' } }) }),
      );
      expect(execute).not.toHaveBeenCalled();
      execute.mockRestore();
    });

    it('a public share link on a switched-off ontology keeps working', async () => {
      const shareToken = 'tok_switched_off';
      context.prismaMock.dataChatShare.findFirst.mockResolvedValue({
        id: randomUUID(),
        chatId,
        shareToken,
        createdById: randomUUID(),
        isActive: true,
        expiresAt: null,
        viewCount: 0,
        createdAt: new Date(),
        updatedAt: new Date(),
        chat: { ontologyId: randomUUID(), owner: { id: randomUUID(), isActive: true, userRoles: [{ role: { name: 'admin' } }] } },
      } as any);
      context.prismaMock.systemSettings.findUnique.mockResolvedValue({ value: { access: { publicChatLinks: { enabled: true } } } } as any);
      context.prismaMock.dataChatShare.update.mockResolvedValue({} as any);
      context.prismaMock.dataChat.findUnique.mockResolvedValue({
        ...chatFor(randomUUID()),
        messages: [],
        ontology: { name: 'Sales' },
      } as any);
      context.prismaMock.ontology.findUnique.mockResolvedValue(offOntology());

      const response = await request(context.app.getHttpServer())
        .get(`/api/data-agent/share/${shareToken}`)
        .expect(200);

      const body = response.body.data ?? response.body;
      expect(body).toHaveProperty('ontologyName', 'Sales');
    });
  });
});
