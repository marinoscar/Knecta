/**
 * QDS.5 (#671): HTTP contract of `POST /api/semantic-models/:id/dataset-queries/draft`:
 * RBAC, tokens, body validation, switches, provider and rate-limit errors, no
 * warehouse query, and logs and audit without any text. Prisma is mocked; the
 * catalog is a stub of the discovery service; the chat model is a fake.
 */
import request from 'supertest';
import { randomUUID } from 'crypto';
import { Logger } from '@nestjs/common';
import { TestContext, createTestApp, closeTestApp } from './helpers/test-app.helper';
import { resetPrismaMock } from './mocks/prisma.mock';
import { setupBaseMocks } from './fixtures/mock-setup.helper';
import { createMockContributorUser, createMockViewerUser, createMockAdminUser, authHeader } from './helpers/auth-mock.helper';
import { LlmService } from '../src/llm/llm.service';
import { AgentService } from '../src/semantic-models/agent/agent.service';
import { SystemSettingsService } from '../src/settings/system-settings/system-settings.service';
import { DiscoveryService } from '../src/discovery/discovery.service';
import { SemanticModelSourcesService } from '../src/semantic-models/sources/semantic-model-sources.service';
import { DatasetQueryDraftService } from '../src/semantic-models/dataset-queries/dataset-query-draft.service';
import { fakeSuggestLlm } from '../src/semantic-models/suggestions/__tests__/fake-suggest-llm';

const MODEL_ID = '123e4567-e89b-12d3-a456-426614174671';
const OTHER_ID = '00000000-0000-4000-8000-000000000000';
const URL = `/api/semantic-models/${MODEL_ID}/dataset-queries/draft`;
const SOURCE = { key: 'shop-warehouse', connectionId: 'c-1', connectionName: 'Shop', dbType: 'postgresql', databaseName: 'shop' };
const SQL = 'SELECT s.secret_column\nFROM public.secret_table s';
const BODY = { request: 'SECRETREQUEST', currentSql: SQL, history: [{ role: 'user', text: 'SECRETHISTORY' }] };
const SECRET = /SECRET|secret_table|secret_column/;

