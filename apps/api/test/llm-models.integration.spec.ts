import { ConfigService } from '@nestjs/config';
import { randomUUID } from 'crypto';
import request from 'supertest';
import { encrypt, getEncryptionKey } from '../src/common/utils/encryption.util';
import { setupBaseMocks } from './fixtures/mock-setup.helper';
import { authHeader, createMockAdminUser, createMockContributorUser, createMockViewerUser } from './helpers/auth-mock.helper';
import { closeTestApp, createTestApp, type TestContext } from './helpers/test-app.helper';
import { prismaRow } from './helpers/prisma-row.helper';
import { resetPrismaMock } from './mocks/prisma.mock';

/** The HTTP layer of the models API (#1390): who may call what, and what a person who manages no providers sees. The rules are in `llm-models-api.pg.integration.spec.ts`. */
describe('LLM models (integration)', () => {
  let context: TestContext;
  const ID = randomUUID();
  const MODEL = randomUUID();
  const base = `/api/llm/providers/${ID}/models`;

  beforeAll(async () => {
    context = await createTestApp({ useMockDatabase: true });
  });
  afterAll(async () => closeTestApp(context));
  beforeEach(() => {
    resetPrismaMock();
    setupBaseMocks();
  });

  const call = (method: string, path: string, token?: string, body: object = {}) => {
    const sent = (request(context.app.getHttpServer()) as any)[method](path);
    return (token ? sent.set(authHeader(token)) : sent).send(method === 'get' ? undefined : body);
  };

  describe.each([
    ['get', base, {}],
    ['post', base, { model: 'model-a', name: 'A' }],
    ['patch', `${base}/${MODEL}`, { enabled: true }],
    ['delete', `${base}/${MODEL}`, {}],
    ['post', `${base}/${MODEL}/test`, {}],
    ['post', `${base}/test`, { model: 'model-a' }],
    ['put', '/api/llm/default-model', { modelId: MODEL }],
    ['get', '/api/llm/providers?scope=all', {}],
    ['get', `/api/llm/models/${MODEL}/access`, {}],
    ['put', `/api/llm/models/${MODEL}/access`, { subject: { kind: 'everyone' }, level: 'use' }],
    ['delete', `/api/llm/models/${MODEL}/access/${ID}`, {}],
  ])('%s %s', (method, path, body) => {
    it('needs a sign-in, and is refused to a Contributor and a Viewer before anything is read or written', async () => {
      await call(method, path, undefined, body).expect(401);
      for (const user of [await createMockContributorUser(context), await createMockViewerUser(context)]) {
        await call(method, path, user.accessToken, body).expect(403);
      }
      const { llmModel, llmProvider, $transaction } = context.prismaMock as any;
      for (const used of [llmModel.findMany, llmModel.create, llmModel.update, llmModel.delete, llmProvider.findUnique, $transaction]) {
        expect(used).not.toHaveBeenCalled();
      }
    });

    it('answers an administrator', async () => {
      const admin = await createMockAdminUser(context);
      // The locked row of a Share route, which is raw SQL; no row is a 404
      (context.prismaMock as any).$queryRaw.mockResolvedValue([]);
      (context.prismaMock as any).accessGrant.findMany.mockResolvedValue([]);
      expect([200, 404]).toContain((await call(method, path, admin.accessToken, body)).status);
    });
  });

  describe('GET /api/llm/models', () => {
    /** The query decides, so the fake table applies it. */
    const rows = [
      { id: 'm1', name: 'Standard', isDefault: true, on: true },
      { id: 'm2', name: 'Large', isDefault: false, on: true },
      { id: 'm3', name: 'Switched off', isDefault: false, on: false },
    ];
    const everyModel = { enabled: true, provider: { enabled: true } };
    beforeEach(() => {
      (context.prismaMock.llmModel.findMany as jest.Mock).mockImplementation(async ({ where }: any) =>
        rows
          // [on, of a provider that is on; what AccessService adds, `{}` for an administrator]
          .filter((row) => (!where.AND[0].enabled || row.on) && (!where.AND[1].AND || row.isDefault))
          // More than was asked for: the answer must not pass a row on as it is
          .map(({ on: _on, ...row }) => ({ ...row, description: null, model: 'secret-name', prices: {}, steps: {}, lastTestMessage: 'x', provider: { id: 'p1', name: 'Main', encryptedConfig: 'SECRET' } })),
      );
    });
    const shown = (id: string, name: string, isDefault: boolean) => ({ id, name, description: null, provider: { id: 'p1', name: 'Main' }, isDefault, webSearch: false });

    it('needs a sign-in', () => call('get', '/api/llm/models').expect(401));

    it('shows every model that is on to an administrator, with nothing of the provider but its name', async () => {
      const admin = await createMockAdminUser(context);
      const { body } = await call('get', '/api/llm/models', admin.accessToken).expect(200);
      expect(body).toEqual({ data: { models: [shown('m1', 'Standard', true), shown('m2', 'Large', false)], available: true, defaultWebSearch: false } });
      expect((context.prismaMock.llmModel.findMany as jest.Mock).mock.calls[0][0].where).toEqual({ AND: [everyModel, {}] });
    });

    it('asks AccessService for anyone else: the default model, and those shared with them', async () => {
      for (const user of [await createMockContributorUser(context), await createMockViewerUser(context)]) {
        const { body } = await call('get', '/api/llm/models', user.accessToken).expect(200);
        expect(body).toEqual({ data: { models: [shown('m1', 'Standard', true)], available: true, defaultWebSearch: false } });
        const userId = user.id;
        const reached = { some: { OR: [{ subject: 'everyone' }, { userId }, { group: { members: { some: { userId } } } }] } };
        expect((context.prismaMock.llmModel.findMany as jest.Mock).mock.lastCall[0].where).toEqual({ AND: [everyModel, { AND: [{ OR: [{ isDefault: true }, { grants: reached }] }] }] });
      }
    });
  });

  describe('GET /api/llm/models without a model', () => {
    const answer = async () => (await call('get', '/api/llm/models', (await createMockViewerUser(context)).accessToken).expect(200)).body.data;
    beforeEach(() => {
      const db = context.prismaMock as any;
      db.llmModel.findMany.mockResolvedValue([]);
      db.llmProvider.findFirst.mockResolvedValue(null);
      db.userSettings.findUnique.mockResolvedValue(null);
    });
    const environment = (values: Record<string, string>) => {
      const config = context.module.get(ConfigService);
      const real = config.get.bind(config);
      jest.spyOn(config, 'get').mockImplementation(((key: string, ...rest: any[]) => (key.startsWith('llm.') ? values[key] : (real as any)(key, ...rest))) as any);
    };
    afterEach(() => jest.restoreAllMocks());

    it('says whether the environment answers, and nothing of it', async () => {
      environment({ 'llm.openai.apiKey': 'sk-secret', 'llm.openai.model': 'secret-model' });
      expect(await answer()).toEqual({ models: [], available: true, defaultWebSearch: true });
      environment({ 'llm.anthropic.apiKey': 'sk-secret' });
      expect(await answer()).toEqual({ models: [], available: false, defaultWebSearch: false });
      environment({});
      expect(await answer()).toEqual({ models: [], available: false, defaultWebSearch: false });
    });
  });

  describe('a body that does not fit is a 400', () => {
    it.each([
      ['post', base, { name: 'A' }],
      ['post', base, { model: 'model-a', name: 'x'.repeat(101) }],
      ['post', base, { model: 'model-a', name: 'A', description: 'x'.repeat(201) }],
      ['post', base, { model: 'model-a', name: 'A', enabled: true }],
      ['post', base, { model: 'model-a', name: 'A', steps: { describe: { model: 'model-b' } } }],
      ['post', base, { model: 'model-a', name: 'A', prices: { inputPerMTok: 1 } }],
      ['patch', `${base}/${MODEL}`, { model: 'another' }],
      ['patch', `${base}/${MODEL}`, { contextWindow: 0 }],
      ['patch', `${base}/${MODEL}`, { steps: { sql: { temperature: 3 } } }],
      ['post', `${base}/test`, {}],
      ['put', '/api/llm/default-model', { modelId: 'x' }],
      ['get', '/api/llm/providers?scope=some', {}],
    ])('%s %s %j', async (method, path, body) => {
      const admin = await createMockAdminUser(context);
      (context.prismaMock.llmProvider.findUnique as jest.Mock).mockResolvedValue(prismaRow('LlmProvider', { id: ID, type: 'openai', encryptedConfig: encrypt('{}', getEncryptionKey()) }));
      await call(method, path, admin.accessToken, body).expect(400);
    });
  });
});
