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

/**
 * DIAG.3 (#517): the chat owner's diagnostics downloads over HTTP with a
 * mocked database: every format and level, ownership, the switch, the rate
 * limit, personal access tokens, and no planted text in the audit row or logs.
 */

type Row = Record<string, any>;

const QUESTION = 'planted-question how much did ZZ-Customer spend';
const SQL_LITERAL = 'planted-sql-literal';
const PROMPT = 'planted-prompt-text';
const VALUE = 'planted-value-Acme';
const ANSWER = 'planted-answer-text';
const PLANTED = [QUESTION, SQL_LITERAL, PROMPT, VALUE, ANSWER];

const matches = (row: Row, where: Row = {}) =>
  Object.entries(where).every(([k, v]) => {
    if (v && typeof v === 'object' && !(v instanceof Date) && 'lte' in v) return row[k] <= (v as Row).lte;
    return row[k] === v;
  });

describe('Data Agent diagnostics downloads (Integration)', () => {
  let context: TestContext;
  let chats: Row[];
  let messages: Row[];
  let owner: TestUser;

  beforeAll(async () => {
    process.env.ENCRYPTION_KEY = randomUUID().replace(/-/g, '');
    context = await createTestApp({ useMockDatabase: true });
  });

  afterAll(async () => {
    await closeTestApp(context);
  });

  beforeEach(async () => {
    resetPrismaMock();
    setupBaseMocks();
    chats = [];
    messages = [];
    const p = context.prismaMock;
    const find = (rows: Row[]) => async ({ where }: Row = {}) => {
      const r = rows.find((x) => matches(x, where));
      return r ? { ...r } : null;
    };
    p.dataChat.findFirst.mockImplementation(find(chats));
    p.dataChat.findUnique.mockImplementation(find(chats));
    p.dataChatMessage.findFirst.mockImplementation(find(messages));
    p.dataChatMessage.findMany.mockImplementation(async ({ where }: Row) =>
      messages.filter((m) => matches(m, where)).map((m) => ({ ...m })),
    );
    p.llmTrace.findMany.mockImplementation(async ({ where }: Row) => [
      {
        id: randomUUID(),
        messageId: where.messageId,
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
    ]);
    p.dataAgentAnswerFeedback.findMany.mockResolvedValue([]);
    p.ontologyFieldValue.findMany.mockResolvedValue([{ value: VALUE }]);
    owner = await createMockContributorUser(context, 'owner@example.com');
  });

  afterEach(() => jest.restoreAllMocks());

  /** A chat of `user` with one question and its answer. */
  const seed = (user: TestUser, chatOverrides: Row = {}) => {
    const chat = { id: randomUUID(), ownerId: user.id, ontologyId: randomUUID(), benchmarkId: null, ...chatOverrides };
    const createdAt = new Date('2026-01-01T00:00:00Z');
    const question = {
      id: randomUUID(),
      chatId: chat.id,
      role: 'user',
      content: QUESTION,
      metadata: null,
      status: 'complete',
      createdAt,
    };
    const answer = {
      id: randomUUID(),
      chatId: chat.id,
      role: 'assistant',
      content: ANSWER,
      metadata: {
        executedQueries: [{ id: 'q1', sql: `SELECT * FROM t WHERE c = '${SQL_LITERAL}'`, dialect: 'postgresql', rowCount: 1 }],
      },
      status: 'complete',
      createdAt,
    };
    chats.push(chat);
    messages.push(question, answer);
    return { chat, question, answer };
  };

  const server = () => context.app.getHttpServer();
  const messageUrl = (s: ReturnType<typeof seed>, query = '') =>
    `/api/data-agent/chats/${s.chat.id}/messages/${s.answer.id}/diagnostics${query}`;
  const chatUrl = (s: ReturnType<typeof seed>, query = '') => `/api/data-agent/chats/${s.chat.id}/diagnostics${query}`;
  const get = (url: string, user: TestUser | string = owner) =>
    request(server())
      .get(url)
      .set(authHeader(typeof user === 'string' ? user : user.accessToken))
      .buffer(true)
      .parse((res, done) => {
        const chunks: Buffer[] = [];
        res.on('data', (c: Buffer) => chunks.push(c));
        res.on('end', () => done(null, Buffer.concat(chunks).toString('utf8')));
      });
  const audits = () =>
    context.prismaMock.auditEvent.create.mock.calls
      .map((c: any) => c[0].data)
      .filter((d: any) => d.action === 'data_agent.diagnostics_exported');

  const switchOff = () => {
    const settings: any = createMockSystemSettings();
    context.prismaMock.systemSettings.findUnique.mockResolvedValue({
      ...settings,
      value: { ...settings.value, dataAgent: { diagnostics: { enabled: false } } },
    });
  };

  it('401 without a token', async () => {
    const s = seed(owner);
    await request(server()).get(messageUrl(s)).expect(401);
    await request(server()).get(chatUrl(s)).expect(401);
  });

  describe.each(['shareable', 'full'])('the owner at level %s', (level) => {
    it.each([
      ['json', 'application/json'],
      ['md', 'text/markdown'],
    ])('downloads one answer as %s', async (format, type) => {
      const s = seed(owner);
      const res = await get(messageUrl(s, `?format=${format}&level=${level}`)).expect(200);

      expect(res.headers['content-type']).toContain(type);
      expect(res.headers['content-disposition']).toBe(
        `attachment; filename="diagnostics-${s.answer.id}-${level}.${format}"`,
      );
      expect(res.headers['cache-control']).toBe('no-store');
      const body = res.body as unknown as string;
      if (format === 'json') {
        // The file itself, not the { data } envelope
        expect(JSON.parse(body)).toMatchObject({ header: { level, ids: { messageId: s.answer.id, chatId: s.chat.id } } });
      } else {
        expect(body.startsWith(`# Data Agent diagnostics: message ${s.answer.id}`)).toBe(true);
      }
      if (level === 'full') {
        for (const planted of PLANTED) expect(body).toContain(planted);
      } else {
        expect(body).not.toContain(SQL_LITERAL);
        expect(body).not.toContain(VALUE);
        expect(body).not.toContain(ANSWER);
      }
    });

    it.each([
      ['json', 'application/json'],
      ['jsonl', 'application/x-ndjson'],
      ['md', 'text/markdown'],
    ])('downloads the chat as %s', async (format, type) => {
      const s = seed(owner);
      const res = await get(chatUrl(s, `?format=${format}&level=${level}`)).expect(200);

      expect(res.headers['content-type']).toContain(type);
      expect(res.headers['content-disposition']).toBe(
        `attachment; filename="diagnostics-chat-${s.chat.id}-${level}.${format}"`,
      );
      expect(res.headers['cache-control']).toBe('no-store');
      const body = res.body as unknown as string;
      if (format === 'json') {
        const parsed = JSON.parse(body);
        expect(parsed).toHaveLength(1);
        expect(parsed[0].header).toMatchObject({ level, ids: { messageId: s.answer.id } });
      } else if (format === 'jsonl') {
        const lines = body.trimEnd().split('\n');
        expect(lines).toHaveLength(1);
        expect(JSON.parse(lines[0]).header.ids.messageId).toBe(s.answer.id);
      } else {
        expect(body).toContain(s.answer.id);
      }
      if (level === 'shareable') {
        expect(body).not.toContain(SQL_LITERAL);
        expect(body).not.toContain(VALUE);
        expect(body).not.toContain(ANSWER);
      }
    });
  });

  it('defaults to json at level shareable', async () => {
    const s = seed(owner);
    for (const url of [messageUrl(s), chatUrl(s)]) {
      const res = await get(url).expect(200);
      expect(res.headers['content-disposition']).toMatch(/-shareable\.json"$/);
    }
  });

  it('a Viewer downloads the diagnostics of their own chat', async () => {
    const viewer = await createMockViewerUser(context, 'viewer@example.com');
    const s = seed(viewer);
    await get(messageUrl(s), viewer).expect(200);
    await get(chatUrl(s), viewer).expect(200);
  });

  it('404 for another user, an administrator included; nothing is read or audited', async () => {
    const s = seed(owner);
    const others = [
      await createMockContributorUser(context, 'other@example.com'),
      await createMockAdminUser(context, 'admin@example.com'),
    ];
    for (const user of others) {
      await get(messageUrl(s), user).expect(404);
      await get(chatUrl(s), user).expect(404);
    }
    expect(context.prismaMock.llmTrace.findMany).not.toHaveBeenCalled();
    expect(audits()).toHaveLength(0);
  });

  it('404 for a benchmark trial chat, an unknown chat and a user message', async () => {
    const bench = seed(owner, { benchmarkId: randomUUID() });
    await get(messageUrl(bench)).expect(404);
    await get(chatUrl(bench)).expect(404);

    const s = seed(owner);
    await get(`/api/data-agent/chats/${randomUUID()}/diagnostics`).expect(404);
    await get(`/api/data-agent/chats/${s.chat.id}/messages/${s.question.id}/diagnostics`).expect(404);
    await get(`/api/data-agent/chats/${s.chat.id}/messages/${randomUUID()}/diagnostics`).expect(404);
    expect(audits()).toHaveLength(0);
  });

  it('404 on both routes while dataAgent.diagnostics.enabled is off, and features says so', async () => {
    const s = seed(owner);
    const features = () => request(server()).get('/api/data-agent/features').set(authHeader(owner.accessToken));
    expect((await features().expect(200)).body.data.diagnostics).toEqual({ enabled: true });

    switchOff();
    await get(messageUrl(s)).expect(404);
    await get(chatUrl(s)).expect(404);
    expect(context.prismaMock.dataChat.findFirst).not.toHaveBeenCalled();
    expect(audits()).toHaveLength(0);
    expect((await features().expect(200)).body.data.diagnostics).toEqual({ enabled: false });
  });

  it('400 for an unknown format or level and a malformed id; jsonl on the chat route only', async () => {
    const s = seed(owner);
    await get(messageUrl(s, '?format=yaml')).expect(400);
    await get(messageUrl(s, '?format=jsonl')).expect(400);
    await get(messageUrl(s, '?level=public')).expect(400);
    await get(chatUrl(s, '?format=yaml')).expect(400);
    await get(chatUrl(s, '?level=public')).expect(400);
    await get('/api/data-agent/chats/not-a-uuid/diagnostics').expect(400);
    await get(`/api/data-agent/chats/${s.chat.id}/messages/not-a-uuid/diagnostics`).expect(400);
    expect(audits()).toHaveLength(0);
  });

  it('429 with Retry-After on the 21st download of a minute, shared by both routes, per user', async () => {
    const s = seed(owner);
    for (let i = 0; i < 20; i++) await get(i % 2 ? chatUrl(s) : messageUrl(s)).expect(200);

    for (const url of [messageUrl(s), chatUrl(s)]) {
      const res = await get(url).expect(429);
      const retryAfter = Number(res.headers['retry-after']);
      expect(retryAfter).toBeGreaterThanOrEqual(1);
      expect(retryAfter).toBeLessThanOrEqual(60);
      expect(res.body as unknown as string).toContain('TOO_MANY_REQUESTS');
    }
    expect(audits()).toHaveLength(20);

    const other = await createMockContributorUser(context, 'other@example.com');
    await get(messageUrl(seed(other)), other).expect(200);
  });

  it('accepts a personal access token of the owner', async () => {
    const s = seed(owner);
    const raw = `pat_${'a1'.repeat(32)}`;
    context.prismaMock.personalAccessToken.findUnique.mockImplementation(async () => ({
      id: randomUUID(),
      userId: owner.id,
      expiresAt: new Date(Date.now() + 3_600_000),
      revokedAt: null,
      lastUsedAt: new Date(),
      user: await context.prismaMock.user.findUnique({ where: { id: owner.id } }),
    }));
    context.prismaMock.personalAccessToken.update.mockResolvedValue({});

    await get(messageUrl(s), raw).expect(200);
    await get(chatUrl(s, '?format=jsonl'), raw).expect(200);
    expect(context.prismaMock.personalAccessToken.findUnique).toHaveBeenCalled();
    expect(audits().map((a: any) => a.actorUserId)).toEqual([owner.id, owner.id]);
  });

  it('audit rows hold ids and counts only, and no planted text reaches a log', async () => {
    const s = seed(owner);
    const calls: unknown[][] = [];
    for (const method of ['log', 'warn', 'error', 'debug', 'verbose'] as const) {
      jest.spyOn(Logger.prototype, method).mockImplementation((...args: unknown[]) => {
        calls.push(args);
      });
    }
    const output = new OutputCapture();
    output.start();
    try {
      for (const level of ['shareable', 'full']) {
        await get(messageUrl(s, `?level=${level}`)).expect(200);
        await get(chatUrl(s, `?format=md&level=${level}`)).expect(200);
      }
      // The failure path too
      context.prismaMock.auditEvent.create.mockRejectedValueOnce(new Error('audit down'));
      await get(messageUrl(s, '?level=full')).expect(200);
    } finally {
      output.stop();
    }

    expect(audits()[0]).toEqual({
      actorUserId: owner.id,
      action: 'data_agent.diagnostics_exported',
      targetType: 'data_chat_message',
      targetId: s.answer.id,
      meta: {
        chatId: s.chat.id,
        messageId: s.answer.id,
        level: 'shareable',
        format: 'json',
        messageCount: 1,
        scope: 'message',
      },
    });
    expect(audits()[1].meta).toEqual({
      chatId: s.chat.id,
      level: 'shareable',
      format: 'md',
      messageCount: 1,
      scope: 'chat',
    });

    // The capture saw the bundle builder's own log lines, so it is not vacuous
    const logged = JSON.stringify(calls) + output.text;
    expect(logged).toContain('Diagnostic bundle built');
    const audited = JSON.stringify(audits());
    for (const planted of PLANTED) {
      expect(audited).not.toContain(planted);
      expect(logged).not.toContain(planted);
    }
  });
});
