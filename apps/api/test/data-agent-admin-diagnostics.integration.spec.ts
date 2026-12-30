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
import { AdminDiagnosticsController } from '../src/data-agent/diagnostics/admin-diagnostics.controller';

/**
 * DIAG.4 (#518): the administrator's diagnostics over HTTP with a mocked
 * database: permission, the switch, validation, headers, the query scope, the
 * rate limits, personal access tokens, and no planted text in the audit rows
 * or logs. What the SQL selects is proved on PostgreSQL by
 * `data-agent-admin-diagnostics.pg.integration.spec.ts`.
 */

type Row = Record<string, any>;

const QUESTION = 'planted-question how much did ZZ-Customer spend';
const SQL_LITERAL = 'planted-sql-literal';
const PROMPT = 'planted-prompt-text';
const VALUE = 'planted-value-Acme';
const ANSWER = 'planted-answer-text';
const PLANTED = [QUESTION, SQL_LITERAL, PROMPT, VALUE, ANSWER];

describe('Data Agent administrator diagnostics (Integration)', () => {
  let context: TestContext;
  let admin: TestUser;
  let ontologyId: string;
  let chatId: string;
  let answerId: string;
  /** Ids the export query "selects". */
  let selected: string[];
  let total: number;

  beforeAll(async () => {
    process.env.ENCRYPTION_KEY = randomUUID().replace(/-/g, '');
    context = await createTestApp({ useMockDatabase: true });
  });

  afterAll(async () => {
    await closeTestApp(context);
  });

  const sqlText = (sql: any): string => sql.strings.join('?');
  const statements = () => context.prismaMock.$queryRaw.mock.calls.map((c: any) => c[0]).filter((s: any) => s?.strings);

  const answer = (id: string) => ({
    id,
    chatId,
    role: 'assistant',
    content: ANSWER,
    status: 'complete',
    createdAt: new Date('2026-01-01T00:00:00Z'),
    metadata: {
      executedQueries: [{ id: 'q1', sql: `SELECT * FROM t WHERE c = '${SQL_LITERAL}'`, dialect: 'postgresql', rowCount: 1 }],
    },
    chat: { id: chatId, ontologyId, ownerId: 'owner-id', benchmarkId: null },
  });

  beforeEach(async () => {
    resetPrismaMock();
    setupBaseMocks();
    // The limiters live on the controller instance: start each test empty
    const controller = context.app.get(AdminDiagnosticsController) as any;
    for (const limiter of [controller.exportLimiter, controller.viewLimiter]) await limiter.reset();

    ontologyId = randomUUID();
    chatId = randomUUID();
    answerId = randomUUID();
    selected = [answerId];
    total = 1;
    const p = context.prismaMock;
    p.ontology.findUnique.mockImplementation((async ({ where }: Row) => (where.id === ontologyId ? { id: ontologyId } : null)) as any);
    p.$queryRaw.mockImplementation((async (sql: any) => {
      if (!sql?.strings) return [{ 1: 1 }];
      if (sqlText(sql).includes('count(*)::int AS "total"')) return [{ total }];
      if (sqlText(sql).includes('AS "messageId"')) {
        return [
          {
            messageId: answerId,
            chatId,
            userId: 'owner-id',
            createdAt: new Date('2026-01-01T00:00:00Z'),
            status: 'complete',
            deepResearch: false,
            hasCannotAnswer: false,
            hasError: false,
            tier: 'simple',
            durationMs: 10,
            llmCallCount: 1,
            traceCount: 1,
            budget: null,
            signals: [{ code: 'llm_retry' }],
          },
        ];
      }
      return selected.map((id) => ({ id }));
    }) as any);
    p.dataChatMessage.findFirst.mockImplementation((async ({ where }: Row) => {
      if (where.role === 'user') return { id: randomUUID(), content: QUESTION, createdAt: new Date('2026-01-01T00:00:00Z') };
      if (where.id !== answerId || (where.chat && where.chat.ontologyId !== ontologyId)) return null;
      return answer(answerId);
    }) as any);
    p.dataChatMessage.findMany.mockImplementation((async ({ where }: Row) => where.id.in.map(answer)) as any);
    p.dataChat.findUnique.mockImplementation((async () => ({ id: chatId, ontologyId, ownerId: 'owner-id', benchmarkId: null })) as any);
    p.llmTrace.findMany.mockImplementation((async () => [
      {
        id: randomUUID(),
        messageId: answerId,
        phase: 'planner',
        callIndex: 0,
        purpose: 'plan',
        provider: 'openai',
        model: 'gpt-5.5',
        promptMessages: [{ role: 'user', content: `${PROMPT} '${SQL_LITERAL}' ${VALUE}` }],
        responseContent: `${PROMPT} response`,
        promptTokens: 10,
        completionTokens: 5,
        totalTokens: 15,
        durationMs: 100,
        startedAt: new Date('2026-01-01T00:00:00Z'),
        error: null,
      },
    ]) as any);
    p.dataAgentAnswerFeedback.findMany.mockResolvedValue([]);
    p.ontologyFieldValue.findMany.mockResolvedValue([{ value: VALUE }] as any);
    admin = await createMockAdminUser(context, 'admin@example.com');
  });

  afterEach(() => jest.restoreAllMocks());

  const server = () => context.app.getHttpServer();
  const base = () => `/api/ontologies/${ontologyId}/diagnostics`;
  const urls = () => ({ list: base(), export: `${base()}/export`, one: `${base()}/${answerId}` });
  const get = (url: string, user: TestUser | string = admin) =>
    request(server())
      .get(url)
      .set(authHeader(typeof user === 'string' ? user : user.accessToken))
      .buffer(true)
      .parse((res, done) => {
        const chunks: Buffer[] = [];
        res.on('data', (c: Buffer) => chunks.push(c));
        res.on('end', () => done(null, Buffer.concat(chunks).toString('utf8')));
      });
  const body = (res: request.Response) => res.body as unknown as string;
  const audits = () =>
    context.prismaMock.auditEvent.create.mock.calls
      .map((c: any) => c[0].data)
      .filter((d: any) => String(d.action).startsWith('data_agent.diagnostics_'));

  const switchOff = () => {
    const settings: any = createMockSystemSettings();
    context.prismaMock.systemSettings.findUnique.mockResolvedValue({
      ...settings,
      value: { ...settings.value, dataAgent: { diagnostics: { enabled: false } } },
    });
  };

  describe('access', () => {
    it('an Admin gets 200 on all three routes', async () => {
      const list = JSON.parse(body(await get(urls().list).expect(200))).data;
      expect(list).toMatchObject({ total: 1, page: 1, pageSize: 50, totalPages: 1 });
      expect(list.items[0]).toMatchObject({ messageId: answerId, chatId, signals: ['llm_retry'] });

      const exported = await get(urls().export).expect(200);
      expect(exported.headers['content-type']).toContain('application/x-ndjson');
      expect(exported.headers['content-disposition']).toBe(
        `attachment; filename="diagnostics-ontology-${ontologyId}-shareable.jsonl"`,
      );
      expect(exported.headers['cache-control']).toBe('no-store');
      expect(exported.headers['x-diagnostics-truncated']).toBe('false');
      expect(exported.headers['x-diagnostics-count']).toBe('1');
      expect(exported.headers['x-diagnostics-total']).toBe('1');
      const lines = body(exported).trimEnd().split('\n');
      expect(lines).toHaveLength(1);
      expect(JSON.parse(lines[0]).header).toMatchObject({ level: 'shareable', ids: { messageId: answerId } });
      expect(body(exported)).not.toContain(SQL_LITERAL);
      expect(body(exported)).not.toContain(VALUE);

      const one = await get(urls().one).expect(200);
      expect(one.headers['content-disposition']).toBe(`attachment; filename="diagnostics-${answerId}-shareable.json"`);
      expect(JSON.parse(body(one)).header.ids.messageId).toBe(answerId);
    });

    it('the list holds no question, SQL, prompt, value or answer', async () => {
      const res = await get(urls().list).expect(200);
      for (const planted of PLANTED) expect(body(res)).not.toContain(planted);
    });

    it('401 without a token', async () => {
      for (const url of Object.values(urls())) await request(server()).get(url).expect(401);
    });

    it.each([
      ['Contributor', createMockContributorUser],
      ['Viewer', createMockViewerUser],
    ])('403 for a %s on all three routes, switch on or off; nothing is read or audited', async (_role, create) => {
      const user = await create(context, 'someone@example.com');
      for (const url of Object.values(urls())) await get(url, user).expect(403);
      switchOff();
      for (const url of Object.values(urls())) await get(url, user).expect(403);
      expect(statements()).toHaveLength(0);
      expect(context.prismaMock.llmTrace.findMany).not.toHaveBeenCalled();
      expect(audits()).toHaveLength(0);
    });

    it('accepts a personal access token of an Admin, and refuses one of a Contributor', async () => {
      const contributor = await createMockContributorUser(context, 'c@example.com');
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

      const raw = tokenOf(admin);
      for (const url of Object.values(urls())) await get(url, raw).expect(200);
      expect(audits().map((a: any) => a.actorUserId)).toEqual([admin.id, admin.id]);

      await get(urls().list, tokenOf(contributor)).expect(403);
    });

    it('404 on all three routes while dataAgent.diagnostics.enabled is off, before validation', async () => {
      switchOff();
      for (const url of Object.values(urls())) await get(url).expect(404);
      await get(`${base()}?outcome=nope`).expect(404);
      await get(`${base()}/not-a-uuid`).expect(404);
      expect(statements()).toHaveLength(0);
      expect(audits()).toHaveLength(0);
    });

    it('404 for an unknown ontology', async () => {
      const other = `/api/ontologies/${randomUUID()}/diagnostics`;
      for (const url of [other, `${other}/export`, `${other}/${answerId}`]) await get(url).expect(404);
      expect(audits()).toHaveLength(0);
    });
  });

  describe('scope', () => {
    it('list and export always exclude benchmark chats, generating and user messages, within one ontology', async () => {
      total = 600;
      selected = Array.from({ length: 501 }, () => randomUUID());
      await get(urls().list).expect(200);
      await get(urls().export).expect(200);

      expect(statements().length).toBeGreaterThanOrEqual(4);
      for (const sql of statements()) {
        expect(sqlText(sql)).toContain('c.benchmark_id IS NULL');
        expect(sqlText(sql)).toContain("m.role = 'assistant'");
        expect(sqlText(sql)).toContain("m.status <> 'generating'");
        expect(sql.values).toContain(ontologyId);
      }
      for (const [args] of context.prismaMock.dataChatMessage.findMany.mock.calls as any) {
        expect(args.where.chat).toEqual({ ontologyId, benchmarkId: null });
      }
    });

    it('one answer is looked up in a non-benchmark chat of the ontology; anything else is 404', async () => {
      await get(urls().one).expect(200);
      expect(context.prismaMock.dataChatMessage.findFirst.mock.calls[0][0]).toMatchObject({
        where: { id: answerId, role: 'assistant', chat: { ontologyId, benchmarkId: null } },
      });
      await get(`${base()}/${randomUUID()}`).expect(404);
      expect(audits()).toHaveLength(1);
    });

    it('passes each filter to the query as a bound value', async () => {
      const userId = randomUUID();
      await get(
        `${base()}?from=2026-01-01T00:00:00Z&to=2026-02-01T00:00:00Z&outcome=error&mode=deep_research&signal=slow_call&userId=${userId}&page=3&pageSize=10`,
      ).expect(200);
      const [list] = statements().filter((s: any) => sqlText(s).includes('AS "messageId"'));
      expect(list.values).toEqual(
        expect.arrayContaining([
          new Date('2026-01-01T00:00:00Z'),
          new Date('2026-02-01T00:00:00Z'),
          userId,
          'error',
          JSON.stringify([{ code: 'slow_call' }]),
        ]),
      );
      expect(list.values.slice(-2)).toEqual([10, 20]);
    });
  });

  describe('truncation', () => {
    it('X-Diagnostics-Truncated: true with 500 answers in the file and the total that matches', async () => {
      selected = Array.from({ length: 501 }, () => randomUUID());
      total = 612;
      const res = await get(urls().export).expect(200);
      expect(res.headers['x-diagnostics-truncated']).toBe('true');
      expect(res.headers['x-diagnostics-count']).toBe('500');
      expect(res.headers['x-diagnostics-total']).toBe('612');
      expect(body(res).trimEnd().split('\n')).toHaveLength(500);
      expect(audits()[0].meta).toMatchObject({ count: 500, truncated: true });
    });

    it('an export with no matching answer is an empty file', async () => {
      selected = [];
      const res = await get(urls().export).expect(200);
      expect(body(res)).toBe('');
      expect(res.headers['x-diagnostics-count']).toBe('0');
      expect(res.headers['x-diagnostics-truncated']).toBe('false');
    });
  });

  it('400 for a filter, format, level, page or id that is not valid', async () => {
    const bad = [
      'outcome=nope',
      'mode=fast',
      'rating=meh',
      'signal=anything',
      `userId=${encodeURIComponent("'; DROP TABLE users; --")}`,
      'from=2026-01-01',
      'to=2026-01-01T00:00:00',
      'from=2026-02-01T00:00:00Z&to=2026-01-01T00:00:00Z',
    ];
    for (const query of bad) {
      for (const url of [`${base()}?${query}`, `${base()}/export?${query}`]) {
        const res = await get(url);
        expect({ url, status: res.status }).toEqual({ url, status: 400 });
      }
    }
    for (const url of [
      `${base()}?pageSize=101`,
      `${base()}?page=0`,
      `${base()}/export?format=json`,
      `${base()}/export?level=public`,
      `${base()}/${answerId}?format=jsonl`,
      `${base()}/not-a-uuid`,
      '/api/ontologies/not-a-uuid/diagnostics',
    ]) {
      const res = await get(url);
      expect({ url, status: res.status }).toEqual({ url, status: 400 });
    }
    expect(statements()).toHaveLength(0);
    expect(audits()).toHaveLength(0);
  });

  it('429 with Retry-After on the 11th export and the 21st single download of a minute, per user', async () => {
    const limited = async (url: string, allowed: number) => {
      for (let i = 0; i < allowed; i++) await get(url).expect(200);
      const res = await get(url).expect(429);
      const retryAfter = Number(res.headers['retry-after']);
      expect(retryAfter).toBeGreaterThanOrEqual(1);
      expect(retryAfter).toBeLessThanOrEqual(60);
      expect(body(res)).toContain('TOO_MANY_REQUESTS');
    };
    await limited(urls().export, 10);
    await limited(urls().one, 20);
    expect(audits()).toHaveLength(30);
    // The list is not limited
    await get(urls().list).expect(200);

    const other = await createMockAdminUser(context, 'admin2@example.com');
    await get(urls().export, other).expect(200);
  });

  it('audit rows and logs hold ids and counts only', async () => {
    const calls: unknown[][] = [];
    for (const method of ['log', 'warn', 'error', 'debug', 'verbose'] as const) {
      jest.spyOn(Logger.prototype, method).mockImplementation((...args: unknown[]) => void calls.push(args));
    }
    const output = new OutputCapture();
    output.start();
    try {
      for (const level of ['shareable', 'full']) {
        await get(urls().list).expect(200);
        await get(`${urls().export}?level=${level}`).expect(200);
        await get(`${urls().one}?level=${level}&format=md`).expect(200);
      }
      context.prismaMock.auditEvent.create.mockRejectedValueOnce(new Error('audit down'));
      await get(`${urls().export}?level=full`).expect(200);
    } finally {
      output.stop();
    }

    expect(audits()[0]).toEqual({
      actorUserId: admin.id,
      action: 'data_agent.diagnostics_exported',
      targetType: 'ontology',
      targetId: ontologyId,
      meta: {
        scope: 'ontology',
        ontologyId,
        level: 'shareable',
        format: 'jsonl',
        count: 1,
        truncated: false,
        filters: { from: null, to: null, outcome: null, mode: null, rating: null, signal: null, userId: null },
      },
    });
    expect(audits()[1]).toEqual({
      actorUserId: admin.id,
      action: 'data_agent.diagnostics_viewed',
      targetType: 'data_chat_message',
      targetId: answerId,
      meta: { ontologyId, messageId: answerId, chatId, level: 'shareable', format: 'md' },
    });

    // The capture saw the service's own log lines, so it is not vacuous
    const logged = JSON.stringify(calls) + output.text;
    expect(logged).toContain('Diagnostics export started');
    expect(logged).toContain('Diagnostics listed');
    const audited = JSON.stringify(audits());
    for (const planted of PLANTED) {
      expect(audited).not.toContain(planted);
      expect(logged).not.toContain(planted);
    }
  });
});
