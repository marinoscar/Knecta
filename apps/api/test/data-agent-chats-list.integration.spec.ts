import { randomUUID } from 'crypto';
import request from 'supertest';
import { Logger } from '@nestjs/common';
import { TestContext, createTestApp, closeTestApp } from './helpers/test-app.helper';
import { resetPrismaMock } from './mocks/prisma.mock';
import { setupBaseMocks } from './fixtures/mock-setup.helper';
import { createMockContributorUser, authHeader } from './helpers/auth-mock.helper';

/**
 * GET /api/data-agent/chats — last-answer status per item (HOME.8, #405).
 */
describe('GET /api/data-agent/chats (HOME.8 lastAnswer)', () => {
  let context: TestContext;

  beforeAll(async () => {
    context = await createTestApp({ useMockDatabase: true });
  });

  afterAll(async () => {
    await closeTestApp(context);
  });

  beforeEach(() => {
    resetPrismaMock();
    setupBaseMocks();
  });

  function chatRow(ownerId: string, messages: Array<{ status: string; metadata: unknown }>) {
    return {
      id: randomUUID(),
      name: 'Revenue by region',
      ontologyId: randomUUID(),
      ownerId,
      llmProvider: null,
      webSearchEnabled: false,
      benchmarkId: null,
      createdAt: new Date(),
      updatedAt: new Date(),
      ontology: { name: 'Sales', status: 'ready', dataAgentEnabled: true },
      messages,
    };
  }

  it('returns lastAnswer per item (or null) and never the message metadata', async () => {
    const user = await createMockContributorUser(context);
    context.prismaMock.dataChat.findMany.mockResolvedValue([
      chatRow(user.id, [
        { status: 'complete', metadata: { verifiedQueryUsed: { id: 'vq' }, caveats: [{}], narrative: 'HIDDEN TEXT' } },
      ]),
      chatRow(user.id, []),
    ] as any);
    context.prismaMock.dataChat.count.mockResolvedValue(2);

    const res = await request(context.app.getHttpServer())
      .get('/api/data-agent/chats')
      .set(authHeader(user.accessToken))
      .expect(200);

    const body = res.body.data ?? res.body;
    expect(body.items).toHaveLength(2);
    expect(body.items[0].lastAnswer).toEqual({ status: 'answered', mode: 'standard', verified: true, caveatCount: 1 });
    expect(body.items[1].lastAnswer).toBeNull();
    expect(body.items[0]).not.toHaveProperty('messages');
    expect(JSON.stringify(res.body)).not.toContain('HIDDEN TEXT');

    const args = context.prismaMock.dataChat.findMany.mock.calls[0][0] as any;
    expect(args.where).toMatchObject({ ownerId: user.id, benchmarkId: null });
    expect(args.include.messages).toEqual({
      where: { role: 'assistant' },
      orderBy: { createdAt: 'desc' },
      take: 1,
      select: { status: true, metadata: true },
    });
  });

  it('makes the same number of database calls for 1 and 20 chats', async () => {
    const user = await createMockContributorUser(context);
    const calls = async (n: number) => {
      context.prismaMock.dataChat.findMany.mockClear();
      context.prismaMock.dataChat.count.mockClear();
      context.prismaMock.dataChatMessage.findMany.mockClear();
      context.prismaMock.dataChat.findMany.mockResolvedValue(
        Array.from({ length: n }, () => chatRow(user.id, [{ status: 'complete', metadata: {} }])) as any,
      );
      context.prismaMock.dataChat.count.mockResolvedValue(n);
      await request(context.app.getHttpServer())
        .get(`/api/data-agent/chats?pageSize=${Math.max(n, 1)}`)
        .set(authHeader(user.accessToken))
        .expect(200);
      return (
        context.prismaMock.dataChat.findMany.mock.calls.length +
        context.prismaMock.dataChat.count.mock.calls.length +
        context.prismaMock.dataChatMessage.findMany.mock.calls.length
      );
    };
    const one = await calls(1);
    const twenty = await calls(20);
    expect(twenty).toBe(one);
  });

  it('never writes the search text to a log line', async () => {
    const user = await createMockContributorUser(context);
    const spies = (['log', 'warn', 'error', 'debug', 'verbose'] as const).map((m) =>
      jest.spyOn(Logger.prototype, m),
    );
    try {
      context.prismaMock.dataChat.findMany.mockResolvedValue([] as any);
      context.prismaMock.dataChat.count.mockResolvedValue(0);
      await request(context.app.getHttpServer())
        .get('/api/data-agent/chats?search=zeta%20secret%20words')
        .set(authHeader(user.accessToken))
        .expect(200);

      const where = (context.prismaMock.dataChat.findMany.mock.calls[0][0] as any).where;
      expect(where.name).toEqual({ contains: 'zeta secret words', mode: 'insensitive' });
      const lines = spies.flatMap((spy) => spy.mock.calls.map((call) => JSON.stringify(call)));
      // The HTTP logging interceptor did log the request, with the search redacted.
      expect(lines.some((l) => l.includes('/api/data-agent/chats?search=[redacted]'))).toBe(true);
      for (const line of lines) expect(line).not.toContain('zeta');
    } finally {
      spies.forEach((s) => s.mockRestore());
    }
  });
});
