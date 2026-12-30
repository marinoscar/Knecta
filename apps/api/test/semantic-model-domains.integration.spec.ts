/**
 * SMQ.19 (#482): HTTP contract of the domains endpoints: RBAC, If-Match, the
 * 422 problems list, the audit entry (ids and counts only) and a suggestion
 * that writes nothing. Prisma is mocked; the semantic model table is served by
 * an in-memory store so the service runs its real logic.
 */
import request from 'supertest';
import { randomBytes } from 'crypto';
import { TestContext, createTestApp, closeTestApp } from './helpers/test-app.helper';
import { resetPrismaMock } from './mocks/prisma.mock';
import { setupBaseMocks } from './fixtures/mock-setup.helper';
import { createMockContributorUser, createMockViewerUser, authHeader } from './helpers/auth-mock.helper';
import { createFakePrisma } from '../src/semantic-models/elements/__tests__/fake-prisma';
import { shopModel } from '../src/semantic-models/elements/__tests__/fixtures';
import { checkOssieDocument } from '../src/semantic-models/agent/osi/ossie-document';
import { validateAndFixModel } from '../src/semantic-models/agent/validation/structural-validator';
import { readDomains, writeDomains } from '../src/semantic-models/domains/domain-document';
import { hashSemanticModel } from '../src/semantic-models/utils/semantic-model-hash';
import { LlmService } from '../src/llm/llm.service';
import { AgentService } from '../src/semantic-models/agent/agent.service';
import { SemanticModelDomainsService } from '../src/semantic-models/domains/semantic-model-domains.service';

const MODEL_ID = '123e4567-e89b-12d3-a456-4266141740aa';

