import request from 'supertest';
import { randomUUID } from 'crypto';
import { Logger } from '@nestjs/common';
import { TestContext, createTestApp, closeTestApp } from './helpers/test-app.helper';
import { OutputCapture } from './helpers/auth-pg.helper';
import { resetPrismaMock } from './mocks/prisma.mock';
import { setupBaseMocks } from './fixtures/mock-setup.helper';
import { createMockSystemSettings } from './fixtures/test-data.factory';
import {
  TestUser,
  createMockAdminUser,
  createMockContributorUser,
  createMockViewerUser,
  authHeader,
} from './helpers/auth-mock.helper';
import { AnswersController } from '../src/data-agent/answers/answers.controller';

/**
 * ANS.2 (#973) and Insights (ANS.7, #978): the Answers routes over HTTP with a mocked database:
 * permissions, the switch, validation, the query scope, the rate limits,
 * personal access tokens, and no question or comment in an audit row or a log
 * line. What the SQL selects is proved on PostgreSQL by
 * `data-agent-answers.pg.integration.spec.ts`.
 */

type Row = Record<string, any>;

const QUESTION = 'planted-question how much did ZZ-Customer spend';
const COMMENT = 'planted-comment the total for Lucía Herrera is wrong';
const SQL = "SELECT 'planted-sql-literal'";
const ANSWER = 'planted-answer-text';
const PLANTED = ['planted-question', 'ZZ-Customer', 'planted-comment', 'Lucía', 'planted-sql-literal', ANSWER];

