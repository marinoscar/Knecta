/** BF.7 (#1234): the recorder reads the business model only for an answer that missed something, and a failure stays small. */
import { Logger } from '@nestjs/common';
import { AnswerUsageRecorder } from '../answer-usage.recorder';
import { saveAnswerUsage } from '../answer-usage.store';
import { answerMetadata, baseSql, MODEL } from './usage.fixture';

jest.mock('../answer-usage.store', () => ({ saveAnswerUsage: jest.fn() }));
const save = saveAnswerUsage as jest.Mock;

const SECRET = 'MARKER-secret-value';
const ended = (extra: Record<string, unknown> = {}) => ({
  messageId: 'm1', chatId: 'c1', ontologyId: 'o1', ownerId: 'u1', status: 'complete', answeredAt: new Date(), benchmarkId: null, metadata: answerMetadata(baseSql(), { extra }),
});
const gaps = { dataGaps: [{ kind: 'concept', name: 'Supplier', displayName: SECRET, definition: SECRET }] };

describe('AnswerUsageRecorder and data gaps', () => {
  const items = { itemsNamed: jest.fn() };
  const recorder = new AnswerUsageRecorder(
    { dataChatMessage: { findMany: async () => [] } } as never,
    { getSettings: async () => ({ dataAgent: {} }) } as never,
    { factsOf: async () => MODEL } as never,
    items as never,
  );
  let warn: jest.SpyInstance;
  beforeEach(() => {
    save.mockReset().mockResolvedValue(true);
    items.itemsNamed.mockReset().mockResolvedValue(new Map([['Supplier', { kind: 'concept', name: 'Supplier' }]]));
    warn = jest.spyOn(Logger.prototype, 'warn').mockReset().mockImplementation(() => undefined);
  });
  afterEach(() => warn.mockRestore());

  it('stores the name, and nothing else the gap holds', async () => {
    await recorder.record(ended(gaps));
    expect(save.mock.calls[0][2].missing).toEqual([{ kind: 'concept', name: 'Supplier', role: 'missing' }]);
    expect(items.itemsNamed.mock.calls).toEqual([['o1', ['Supplier']]]);
    expect(JSON.stringify(save.mock.calls)).not.toContain(SECRET);
  });

  it('leaves the use an older record holds as it is only in a rebuild', async () => {
    await recorder.record(ended(gaps));
    await recorder.recordStored(ended(gaps), null, MODEL);
    expect(save.mock.calls.map((call) => call[3])).toEqual([undefined, { keepUse: true }]);
  });

  it('does not read the business model for another answer', async () => {
    await recorder.record(ended());
    expect(save).toHaveBeenCalledTimes(1);
    expect(items.itemsNamed).not.toHaveBeenCalled();
  });

  it('records the rest when the business model cannot be read, and says so once without its message', async () => {
    items.itemsNamed.mockRejectedValue(new RangeError(SECRET));
    await expect(recorder.record(ended(gaps))).resolves.toBeUndefined();
    expect(save.mock.calls[0][2]).toMatchObject({ outcome: 'answer', patternStatus: 'complete', deriveVersion: 2 });
    expect(save.mock.calls[0][2]).not.toHaveProperty('missing');
    expect(warn.mock.calls).toEqual([['What answer m1 missed is not recorded (RangeError)']]);
    // Due for a rebuild, which leaves the answer for the next one while it cannot be read
    await expect(recorder.recordStored(ended(gaps), null, MODEL)).rejects.toThrow(RangeError);
  });
});
