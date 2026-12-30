/**
 * SMS.1 (#460): HTTP contract of the generation context of a semantic model:
 * RBAC, If-Match (428/409), no length limit (SMC.7), clearing, audit and
 * logs without the text, the list without the text, and a regeneration run
 * that reads the saved context or an override. Prisma is mocked; the model,
 * run and audit tables are served by an in-memory store.
 */
import request from 'supertest';
import { randomBytes } from 'crypto';
import { BadRequestException, Logger } from '@nestjs/common';
import { TestContext, createTestApp, closeTestApp } from './helpers/test-app.helper';
import { resetPrismaMock } from './mocks/prisma.mock';
import { setupBaseMocks } from './fixtures/mock-setup.helper';
import { createMockContributorUser, createMockViewerUser, authHeader } from './helpers/auth-mock.helper';
import { createFakePrisma } from '../src/semantic-models/elements/__tests__/fake-prisma';
import { shopModel } from '../src/semantic-models/elements/__tests__/fixtures';
import { checkOssieDocument } from '../src/semantic-models/agent/osi/ossie-document';
import { validateAndFixModel } from '../src/semantic-models/agent/validation/structural-validator';
import { AgentService } from '../src/semantic-models/agent/agent.service';
import { LlmService } from '../src/llm/llm.service';

const MODEL_ID = '123e4567-e89b-12d3-a456-4266141740bb';
const SECRET_TEXT = 'Fiscal year starts in July; revenue excludes refunds.';

