/** BF.6 (#1233): looking up data gaps never changes, delays or fails the stored answer. */
import { DataAgentService } from './data-agent.service';
import { AnswerUsageRecorder } from './usage/answer-usage.recorder';

const createdAt = new Date('2026-12-21T10:00:00Z');
const chat = { ownerId: 'u1', ontologyId: 'o1', benchmarkId: null };
const METADATA = { llmCallCount: 2 };
const NEEDED = { requiredConcepts: [], pack: null, question: 'the question' };
const GAPS = [{ kind: 'attribute', name: 'Supplier.risk_level', displayName: 'Supplier · Risk level', definition: null }];

async function end(gaps: { record: jest.Mock } | undefined, needed?: typeof NEEDED) {
  const prisma = {
    dataChatMessage: { update: jest.fn(async ({ data }: any) => ({ id: 'm1', chatId: 'c1', createdAt, ...structuredClone(data), chat })) },
    auditEvent: { create: jest.fn().mockResolvedValue({}) },
  };
  const usage = { record: jest.fn().mockResolvedValue(undefined) };
  const service = new DataAgentService(prisma as never, {} as never, {} as never, {} as never, undefined, usage as never, gaps as never);
  const returned = await service.updateAssistantMessage('m1', 'the answer', structuredClone(METADATA), 'complete', needed);
  return { returned, usage, writes: prisma.dataChatMessage.update.mock.calls };
}

describe('data gaps beside the answer', () => {
  it('looks them up after the store, and hands them to the usage record', async () => {
    const gaps = { record: jest.fn().mockResolvedValue(GAPS) };
    const run = await end(gaps, NEEDED);
    expect(gaps.record).toHaveBeenCalledWith('o1', 'm1', NEEDED);
    expect(run.usage.record).toHaveBeenCalledTimes(1);
    const { dataGaps, ...ended } = run.usage.record.mock.calls[0][0];
    expect(ended).toEqual({ messageId: 'm1', chatId: 'c1', ...chat, status: 'complete', metadata: METADATA, answeredAt: createdAt });
    expect(await dataGaps).toEqual(GAPS);
    // What the caller gets, and sends, is the answer as it was stored
    expect(run.returned.metadata).toEqual(METADATA);
  });

  it('does not wait for a lookup that never ends', async () => {
    const run = await end({ record: jest.fn(() => new Promise(() => undefined)) }, NEEDED);
    const without = await end(undefined);
    expect({ returned: run.returned, writes: run.writes }).toEqual({ returned: without.returned, writes: without.writes });
  });

  it('records the usage as before when there is nothing to look up, or no service', async () => {
    const unused = { record: jest.fn() };
    for (const run of [await end(unused), await end(undefined, NEEDED)]) {
      expect(run.usage.record).toHaveBeenCalledWith({ messageId: 'm1', chatId: 'c1', ...chat, status: 'complete', metadata: METADATA, answeredAt: createdAt });
    }
    expect(unused.record).not.toHaveBeenCalled();
  });
});

describe('the usage record of an answer with data gaps', () => {
  /** The metadata the usage record is derived from. */
  async function recorded(dataGaps?: Promise<readonly unknown[]>) {
    const recorder = new AnswerUsageRecorder({} as never, {} as never, { factsOf: async () => null } as never);
    jest.spyOn(recorder, 'isEnabled').mockResolvedValue(true);
    jest.spyOn(recorder, 'questionsOf').mockResolvedValue(new Map());
    const save = jest.spyOn(recorder as unknown as { save: (answer: { metadata: unknown }) => Promise<boolean> }, 'save').mockResolvedValue(true);
    await recorder.record({ messageId: 'm1', chatId: 'c1', ...chat, status: 'complete', metadata: METADATA, answeredAt: createdAt, ...(dataGaps ? { dataGaps } : {}) });
    expect(save).toHaveBeenCalledTimes(1);
    return save.mock.calls[0][0].metadata;
  }

  it('waits for them and reads them in the metadata', async () => {
    const slow = new Promise<readonly unknown[]>((resolve) => setTimeout(() => resolve(GAPS), 20));
    expect(await recorded(slow)).toEqual({ ...METADATA, dataGaps: GAPS });
  });

  it('is unchanged without any', async () => {
    expect(await recorded(Promise.resolve([]))).toBe(METADATA);
    expect(await recorded()).toBe(METADATA);
  });
});
