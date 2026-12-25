import { Logger } from '@nestjs/common';
import type { PrismaService } from '../../prisma/prisma.service';
import { startAiUsage } from '../ai-usage-context';
import { AiUsageRecorder } from '../ai-usage-recorder';

describe('AiUsageRecorder', () => {
  const create = jest.fn();
  const warn = jest.spyOn(Logger.prototype, 'warn');
  let recorder: AiUsageRecorder;

  beforeEach(() => {
    create.mockReset().mockResolvedValue({ id: 'row' });
    warn.mockReset();
    recorder = new AiUsageRecorder({ aiUsageEvent: { create } } as unknown as PrismaService);
  });
  afterEach(() => jest.useRealTimers());
  afterAll(() => warn.mockRestore());

  it('writes one row with the UTC day, the person, the feature, the source and the total', async () => {
    jest.useFakeTimers({ now: new Date('2026-12-26T01:30:00+02:00'), doNotFake: ['nextTick'] });
    await startAiUsage({ userId: 'user-1', feature: 'data_agent', sourceType: 'data_chat_message', sourceId: 'message-1' }, () =>
      recorder.record({ kind: 'chat', provider: 'openai', model: 'gpt-5.2', inputTokens: 1, cachedInputTokens: 2, outputTokens: 3, reasoningTokens: 4 }),
    );
    expect(create.mock.calls.map(([{ data }]) => data)).toEqual([{
      occurredAt: new Date('2026-12-25T23:30:00Z'), usageDate: new Date('2026-12-25T00:00:00Z'),
      userId: 'user-1', feature: 'data_agent', kind: 'chat', provider: 'openai', model: 'gpt-5.2',
      inputTokens: 1, cachedInputTokens: 2, outputTokens: 3, reasoningTokens: 4, embeddingTokens: 0, totalTokens: 10,
      countsTowardCap: true, estimated: false, sourceType: 'data_chat_message', sourceId: 'message-1',
    }]);
    expect(warn).not.toHaveBeenCalled();
  });

  it('records a call without a context as unattributed and warns once per model', async () => {
    const call = { kind: 'embedding' as const, provider: 'openai', model: 'm'.repeat(120), embeddingTokens: 5 };
    await recorder.record(call);
    await recorder.record(call);
    await recorder.record({ ...call, model: 'other' });
    expect(create).toHaveBeenCalledTimes(3);
    expect(create.mock.calls[0][0].data).toMatchObject({
      userId: null, feature: 'unattributed', countsTowardCap: false, totalTokens: 5, model: 'm'.repeat(100),
    });
    expect(warn).toHaveBeenCalledTimes(2);
  });

  it('logs a code and returns when the row cannot be written', async () => {
    create.mockRejectedValue(Object.assign(new Error('a statement with values'), { name: 'PrismaClientKnownRequestError', code: 'P2003' }));
    await expect(
      startAiUsage({ userId: 'user-1', feature: 'data_agent' }, () => recorder.record({ kind: 'chat', provider: 'openai', model: 'gpt-5.2' })),
    ).resolves.toBeUndefined();
    expect(warn.mock.calls).toEqual([['Could not record the usage of a model call (PrismaClientKnownRequestError P2003)']]);
  });
});
