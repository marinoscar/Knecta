/** QU.3 (#1054): recording usage never changes, delays or fails the stored answer. */
import { Logger } from '@nestjs/common';
import { DataAgentService } from './data-agent.service';
import { LiveAnswersService } from './live-answers.service';
import { AnswerUsageRecorder } from './usage/answer-usage.recorder';
import { saveAnswerUsage } from './usage/answer-usage.store';

jest.mock('./usage/answer-usage.store', () => ({ saveAnswerUsage: jest.fn() }));

const createdAt = new Date('2026-12-21T10:00:00Z');
const chat = { ownerId: 'u1', ontologyId: 'o1', benchmarkId: null };
const METADATA = { evidence: { source: 'sql' }, llmCallCount: 2 };

function fakePrisma() {
  return {
    dataChatMessage: {
      update: jest.fn(async ({ data }: any) => ({ id: 'm1', chatId: 'c1', createdAt, ...structuredClone(data), chat })),
      updateMany: jest.fn().mockResolvedValue({ count: 1 }),
      findUnique: jest.fn().mockResolvedValue({ chatId: 'c1', createdAt, metadata: {}, chat }),
      findMany: jest.fn().mockResolvedValue([]),
    },
    auditEvent: { create: jest.fn().mockResolvedValue({}) },
  };
}

const realRecorder = (enabled: boolean) =>
  new AnswerUsageRecorder(
    fakePrisma() as never,
    { getSettings: jest.fn().mockResolvedValue({ dataAgent: { usage: { enabled } } }) } as never,
    { factsOf: jest.fn().mockResolvedValue(null) } as never,
  );

/** Ends one answer and returns what was stored and returned. */
async function end(recorder?: Pick<AnswerUsageRecorder, 'record'>) {
  const prisma = fakePrisma();
  const service = new DataAgentService(prisma as never, {} as never, {} as never, {} as never, undefined, recorder as never);
  const returned = await service.updateAssistantMessage('m1', 'the answer', structuredClone(METADATA), 'complete');
  return { writes: prisma.dataChatMessage.update.mock.calls, audits: prisma.auditEvent.create.mock.calls, returned };
}

describe('recording usage beside the answer', () => {
  let warn: jest.SpyInstance;
  beforeEach(() => {
    jest.clearAllMocks();
    warn = jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
  });
  afterEach(() => warn.mockRestore());
  const settle = () => new Promise((resolve) => setImmediate(resolve));

  it('stores the same message with the switch on, off, a failing store and no recorder', async () => {
    const without = await end();
    (saveAnswerUsage as jest.Mock).mockResolvedValue(true);
    const on = await end(realRecorder(true));
    await settle();
    expect(saveAnswerUsage).toHaveBeenCalledTimes(1);
    const off = await end(realRecorder(false));
    await settle();
    expect(saveAnswerUsage).toHaveBeenCalledTimes(1);
    (saveAnswerUsage as jest.Mock).mockRejectedValue(new TypeError('the answer'));
    const failing = await end(realRecorder(true));
    await settle();

    for (const other of [on, off, failing]) expect(other).toEqual(without);
    expect(without.returned).toMatchObject({ status: 'complete', content: 'the answer', metadata: METADATA });
    expect(warn.mock.calls).toEqual([['Usage of answer m1 not recorded (TypeError)']]);
  });

  it('does not wait for a recorder that never finishes', async () => {
    const record = jest.fn(() => new Promise<void>(() => undefined));
    await expect(end({ record })).resolves.toEqual(await end());
    expect(record).toHaveBeenCalledWith({
      messageId: 'm1', chatId: 'c1', ...chat, status: 'complete', metadata: METADATA, answeredAt: createdAt,
    });
  });

  it('records an answer stopped before any process started on it, without waiting', async () => {
    const record = jest.fn(() => new Promise<void>(() => undefined));
    const live = new LiveAnswersService(fakePrisma() as never, undefined, undefined, { record } as never);
    await expect(live.requestStop('m1', 'c1')).resolves.toBe(true);
    expect(record).toHaveBeenCalledWith({
      messageId: 'm1', chatId: 'c1', ...chat, status: 'cancelled', metadata: {}, answeredAt: createdAt,
    });
  });

  it.each([
    [1, null, 1],
    // Another writer ended it first
    [0, null, 0],
    [1, 'b1', 0],
  ])('left behind (rows %i, benchmark %s): recorded %i time(s)', async (count, benchmarkId, times) => {
    const prisma = fakePrisma();
    prisma.dataChatMessage.updateMany.mockResolvedValue({ count });
    prisma.dataChatMessage.findUnique.mockResolvedValue({ chatId: 'c1', createdAt, metadata: { claimed: true }, chat: { ...chat, benchmarkId } });
    const record = jest.fn(() => new Promise<void>(() => undefined));
    const live = new LiveAnswersService(prisma as never, undefined, undefined, { record } as never);
    await (live as any).end('m1', 'interrupted', {});
    expect(record).toHaveBeenCalledTimes(times);
    if (times) expect(record).toHaveBeenCalledWith(expect.objectContaining({ status: 'failed', metadata: { error: 'interrupted' } }));
  });
});