describe('Semantic model domains (Integration, SMQ.19)', () => {
  let context: TestContext;
  let store: any;

  const server = () => context.app.getHttpServer();
  const base = `/api/semantic-models/${MODEL_ID}/domains`;
  const audits = (action: string) =>
    (context.prismaMock.auditEvent.create as jest.Mock).mock.calls.map((c: any[]) => c[0].data).filter((d: any) => d.action === action);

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
    store = createFakePrisma();
    const raw = shopModel();
    validateAndFixModel(raw);
    const doc = writeDomains(
      checkOssieDocument(raw).document,
      [{ name: 'Sales', description: 'Sales things', origin: 'ai', status: 'suggested' }],
      { orders: { domain: 'Sales', reason: 'SECRET-REASON' }, customers: { domain: 'Sales' } },
    );
    await store.semanticModel.create({ data: { id: MODEL_ID, name: 'shop', model: doc, modelVersion: 1 } });
    for (const op of ['findUnique', 'findFirst', 'findMany', 'count', 'create', 'update', 'updateMany']) {
      (context.prismaMock.semanticModel[op] as jest.Mock).mockImplementation((args: any) => store.semanticModel[op](args));
    }
    // The change history reads the element rows (#1164)
    for (const op of ['findMany', 'count', 'createMany']) {
      (context.prismaMock.semanticModelElement[op] as jest.Mock).mockImplementation((args: any) => store.semanticModelElement[op](args));
    }
  });

  async function readOnlyContributor() {
    const user = await createMockContributorUser(context);
    const stored: any = await context.prismaMock.user.findUnique({ where: { id: user.id } } as any);
    for (const ur of stored.userRoles) {
      ur.role.rolePermissions = ur.role.rolePermissions.filter(
        (rp: any) => !['semantic_models:write', 'semantic_models:generate'].includes(rp.permission.name),
      );
    }
    return user;
  }

  describe('RBAC', () => {
    it('401 without a token', async () => {
      await request(server()).get(base).expect(401);
      await request(server()).put(base).send({ domains: [] }).expect(401);
      await request(server()).post(`${base}/suggest`).send({}).expect(401);
    });

    it('403 to read without semantic_models:read', async () => {
      const viewer = await createMockViewerUser(context);
      await request(server()).get(base).set(authHeader(viewer.accessToken)).expect(403);
    });

    it('403 to PUT or suggest with read but without write or generate; nothing changes', async () => {
      const reader = await readOnlyContributor();
      await request(server()).get(base).set(authHeader(reader.accessToken)).expect(200);
      await request(server()).put(base).set(authHeader(reader.accessToken)).set('If-Match', '1').send({ domains: [] }).expect(403);
      await request(server()).post(`${base}/suggest`).set(authHeader(reader.accessToken)).send({}).expect(403);
      expect(store.models[0].modelVersion).toBe(1);
    });
  });

  it('GET returns the domains, counts and datasets', async () => {
    const user = await createMockContributorUser(context);
    const res = await request(server()).get(base).set(authHeader(user.accessToken)).expect(200);
    expect(res.body.data).toMatchObject({
      modelVersion: 1,
      unassignedCount: 1,
      domains: [{ name: 'Sales', origin: 'ai', status: 'suggested', datasetCount: 2 }],
    });
    expect(res.body.data.datasets.map((d: any) => [d.name, d.domain])).toEqual([['customers', 'Sales'], ['orders', 'Sales'], ['notes', null]]);
  });

  it('GET 404 for an unknown model, 400 for a bad id', async () => {
    const user = await createMockContributorUser(context);
    await request(server()).get('/api/semantic-models/123e4567-e89b-12d3-a456-4266141740ff/domains').set(authHeader(user.accessToken)).expect(404);
    await request(server()).get('/api/semantic-models/not-a-uuid/domains').set(authHeader(user.accessToken)).expect(400);
  });

  describe('PUT', () => {
    const body = { domains: [{ name: 'Revenue', previousName: 'Sales' }, { name: 'Support' }], assignments: [{ dataset: 'notes', domain: 'Support' }] };

    it('428 without If-Match, 409 MODEL_VERSION_STALE when stale, 400 for a bad one', async () => {
      const user = await createMockContributorUser(context);
      await request(server()).put(base).set(authHeader(user.accessToken)).send(body).expect(428);
      const stale = await request(server()).put(base).set(authHeader(user.accessToken)).set('If-Match', '7').send(body).expect(409);
      expect(stale.body.code).toBe('MODEL_VERSION_STALE');
      await request(server()).put(base).set(authHeader(user.accessToken)).set('If-Match', 'abc').send(body).expect(400);
      expect(store.models[0].modelVersion).toBe(1);
      expect(audits('semantic_model.domains_changed')).toHaveLength(0);
    });

    it('renames, creates and moves in one write, bumps the version and audits counts only', async () => {
      const user = await createMockContributorUser(context);
      const res = await request(server()).put(base).set(authHeader(user.accessToken)).set('If-Match', '"1"').send(body).expect(200);
      expect(res.body.data.modelVersion).toBe(2);
      expect(res.body.data.domains.map((d: any) => [d.name, d.status, d.datasetCount])).toEqual([['Revenue', 'edited', 2], ['Support', 'edited', 1]]);
      const s = readDomains(store.models[0].model);
      expect(s.assignments.orders.domain).toBe('Revenue');
      expect(s.assignments.notes.domain).toBe('Support');

      const [audit] = audits('semantic_model.domains_changed');
      expect(audit).toMatchObject({ targetType: 'semantic_model', targetId: MODEL_ID, meta: { semanticModelId: MODEL_ID, modelVersion: 2, renamed: 1, added: 1 } });
      expect(JSON.stringify(audit)).not.toMatch(/SECRET-REASON|Sales things|Revenue|Support/);
    });

    it('422 DOMAINS_INVALID with problems for duplicate names and unknown datasets', async () => {
      const user = await createMockContributorUser(context);
      const res = await request(server())
        .put(base)
        .set(authHeader(user.accessToken))
        .set('If-Match', '1')
        .send({ domains: [{ name: 'A' }, { name: 'a' }], assignments: [{ dataset: 'ghost', domain: 'A' }] })
        .expect(422);
      expect(res.body.code).toBe('DOMAINS_INVALID');
      expect(res.body.details.problems.map((p: any) => p.pointer)).toEqual(expect.arrayContaining(['/domains/1/name', '/assignments/ghost']));
      expect(store.models[0].modelVersion).toBe(1);
    });

    it('applies a suggestion: a new domain with origin `ai` is `accepted` and the reason is stored, never audited; the hash is unchanged', async () => {
      const user = await createMockContributorUser(context);
      const hash = hashSemanticModel(store.models[0].model);
      const res = await request(server())
        .put(base)
        .set(authHeader(user.accessToken))
        .set('If-Match', '1')
        .send({
          domains: [{ name: 'Sales', origin: 'ai' }, { name: 'Support', description: 'Help desk', origin: 'ai' }, { name: 'Mine' }],
          assignments: [{ dataset: 'notes', domain: 'Support', reason: '  APPLIED-REASON  ' }],
        })
        .expect(200);
      expect(res.body.data.domains.map((d: any) => [d.name, d.origin, d.status])).toEqual([
        ['Sales', 'ai', 'suggested'],
        ['Support', 'ai', 'accepted'],
        ['Mine', 'user', 'edited'],
      ]);
      expect(res.body.data.datasets.find((d: any) => d.name === 'notes')).toMatchObject({ domain: 'Support', reason: 'APPLIED-REASON' });
      expect(readDomains(store.models[0].model).assignments.notes).toEqual({ domain: 'Support', reason: 'APPLIED-REASON' });
      expect(hashSemanticModel(store.models[0].model)).toBe(hash);

      const [audit] = audits('semantic_model.domains_changed');
      expect(audit.meta).toMatchObject({ modelVersion: 2, added: 2, datasetsMoved: 1 });
      expect(JSON.stringify(audit)).not.toMatch(/APPLIED-REASON|Help desk|Support/);
    });

    it('422 DOMAINS_INVALID for an origin a client may not give and for a reason over 200 characters', async () => {
      const user = await createMockContributorUser(context);
      const send = (b: unknown) => request(server()).put(base).set(authHeader(user.accessToken)).set('If-Match', '1').send(b as object);
      const cases: Array<[unknown, string]> = [
        [{ domains: [{ name: 'Sales' }, { name: 'New', origin: 'user' }] }, '/domains/1/origin'],
        [{ domains: [{ name: 'Sales' }, { name: 'New', origin: 'schema' }] }, '/domains/1/origin'],
        [{ domains: [{ name: 'Sales', origin: 'user' }] }, '/domains/0/origin'],
        [{ domains: [{ name: 'Sales' }], assignments: [{ dataset: 'notes', domain: 'Sales', reason: 'r'.repeat(201) }] }, '/assignments/0/reason'],
      ];
      for (const [b, pointer] of cases) {
        const res = await send(b).expect(422);
        expect(res.body.code).toBe('DOMAINS_INVALID');
        expect(res.body.details.problems.map((p: any) => p.pointer)).toContain(pointer);
      }
      expect(store.models[0].modelVersion).toBe(1);
      expect(audits('semantic_model.domains_changed')).toHaveLength(0);
    });

    it('400 for a body the schema refuses', async () => {
      const user = await createMockContributorUser(context);
      await request(server()).put(base).set(authHeader(user.accessToken)).set('If-Match', '1').send({ domains: 'x' }).expect(400);
      await request(server()).put(base).set(authHeader(user.accessToken)).set('If-Match', '1').send({ domains: [], extra: 1 }).expect(400);
    });

    it('a no-op PUT answers 200 without a version bump or an audit entry', async () => {
      const user = await createMockContributorUser(context);
      const res = await request(server()).put(base).set(authHeader(user.accessToken)).set('If-Match', '1').send({ domains: [{ name: 'Sales' }] }).expect(200);
      expect(res.body.data.modelVersion).toBe(1);
      expect(store.models[0].modelVersion).toBe(1);
      expect(audits('semantic_model.domains_changed')).toHaveLength(0);
    });
  });

  describe('POST suggest', () => {
    it('409 LLM_NOT_CONFIGURED when no chat model can be built', async () => {
      const user = await createMockContributorUser(context);
      jest.spyOn(context.app.get(AgentService), 'resolveAgentConfig').mockRejectedValue(new Error('none'));
      const res = await request(server()).post(`${base}/suggest`).set(authHeader(user.accessToken)).send({}).expect(409);
      expect(res.body.code).toBe('LLM_NOT_CONFIGURED');
    });

    it('returns a suggestion and writes nothing to the model', async () => {
      const user = await createMockContributorUser(context);
      jest.spyOn(context.app.get(AgentService), 'resolveAgentConfig').mockResolvedValue({ provider: 'openai', agentConfig: {} } as any);
      jest.spyOn(context.app.get(LlmService), 'resolveSemanticModelPhaseConfig').mockResolvedValue({ config: {} } as any);
      const answer = { domains: [{ name: 'Operations', description: 'x', datasets: [{ name: 'notes', reason: 'r' }] }], unassigned: ['orders', 'customers'] };
      jest.spyOn(context.app.get(LlmService), 'getChatModel').mockResolvedValue({
        withStructuredOutput: () => ({ invoke: async () => ({ parsed: answer, raw: { content: '' } }) }),
      } as any);
      const before = JSON.stringify(store.models[0]);
      const res = await request(server()).post(`${base}/suggest`).set(authHeader(user.accessToken)).send({}).expect(200);
      expect(res.body.data.report).toMatchObject({ answer: 'suggested', suggested: 1 });
      expect(res.body.data.datasets.find((d: any) => d.name === 'notes')).toMatchObject({ domain: 'Operations', currentDomain: null });
      expect(res.body.data.datasets.find((d: any) => d.name === 'orders')).toMatchObject({ domain: null, currentDomain: 'Sales' });
      expect(JSON.stringify(store.models[0])).toBe(before);
      expect(audits('semantic_model.domains_changed')).toHaveLength(0);
      expect(audits('semantic_model.domains_suggested')).toHaveLength(1);
    });

    it('400 for an unknown body field and 429 over the rate limit', async () => {
      const user = await createMockContributorUser(context);
      await request(server()).post(`${base}/suggest`).set(authHeader(user.accessToken)).send({ nope: 1 }).expect(400);
      const service = context.app.get(SemanticModelDomainsService);
      for (let i = 0; i < 10; i++) await service.checkSuggestRateLimit(user.id);
      const res = await request(server()).post(`${base}/suggest`).set(authHeader(user.accessToken)).send({}).expect(429);
      expect(res.body.details?.retryAfterSeconds ?? res.body.error?.details?.retryAfterSeconds).toBeGreaterThan(0);
    });
  });
});
