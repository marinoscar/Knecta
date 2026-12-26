import { isClarificationReply, questionsOfAnswers } from './answer-question';

/** The question of an answer (ANS.2, #973): shared by the review queue and Answers. */
const at = (minute: number) => new Date(Date.UTC(2026, 0, 1, 12, minute));
const user = (chatId: string, minute: number, content: string) => ({ chatId, content, createdAt: at(minute) });
const answer = (messageId: string, chatId: string, minute: number) => ({ messageId, chatId, createdAt: at(minute), isReply: false });

describe('questionsOfAnswers', () => {
  const prismaWith = (rows: unknown[] | undefined) => ({ dataChatMessage: { findMany: jest.fn().mockResolvedValue(rows) } });

  it('takes the last user message of the chat at or before each answer, in one read', async () => {
    const prisma = prismaWith([
      user('c1', 1, 'first'),
      user('c2', 1, 'other chat'),
      user('c1', 3, 'second'),
      user('c1', 9, 'asked later'),
    ]);
    const questions = await questionsOfAnswers(prisma as any, [answer('a1', 'c1', 1), answer('a2', 'c1', 4), answer('b1', 'c2', 5)]);
    // A question and its answer share `createdAt`
    expect(questions.get('a1')).toEqual({ question: 'first', followUp: false });
    expect(questions.get('a2')).toEqual({ question: 'second', followUp: true });
    expect(questions.get('b1')).toEqual({ question: 'other chat', followUp: false });
    expect(prisma.dataChatMessage.findMany).toHaveBeenCalledTimes(1);
    expect(prisma.dataChatMessage.findMany.mock.calls[0][0].where).toEqual({
      chatId: { in: ['c1', 'c2'] },
      role: 'user',
      createdAt: { lte: at(5) },
    });
  });

  it('is null, and not a follow-up, when no user message precedes the answer', async () => {
    const questions = await questionsOfAnswers(prismaWith([user('c1', 7, 'later')]) as any, [answer('a1', 'c1', 2)]);
    expect(questions.get('a1')).toEqual({ question: null, followUp: false });
    const none = await questionsOfAnswers(prismaWith(undefined) as any, [answer('a1', 'c1', 2)]);
    expect(none.get('a1')).toEqual({ question: null, followUp: false });
  });

  it('reads nothing for no answers', async () => {
    const prisma = prismaWith([]);
    expect((await questionsOfAnswers(prisma as any, [])).size).toBe(0);
    expect(prisma.dataChatMessage.findMany).not.toHaveBeenCalled();
  });

  /** The cases of apps/web/src/__tests__/components/data-agent/askedQuestion.test.ts: the chat and Answers prefill the same text. */
  describe('the answer to a clarification reply (#1040)', () => {
    /** A chat as its messages in order: a user text, or the status of an answer. A question and its answer share `createdAt`. */
    const chat = (chatId: string, ...pairs: Array<[string, string]>) =>
      pairs.flatMap(([content, status], i) => [
        { chatId, role: 'user', content, status: 'complete', createdAt: at(i) },
        { chatId, role: 'assistant', content: 'planted answer', status, createdAt: at(i) },
      ]);
    const database = (...messages: Array<ReturnType<typeof chat>[number]>) => ({
      dataChatMessage: {
        findMany: jest.fn(async ({ where, select }: any) =>
          messages
            .filter((m) => where.chatId.in.includes(m.chatId) && m.role === where.role && m.createdAt <= where.createdAt.lte)
            .map((m: any) => Object.fromEntries(Object.keys(select).map((column) => [column, m[column]]))),
        ),
      },
    });
    const reply = (messageId: string, chatId: string, minute: number) => ({ ...answer(messageId, chatId, minute), isReply: true });
    const questionOf = async (minute: number, ...pairs: Array<[string, string]>) =>
      (await questionsOfAnswers(database(...chat('c1', ...pairs)) as any, [reply('a', 'c1', minute)])).get('a');

    it('puts the original question before a bare reply; it stays a follow-up', async () => {
      expect(await questionOf(1, ['Orders by month?', 'clarification_needed'], [' ship date ', 'complete'])).toEqual({
        question: 'Orders by month?\n\nClarification: ship date',
        followUp: true,
      });
    });

    it('keeps the replies of every round, and stops at the question of the chain', async () => {
      const { question } = (await questionOf(
        3,
        ['Something else', 'complete'],
        ['Orders by month?', 'clarification_needed'],
        ['ship date', 'clarification_needed'],
        ['2026 only', 'complete'],
      ))!;
      expect(question).toBe('Orders by month?\n\nClarification: ship date\n\nClarification: 2026 only');
    });

    it.each(['Clarification: ship date', 'Proceed with these assumptions: ship date'])('adds nothing to a reply that carries its question (%s)', async (marker) => {
      const sent = `Orders by month?\n\n${marker}`;
      expect((await questionOf(1, ['Orders by month?', 'clarification_needed'], [sent, 'complete']))!.question).toBe(sent);
      // Nor goes back past it
      expect((await questionOf(2, ['Orders by month?', 'clarification_needed'], [sent, 'clarification_needed'], ['2026 only', 'complete']))!.question).toBe(
        `${sent}\n\nClarification: 2026 only`,
      );
    });

    it('is the reply as it is when its question is not right before it', async () => {
      expect((await questionOf(0, ['ship date', 'complete']))!.question).toBe('ship date');
      expect((await questionOf(2, ['Orders by month?', 'clarification_needed'], ['ship date', 'failed'], ['ship date', 'complete']))!.question).toBe('ship date');
    });

    it('takes one more read for all replies, of their chats only and without text; none without a reply', async () => {
      const prisma = database(
        ...chat('c1', ['Orders by month?', 'clarification_needed'], ['ship date', 'complete']),
        ...chat('c2', ['Sales by store?', 'clarification_needed'], ['all stores', 'complete']),
        ...chat('c3', ['Returns?', 'complete']),
      );
      const plain = [answer('p1', 'c1', 0), answer('p2', 'c3', 0)];
      const questions = await questionsOfAnswers(prisma as any, [reply('r1', 'c1', 1), reply('r2', 'c2', 1), ...plain]);
      expect([...questions.values()].map((q) => q.question)).toEqual([
        'Orders by month?\n\nClarification: ship date',
        'Sales by store?\n\nClarification: all stores',
        'Orders by month?',
        'Returns?',
      ]);
      const reads = prisma.dataChatMessage.findMany.mock.calls.map(([args]) => args);
      expect(reads).toHaveLength(2);
      expect(reads[1]).toMatchObject({ where: { chatId: { in: ['c1', 'c2'] }, role: 'assistant' }, select: { chatId: true, status: true, createdAt: true } });
      expect(reads[1].select).not.toHaveProperty('content');

      prisma.dataChatMessage.findMany.mockClear();
      await questionsOfAnswers(prisma as any, plain);
      expect(prisma.dataChatMessage.findMany).toHaveBeenCalledTimes(1);
    });
  });
});

it('isClarificationReply reads the stored flag, and is false for anything else', () => {
  expect(isClarificationReply({ resolvedQuestion: { isReply: true, rounds: 1 } })).toBe(true);
  for (const metadata of [null, undefined, 'x', [], {}, { resolvedQuestion: null }, { resolvedQuestion: { isReply: false } }]) {
    expect(isClarificationReply(metadata)).toBe(false);
  }
});
