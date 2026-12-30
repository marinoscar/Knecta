/**
 * Stopping an answer (#817) and "Answer now" (#1422): the request is stored, so
 * the process that writes the answer finds it even when another process
 * received it.
 */
import { LiveAnswersService, STOP_CHECK_INTERVAL_MS } from './live-answers.service';

type Row = {
  id: string;
  chatId: string;
  role: string;
  benchmarkId: string | null;
  semanticModelId: string | null;
  status: string;
  metadata: any;
  stopRequestedAt: Date | null;
  answerNowRequestedAt: Date | null;
};

/**
 * One message row behind the few calls the service makes, with their
 * conditions. A condition it does not know throws: the fake never accepts what
 * the real `where` could refuse.
 */
function fakePrisma(row: Row) {
  const unknown = (what: unknown): never => {
    throw new Error(`The fake does not know the condition ${JSON.stringify(what)}`);
  };
  const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);
  const requested = (column: 'stopRequestedAt' | 'answerNowRequestedAt', condition: unknown): boolean => {
    if (condition === null) return row[column] === null;
    return same(condition, { not: null }) ? row[column] !== null : unknown(condition);
  };
  const metadata = (condition: any): boolean => {
    if (Object.keys(condition).join() === 'equals') return same(condition.equals, row.metadata);
    if (Object.keys(condition).sort().join() !== 'equals,path') return unknown(condition);
    return condition.path.reduce((value: any, key: string) => value?.[key], row.metadata) === condition.equals;
  };
  const chat = (condition: object): boolean =>
    Object.entries(condition).every(([key, value]) => {
      if (key === 'benchmarkId') return value === row.benchmarkId;
      if (key === 'ontology' && same(value, { semanticModelId: { not: null } })) return row.semanticModelId !== null;
      return unknown({ chat: condition });
    });
  const matches = (where: object): boolean =>
    Object.entries(where).every(([key, value]: [string, any]) => {
      switch (key) {
        case 'id':
        case 'chatId':
        case 'role':
        case 'status':
          return value === row[key];
        case 'stopRequestedAt':
        case 'answerNowRequestedAt':
          return requested(key, value);
        case 'metadata':
          return metadata(value);
        case 'chat':
          return chat(value);
        case 'AND':
          return value.every(matches);
        case 'OR':
          return value.some(matches);
        default:
          return unknown(where);
      }
    });
  return {
    dataChatMessage: {
      updateMany: jest.fn(async ({ where, data }: any) => {
        if (!matches(where)) return { count: 0 };
        Object.assign(row, data);
        return { count: 1 };
      }),
      findFirst: jest.fn(async ({ where, select }: any) =>
        matches(where) ? Object.fromEntries(Object.keys(select).map((key) => [key, (row as any)[key]])) : null,
      ),
      findUnique: jest.fn(async () => ({
        chatId: row.chatId, metadata: row.metadata, chat: { ownerId: 'u1', ontologyId: 'o1', benchmarkId: row.benchmarkId },
      })),
    },
    auditEvent: { create: jest.fn().mockResolvedValue({}) },
  };
}

const newRow = (over: Partial<Row> = {}): Row => ({
  id: 'm1', chatId: 'c1', role: 'assistant', benchmarkId: null, semanticModelId: 'sm1', status: 'generating',
  metadata: { claimed: true }, stopRequestedAt: null, answerNowRequestedAt: null, ...over,
});

/** A Deep research answer that a stream has claimed. */
const researchRow = (over: Partial<Row> = {}) => newRow({ metadata: { claimed: true, mode: 'deep_research' }, ...over });

/** Starts work on `m1` that lasts until the test ends it. */
async function working(service: LiveAnswersService) {
  let finish!: () => void;
  let signal!: AbortSignal;
  let answerNow!: AbortSignal;
  const done = service.whileAnswering('m1', (s, a) => {
    signal = s;
    answerNow = a;
    return new Promise<void>((resolve) => (finish = resolve));
  });
  await jest.advanceTimersByTimeAsync(0);
  return { signal: () => signal, answerNow: () => answerNow, end: async () => { finish(); await done; } };
}

