import request from 'supertest';
import { encrypt, getEncryptionKey } from '../src/common/utils/encryption.util';
import { TokenBudgetService } from '../src/ai-usage/token-budget.service';
import { DEFAULT_SYSTEM_SETTINGS } from '../src/common/types/settings.types';
import { setupBaseMocks } from './fixtures/mock-setup.helper';
import { authHeader, createMockAdminUser, createMockContributorUser } from './helpers/auth-mock.helper';
import { prismaRow } from './helpers/prisma-row.helper';
import { closeTestApp, createTestApp, type TestContext } from './helpers/test-app.helper';
import { prismaMock, resetPrismaMock } from './mocks/prisma.mock';

const db = prismaMock as any;
const UNKNOWN = '123e4567-e89b-42d3-a456-426614174999';

/** Daily token caps through the HTTP API (#991): the budget routes, the cap of a person, the settings and the refusal. */
describe('Daily token caps (integration)', () => {
  let context: TestContext;
  const http = () => request(context.app.getHttpServer());

  beforeAll(async () => {
    context = await createTestApp({ useMockDatabase: true });
  }, 60_000);
  afterAll(() => closeTestApp(context));

  /** The stored `system_settings.value` and what a person used today. */
  const stored = (value: object, used = 0) => {
    let current: object = value;
    const row = () => prismaRow('SystemSettings', { value: current, updatedByUser: null });
    db.systemSettings.findUnique.mockImplementation(async () => row());
    const write = async (args: any) => {
      current = (args.data ?? args.update).value;
      return row();
    };
    db.systemSettings.update.mockImplementation(write);
    db.systemSettings.upsert.mockImplementation(write);
    db.aiUsageEvent.aggregate.mockResolvedValue({ _sum: { totalTokens: used } });
  };

  beforeEach(() => {
    resetPrismaMock();
    setupBaseMocks();
    stored(DEFAULT_SYSTEM_SETTINGS);
  });

  describe('budget routes', () => {
    it('anyone signed in reads their own budget; no cap is the default', async () => {
      const user = await createMockContributorUser(context);
      const { body } = await http().get('/api/ai-usage/me/budget').set(authHeader(user.accessToken)).expect(200);
      expect(body.data).toMatchObject({ limit: null, source: 'none', used: 0, remaining: null, warnAtPercent: 80, state: 'none' });
      expect(db.aiUsageEvent.aggregate.mock.calls[0][0].where.userId).toBe(user.id);
      await http().get('/api/ai-usage/me/budget').expect(401);
    });

    it("another person's budget needs ai_usage:read", async () => {
      const user = await createMockContributorUser(context);
      const admin = await createMockAdminUser(context);
      stored({ ...DEFAULT_SYSTEM_SETTINGS, aiUsage: { defaultDailyTokenCap: 10_000 } }, 8_000);
      const path = `/api/ai-usage/users/${user.id}/budget`;
      await http().get(path).set(authHeader(user.accessToken)).expect(403);
      const { body } = await http().get(path).set(authHeader(admin.accessToken)).expect(200);
      expect(body.data).toMatchObject({ limit: 10_000, source: 'default', used: 8_000, remaining: 2_000, state: 'warning' });
      await http().get(`/api/ai-usage/users/${UNKNOWN}/budget`).set(authHeader(admin.accessToken)).expect(404);
      await http().get('/api/ai-usage/users/nobody/budget').set(authHeader(admin.accessToken)).expect(400);
    });
  });

  it('the refusal is a 429 with its code, details and Retry-After, for an administrator too', async () => {
    const admin = await createMockAdminUser(context);
    stored({ ...DEFAULT_SYSTEM_SETTINGS, aiUsage: { defaultDailyTokenCap: 10_000 } }, 12_000);
    const service = context.module.get(TokenBudgetService, { strict: false });
    // No route checks the cap by itself: a read stands in for the start of a piece of work
    const read = jest.spyOn(service, 'getBudget').mockImplementation(async (id) => (await service.assertWithinBudget(id)) as never);
    const { body, headers } = await http().get('/api/ai-usage/me/budget').set(authHeader(admin.accessToken)).expect(429);
    read.mockRestore();
    expect(body).toMatchObject({
      statusCode: 429,
      code: 'TOKEN_BUDGET_EXCEEDED',
      message: "You reached today's AI budget. You can try again at 12:00 AM UTC.",
      details: { limit: 10_000, used: 12_000, resetsAt: expect.stringMatching(/T00:00:00\.000Z$/) },
    });
    const seconds = Number(headers['retry-after']);
    expect(Math.abs(Date.parse(body.details.resetsAt) - Date.now() - seconds * 1000)).toBeLessThan(5_000);
  });

  describe('PATCH /api/users/:id', () => {
    it('sets and clears the cap and audits the change', async () => {
      const admin = await createMockAdminUser(context);
      const user = await createMockContributorUser(context);
      db.user.update.mockImplementation(async ({ data }: any) => ({ ...prismaRow('User', { id: user.id, ...data }), userRoles: [] }));
      for (const dailyTokenCap of [2_000_000, null]) {
        const { body } = await http().patch(`/api/users/${user.id}`).set(authHeader(admin.accessToken)).send({ dailyTokenCap }).expect(200);
        expect(body.data.dailyTokenCap).toBe(dailyTokenCap);
        expect(db.user.update).toHaveBeenLastCalledWith(expect.objectContaining({ data: expect.objectContaining({ dailyTokenCap }) }));
        expect(db.auditEvent.create).toHaveBeenLastCalledWith({
          data: expect.objectContaining({ action: 'user:update', targetId: user.id, meta: { changes: { dailyTokenCap } } }),
        });
      }
    });

    it.each([999, 2_000_000_001, 1000.5, '5000'])('refuses %p', async (dailyTokenCap) => {
      const admin = await createMockAdminUser(context);
      await http().patch(`/api/users/${admin.id}`).set(authHeader(admin.accessToken)).send({ dailyTokenCap }).expect(400);
      expect(db.user.update).not.toHaveBeenCalled();
    });
  });

  describe('system settings', () => {
    it('are read, patched and replaced, and refused outside their limits', async () => {
      const auth = authHeader((await createMockAdminUser(context)).accessToken);
      const get = async () => (await http().get('/api/system-settings').set(auth).expect(200)).body.data.aiUsage;
      const patch = async (body: object, status = 200) => (await http().patch('/api/system-settings').set(auth).send(body).expect(status)).body.data?.aiUsage;

      // A row written before the block existed
      expect(await get()).toEqual({ defaultDailyTokenCap: null, warnAtPercent: 80, retentionDays: 365 });
      expect(await patch({ aiUsage: { defaultDailyTokenCap: 5000 } })).toEqual({ defaultDailyTokenCap: 5000, warnAtPercent: 80, retentionDays: 365 });
      expect(await patch({ aiUsage: { warnAtPercent: 60 } })).toMatchObject({ defaultDailyTokenCap: 5000, warnAtPercent: 60 });
      expect(await patch({ apiDocs: { enabled: true } })).toMatchObject({ defaultDailyTokenCap: 5000, warnAtPercent: 60 });
      expect(await patch({ aiUsage: { defaultDailyTokenCap: null } })).toMatchObject({ defaultDailyTokenCap: null, warnAtPercent: 60 });
      for (const aiUsage of [{ defaultDailyTokenCap: 999 }, { warnAtPercent: 96 }, { retentionDays: 3 }]) await patch({ aiUsage }, 400);

      const put = { ...DEFAULT_SYSTEM_SETTINGS, aiUsage: { defaultDailyTokenCap: 7000, warnAtPercent: 90, retentionDays: 0 } };
      const { body } = await http().put('/api/system-settings').set(auth).send(put).expect(200);
      expect(body.data.aiUsage).toEqual(put.aiUsage);
      expect(await get()).toEqual(put.aiUsage);
    });
  });

  /** Section 5: every route that calls a model, or starts a job that does, is refused before it creates or reads anything of its own. */
  describe('at the daily cap', () => {
    const model = `/api/semantic-models/${UNKNOWN}`;
    const ontology = `/api/ontologies/${UNKNOWN}`;
    const table = { connectionId: UNKNOWN, database: 'shop', schema: 'public', table: 'orders' };

    beforeEach(() => {
      stored({ ...DEFAULT_SYSTEM_SETTINGS, aiUsage: { defaultDailyTokenCap: 10_000 } }, 10_000);
      db.dataConnection.findUnique.mockResolvedValue(prismaRow('DataConnection', { id: UNKNOWN, dbType: 'postgresql', lastTestResult: true }));
      db.semanticModel.findUnique.mockResolvedValue(prismaRow('SemanticModel', { id: UNKNOWN, status: 'ready', model: { semantic_model: [{ name: 'shop', datasets: [] }] } }));
      db.semanticModelElement.count.mockResolvedValue(1);
      db.semanticModelElement.findMany.mockResolvedValue([]);
      const encryptedConfig = encrypt(JSON.stringify({ apiKey: 'k' }), getEncryptionKey());
      db.llmProvider.findUnique.mockResolvedValue(prismaRow('LlmProvider', { id: UNKNOWN, type: 'openai', encryptedConfig }));
      // By id the stored model, by name none that has it
      db.llmModel.findFirst.mockImplementation(async ({ where }: any) => (where.id ? prismaRow('LlmModel', { id: UNKNOWN, steps: null }) : null));
    });

    it.each<[string, string, object]>([
      ['a generation run', '/api/semantic-models/runs', { name: 'Shop', selection: [table] }],
      ['a regeneration', `${model}/runs`, { scope: 'datasets', datasets: ['orders'], contextMode: 'override', context: 'x', saveContext: true }],
      ['bulk synonym suggestions', `${model}/suggestions/synonyms`, {}],
      ['suggestions for one element', `${model}/elements/${UNKNOWN}/suggestions`, { target: 'synonyms' }],
      ['a draft', `${model}/elements/draft`, { kind: 'metric', request: 'revenue' }],
      ['a dataset query draft', `${model}/dataset-queries/draft`, { request: 'revenue by month' }],
      ['domains of a semantic model', `${model}/domains/suggest`, {}],
      ['domains of an ontology', `${ontology}/business/domains/suggest`, {}],
      ['a new ontology', '/api/ontologies', { name: 'Shop', semanticModelId: UNKNOWN }],
      ['a rebuild', `${ontology}/rebuild`, {}],
      ['a build retry', `${ontology}/build/retry`, {}],
      ['a provider test', `/api/llm/providers/${UNKNOWN}/test`, {}],
      ['a test of a stored model', `/api/llm/providers/${UNKNOWN}/models/${UNKNOWN}/test`, {}],
      ['a test of an unsaved model', `/api/llm/providers/${UNKNOWN}/models/test`, { model: 'model-a' }],
      ['a new model with a test', `/api/llm/providers/${UNKNOWN}/models`, { model: 'model-b', name: 'Model B', test: true }],
    ])('%s is refused with 429, and nothing is written', async (_name, path, body) => {
      const admin = await createMockAdminUser(context);
      const res = await http().post(path).set(authHeader(admin.accessToken)).send(body).expect(429);
      expect(res.body).toMatchObject({ code: 'TOKEN_BUDGET_EXCEEDED', details: { limit: 10_000, used: 10_000 } });
      expect(Number(res.headers['retry-after'])).toBeGreaterThan(0);
      for (const written of ['semanticModelRun', 'semanticModel', 'semanticModelSuggestionJob', 'ontology', 'ontologyBuild', 'llmTrace', 'llmProvider', 'llmModel', 'auditEvent']) {
        for (const write of ['create', 'update', 'updateMany', 'upsert']) expect(db[written][write]).not.toHaveBeenCalled();
      }
    });

    it('business concepts can still be read and edited', async () => {
      const user = await createMockAdminUser(context);
      const auth = authHeader(user.accessToken);
      expect((await http().get(`${ontology}/business`).set(auth)).status).not.toBe(429);
      expect((await http().post(`${ontology}/business/concepts`).set(auth).send({ concept: { name: 'Customer' } })).status).not.toBe(429);
    });

    it('without a cap nothing is refused, however much was used', async () => {
      stored(DEFAULT_SYSTEM_SETTINGS, 9_000_000);
      const admin = await createMockAdminUser(context);
      expect((await http().post(`${ontology}/rebuild`).set(authHeader(admin.accessToken))).status).not.toBe(429);
    });
  });
});
