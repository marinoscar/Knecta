/**
 * SMS.2 (#461): HTTP contract of the suggestion endpoint for one dataset or
 * field: RBAC, 404, 400 on synonyms of a relationship and on a bad body, the
 * context override, the 30-per-minute limit, no write to the document or its
 * version, one trace row linked to the model, and audit and logs without any
 * text. Prisma is mocked; the model, element and audit tables are served by
 * an in-memory store. The chat model is a fake: no network, no key.
 */
import request from 'supertest';
import { randomBytes } from 'crypto';
import { Logger } from '@nestjs/common';
import { TestContext, createTestApp, closeTestApp } from './helpers/test-app.helper';
import { resetPrismaMock } from './mocks/prisma.mock';
import { setupBaseMocks } from './fixtures/mock-setup.helper';
import { createMockContributorUser, createMockViewerUser, authHeader } from './helpers/auth-mock.helper';
import { createFakePrisma } from '../src/semantic-models/elements/__tests__/fake-prisma';
import { shopModel } from '../src/semantic-models/elements/__tests__/fixtures';
import { checkOssieDocument } from '../src/semantic-models/agent/osi/ossie-document';
import { validateAndFixModel } from '../src/semantic-models/agent/validation/structural-validator';
import { LlmService } from '../src/llm/llm.service';
import { AgentService } from '../src/semantic-models/agent/agent.service';
import { SuggestionsService } from '../src/semantic-models/suggestions/suggestions.service';
import { creative, fakeSuggestLlm, grounded } from '../src/semantic-models/suggestions/__tests__/fake-suggest-llm';

const MODEL_ID = '123e4567-e89b-12d3-a456-4266141740cc';
const SAVED = 'Fiscal year starts in July; revenue excludes refunds.';
const OVERRIDE = 'Regions follow the 2024 sales map.';