describe('LiveAnswersService: stop (#817)', () => {
  beforeEach(() => jest.useFakeTimers());
  afterEach(() => jest.useRealTimers());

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

describe('LiveAnswersService: answer now (#1422)', () => {
  beforeEach(() => jest.useFakeTimers());
  afterEach(() => jest.useRealTimers());

  it('aborts answerNow at once in the process that writes the answer, and not the stop signal', async () => {
    const row = researchRow();
    const service = new LiveAnswersService(fakePrisma(row) as any);
    const work = await working(service);
    expect([work.signal().aborted, work.answerNow().aborted]).toEqual([false, false]);

    await expect(service.requestAnswerNow('m1', 'c1')).resolves.toBe('stopping');

    // No interval has passed
    expect([work.signal().aborted, work.answerNow().aborted]).toEqual([false, true]);
    expect(row.answerNowRequestedAt).toBeInstanceOf(Date);
    expect(row.stopRequestedAt).toBeNull();
    // The writer ends the answer, with its report
    expect(row.status).toBe('generating');
    await jest.advanceTimersByTimeAsync(STOP_CHECK_INTERVAL_MS * 2);
    expect(work.signal().aborted).toBe(false);
    await work.end();
  });

  it('reaches another process through the stored request, within one interval', async () => {
    const row = researchRow();
    const prisma = fakePrisma(row);
    const writer = new LiveAnswersService(prisma as any);
    const other = new LiveAnswersService(prisma as any);
    const work = await working(writer);

    await jest.advanceTimersByTimeAsync(STOP_CHECK_INTERVAL_MS * 2);
    expect(work.answerNow().aborted).toBe(false);
    await expect(other.requestAnswerNow('m1', 'c1')).resolves.toBe('stopping');
    expect(work.answerNow().aborted).toBe(false);

    await jest.advanceTimersByTimeAsync(STOP_CHECK_INTERVAL_MS);
    expect([work.signal().aborted, work.answerNow().aborted]).toEqual([false, true]);
    await work.end();
  });

  it('begins the work with answerNow aborted when the request came before it', async () => {
    const service = new LiveAnswersService(fakePrisma(researchRow({ answerNowRequestedAt: new Date() })) as any);

    // The work ends at once, long before the first interval
    await expect(service.whileAnswering('m1', async (signal, answerNow) => [signal.aborted, answerNow.aborted])).resolves.toEqual([false, true]);
  });

  it('a stop wins when both requests are stored', async () => {
    const service = new LiveAnswersService(
      fakePrisma(researchRow({ stopRequestedAt: new Date(), answerNowRequestedAt: new Date() })) as any,
    );

    await expect(service.whileAnswering('m1', async (signal, answerNow) => [signal.aborted, answerNow.aborted])).resolves.toEqual([true, false]);
  });

  it.each(['the process that writes it', 'another process'])('a Stop after "Answer now", sent to %s, still stops the answer', async (to) => {
    const row = researchRow();
    const prisma = fakePrisma(row);
    const writer = new LiveAnswersService(prisma as any);
    const receiver = to === 'another process' ? new LiveAnswersService(prisma as any) : writer;
    const work = await working(writer);
    await expect(receiver.requestAnswerNow('m1', 'c1')).resolves.toBe('stopping');
    await jest.advanceTimersByTimeAsync(STOP_CHECK_INTERVAL_MS);
    expect([work.signal().aborted, work.answerNow().aborted]).toEqual([false, true]);

    await expect(receiver.requestStop('m1', 'c1')).resolves.toBe(true);
    await jest.advanceTimersByTimeAsync(STOP_CHECK_INTERVAL_MS);

    expect(work.signal().aborted).toBe(true);
    await work.end();
  });

  it('answers already_stopping to a second request and keeps the time of the first', async () => {
    jest.setSystemTime(new Date('2026-12-30T10:00:00.000Z'));
    const row = researchRow();
    const service = new LiveAnswersService(fakePrisma(row) as any);
    await expect(service.requestAnswerNow('m1', 'c1')).resolves.toBe('stopping');

    jest.setSystemTime(new Date('2026-12-30T10:00:05.000Z'));
    await expect(service.requestAnswerNow('m1', 'c1')).resolves.toBe('already_stopping');

    expect(row.answerNowRequestedAt).toEqual(new Date('2026-12-30T10:00:00.000Z'));
  });

  it.each([
    ['is a Standard answer', { metadata: { claimed: true } }, 'c1'],
    ['no stream has claimed', { metadata: { mode: 'deep_research' } }, 'c1'],
    ['has ended', { status: 'complete' }, 'c1'],
    ['is of another chat', {}, 'c2'],
    ['is a benchmark trial', { benchmarkId: 'b1' }, 'c1'],
    ['is on an ontology without a semantic model', { semanticModelId: null }, 'c1'],
    ['is a question, not an answer', { role: 'user' }, 'c1'],
  ])('answers not_running for a message that %s and writes nothing', async (_what, over, chatId) => {
    const row = researchRow(over);
    const before = { ...row };
    const prisma = fakePrisma(row);
    const service = new LiveAnswersService(prisma as any);

    await expect(service.requestAnswerNow('m1', chatId)).resolves.toBe('not_running');

    expect(row).toEqual(before);
    expect(prisma.auditEvent.create).not.toHaveBeenCalled();
  });

  it('does not abort the answer this process writes when the request is refused', async () => {
    const service = new LiveAnswersService(fakePrisma(researchRow()) as any);
    const work = await working(service);

    await expect(service.requestAnswerNow('m1', 'c2')).resolves.toBe('not_running');

    expect(work.answerNow().aborted).toBe(false);
    await work.end();
  });
});
