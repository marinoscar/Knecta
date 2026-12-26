/** QU.3 (#1054): recording is best effort and says nothing but ids and error classes. */
import { Logger } from '@nestjs/common';
import { AnswerUsageRecorder, type EndedAnswer } from '../answer-usage.recorder';
import { saveAnswerUsage } from '../answer-usage.store';
import { answerMetadata, baseSql, MODEL } from './usage.fixture';

jest.mock('../answer-usage.store', () => ({ saveAnswerUsage: jest.fn() }));

const SECRET = 'MARKER-secret-value';
const save = saveAnswerUsage as jest.Mock;

const answeredAt = new Date('2026-12-21T10:00:00Z');
const ended = (over: Partial<EndedAnswer & { benchmarkId: string | null }> = {}) => ({
  messageId: 'm1',
  chatId: 'c1',
  ontologyId: 'o1',
  ownerId: 'u1',
  status: 'complete',
  metadata: answerMetadata(baseSql({ status: SECRET })),
  answeredAt,
  benchmarkId: null,
  ...over,
});

describe('AnswerUsageRecorder', () => {
  const prisma = { dataChatMessage: { findMany: jest.fn() } };
  const settings = { getSettings: jest.fn() };
  const facts = { factsOf: jest.fn() };
  const recorder = new AnswerUsageRecorder(prisma as never, settings as never, facts as never);
  let warn: jest.SpyInstance;

  beforeEach(() => {
    jest.resetAllMocks();
    warn = jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
    settings.getSettings.mockResolvedValue({ dataAgent: {} });
    facts.factsOf.mockResolvedValue(MODEL);
    prisma.dataChatMessage.findMany.mockResolvedValue([{ chatId: 'c1', content: `revenue in 2024 ${SECRET}`, createdAt: answeredAt }]);
    save.mockResolvedValue(true);
  });
  afterEach(() => warn.mockRestore());

  it('stores the record of the chat owner, without the question or a value', async () => {
    await recorder.record(ended());
    expect(save).toHaveBeenCalledTimes(1);
    const [, ids, usage] = save.mock.calls[0];
    expect(ids).toEqual({ messageId: 'm1', chatId: 'c1', ontologyId: 'o1', userId: 'u1', answeredAt });
    expect(usage).toMatchObject({ outcome: 'answer', patternStatus: 'complete', periodKind: expect.any(String) });
    expect(JSON.stringify(usage)).not.toContain(SECRET);
    expect(warn).not.toHaveBeenCalled();
  });

  it('does nothing with the switch off', async () => {
    settings.getSettings.mockResolvedValue({ dataAgent: { usage: { enabled: false } } });
    await recorder.record(ended());
    expect(save).not.toHaveBeenCalled();
    expect(prisma.dataChatMessage.findMany).not.toHaveBeenCalled();
    expect(facts.factsOf).not.toHaveBeenCalled();
  });

  it('does nothing for a benchmark chat, settings unread', async () => {
    await recorder.record(ended({ benchmarkId: 'b1' }));
    expect(settings.getSettings).not.toHaveBeenCalled();
    expect(save).not.toHaveBeenCalled();
  });

  const onlyWarning = (kind: string) => {
    expect(warn.mock.calls).toEqual([[`Usage of answer m1 not recorded (${kind})`]]);
  };

  it('records nothing and warns once when the settings cannot be read', async () => {
    settings.getSettings.mockRejectedValue(new TypeError(SECRET));
    await expect(recorder.record(ended())).resolves.toBeUndefined();
    expect(save).not.toHaveBeenCalled();
    onlyWarning('TypeError');
  });

  it('goes on without the question when it cannot be read', async () => {
    prisma.dataChatMessage.findMany.mockRejectedValue(new Error(SECRET));
    await recorder.record(ended());
    expect(save.mock.calls[0][2]).toMatchObject({ periodKind: null, patternStatus: 'complete' });
    expect(warn).not.toHaveBeenCalled();
  });

  it('goes on without the model facts when they cannot be read', async () => {
    facts.factsOf.mockRejectedValue(new Error(SECRET));
    await recorder.record(ended());
    expect(save.mock.calls[0][2]).toMatchObject({ outcome: 'answer', periodKind: expect.any(String) });
    expect(save.mock.calls[0][2].patternStatus).not.toBe('complete');
    expect(warn).not.toHaveBeenCalled();
  });

  it.each([
    ['throws', () => { throw new RangeError(SECRET); }],
    ['rejects', () => Promise.reject(new RangeError(SECRET))],
  ])('never rejects when the save %s: one warning with the message id and error class', async (_name, impl) => {
    save.mockImplementation(impl);
    await expect(recorder.record(ended())).resolves.toBeUndefined();
    onlyWarning('RangeError');
  });

  it('recordStored throws what fails, for the rebuild', async () => {
    facts.factsOf.mockRejectedValue(new RangeError('down'));
    await expect(recorder.recordStored(ended())).rejects.toThrow('down');
    expect(save).not.toHaveBeenCalled();
  });
});