describe('Dataset query draft (HTTP, QDS.5)', () => {
  let context: TestContext;
  let answer: unknown;
  let fake: ReturnType<typeof fakeSuggestLlm>;
  let settings: Record<string, unknown>;
  let getChatModel: jest.SpyInstance;
  let discoverySpies: Record<string, jest.SpyInstance>;
  let logSpies: jest.SpyInstance[];

  const server = () => context.app.getHttpServer();
  const audits = () =>
    (context.prismaMock.auditEvent.create as jest.Mock).mock.calls
      .map((c: any[]) => c[0].data)
      .filter((d: any) => d.action === 'semantic_model.dataset_query_drafted');
  const post = async (body: unknown, url = URL) => {
    const user = await createMockContributorUser(context);
    return request(server()).post(url).set(authHeader(user.accessToken)).send(body as object);
  };

  beforeAll(async () => {
    context = await createTestApp({ useMockDatabase: true });
  });

  afterAll(async () => {
    await closeTestApp(context);
  });

  beforeEach(async () => {
    resetPrismaMock();
    setupBaseMocks();
    jest.restoreAllMocks();
    await context.app.get(DatasetQueryDraftService).limiter.reset();
    settings = {};
    answer = { sql: SQL, explanation: 'One row each.', write_requested: false };
    fake = fakeSuggestLlm(() => answer);

    (context.prismaMock.semanticModel.findUnique as jest.Mock).mockImplementation(async ({ where }: any) =>
      where.id === MODEL_ID ? { id: MODEL_ID, model: {}, generationContext: 'SECRETCONTEXT' } : null,
    );
    (context.prismaMock.llmTrace.create as jest.Mock).mockResolvedValue({ id: 'trace-1' });
    (context.prismaMock.auditEvent.create as jest.Mock).mockResolvedValue({});

    const llm = context.app.get(LlmService) as any;
    jest.spyOn(context.app.get(AgentService), 'resolveAgentConfig').mockResolvedValue({ provider: 'openai', agentConfig: undefined } as any);
    jest.spyOn(llm, 'resolveSemanticModelPhaseConfig').mockResolvedValue({ config: {}, info: { model: 'gpt-test' } });
    getChatModel = jest.spyOn(context.app.get(LlmService), 'getChatModel').mockImplementation(async () => fake.llm);
    jest.spyOn(context.app.get(SystemSettingsService), 'getSettings').mockImplementation(async () => settings as any);
    jest.spyOn(context.app.get(SemanticModelSourcesService), 'sourcesOf').mockResolvedValue([SOURCE] as any);

    // Every method of the discovery service is watched; only the catalog ones answer
    const discovery = context.app.get(DiscoveryService) as any;
    discoverySpies = {};
    for (const name of Object.getOwnPropertyNames(DiscoveryService.prototype)) {
      if (name === 'constructor') continue;
      discoverySpies[name] = jest.spyOn(discovery, name).mockImplementation(async () => {
        throw new Error(`unexpected discovery call ${name}`);
      });
    }
    discoverySpies.supportsCatalog.mockResolvedValue(true);
    discoverySpies.listSchemas.mockResolvedValue({ data: [{ name: 'public' }] });
    discoverySpies.listTables.mockResolvedValue({ data: [{ name: 'secret_table', type: 'TABLE' }] });
    discoverySpies.listColumns.mockResolvedValue({ data: [{ name: 'secret_column', dataType: 'text', isNullable: true, isPrimaryKey: false }] });
    discoverySpies.getForeignKeys.mockResolvedValue({ data: [] });
    discoverySpies.listUniqueConstraints.mockResolvedValue({ data: [] });
    logSpies = (['log', 'warn', 'error', 'debug', 'verbose'] as const).map((m) => jest.spyOn(Logger.prototype, m).mockImplementation(() => undefined));
  });

  const expectNoText = () => {
    const logged = JSON.stringify([audits(), ...logSpies.map((s) => s.mock.calls)]);
    expect(logged).not.toMatch(SECRET);
  };
  const calledDiscovery = () => Object.keys(discoverySpies).filter((n) => discoverySpies[n].mock.calls.length > 0);
  const CATALOG = ['supportsCatalog', 'listSchemas', 'listTables', 'listColumns', 'getForeignKeys', 'listUniqueConstraints'];

  it('200 with the response shape, catalog reads only, audit and logs without text', async () => {
    const res = await post(BODY).then((r) => r);
    expect(res.status).toBe(200);
    expect(res.body.data).toEqual({
      sql: SQL,
      explanation: 'One row each.',
      reads: [{ sourceKey: 'shop-warehouse', database: 'shop', schema: 'public', table: 'secret_table' }],
      changed: [],
      problems: [],
      traceId: 'trace-1',
    });
    expect(calledDiscovery().filter((n) => !CATALOG.includes(n))).toEqual([]);
    expect(audits()).toHaveLength(1);
    expectNoText();
  });

  it('401 without a token, 403 without semantic_models:write: no model call, no audit', async () => {
    await request(server()).post(URL).send(BODY).expect(401);
    const viewer = await createMockViewerUser(context);
    await request(server()).post(URL).set(authHeader(viewer.accessToken)).send(BODY).expect(403);
    expect(fake.prompts).toHaveLength(0);
    expect(audits()).toHaveLength(0);
    expect(calledDiscovery()).toEqual([]);
  });

  it('200 for an administrator', async () => {
    const admin = await createMockAdminUser(context);
    await request(server()).post(URL).set(authHeader(admin.accessToken)).send(BODY).expect(200);
  });

  describe('a personal access token, as on the other write routes', () => {
    const rows = new Map<string, any>();
    beforeEach(() => {
      const d = context.prismaMock.personalAccessToken;
      d.create.mockImplementation(async ({ data }: any) => {
        const row = { id: randomUUID(), lastUsedAt: null, revokedAt: null, createdAt: new Date(), ...data };
        rows.set(row.tokenHash, row);
        return row;
      });
      d.findUnique.mockImplementation(async ({ where }: any) => {
        const r = rows.get(where.tokenHash);
        return r ? { ...r, user: await context.prismaMock.user.findUnique({ where: { id: r.userId } }) } : null;
      });
      d.update.mockResolvedValue({});
    });
    const pat = async (user: { accessToken: string }) => {
      const res = await request(server())
        .post('/api/pat')
        .set(authHeader(user.accessToken))
        .send({ name: 'ci', durationValue: 1, durationUnit: 'days' })
        .expect(201);
      return (res.body.data ?? res.body).token as string;
    };

    it('200 with the token of a user with the permission, 403 without it', async () => {
      const writer = await pat(await createMockContributorUser(context, 'writer@example.com'));
      await request(server()).post(URL).set(authHeader(writer)).send(BODY).expect(200);
      const viewer = await pat(await createMockViewerUser(context, 'viewer@example.com'));
      await request(server()).post(URL).set(authHeader(viewer)).send(BODY).expect(403);
    });
  });

  it.each<[string, unknown]>([
    ['no body', {}],
    ['a request of white space', { request: '   ' }],
    ['a request of 2,001 characters', { request: 'r'.repeat(2001) }],
    ['a request that is no string', { request: 5 }],
    ['11 turns of history', { request: 'r', history: Array.from({ length: 11 }, () => ({ role: 'user', text: 't' })) }],
    ['a system role in history', { request: 'r', history: [{ role: 'system', text: 't' }] }],
    ['a turn without text', { request: 'r', history: [{ role: 'user' }] }],
    ['a turn of 4,001 characters', { request: 'r', history: [{ role: 'user', text: 't'.repeat(4001) }] }],
    ['an unknown key in a turn', { request: 'r', history: [{ role: 'user', text: 't', sql: 'x' }] }],
    ['an unknown key', { request: 'r', testResult: [] }],
    ['a currentSql over 100,000 characters', { request: 'r', currentSql: 'x'.repeat(100_001) }],
    ['21 source keys', { request: 'r', sourceKeys: Array.from({ length: 21 }, (_, i) => `k${i}`) }],
  ])('400 for %s', async (_name, body) => {
    const res = await post(body);
    expect(res.status).toBe(400);
    expect(fake.prompts).toHaveLength(0);
    expect(audits()).toHaveLength(0);
  });

  it('takes 2,000 characters, 10 turns and nulls for the optional members', async () => {
    const res = await post({
      request: 'r'.repeat(2000),
      history: Array.from({ length: 10 }, (_, i) => ({ role: i % 2 ? 'assistant' : 'user', text: 't' })),
      currentSql: null,
      sourceKeys: null,
    });
    expect(res.status).toBe(200);
  });

  it('400 for an id that is no uuid, 404 for an unknown model', async () => {
    expect((await post(BODY, '/api/semantic-models/abc/dataset-queries/draft')).status).toBe(400);
    expect((await post(BODY, `/api/semantic-models/${OTHER_ID}/dataset-queries/draft`)).status).toBe(404);
    expect(fake.prompts).toHaveLength(0);
  });

  it.each([
    ['QUERY_DATASETS_DISABLED', { enabled: false }],
    ['QUERY_DRAFT_DISABLED', { ai: { enabled: false } }],
  ])('403 %s', async (code, queryDatasets) => {
    settings = { semanticModel: { queryDatasets } };
    const res = await post(BODY);
    expect([res.status, res.body.code]).toEqual([403, code]);
    expect(fake.prompts).toHaveLength(0);
    expect(calledDiscovery()).toEqual([]);
  });

  it('409 LLM_NOT_CONFIGURED, no catalog read, no trace', async () => {
    getChatModel.mockRejectedValue(new Error('SECRET no provider'));
    const res = await post(BODY);
    expect([res.status, res.body.code]).toEqual([409, 'LLM_NOT_CONFIGURED']);
    expect(calledDiscovery()).toEqual([]);
    expect(context.prismaMock.llmTrace.create).not.toHaveBeenCalled();
    expectNoText();
  });

  it('429 on the 21st call of one user; another user goes on', async () => {
    const user = await createMockContributorUser(context, 'one@example.com');
    const send = () => request(server()).post(URL).set(authHeader(user.accessToken)).send(BODY);
    for (let i = 0; i < 20; i += 1) await send().expect(200);
    const res = await send().expect(429);
    expect(res.body.code).toBe('RATE_LIMITED');
    expect(res.body.details.retryAfterSeconds).toBeGreaterThan(0);
    expect(fake.prompts).toHaveLength(20);

    const other = await createMockContributorUser(context, 'two@example.com');
    await request(server()).post(URL).set(authHeader(other.accessToken)).send(BODY).expect(200);
  });

  it.each<[string, number, () => unknown]>([
    ['refused', 200, () => (answer = { sql: 'DELETE FROM public.secret_table', explanation: 'SECRET', write_requested: false })],
    ['write_requested', 200, () => (answer = { sql: null, explanation: 'SECRET', write_requested: true })],
    ['invalid_response', 502, () => (answer = { other: 'SECRET' })],
    ['llm_error', 502, () => (fake = fakeSuggestLlm(() => ({}), { throws: true }))],
  ])('outcome %s answers %i and writes no text to logs or audit', async (outcome, status, arrange) => {
    arrange();
    const res = await post(BODY);
    expect(res.status).toBe(status);
    if (status === 502) expect(JSON.stringify(res.body)).not.toMatch(SECRET);
    else expect(res.body.data.sql).toBeNull();
    expect(audits()[0].meta.outcome).toBe(outcome);
    expectNoText();
  });

  it('503 CATALOG_UNAVAILABLE without the text of the driver', async () => {
    discoverySpies.listSchemas.mockRejectedValue(new Error('SECRET host 10.0.0.5'));
    const res = await post(BODY);
    expect([res.status, res.body.code]).toEqual([503, 'CATALOG_UNAVAILABLE']);
    expect(JSON.stringify(res.body)).not.toMatch(SECRET);
    expectNoText();
  });
});