describe('Data Agent Answers (Integration)', () => {
  let context: TestContext;
  let admin: TestUser;
  let ontologyId: string;
  let chatId: string;
  /** Rated, so a reviewer may read it. */
  let ratedId: string;
  /** No feedback and no review. */
  let unratedId: string;
  const requestLog: string[] = [];

  beforeAll(async () => {
    process.env.ENCRYPTION_KEY = randomUUID().replace(/-/g, '');
    context = await createTestApp({ useMockDatabase: true, requestLog: (line) => requestLog.push(line) });
  });

  afterAll(async () => {
    await closeTestApp(context);
  });

  const sqlText = (sql: any): string => sql.strings.join('?');
  const statements = () => context.prismaMock.$queryRaw.mock.calls.map((c: any) => c[0]).filter((s: any) => s?.strings);

  const created = (minute: number) => new Date(Date.UTC(2026, 0, 1, 12, minute));
  const message = (id: string) => ({
    id,
    chatId,
    role: 'assistant',
    content: ANSWER,
    status: 'complete',
    createdAt: created(id === ratedId ? 2 : 1),
    metadata: { toolCalls: [{ name: 'query_database', args: { sql: SQL } }], diagnostics: { signals: [] }, activity: [] },
    heartbeatAt: null,
    stopRequestedAt: null,
  });
  const summaryRow = (id: string) => ({
    messageId: id,
    chatId,
    userId: 'owner-id',
    createdAt: created(id === ratedId ? 2 : 1),
    status: 'complete',
    deepResearch: false,
    hasCannotAnswer: false,
    hasError: false,
    tier: 'simple',
    durationMs: 10,
    llmCallCount: 1,
    signals: null,
    tokensUsed: null,
    provider: null,
    modelsByPhase: null,
    usedVerifiedQuery: false,
    usedVerifiedQueryId: null,
    isReply: false,
  });

  /** Two answers as Insights reads them: one rated, one refused with a sentence that holds SQL. */
  const insightsRows = () =>
    [
      { messageId: ratedId, cannotAnswer: null, evidenceDatasets: ['orders'], provider: 'openai', model: 'gpt-5.5', durationMs: 900, tokensTotal: 120 },
      {
        messageId: unratedId,
        cannotAnswer: { reason: `The query ${SQL} failed: ${ANSWER}`, detail: QUESTION },
        evidenceDatasets: null,
        provider: null,
        model: null,
        durationMs: null,
        tokensTotal: null,
      },
    ].map((row) => ({ userId: 'owner-id', createdAt: created(2), status: 'complete', hasError: false, usedVerifiedQuery: false, ...row }));

  beforeEach(async () => {
    resetPrismaMock();
    setupBaseMocks();
    requestLog.length = 0;
    // The limiters live on the controller instance: start each test empty
    const controller = context.app.get(AnswersController);
    for (const limiter of [controller.listLimiter, controller.summaryLimiter, controller.insightsLimiter, controller.viewLimiter]) await limiter.reset();

    ontologyId = randomUUID();
    chatId = randomUUID();
    ratedId = randomUUID();
    unratedId = randomUUID();
    const p = context.prismaMock;
    p.ontology.findUnique.mockImplementation((async ({ where }: Row) => 
      where.id === ontologyId
        ? { id: ontologyId, semanticModel: { model: { semantic_model: [{ datasets: [{ name: 'orders', source: 'db.shop.orders' }] }] } } }
        : null) as any);
    p.$queryRaw.mockImplementation((async (sql: any) => {
      if (!sql?.strings) return [{ 1: 1 }];
      const text = sqlText(sql);
      if (text.includes('AS "toVerify"')) return [{ answers: 2, helpful: 0, notRight: 1, openReviews: 0, cannotAnswer: 0, toVerify: 0 }];
      if (text.includes('AS "total"')) return [{ total: 2 }];
      if (text.includes('AS "evidenceDatasets"')) return insightsRows();
      return [summaryRow(ratedId), summaryRow(unratedId)];
    }) as any);
    p.dataChatMessage.findFirst.mockImplementation((async ({ where }: Row) =>
      [ratedId, unratedId].includes(where.id) && where.chat.ontologyId === ontologyId ? message(where.id) : null) as any);
    p.dataChatMessage.findMany.mockResolvedValue([{ chatId, content: QUESTION, createdAt: created(1) }] as any);
    p.dataAgentAnswerFeedback.findMany.mockImplementation((async ({ where }: Row) => {
      const ids = where.messageId ? [where.messageId.in ?? where.messageId].flat() : [ratedId];
      if (!ids.includes(ratedId)) return [];
      return [
        {
          messageId: ratedId,
          userId: 'owner-id',
          rating: 'down',
          reason: 'wrong_number',
          comment: COMMENT,
          reviewRequested: true,
          reviewStatus: 'open',
          createdAt: created(3),
          updatedAt: created(3),
          user: { displayName: 'Ana Ruiz', providerDisplayName: null },
        },
      ];
    }) as any);
    p.dataAgentAnswerReview.findUnique.mockResolvedValue(null);
    p.dataAgentAnswerReview.findMany.mockResolvedValue([]);
    p.dataAgentVerifiedQuery.findMany.mockResolvedValue([]);
    p.auditEvent.create.mockResolvedValue({} as any);
    // The answers have a fixed date: no history window unless a test sets one
    diagnosticsSettings({ retentionDays: 0 });
    admin = await createMockAdminUser(context, 'admin@example.com');
  });

  afterEach(() => jest.restoreAllMocks());

  const server = () => context.app.getHttpServer();
  const base = () => `/api/ontologies/${ontologyId}/answers`;
  const admins = () => ({ list: base(), summary: `${base()}/summary`, insights: `${base()}/insights` });
  const one = (id = ratedId) => `${base()}/${id}`;
  const all = () => [...Object.values(admins()), one()];
  const get = (url: string, user: TestUser | string = admin) =>
    request(server())
      .get(url)
      .set(authHeader(typeof user === 'string' ? user : user.accessToken));
  const audits = () =>
    context.prismaMock.auditEvent.create.mock.calls
      .map((c: any) => c[0].data)
      .filter((d: any) => String(d.action).startsWith('data_agent.answer'));

  const diagnosticsSettings = (diagnostics: Row) => {
    const settings: any = createMockSystemSettings();
    context.prismaMock.systemSettings.findUnique.mockResolvedValue({ ...settings, value: { ...settings.value, dataAgent: { diagnostics } } });
  };
  const switchOff = () => diagnosticsSettings({ enabled: false, retentionDays: 0 });

  const tokenOf = (user: TestUser) => {
    context.prismaMock.personalAccessToken.findUnique.mockImplementation((async () => ({
      id: randomUUID(),
      userId: user.id,
      expiresAt: new Date(Date.now() + 3_600_000),
      revokedAt: null,
      lastUsedAt: new Date(),
      user: await context.prismaMock.user.findUnique({ where: { id: user.id } }),
    })) as any);
    context.prismaMock.personalAccessToken.update.mockResolvedValue({} as any);
    return `pat_${'a1'.repeat(32)}`;
  };

  describe('access', () => {
    it('an Admin gets the list, the summary, Insights and any answer', async () => {
      const list = (await get(base()).expect(200)).body.data;
      expect(list).toMatchObject({ total: 2, page: 1, pageSize: 50, totalPages: 1 });
      expect(list.items[0]).toMatchObject({ messageId: ratedId, question: QUESTION, rating: 'down', reason: 'wrong_number', tokens: null });

      expect((await get(`${base()}/summary`).expect(200)).body.data).toEqual({
        answers: 2,
        rated: 1,
        helpful: 0,
        notRight: 1,
        openReviews: 0,
        cannotAnswer: 0,
        toVerify: 0,
      });

      context.prismaMock.dataAgentVerifiedQuery.findMany.mockResolvedValue([{ sql: 'SELECT 1 FROM shop.orders', sourceMessageId: null }] as any);
      const insights = (await get(`${base()}/insights?from=2026-01-01T00:00:00Z&to=2026-01-05T00:00:00Z`).expect(200)).body.data;
      expect(insights).toEqual({
        period: { from: '2026-01-01T00:00:00.000Z', to: '2026-01-05T00:00:00.000Z' },
        timeZone: 'UTC',
        truncated: false,
        totals: {
          answers: 2,
          rated: 1,
          helpful: 0,
          notRight: 1,
          openReviews: 1,
          toVerify: 0,
          verifiedQueries: 1,
          medianDurationMs: 900,
          tokensPerAnswer: 120,
          tokensTotal: 120,
        },
        outcomes: expect.objectContaining({ answer: 1, cannot_answer: 1 }),
        weekly: [{ weekStart: '2025-12-29', helpful: 0, notRight: 1 }],
        reasons: expect.arrayContaining([{ reason: 'wrong_number', count: 1 }]),
        datasets: [{ dataset: 'orders', answers: 1, rated: 1, helpful: 0, verifiedQueries: 1 }],
        models: expect.arrayContaining([expect.objectContaining({ provider: 'openai', model: 'gpt-5.5', answers: 1, medianDurationMs: 900 })]),
        cannotAnswer: [{ topic: 'other', kind: 'reason', questions: 1, people: 1 }],
      });
      context.prismaMock.dataAgentVerifiedQuery.findMany.mockResolvedValue([]);

      for (const id of [ratedId, unratedId]) {
        const detail = (await get(one(id)).expect(200)).body.data;
        expect(detail.summary.messageId).toBe(id);
        expect(detail.fullAccess).toBe(true);
        expect(detail.message.metadata).toMatchObject({ diagnostics: { signals: [] }, activity: [] });
        expect(detail.conversation.map((c: Row) => c.messageId)).toEqual([unratedId, ratedId]);
        expect(detail.canSaveVerified).toEqual({ allowed: true, reason: null, sql: SQL });
      }
    });

    it('401 without a token', async () => {
      for (const url of all()) await request(server()).get(url).expect(401);
    });

    it('a Contributor reads an answer with feedback, gets 403 on one without and sees no unrated answer in the conversation', async () => {
      const contributor = await createMockContributorUser(context, 'c@example.com');
      for (const url of Object.values(admins())) await get(url, contributor).expect(403);
      expect(statements()).toHaveLength(0);

      const detail = (await get(one(), contributor).expect(200)).body.data;
      expect(detail.feedback).toEqual([expect.objectContaining({ comment: COMMENT, userName: 'Ana Ruiz', rating: 'down' })]);
      expect(detail.conversation.map((c: Row) => c.messageId)).toEqual([ratedId]);
      expect(detail.fullAccess).toBe(false);
      expect(Object.keys(detail.message.metadata)).toEqual(['toolCalls']);
      await get(one(unratedId), contributor).expect(403);
      expect(audits().map((a: any) => a.targetId)).toEqual([ratedId]);
    });

    it('a Contributor reads an answer that has a review and no feedback', async () => {
      const contributor = await createMockContributorUser(context, 'c@example.com');
      const now = created(4);
      context.prismaMock.dataAgentAnswerReview.findUnique.mockResolvedValue({
        messageId: unratedId,
        chatId,
        ontologyId,
        rootCause: 'other',
        expectedOutcome: null,
        expectedDatasets: [],
        expectedConcepts: [],
        correctedSql: null,
        correctedSqlCheckedAt: null,
        note: null,
        keepTraces: false,
        keepTracesSetAt: null,
        createdBy: null,
        updatedBy: null,
        createdAt: now,
        updatedAt: now,
      });
      context.prismaMock.dataAgentAnswerReview.findMany.mockResolvedValue([{ messageId: unratedId }] as any);
      const detail = (await get(one(unratedId), contributor).expect(200)).body.data;
      expect(detail.review).toMatchObject({ messageId: unratedId, rootCause: 'other' });
      expect(detail.conversation.map((c: Row) => c.messageId)).toEqual([unratedId, ratedId]);
    });

    it('a Viewer gets 403 on every route, switch on or off; nothing is read or audited', async () => {
      const viewer = await createMockViewerUser(context, 'v@example.com');
      for (const url of all()) await get(url, viewer).expect(403);
      switchOff();
      for (const url of all()) await get(url, viewer).expect(403);
      expect(statements()).toHaveLength(0);
      expect(context.prismaMock.dataChatMessage.findFirst).not.toHaveBeenCalled();
      expect(audits()).toHaveLength(0);
    });

    it('with the switch off the list, summary and Insights are 404, before validation, and a reviewer keeps reading', async () => {
      const contributor = await createMockContributorUser(context, 'c@example.com');
      switchOff();
      for (const url of Object.values(admins())) await get(url).expect(404);
      await get(`${base()}?outcome=nope`).expect(404);
      await get(`${base()}/insights?from=nope`).expect(404);
      expect(statements()).toHaveLength(0);
      expect(audits()).toHaveLength(0);

      const detail = (await get(one(), contributor).expect(200)).body.data;
      expect(detail.conversation.map((c: Row) => c.messageId)).toEqual([ratedId]);
      await get(one(unratedId), contributor).expect(403);
      // An Admin keeps only the access of a reviewer
      const reduced = (await get(one()).expect(200)).body.data;
      expect(reduced).toMatchObject({ fullAccess: false, conversation: [{ messageId: ratedId }] });
      expect(Object.keys(reduced.message.metadata)).toEqual(['toolCalls']);
      await get(one(unratedId)).expect(404);
    });

    it('a personal access token works as the signed-in user does', async () => {
      const contributor = await createMockContributorUser(context, 'c@example.com');
      const adminToken = tokenOf(admin);
      for (const url of [...all(), one(unratedId)]) await get(url, adminToken).expect(200);
      expect(audits().every((a: any) => a.actorUserId === admin.id)).toBe(true);

      const contributorToken = tokenOf(contributor);
      await get(base(), contributorToken).expect(403);
      await get(`${base()}/summary`, contributorToken).expect(403);
      await get(`${base()}/insights`, contributorToken).expect(403);
      await get(one(), contributorToken).expect(200);
      await get(one(unratedId), contributorToken).expect(403);
    });

    it('404 for an unknown ontology or message', async () => {
      const other = `/api/ontologies/${randomUUID()}/answers`;
      for (const url of [other, `${other}/summary`, `${other}/insights`, `${other}/${ratedId}`, one(randomUUID())]) await get(url).expect(404);
      expect(audits()).toHaveLength(0);
    });
  });

  it('every statement excludes benchmark chats and answers still generating, within one ontology', async () => {
    await get(base()).expect(200);
    await get(`${base()}/summary`).expect(200);
    await get(`${base()}/insights`).expect(200);
    await get(one()).expect(200);
    expect(statements().length).toBeGreaterThanOrEqual(5);
    for (const sql of statements()) {
      expect(sqlText(sql)).toContain('c.benchmark_id IS NULL');
      expect(sqlText(sql)).toContain("m.status <> 'generating'");
      expect(sql.values).toContain(ontologyId);
    }
    expect(context.prismaMock.dataChatMessage.findFirst.mock.calls[0][0].where).toMatchObject({
      role: 'assistant',
      status: { not: 'generating' },
      chat: { ontologyId, benchmarkId: null },
    });
  });

  describe('the history window (ANS.4, #975)', () => {
    const DAY = 24 * 60 * 60 * 1000;
    const errorOf = async (url: string, user: TestUser = admin) => {
      const { status, body } = await get(url, user);
      return { status, code: body.code };
    };

    it('the list says where the history starts when it cuts the period, and null when it does not', async () => {
      const historyFrom = async (query = '') => (await get(`${base()}${query}`).expect(200)).body.data.historyFrom;
      expect(await historyFrom()).toBeNull();
      diagnosticsSettings({ retentionDays: 30 });
      const start = Date.now() - 30 * DAY;
      const cut = Date.parse(await historyFrom());
      expect(cut).toBeGreaterThanOrEqual(start);
      expect(cut).toBeLessThanOrEqual(Date.now() - 30 * DAY);
      expect(await historyFrom(`?from=${new Date(Date.now() - 29 * DAY).toISOString()}`)).toBeNull();
    });

    it('Insights starts its period at the cutoff', async () => {
      diagnosticsSettings({ retentionDays: 7 });
      const { period } = (await get(`${base()}/insights`).expect(200)).body.data;
      const length = Date.parse(period.to) - Date.parse(period.from);
      expect(Math.abs(length - 7 * DAY)).toBeLessThan(5_000);
    });

    it('an older answer is 404 ANSWER_OUTSIDE_HISTORY for an Admin and a reviewer who may read it; a kept one is returned', async () => {
      const contributor = await createMockContributorUser(context, 'c@example.com');
      diagnosticsSettings({ retentionDays: 90 });
      expect(await errorOf(one())).toEqual({ status: 404, code: 'ANSWER_OUTSIDE_HISTORY' });
      expect(await errorOf(one(), contributor)).toEqual({ status: 404, code: 'ANSWER_OUTSIDE_HISTORY' });
      const refused = await errorOf(one(unratedId), contributor);
      expect(refused.status).toBe(403);
      expect(refused.code).not.toBe('ANSWER_OUTSIDE_HISTORY');
      expect(statements()).toHaveLength(0);
      expect(audits()).toHaveLength(0);

      context.prismaMock.dataAgentAnswerReview.findMany.mockResolvedValue([{ messageId: ratedId }] as any);
      for (const user of [admin, contributor]) expect((await get(one(), user).expect(200)).body.data.summary.messageId).toBe(ratedId);
    });
  });

  it('passes each filter and the page to the query as bound values', async () => {
    const userId = randomUUID();
    await get(
      `${base()}?from=2026-01-01T00:00:00Z&to=2026-02-01T00:00:00Z&outcome=answer&mode=standard&rating=up&signal=slow_call&userId=${userId}&verified=yes&model=gpt-5.5&page=3&pageSize=10`,
    ).expect(200);
    const [list] = statements().filter((s: any) => sqlText(s).includes('AS "tokensUsed"'));
    expect(list.values).toEqual(
      expect.arrayContaining([new Date('2026-01-01T00:00:00Z'), new Date('2026-02-01T00:00:00Z'), userId, 'answer', 'gpt-5.5']),
    );
    expect(list.values.slice(-2)).toEqual([10, 20]);
    expect(audits()[0].meta.filters).toMatchObject({ verified: 'yes', model: 'gpt-5.5', rating: 'up' });
  });

  it('Insights reads the last 30 days unless the period says otherwise', async () => {
    const day = 24 * 60 * 60 * 1000;
    const before = Date.now();
    const { period } = (await get(`${base()}/insights?from=&to=`).expect(200)).body.data;
    expect(Date.parse(period.to)).toBeGreaterThanOrEqual(before);
    expect(Date.parse(period.to) - Date.parse(period.from)).toBe(30 * day);
    expect(statements()[0].values).toEqual(expect.arrayContaining([new Date(period.from), new Date(period.to)]));
    const upTo = (await get(`${base()}/insights?to=2026-03-31T00:00:00Z`).expect(200)).body.data.period;
    expect(upTo).toEqual({ from: '2026-03-01T00:00:00.000Z', to: '2026-03-31T00:00:00.000Z' });
  });

  it('Insights with allTime=true starts at the oldest answer; allTime=false is the default period', async () => {
    const before = Date.now();
    const { period, totals } = (await get(`${base()}/insights?allTime=true`).expect(200)).body.data;
    expect(period.from).toBe(created(2).toISOString());
    expect(Date.parse(period.to)).toBeGreaterThanOrEqual(before);
    expect(totals.answers).toBe(2);
    expect(statements()[0].values.filter((v: unknown) => v instanceof Date)).toEqual([new Date(period.to)]);
    const upTo = (await get(`${base()}/insights?allTime=true&to=2026-01-20T00:00:00Z`).expect(200)).body.data.period;
    expect(upTo).toEqual({ from: created(2).toISOString(), to: '2026-01-20T00:00:00.000Z' });
    const off = (await get(`${base()}/insights?allTime=false`).expect(200)).body.data.period;
    expect(Date.parse(off.to) - Date.parse(off.from)).toBe(30 * 24 * 60 * 60 * 1000);
  });

  it('400 for a filter, page or id that is not valid', async () => {
    const bad = [
      'outcome=nope',
      'mode=fast',
      'rating=meh',
      'signal=anything',
      'userId=1',
      'verified=maybe',
      'savable=maybe',
      `model=${encodeURIComponent('gpt 5')}`,
      `model=${'a'.repeat(201)}`,
      'from=2026-01-01',
      'from=2026-02-01T00:00:00Z&to=2026-01-01T00:00:00Z',
      'pageSize=101',
      'page=0',
    ].map((q) => `${base()}?${q}`);
    bad.push(
      `${base()}/summary?from=2026-01-01`,
      `${base()}/summary?from=2026-02-01T00:00:00Z&to=2026-01-01T00:00:00Z`,
      `${base()}/insights?from=2026-01-01`,
      `${base()}/insights?from=2026-02-01T00:00:00Z&to=2026-01-01T00:00:00Z`,
      `${base()}/insights?timeZone=Mars/Olympus`,
      `${base()}/insights?timeZone=%2B02:00`,
      `${base()}/insights?allTime=yes`,
      `${base()}/insights?allTime=1`,
      `${base()}/insights?allTime=true&from=2026-01-01T00:00:00Z`,
      `${base()}/not-a-uuid`,
      '/api/ontologies/not-a-uuid/answers',
      '/api/ontologies/not-a-uuid/answers/summary',
      '/api/ontologies/not-a-uuid/answers/insights',
      `/api/ontologies/not-a-uuid/answers/${ratedId}`,
    );
    for (const url of bad) {
      const res = await get(url);
      expect({ url, status: res.status }).toEqual({ url, status: 400 });
    }
    expect(statements()).toHaveLength(0);
    expect(audits()).toHaveLength(0);
  });

  it('429 with Retry-After on the 121st list and summary, the 31st Insights and the 21st answer of a minute, per user', async () => {
    const limited = async (url: string, allowed: number) => {
      for (let i = 0; i < allowed; i++) await get(url).expect(200);
      const res = await get(url).expect(429);
      const retryAfter = Number(res.headers['retry-after']);
      expect(retryAfter).toBeGreaterThanOrEqual(1);
      expect(retryAfter).toBeLessThanOrEqual(60);
      expect(JSON.stringify(res.body)).toContain('TOO_MANY_REQUESTS');
    };
    await limited(base(), 120);
    // The summary is counted apart from the list
    await limited(`${base()}/summary`, 120);
    await limited(`${base()}/insights`, 30);
    await limited(one(), 20);
    const other = await createMockAdminUser(context, 'admin2@example.com');
    for (const url of all()) await get(url, other).expect(200);
  }, 60_000);

  it('Insights writes no audit row, and no question, comment or SQL reaches its response or a log', async () => {
    context.prismaMock.dataAgentVerifiedQuery.findMany.mockResolvedValue([
      { question: QUESTION, sql: `${SQL} FROM shop.orders`, notes: COMMENT, sourceMessageId: ratedId },
    ] as any);
    const calls: unknown[][] = [];
    for (const method of ['log', 'warn', 'error', 'debug', 'verbose'] as const) {
      jest.spyOn(Logger.prototype, method).mockImplementation((...args: unknown[]) => void calls.push(args));
    }
    const output = new OutputCapture();
    output.start();
    let answered: string;
    try {
      const body = (await get(`${base()}/insights`).expect(200)).body;
      // The rows that hold the planted text were counted
      expect(body.data.datasets).toEqual([{ dataset: 'orders', answers: 1, rated: 1, helpful: 0, verifiedQueries: 1 }]);
      expect(body.data.cannotAnswer).toEqual([{ topic: 'other', kind: 'reason', questions: 1, people: 1 }]);
      answered = JSON.stringify(body);
      context.prismaMock.dataAgentAnswerFeedback.findMany.mockRejectedValue(new Error('read down'));
      answered += JSON.stringify((await get(`${base()}/insights`).expect(500)).body);
    } finally {
      output.stop();
    }
    const logged = JSON.stringify(calls) + output.text + requestLog.join('\n');
    expect(logged).toContain('Answers insights');
    expect(requestLog.length).toBeGreaterThan(0);
    for (const planted of PLANTED) {
      expect({ planted, answered: answered.includes(planted), logged: logged.includes(planted) }).toEqual({ planted, answered: false, logged: false });
    }
    // The comment is not even read
    expect(context.prismaMock.dataAgentAnswerFeedback.findMany.mock.calls[0][0]?.select).not.toHaveProperty('comment');
    expect(context.prismaMock.auditEvent.create).not.toHaveBeenCalled();
  });

  it('audit rows and logs hold ids, filters and counts only', async () => {
    const calls: unknown[][] = [];
    for (const method of ['log', 'warn', 'error', 'debug', 'verbose'] as const) {
      jest.spyOn(Logger.prototype, method).mockImplementation((...args: unknown[]) => void calls.push(args));
    }
    const contributor = await createMockContributorUser(context, 'c@example.com');
    const output = new OutputCapture();
    output.start();
    let answered = '';
    try {
      for (const url of all()) answered += JSON.stringify((await get(url).expect(200)).body);
      await get(one(), contributor).expect(200);
      await get(one(unratedId), contributor).expect(403);
      await get(one(randomUUID())).expect(404);
      context.prismaMock.auditEvent.create.mockRejectedValue(new Error(`audit down ${COMMENT}`));
      await get(base()).expect(200);
      await get(one()).expect(200);
      // A read that fails with the text in its message
      context.prismaMock.dataChatMessage.findMany.mockRejectedValue(new Error('read down'));
      await get(base()).expect(500);
    } finally {
      output.stop();
    }

    // The responses do carry the planted text, so its absence below means something
    for (const planted of PLANTED) expect(answered).toContain(planted);

    expect(audits().map((a: any) => a.action).slice(0, 2)).toEqual(['data_agent.answers_listed', 'data_agent.answer_viewed']);
    expect(audits()[1]).toEqual({
      actorUserId: admin.id,
      action: 'data_agent.answer_viewed',
      targetType: 'data_chat_message',
      targetId: ratedId,
      meta: { ontologyId, chatId, messageId: ratedId },
    });

    const logged = JSON.stringify(calls) + output.text + requestLog.join('\n');
    // The capture saw the service's and the request log lines
    expect(logged).toContain('Answers listed');
    expect(logged).toContain('not written');
    expect(requestLog.length).toBeGreaterThan(0);
    const audited = JSON.stringify(audits());
    for (const planted of PLANTED) {
      expect({ planted, audited: audited.includes(planted), logged: logged.includes(planted) }).toEqual({
        planted,
        audited: false,
        logged: false,
      });
    }
  });
});
