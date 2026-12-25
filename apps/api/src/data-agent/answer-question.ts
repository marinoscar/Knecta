import type { PrismaService } from '../prisma/prisma.service';

/** The question an answer replied to. */
export interface AnswerQuestion {
  /** Null when the chat has no user message at or before the answer. */
  question: string | null;
  /** The question is not the first user message of its chat. */
  followUp: boolean;
}

/**
 * The question of each answer, by message id: the last user message of the
 * chat at or before the answer (a question and its answer share `createdAt`).
 * One read for all of them. Used by the review queue and by Answers; the text
 * is never logged or audited.
 */
export async function questionsOfAnswers(
  prisma: PrismaService,
  answers: ReadonlyArray<{ messageId: string; chatId: string; createdAt: Date }>,
): Promise<Map<string, AnswerQuestion>> {
  if (answers.length === 0) return new Map();
  const latest = answers.reduce((max, a) => (a.createdAt > max ? a.createdAt : max), answers[0].createdAt);
  const userMessages = await prisma.dataChatMessage.findMany({
    where: { chatId: { in: [...new Set(answers.map((a) => a.chatId))] }, role: 'user', createdAt: { lte: latest } },
    select: { chatId: true, content: true, createdAt: true },
    orderBy: { createdAt: 'asc' },
  });
  const byChat = new Map<string, Array<{ content: string; createdAt: Date }>>();
  for (const m of userMessages ?? []) {
    const list = byChat.get(m.chatId) ?? [];
    list.push(m);
    byChat.set(m.chatId, list);
  }
  return new Map(
    answers.map((a) => {
      const asked = (byChat.get(a.chatId) ?? []).filter((m) => m.createdAt <= a.createdAt);
      return [a.messageId, { question: asked.length ? asked[asked.length - 1].content : null, followUp: asked.length > 1 }];
    }),
  );
}
