import request from 'supertest';
import { randomUUID } from 'crypto';
import { TestContext, createTestApp, closeTestApp } from './helpers/test-app.helper';
import { resetPrismaMock } from './mocks/prisma.mock';
import { setupBaseMocks } from './fixtures/mock-setup.helper';
import {
  createMockAdminUser,
  createMockContributorUser,
  createMockViewerUser,
  authHeader,
} from './helpers/auth-mock.helper';

/**
 * BM.25 (#281): GET /api/benchmarks/:id/trials/:trialId/traces with a mocked
 * database. Benchmark chats belong to the benchmark system user, so the
 * owner-only Data Agent traces route cannot serve them; this route admits
 * `benchmarks:read` + `data_agent:read`, for the trial's own chat only.
 */

type Row = Record<string, any>;

const matches = (row: Row, where: Row = {}) => Object.entries(where).every(([k, v]) => row[k] === v);

function wire(model: any, rows: Row[]) {
  model.findFirst.mockImplementation(async ({ where }: Row = {}) => {
    const r = rows.find((x) => matches(x, where));
    return r ? { ...r } : null;
  });
  model.findMany.mockImplementation(async ({ where }: Row = {}) =>
    rows.filter((x) => matches(x, where)).map((r) => ({ ...r })),
  );
}