describe('Semantic model suggestions (Integration, SMS.2)', () => {
  let context: TestContext;
  let store: any;
  let traces: any[];
  let fake: ReturnType<typeof fakeSuggestLlm>;

  const server = () => context.app.getHttpServer();
  const base = `/api/semantic-models/${MODEL_ID}/elements`;
  const row = (kind: string, key: string) => store.elements.find((e: any) => e.kind === kind && e.key === key);
  const url = (kind: string, key: string) => `${base}/${row(kind, key).id}/suggestions`;
  const model = () => store.semanticModel.rows.find((m: any) => m.id === MODEL_ID);
  const suggestionAudits = () =>
    (context.prismaMock.auditEvent.create as jest.Mock).mock.calls
      .map((c: any[]) => c[0].data)
      .filter((d: any) => d.action === 'semantic_model.suggestions_requested');

  beforeAll(async () => {
    process.env.ENCRYPTION_KEY = randomBytes(32).toString('base64');
    context = await createTestApp({ useMockDatabase: true });
  });

  afterAll(async () => {
    await closeTestApp(context);
  });

  beforeEach(async () => {
    resetPrismaMock();
    setupBaseMocks();
    jest.restoreAllMocks();
    await context.app.get(SuggestionsService).limiter.reset();
    store = createFakePrisma();
    traces = [];
    const raw = shopModel();
    validateAndFixModel(raw);
    const doc = checkOssieDocument(raw).document;
    // customers.region has a synonym; orders.amount is labelled "Revenue"
    const ds = (name: string) => doc.semantic_model[0].datasets.find((d: any) => d.name === name);
    const fld = (d: string, f: string) => ds(d).fields.find((x: any) => x.name === f);
    fld('customers', 'region').ai_context = { synonyms: ['sales territory'] };
    fld('orders', 'amount').label = 'Revenue';
    await store.semanticModel.create({
      data: { id: MODEL_ID, name: 'shop', connectionId: 'c0a80101-0000-4000-8000-000000000001', databaseName: 'db', model: doc, modelVersion: 4, generationContext: SAVED },
    });
    for (const t of ['semanticModel', 'semanticModelElement', 'semanticModelRun', 'auditEvent'] as const) {
      for (const op of ['findUnique', 'findFirst', 'findMany', 'count', 'create', 'createMany', 'update', 'updateMany', 'deleteMany', 'groupBy']) {
        if (context.prismaMock[t][op] && store[t][op]) {
          const impl = store[t][op];
          (context.prismaMock[t][op] as jest.Mock).mockImplementation((args: any) => impl(args));
        }
      }
    }
    (context.prismaMock.llmTrace.create as jest.Mock).mockImplementation(async ({ data }: any) => {
      const r = { id: `7a1b2c3d-0000-4000-8000-${String(traces.length + 1).padStart(12, '0')}`, ...data };
      traces.push(r);
      return { id: r.id };
    });

    fake = fakeSuggestLlm((prompt) =>
      prompt.includes('You suggest synonyms')
        ? {
            suggestions: [
              grounded('sales region'),
              grounded('REGION'),
              grounded('sales territory'),
              grounded('Revenue'),
              creative('market'),
              grounded('area'),
            ],
          }
        : { suggestions: [grounded('Sales region of the customer.'), creative('Geographic market the customer buys in.')] },
    );
    jest.spyOn(context.app.get(AgentService), 'resolveAgentConfig').mockResolvedValue({ provider: 'openai', agentConfig: undefined } as any);
    jest
      .spyOn(context.app.get(LlmService), 'resolveSemanticModelPhaseConfig')
      .mockImplementation(async (_p: any, _c: any, _phase: any, opts: any = {}) => {
        const temperature = opts.temperatureBoost ? opts.temperatureBoost : 0;
        return { config: { temperature }, info: { model: 'gpt-test', reasoningEffort: null, temperature } };
      });
    jest.spyOn(context.app.get(LlmService), 'getChatModel').mockResolvedValue(fake.llm);

    // Element rows are created lazily from the document
    const user = await createMockContributorUser(context);
    await request(server()).get(`${base}/summary`).set(authHeader(user.accessToken)).expect(200);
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
      await request(server()).post(url('field', 'customers.region')).send({ target: 'synonyms' }).expect(401);
    });

    it('403 for a viewer and for semantic_models:read without semantic_models:write', async () => {
      const viewer = await createMockViewerUser(context);
      await request(server()).post(url('field', 'customers.region')).set(authHeader(viewer.accessToken)).send({ target: 'synonyms' }).expect(403);
      const reader = await readOnlyContributor();
      await request(server()).post(url('field', 'customers.region')).set(authHeader(reader.accessToken)).send({ target: 'synonyms' }).expect(403);
      expect(fake.prompts).toHaveLength(0);
    });
  });

  it('200: grounded synonyms with duplicates dropped and conflicts flagged; nothing written; traced; audited without text', async () => {
    const user = await createMockContributorUser(context);
    const before = JSON.stringify(model());
    const logSpies = (['log', 'warn', 'error', 'debug', 'verbose'] as const).map((m) => jest.spyOn(Logger.prototype, m));
    const res = await request(server())
      .post(url('field', 'customers.region'))
      .set(authHeader(user.accessToken))
      .send({ target: 'synonyms', mode: 'grounded' })
      .expect(200);

    expect(res.body.data).toEqual({
      suggestions: [
        { text: 'sales region', kind: 'grounded', reason: expect.any(String) },
        { text: 'Revenue', kind: 'grounded', reason: expect.any(String), conflict: { kind: 'field', name: 'orders.amount', matchedOn: 'label' } },
        { text: 'area', kind: 'grounded', reason: expect.any(String) },
      ],
      contextUsed: 'model',
      traceId: traces[0].id,
    });
    // Sample response with the fake provider (issue evidence): SMS_SAMPLE=1 prints it
    if (process.env.SMS_SAMPLE) process.stdout.write(`${JSON.stringify(res.body.data, null, 2)}\n`);

    expect(JSON.stringify(model())).toBe(before);
    expect(model().modelVersion).toBe(4);
    expect(context.prismaMock.semanticModel.update).not.toHaveBeenCalled();
    expect(context.prismaMock.semanticModel.updateMany).not.toHaveBeenCalled();
    expect(context.prismaMock.semanticModelElement.update).not.toHaveBeenCalled();
    expect(context.prismaMock.semanticModelElement.updateMany).not.toHaveBeenCalled();

    expect(traces).toHaveLength(1);
    expect(traces[0]).toMatchObject({ semanticModelId: MODEL_ID, phase: 'suggest', purpose: 'suggest_synonyms' });
    expect(traces[0].promptMessages[0].content).toContain(SAVED);

    expect(suggestionAudits()).toHaveLength(1);
    expect(suggestionAudits()[0]).toMatchObject({
      actorUserId: user.id,
      targetType: 'semantic_model',
      targetId: MODEL_ID,
      meta: { semanticModelId: MODEL_ID, elementId: row('field', 'customers.region').id, target: 'synonyms', mode: 'grounded', count: 3, contextUsed: 'model' },
    });
    const forbidden = /Fiscal|sales region|Revenue|area|territory/;
    expect(JSON.stringify(suggestionAudits())).not.toMatch(forbidden);
    for (const spy of logSpies) for (const call of spy.mock.calls) expect(JSON.stringify(call)).not.toMatch(forbidden);
  });

  it('creative mode adds tagged creative suggestions after the grounded ones', async () => {
    const user = await createMockContributorUser(context);
    const res = await request(server())
      .post(url('field', 'customers.region'))
      .set(authHeader(user.accessToken))
      .send({ target: 'synonyms', mode: 'creative' })
      .expect(200);
    expect(res.body.data.suggestions.map((s: any) => [s.text, s.kind])).toEqual([
      ['sales region', 'grounded'],
      ['Revenue', 'grounded'],
      ['area', 'grounded'],
      ['market', 'creative'],
    ]);
    expect(traces[0].temperature).toBe(0.4);
  });

  it('a context override is used for this request only and never saved', async () => {
    const user = await createMockContributorUser(context);
    const res = await request(server())
      .post(url('dataset', 'customers'))
      .set(authHeader(user.accessToken))
      .send({ target: 'description', mode: 'grounded', context: OVERRIDE })
      .expect(200);
    expect(res.body.data.contextUsed).toBe('override');
    expect(res.body.data.suggestions).toEqual([{ text: 'Sales region of the customer.', kind: 'grounded', reason: expect.any(String) }]);
    expect(fake.prompts[0]).toContain(OVERRIDE);
    expect(fake.prompts[0]).not.toContain(SAVED);
    expect(model().generationContext).toBe(SAVED);
    expect(JSON.stringify(suggestionAudits())).not.toContain('2024 sales map');
  });

  it('400 SUGGESTIONS_NOT_SUPPORTED for synonyms of a relationship', async () => {
    const user = await createMockContributorUser(context);
    const res = await request(server())
      .post(url('relationship', 'orders_to_customers'))
      .set(authHeader(user.accessToken))
      .send({ target: 'synonyms' })
      .expect(400);
    expect(res.body.code).toBe('SUGGESTIONS_NOT_SUPPORTED');
    expect(fake.prompts).toHaveLength(0);
  });

  it('404 for an unknown element or model; 400 for a bad body', async () => {
    const user = await createMockContributorUser(context);
    await request(server())
      .post(`${base}/00000000-0000-4000-8000-000000000000/suggestions`)
      .set(authHeader(user.accessToken))
      .send({ target: 'synonyms' })
      .expect(404);
    await request(server())
      .post(`/api/semantic-models/00000000-0000-4000-8000-000000000000/elements/${row('field', 'customers.region').id}/suggestions`)
      .set(authHeader(user.accessToken))
      .send({ target: 'synonyms' })
      .expect(404);
    const post = (body: Record<string, unknown>) => request(server()).post(url('field', 'customers.region')).set(authHeader(user.accessToken)).send(body);
    await post({ target: 'labels' }).expect(400);
    await post({ target: 'synonyms', mode: 'wild' }).expect(400);
    await post({ target: 'synonyms', count: 9 }).expect(400);
    // SMC.7: no length limit; only a text that cannot be stored is refused
    await post({ target: 'synonyms', context: 'a\u0000b' }).expect(400);
    await post({ target: 'synonyms', extra: true }).expect(400);
    expect(fake.prompts).toHaveLength(0);
  });

  it('429 after 30 requests per user per minute', async () => {
    const user = await createMockContributorUser(context);
    for (let i = 0; i < 30; i++) {
      await request(server()).post(url('field', 'customers.region')).set(authHeader(user.accessToken)).send({ target: 'synonyms' }).expect(200);
    }
    const res = await request(server()).post(url('field', 'customers.region')).set(authHeader(user.accessToken)).send({ target: 'synonyms' }).expect(429);
    expect(res.body.details?.retryAfterSeconds).toBeGreaterThan(0);
    expect(fake.prompts).toHaveLength(30);
  });
});