describe('Semantic model generation context (Integration, SMS.1)', () => {
  let context: TestContext;
  let store: any;

  const server = () => context.app.getHttpServer();
  const url = `/api/semantic-models/${MODEL_ID}/context`;
  const model = () => store.semanticModel.rows.find((m: any) => m.id === MODEL_ID);
  const contextAudits = () =>
    (context.prismaMock.auditEvent.create as jest.Mock).mock.calls
      .map((c: any[]) => c[0].data)
      .filter((d: any) => d.action === 'semantic_model.context_updated');

  beforeAll(async () => {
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
    store = createFakePrisma();
    const raw = shopModel();
    validateAndFixModel(raw);
    const doc = checkOssieDocument(raw).document;
    await store.semanticModel.create({
      data: { id: MODEL_ID, name: 'shop', connectionId: 'c0a80101-0000-4000-8000-000000000001', databaseName: 'db', model: doc, modelVersion: 1 },
    });
    for (const t of ['semanticModel', 'semanticModelContextPart', 'semanticModelContextSection', 'semanticModelElement', 'semanticModelRun', 'auditEvent'] as const) {
      for (const op of ['findUnique', 'findFirst', 'findMany', 'count', 'create', 'createMany', 'update', 'updateMany', 'deleteMany', 'groupBy']) {
        if (context.prismaMock[t][op] && store[t][op]) {
          const impl = store[t][op];
          (context.prismaMock[t][op] as jest.Mock).mockImplementation((args: any) => impl(args));
        }
      }
    }
    (context.prismaMock.user.findMany as jest.Mock).mockImplementation(async ({ where }: any) =>
      (where?.id?.in ?? []).map((id: string) => ({ id, displayName: 'Lucía Fernández', providerDisplayName: null, email: 'lucia@example.test' })),
    );
  });

  async function readOnlyContributor() {
    const user = await createMockContributorUser(context);
    const stored: any = await context.prismaMock.user.findUnique({ where: { id: user.id } } as any);
    for (const ur of stored.userRoles) {
      ur.role.rolePermissions = ur.role.rolePermissions.filter((rp: any) => rp.permission.name !== 'semantic_models:write');
    }
    return user;
  }

  describe('RBAC', () => {
    it('401 without a token', async () => {
      await request(server()).get(url).expect(401);
      await request(server()).put(url).set('If-Match', '1').send({ context: 'x' }).expect(401);
    });

    it('403 to read without semantic_models:read', async () => {
      const viewer = await createMockViewerUser(context);
      await request(server()).get(url).set(authHeader(viewer.accessToken)).expect(403);
    });

    it('403 to write with semantic_models:read but without semantic_models:write', async () => {
      const reader = await readOnlyContributor();
      await request(server()).get(url).set(authHeader(reader.accessToken)).expect(200);
      await request(server()).put(url).set(authHeader(reader.accessToken)).set('If-Match', '1').send({ context: SECRET_TEXT }).expect(403);
      expect(model().generationContext).toBeUndefined();
    });
  });

  it('GET answers an empty context, 404 for an unknown model', async () => {
    const user = await createMockContributorUser(context);
    const res = await request(server()).get(url).set(authHeader(user.accessToken)).expect(200);
    expect(res.body.data).toEqual({
      semanticModelId: MODEL_ID, context: null, parts: [], length: 0, createdBy: null, updatedBy: null, updatedAt: null, modelVersion: 1,
      limits: { maxPdfMb: 50, maxPages: 1000, maxFiles: 50 },
    });
    await request(server())
      .get('/api/semantic-models/00000000-0000-4000-8000-000000000000/context')
      .set(authHeader(user.accessToken))
      .expect(404);
  });

  it('PUT saves the context, raises the version, audits and logs no text', async () => {
    const user = await createMockContributorUser(context);
    const logSpies = (['log', 'warn', 'error', 'debug', 'verbose'] as const).map((m) => jest.spyOn(Logger.prototype, m));
    try {
      const res = await request(server()).put(url).set(authHeader(user.accessToken)).set('If-Match', '"1"').send({ context: SECRET_TEXT }).expect(200);
      expect(res.body.data).toMatchObject({
        context: SECRET_TEXT,
        length: SECRET_TEXT.length,
        changed: true,
        modelVersion: 2,
        createdBy: { id: user.id, name: 'Lucía Fernández' },
        updatedBy: { id: user.id, name: 'Lucía Fernández' },
      });
      expect(model()).toMatchObject({ generationContext: SECRET_TEXT, modelVersion: 2 });

      const read = await request(server()).get(url).set(authHeader(user.accessToken)).expect(200);
      expect(read.body.data).toMatchObject({ context: SECRET_TEXT, modelVersion: 2 });

      expect(contextAudits()).toHaveLength(1);
      expect(contextAudits()[0]).toMatchObject({
        actorUserId: user.id,
        targetType: 'semantic_model',
        targetId: MODEL_ID,
        meta: { semanticModelId: MODEL_ID, source: 'context_route', length: SECRET_TEXT.length, cleared: false },
      });
      expect(JSON.stringify(contextAudits())).not.toContain('Fiscal');
      for (const spy of logSpies) for (const call of spy.mock.calls) expect(JSON.stringify(call)).not.toContain('Fiscal');
    } finally {
      logSpies.forEach((s) => s.mockRestore());
    }
  });

  it('428 without If-Match, 409 for a stale one, 400 for an unreadable one', async () => {
    const user = await createMockContributorUser(context);
    await request(server()).put(url).set(authHeader(user.accessToken)).send({ context: SECRET_TEXT }).expect(428);
    const stale = await request(server()).put(url).set(authHeader(user.accessToken)).set('If-Match', '5').send({ context: SECRET_TEXT }).expect(409);
    expect(stale.body.code).toBe('MODEL_VERSION_STALE');
    await request(server()).put(url).set(authHeader(user.accessToken)).set('If-Match', 'abc').send({ context: SECRET_TEXT }).expect(400);
    expect(model().generationContext).toBeUndefined();
    expect(contextAudits()).toHaveLength(0);
  });

  it('400 without a context or with one that is not a string; no length limit', async () => {
    const user = await createMockContributorUser(context);
    await request(server()).put(url).set(authHeader(user.accessToken)).set('If-Match', '1').send({}).expect(400);
    await request(server()).put(url).set(authHeader(user.accessToken)).set('If-Match', '1').send({ context: 3 }).expect(400);
    const long = 'x'.repeat(8001);
    const res = await request(server()).put(url).set(authHeader(user.accessToken)).set('If-Match', '1').send({ context: long }).expect(200);
    expect(res.body.data.length).toBe(8001);
    expect(model().generationContext).toBe(long);
  });

  it('an empty string clears the context', async () => {
    const user = await createMockContributorUser(context);
    await request(server()).put(url).set(authHeader(user.accessToken)).set('If-Match', '1').send({ context: SECRET_TEXT }).expect(200);
    const res = await request(server()).put(url).set(authHeader(user.accessToken)).set('If-Match', '2').send({ context: '' }).expect(200);
    expect(res.body.data).toMatchObject({ context: null, length: 0, changed: true, modelVersion: 3 });
    expect(model().generationContext).toBeNull();
    expect(contextAudits()[1].meta).toMatchObject({ cleared: true, length: 0, previousLength: SECRET_TEXT.length });
  });

  it('the model list and detail carry hasGenerationContext, never the text', async () => {
    const user = await createMockContributorUser(context);
    model().generationContext = SECRET_TEXT;
    model().connection = { name: 'Shop DB', dbType: 'postgresql' };
    (context.prismaMock.semanticModel.count as jest.Mock).mockResolvedValue(1);
    // Which models the person reaches is a condition of the database
    (context.prismaMock.semanticModel.findMany as jest.Mock).mockResolvedValue([model()]);
    const list = await request(server()).get('/api/semantic-models').set(authHeader(user.accessToken)).expect(200);
    expect(list.body.data.items[0]).toMatchObject({ id: MODEL_ID, hasGenerationContext: true });
    expect(JSON.stringify(list.body)).not.toContain('Fiscal');
    const detail = await request(server()).get(`/api/semantic-models/${MODEL_ID}`).set(authHeader(user.accessToken)).expect(200);
    expect(detail.body.data.hasGenerationContext).toBe(true);
    expect(JSON.stringify(detail.body)).not.toContain('Fiscal');
  });

  describe('POST /api/semantic-models/:id/runs', () => {
    const runs = `/api/semantic-models/${MODEL_ID}/runs`;
    const run = () => store.semanticModelRun.rows[0];

    it('uses the saved context by default, before the one-off instructions', async () => {
      const user = await createMockContributorUser(context);
      model().generationContext = SECRET_TEXT;
      await request(server())
        .post(runs)
        .set(authHeader(user.accessToken))
        .send({ scope: 'datasets', datasets: ['orders'], instructions: 'Keep labels short' })
        .expect(201);
      expect(run().instructions).toBe(`${SECRET_TEXT}\n\nKeep labels short`);
      expect(model().modelVersion).toBe(1);
    });

    it('override runs with the given text and does not save it', async () => {
      const user = await createMockContributorUser(context);
      model().generationContext = SECRET_TEXT;
      await request(server())
        .post(runs)
        .set(authHeader(user.accessToken))
        .send({ scope: 'datasets', datasets: ['orders'], contextMode: 'override', context: 'Amounts are in cents.' })
        .expect(201);
      expect(run().instructions).toBe('Amounts are in cents.');
      expect(model().generationContext).toBe(SECRET_TEXT);
      expect(contextAudits()).toHaveLength(0);
    });

    it('409 LLM_NOT_CONFIGURED without an AI provider: no run, and the context is not saved (#1370)', async () => {
      const user = await createMockContributorUser(context);
      const none = jest
        .spyOn(context.module.get(LlmService, { strict: false }), 'getSemanticModelPhaseModels')
        .mockRejectedValue(new BadRequestException('OpenAI API key not configured'));
      try {
        const refused = await request(server())
          .post(runs)
          .set(authHeader(user.accessToken))
          .set('If-Match', '1')
          .send({ scope: 'datasets', datasets: ['orders'], contextMode: 'override', context: 'Amounts are in cents.', saveContext: true })
          .expect(409);
        expect(refused.body.code).toBe('LLM_NOT_CONFIGURED');
      } finally {
        none.mockRestore();
      }
      expect(store.semanticModelRun.rows).toHaveLength(0);
      expect(model().modelVersion).toBe(1);
      expect(contextAudits()).toEqual([]);
    });

    it('saveContext saves the override to the model, audited without the text', async () => {
      const user = await createMockContributorUser(context);
      await request(server())
        .post(runs)
        .set(authHeader(user.accessToken))
        .set('If-Match', '1')
        .send({ scope: 'datasets', datasets: ['orders'], contextMode: 'override', context: 'Amounts are in cents.', saveContext: true })
        .expect(201);
      expect(model()).toMatchObject({ generationContext: 'Amounts are in cents.', modelVersion: 2 });
      expect(contextAudits()).toHaveLength(1);
      expect(contextAudits()[0].meta).toMatchObject({ source: 'regeneration_run' });
      expect(JSON.stringify(contextAudits())).not.toContain('cents');
    });

    it('400 for override without context and context without override; a long override is kept whole', async () => {
      const user = await createMockContributorUser(context);
      const post = (body: Record<string, unknown>) =>
        request(server()).post(runs).set(authHeader(user.accessToken)).send({ scope: 'datasets', datasets: ['orders'], ...body });
      await post({ contextMode: 'override' }).expect(400);
      await post({ context: 'x' }).expect(400);
      await post({ saveContext: true }).expect(400);
      expect(store.semanticModelRun.rows).toHaveLength(0);
      const long = 'x'.repeat(8001);
      await post({ contextMode: 'override', context: long }).expect(201);
      expect(run().instructions).toBe(long);
    });
  });
});
