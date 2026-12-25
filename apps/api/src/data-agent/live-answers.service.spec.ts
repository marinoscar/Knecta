/**
 * Stopping an answer (#817): the request is stored, so the process that writes
 * the answer finds it even when another process received it.
 */
import { LiveAnswersService, STOP_CHECK_INTERVAL_MS } from './live-answers.service';

type Row = { id: string; chatId: string; benchmarkId: string | null; status: string; metadata: any; stopRequestedAt: Date | null };

/** One message row behind the few calls the service makes, with their conditions. */
function fakePrisma(row: Row) {
  const matches = (where: any): boolean =>
    (where.id === undefined || where.id === row.id) &&
    (where.status === undefined || where.status === row.status) &&
    (where.chatId === undefined || where.chatId === row.chatId) &&
    (where.chat === undefined || where.chat.benchmarkId === row.benchmarkId) &&
    (where.stopRequestedAt === undefined || row.stopRequestedAt !== null) &&
    (where.OR === undefined || where.OR.some((c: any) => JSON.stringify(c.metadata.equals) === JSON.stringify(row.metadata)));
  return {
    dataChatMessage: {
      updateMany: jest.fn(async ({ where, data }: any) => {
        if (!matches(where)) return { count: 0 };
        Object.assign(row, data);
        return { count: 1 };
      }),
      findFirst: jest.fn(async ({ where }: any) => (matches(where) ? { id: row.id } : null)),
      findUnique: jest.fn(async () => ({
        chatId: row.chatId, metadata: row.metadata, chat: { ownerId: 'u1', ontologyId: 'o1', benchmarkId: row.benchmarkId },
      })),
    },
    auditEvent: { create: jest.fn().mockResolvedValue({}) },
  };
}

const newRow = (over: Partial<Row> = {}): Row => ({
  id: 'm1', chatId: 'c1', benchmarkId: null, status: 'generating', metadata: { claimed: true }, stopRequestedAt: null, ...over,
});

describe('LiveAnswersService: stop (#817)', () => {
  beforeEach(() => jest.useFakeTimers());
  afterEach(() => jest.useRealTimers());

  /** Starts work on `m1` that lasts until the test ends it. */
  async function working(service: LiveAnswersService) {
    let finish!: () => void;
    let signal!: AbortSignal;
    const done = service.whileAnswering('m1', (s) => {
      signal = s;
      return new Promise<void>((resolve) => (finish = resolve));
    });
    await jest.advanceTimersByTimeAsync(0);
    return { signal: () => signal, end: async () => { finish(); await done; } };
  }

  it('aborts the answer at once in the process that writes it', async () => {
    const row = newRow();
    const prisma = fakePrisma(row);
    const service = new LiveAnswersService(prisma as any);
    const work = await working(service);

    await expect(service.requestStop('m1', 'c1')).resolves.toBe(true);

    expect(work.signal().aborted).toBe(true);
    expect(row.stopRequestedAt).toBeInstanceOf(Date);
    // The writer ends a claimed answer, not the request
    expect(row.status).toBe('generating');
    expect(prisma.auditEvent.create).not.toHaveBeenCalled();
    await work.end();
  });

  it('reaches another process through the stored request', async () => {
    const row = newRow();
    const prisma = fakePrisma(row);
    const writer = new LiveAnswersService(prisma as any);
    const other = new LiveAnswersService(prisma as any);
    const work = await working(writer);

    await jest.advanceTimersByTimeAsync(STOP_CHECK_INTERVAL_MS * 2);
    expect(work.signal().aborted).toBe(false);
    await expect(other.requestStop('m1', 'c1')).resolves.toBe(true);
    expect(work.signal().aborted).toBe(false);

    await jest.advanceTimersByTimeAsync(STOP_CHECK_INTERVAL_MS);
    expect(work.signal().aborted).toBe(true);
    await work.end();
  });

  it('begins the work with an aborted signal when the stop came before it', async () => {
    const service = new LiveAnswersService(fakePrisma(newRow({ stopRequestedAt: new Date() })) as any);

    // The work ends at once, long before the first interval
    await expect(service.whileAnswering('m1', async (signal) => signal.aborted)).resolves.toBe(true);
  });

  it('goes on looking when a check fails, and stops looking once the work ended', async () => {
    const row = newRow();
    const prisma = fakePrisma(row);
    const service = new LiveAnswersService(prisma as any);
    const work = await working(service);
    prisma.dataChatMessage.findFirst.mockRejectedValueOnce(new Error('down'));
    row.stopRequestedAt = new Date();

    await jest.advanceTimersByTimeAsync(STOP_CHECK_INTERVAL_MS);
    expect(work.signal().aborted).toBe(false);
    await jest.advanceTimersByTimeAsync(STOP_CHECK_INTERVAL_MS);
    expect(work.signal().aborted).toBe(true);

    await work.end();
    const calls = prisma.dataChatMessage.findFirst.mock.calls.length;
    await jest.advanceTimersByTimeAsync(STOP_CHECK_INTERVAL_MS * 3);
    expect(prisma.dataChatMessage.findFirst).toHaveBeenCalledTimes(calls);
  });

  it.each([{}, { mode: 'deep_research' }])('ends an answer that no stream claimed (%j) as cancelled', async (metadata) => {
    const row = newRow({ metadata });
    const prisma = fakePrisma(row);
    const service = new LiveAnswersService(prisma as any);

    await expect(service.requestStop('m1', 'c1')).resolves.toBe(true);

    expect(row.status).toBe('cancelled');
    expect(prisma.auditEvent.create.mock.calls.map(([args]) => args.data)).toEqual([
      {
        actorUserId: 'u1',
        action: 'data_agent.answer_completed',
        targetType: 'data_chat_message',
        targetId: 'm1',
        meta: {
          chatId: 'c1', messageId: 'm1', ontologyId: 'o1', mode: metadata.mode ?? 'standard',
          outcome: 'stopped', tier: null, llmCalls: 0, durationMs: null,
        },
      },
    ]);
  });

  it('stops an answer that no stream claimed although its audit event cannot be written', async () => {
    const row = newRow({ metadata: {} });
    const prisma = fakePrisma(row);
    prisma.dataChatMessage.findUnique.mockRejectedValueOnce(new Error('down'));

    await expect(new LiveAnswersService(prisma as any).requestStop('m1', 'c1')).resolves.toBe(true);

    expect(row.status).toBe('cancelled');
  });

  it.each([
    ['has ended', { status: 'complete' }, 'c1'],
    ['is of another chat', {}, 'c2'],
    ['is a benchmark trial', { benchmarkId: 'b1', metadata: {} }, 'c1'],
  ])('refuses an answer that %s and writes nothing', async (_what, over, chatId) => {
    const row = newRow(over);
    const prisma = fakePrisma(row);
    const service = new LiveAnswersService(prisma as any);

    await expect(service.requestStop('m1', chatId)).resolves.toBe(false);

    expect(row.stopRequestedAt).toBeNull();
    expect(prisma.auditEvent.create).not.toHaveBeenCalled();
  });
});
