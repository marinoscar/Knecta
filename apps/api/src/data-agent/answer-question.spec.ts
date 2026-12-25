import { questionsOfAnswers } from './answer-question';

/** The question of an answer (ANS.2, #973): shared by the review queue and Answers. */
const at = (minute: number) => new Date(Date.UTC(2026, 0, 1, 12, minute));
const user = (chatId: string, minute: number, content: string) => ({ chatId, content, createdAt: at(minute) });
const answer = (messageId: string, chatId: string, minute: number) => ({ messageId, chatId, createdAt: at(minute) });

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
});