describe('Benchmark trial traces (Integration)', () => {
  let context: TestContext;
  let trials: Row[];
  let chats: Row[];
  let messages: Row[];
  let traces: Row[];

  const SECRET = 'value-index-secret-ACME';
  const SYSTEM_USER = randomUUID();

  beforeAll(async () => {
    process.env.ENCRYPTION_KEY = randomUUID().replace(/-/g, '');
    context = await createTestApp({ useMockDatabase: true });
  });

  afterAll(async () => {
    await closeTestApp(context);
  });

  beforeEach(() => {
    resetPrismaMock();
    setupBaseMocks();
    trials = [];
    chats = [];
    messages = [];
    traces = [];
    wire(context.prismaMock.benchmarkTrial, trials);
    wire(context.prismaMock.dataChat, chats);
    wire(context.prismaMock.dataChatMessage, messages);
    context.prismaMock.llmTrace.findMany.mockImplementation((async ({ where, orderBy }: Row) => {
      const rows = traces.filter((t) => t.messageId === where.messageId);
      expect(orderBy).toEqual({ callIndex: 'asc' });
      return [...rows].sort((a, b) => a.callIndex - b.callIndex);
    }) as any);
    context.prismaMock.auditEvent.create.mockResolvedValue({} as any);
  });

  afterEach(() => jest.restoreAllMocks());

  const server = () => context.app.getHttpServer();
  const url = (id: string, trialId: string) => `/api/benchmarks/${id}/trials/${trialId}/traces`;
  const audits = () =>
    context.prismaMock.auditEvent.create.mock.calls
      .map((c: any) => c[0].data)
      .filter((d: any) => d.action === 'benchmark.trace_viewed');

  /** One benchmark trial with its chat (of that benchmark), message and two traces. */
  const seed = (benchmarkId = randomUUID(), chatBenchmarkId: string | null = benchmarkId) => {
    const chat = { id: randomUUID(), ownerId: SYSTEM_USER, benchmarkId: chatBenchmarkId };
    const message = { id: randomUUID(), chatId: chat.id };
    const trial = { id: randomUUID(), benchmarkId, chatId: chat.id, messageId: message.id };
    chats.push(chat);
    messages.push(message);
    trials.push(trial);
    for (const callIndex of [1, 0]) {
      traces.push({
        id: randomUUID(),
        messageId: message.id,
        phase: callIndex === 0 ? 'planner' : 'sql',
        callIndex,
        purpose: 'test',
        provider: 'openai',
        model: 'gpt-5.5',
        promptMessages: [{ role: 'user', content: `filter on ${SECRET}` }],
        responseContent: 'SELECT 1',
        promptTokens: 10,
        completionTokens: 5,
        totalTokens: 15,
        durationMs: 100,
        error: null,
      });
    }
    return { benchmarkId, chat, message, trial };
  };

  it('401 without a token', async () => {
    const { benchmarkId, trial } = seed();
    await request(server()).get(url(benchmarkId, trial.id)).expect(401);
  });

  it('403 without benchmarks:read (contributor and viewer have data_agent:read only)', async () => {
    const { benchmarkId, trial } = seed();
    for (const user of [await createMockContributorUser(context), await createMockViewerUser(context)]) {
      await request(server()).get(url(benchmarkId, trial.id)).set(authHeader(user.accessToken)).expect(403);
    }
    expect(context.prismaMock.llmTrace.findMany).not.toHaveBeenCalled();
    expect(audits()).toHaveLength(0);
  });

  it('403 with benchmarks:read but without data_agent:read', async () => {
    const { benchmarkId, trial } = seed();
    const admin = await createMockAdminUser(context);
    // Strip data_agent:read from this admin's role (the registry returns the same object)
    const stored: any = await context.prismaMock.user.findUnique({ where: { id: admin.id } } as any);
    for (const ur of stored.userRoles) {
      ur.role.rolePermissions = ur.role.rolePermissions.filter((rp: any) => rp.permission.name !== 'data_agent:read');
    }
    expect(
      stored.userRoles.flatMap((ur: any) => ur.role.rolePermissions.map((rp: any) => rp.permission.name)),
    ).toContain('benchmarks:read');
    await request(server()).get(url(benchmarkId, trial.id)).set(authHeader(admin.accessToken)).expect(403);
    expect(context.prismaMock.llmTrace.findMany).not.toHaveBeenCalled();
    expect(audits()).toHaveLength(0);
  });

  it('404: unknown trial, trial of another benchmark, no chat, chat of another benchmark, unlinked chat, missing message', async () => {
    const admin = await createMockAdminUser(context);
    const h = authHeader(admin.accessToken);
    const a = seed();

    // Unknown trial; unknown benchmark
    await request(server()).get(url(a.benchmarkId, randomUUID())).set(h).expect(404);
    await request(server()).get(url(randomUUID(), a.trial.id)).set(h).expect(404);

    // A trial without a chat (control trial or never ran)
    const noChat = { id: randomUUID(), benchmarkId: a.benchmarkId, chatId: null, messageId: null };
    trials.push(noChat);
    await request(server()).get(url(a.benchmarkId, noChat.id)).set(h).expect(404);

    // The trial's chat belongs to another benchmark
    const other = seed(randomUUID(), randomUUID());
    await request(server()).get(url(other.benchmarkId, other.trial.id)).set(h).expect(404);

    // The trial's chat is not a benchmark chat at all (benchmark_id null)
    const plain = seed(randomUUID(), null);
    await request(server()).get(url(plain.benchmarkId, plain.trial.id)).set(h).expect(404);

    // The message is not in that chat
    const lost = seed();
    lost.message.chatId = randomUUID();
    await request(server()).get(url(lost.benchmarkId, lost.trial.id)).set(h).expect(404);

    // 400 for a malformed id
    await request(server()).get(url('not-a-uuid', a.trial.id)).set(h).expect(400);

    expect(context.prismaMock.llmTrace.findMany).not.toHaveBeenCalled();
    expect(audits()).toHaveLength(0);
  });

  it("200: the trial's traces in call order, same shape as the Data Agent route; audited with ids only", async () => {
    const admin = await createMockAdminUser(context);
    const { benchmarkId, trial, chat, message } = seed();
    seed(benchmarkId); // another trial of the same benchmark: its traces are not returned

    const logSpies = (['log', 'warn', 'error', 'debug', 'verbose'] as const).map((m) =>
      jest.spyOn(require('@nestjs/common').Logger.prototype, m),
    );

    const res = await request(server()).get(url(benchmarkId, trial.id)).set(authHeader(admin.accessToken)).expect(200);

    expect(res.body.data).toHaveLength(2);
    expect(res.body.data.map((t: Row) => t.callIndex)).toEqual([0, 1]);
    expect(res.body.data.every((t: Row) => t.messageId === message.id)).toBe(true);
    expect(res.body.data[0]).toMatchObject({ phase: 'planner', provider: 'openai', model: 'gpt-5.5' });
    expect(context.prismaMock.llmTrace.findMany).toHaveBeenCalledWith({
      where: { messageId: message.id },
      orderBy: { callIndex: 'asc' },
    });

    const [entry] = audits();
    expect(audits()).toHaveLength(1);
    expect(entry).toMatchObject({
      actorUserId: admin.id,
      action: 'benchmark.trace_viewed',
      targetType: 'benchmark',
      targetId: benchmarkId,
      meta: { trialId: trial.id, chatId: chat.id, messageId: message.id, traceCount: 2 },
    });
    expect(JSON.stringify(entry)).not.toContain(SECRET);

    // Trace content never reaches a log line
    for (const spy of logSpies) {
      for (const call of spy.mock.calls) expect(JSON.stringify(call)).not.toContain(SECRET);
    }
  });

  it('DIAG.5 (#519): a purged trial answers an empty list with meta.purged', async () => {
    const admin = await createMockAdminUser(context);
    const { benchmarkId, trial, message } = seed();
    (message as Row).metadata = {
      diagnostics: { tracesPurgedAt: '2026-12-19T05:00:00.000Z', tracesRetentionDays: 90 },
    };
    traces.length = 0;

    const res = await request(server()).get(url(benchmarkId, trial.id)).set(authHeader(admin.accessToken)).expect(200);

    expect(res.body.data).toEqual([]);
    expect(res.body.meta).toEqual({
      timestamp: expect.any(String),
      purged: true,
      purgedAt: '2026-12-19T05:00:00.000Z',
      retentionDays: 90,
    });
    expect(audits()).toHaveLength(1);
    expect(audits()[0].meta).toMatchObject({ traceCount: 0 });
  });

  it('DIAG.5 (#519): an unmarked trial answers the bare list, with no purge keys', async () => {
    const admin = await createMockAdminUser(context);
    const { benchmarkId, trial, message } = seed();
    (message as Row).metadata = { diagnostics: { signals: [] } };

    const res = await request(server()).get(url(benchmarkId, trial.id)).set(authHeader(admin.accessToken)).expect(200);

    expect(res.body.data).toHaveLength(2);
    expect(Object.keys(res.body).sort()).toEqual(['data', 'meta']);
    expect(Object.keys(res.body.meta)).toEqual(['timestamp']);
  });

  it('the Data Agent traces route stays owner-only: an admin cannot read a benchmark chat there', async () => {
    const admin = await createMockAdminUser(context);
    const { chat, message } = seed();
    await request(server())
      .get(`/api/data-agent/chats/${chat.id}/messages/${message.id}/traces`)
      .set(authHeader(admin.accessToken))
      .expect(404);
    expect(context.prismaMock.llmTrace.findMany).not.toHaveBeenCalled();
  });
});
