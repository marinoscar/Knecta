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
 * ANS.2 (#973): the Answers routes over HTTP with a mocked database:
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
    metadata: { toolCalls: [{ name: 'query_database', args: { sql: SQL } }] },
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
  });

  beforeEach(async () => {
    resetPrismaMock();
    setupBaseMocks();
    requestLog.length = 0;
    // The limiters live on the controller instance: start each test empty
    const controller = context.app.get(AnswersController);
    for (const limiter of [controller.listLimiter, controller.summaryLimiter, controller.viewLimiter]) limiter.reset();

    ontologyId = randomUUID();
    chatId = randomUUID();
    ratedId = randomUUID();
    unratedId = randomUUID();
    const p = context.prismaMock;
    p.ontology.findUnique.mockImplementation((async ({ where }: Row) => (where.id === ontologyId ? { id: ontologyId } : null)) as any);
    p.$queryRaw.mockImplementation((async (sql: any) => {
      if (!sql?.strings) return [{ 1: 1 }];
      const text = sqlText(sql);
      if (text.includes('AS "toVerify"')) return [{ answers: 2, helpful: 0, notRight: 1, openReviews: 0, cannotAnswer: 0, toVerify: 0 }];
      if (text.includes('AS "total"')) return [{ total: 2 }];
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
          user: { displayName: 'Ana Ruiz', providerDisplayName: null },
        },
      ];
    }) as any);
    p.dataAgentAnswerReview.findUnique.mockResolvedValue(null);
    p.dataAgentAnswerReview.findMany.mockResolvedValue([]);
    p.dataAgentVerifiedQuery.findMany.mockResolvedValue([]);
    p.auditEvent.create.mockResolvedValue({} as any);
    admin = await createMockAdminUser(context, 'admin@example.com');
  });

  afterEach(() => jest.restoreAllMocks());

  const server = () => context.app.getHttpServer();
  const base = () => `/api/ontologies/${ontologyId}/answers`;
  const admins = () => ({ list: base(), summary: `${base()}/summary` });
  const one = (id = ratedId) => `${base()}/${id}`;
  const all = () => [base(), `${base()}/summary`, one()];
  const get = (url: string, user: TestUser | string = admin) =>
    request(server())
      .get(url)
      .set(authHeader(typeof user === 'string' ? user : user.accessToken));
  const audits = () =>
    context.prismaMock.auditEvent.create.mock.calls
      .map((c: any) => c[0].data)
      .filter((d: any) => String(d.action).startsWith('data_agent.answer'));

  const switchOff = () => {
    const settings: any = createMockSystemSettings();
    context.prismaMock.systemSettings.findUnique.mockResolvedValue({
      ...settings,
      value: { ...settings.value, dataAgent: { diagnostics: { enabled: false } } },
    });
  };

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
    it('an Admin gets the list, the summary and any answer', async () => {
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

      for (const id of [ratedId, unratedId]) {
        const detail = (await get(one(id)).expect(200)).body.data;
        expect(detail.summary.messageId).toBe(id);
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

    it('a Viewer gets 403 on all three routes, switch on or off; nothing is read or audited', async () => {
      const viewer = await createMockViewerUser(context, 'v@example.com');
      for (const url of all()) await get(url, viewer).expect(403);
      switchOff();
      for (const url of all()) await get(url, viewer).expect(403);
      expect(statements()).toHaveLength(0);
      expect(context.prismaMock.dataChatMessage.findFirst).not.toHaveBeenCalled();
      expect(audits()).toHaveLength(0);
    });

    it('with the switch off the list and summary are 404, before validation, and a reviewer keeps reading', async () => {
      const contributor = await createMockContributorUser(context, 'c@example.com');
      switchOff();
      for (const url of Object.values(admins())) await get(url).expect(404);
      await get(`${base()}?outcome=nope`).expect(404);
      expect(statements()).toHaveLength(0);
      expect(audits()).toHaveLength(0);

      const detail = (await get(one(), contributor).expect(200)).body.data;
      expect(detail.conversation.map((c: Row) => c.messageId)).toEqual([ratedId]);
      await get(one(unratedId), contributor).expect(403);
      // An Admin keeps only the access of a reviewer
      expect((await get(one()).expect(200)).body.data.conversation).toHaveLength(1);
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
      await get(one(), contributorToken).expect(200);
      await get(one(unratedId), contributorToken).expect(403);
    });

    it('404 for an unknown ontology or message', async () => {
      const other = `/api/ontologies/${randomUUID()}/answers`;
      for (const url of [other, `${other}/summary`, `${other}/${ratedId}`, one(randomUUID())]) await get(url).expect(404);
      expect(audits()).toHaveLength(0);
    });
  });

  it('every statement excludes benchmark chats and answers still generating, within one ontology', async () => {
    await get(base()).expect(200);
    await get(`${base()}/summary`).expect(200);
    await get(one()).expect(200);
    expect(statements().length).toBeGreaterThanOrEqual(4);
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

  it('400 for a filter, page or id that is not valid', async () => {
    const bad = [
      'outcome=nope',
      'mode=fast',
      'rating=meh',
      'signal=anything',
      'userId=1',
      'verified=maybe',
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
      `${base()}/not-a-uuid`,
      '/api/ontologies/not-a-uuid/answers',
      '/api/ontologies/not-a-uuid/answers/summary',
      `/api/ontologies/not-a-uuid/answers/${ratedId}`,
    );
    for (const url of bad) {
      const res = await get(url);
      expect({ url, status: res.status }).toEqual({ url, status: 400 });
    }
    expect(statements()).toHaveLength(0);
    expect(audits()).toHaveLength(0);
  });

  it('429 with Retry-After on the 121st list and summary and the 21st answer of a minute, per user', async () => {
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
    await limited(one(), 20);
    const other = await createMockAdminUser(context, 'admin2@example.com');
    for (const url of all()) await get(url, other).expect(200);
  }, 60_000);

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
