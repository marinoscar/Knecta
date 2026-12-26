import type { PrismaService } from '../prisma/prisma.service';

/** The question an answer replied to. */
export interface AnswerQuestion {
  /** With the question it completes when the message replied to a clarification. Null when the chat has no user message at or before the answer. */
  question: string | null;
  /** The message the answer replied to is not the first user message of its chat: true for a reply to a clarification too. */
  followUp: boolean;
}

interface ChatMessage {
  chatId: string;
  /** The text of a user message; null for an assistant message. */
  content: string | null;
  status: string | null;
  createdAt: Date;
}

/** The first marker line of a reply sent from the clarification card, which carries its question. */
const REPLY_MARKER = /\n\s*(?:Clarification|Proceed with these assumptions):/i;

/** Whether the message was a reply to a clarification (`metadata.resolvedQuestion.isReply`, #850). */
export function isClarificationReply(metadata: unknown): boolean {
  return (metadata as { resolvedQuestion?: { isReply?: unknown } | null } | null | undefined)?.resolvedQuestion?.isReply === true;
}

/**
 * The question of each answer, by message id: the last user message of the
 * chat at or before the answer (a question and its answer share `createdAt`).
 * A reply to a clarification is given with the question it completes (#1040).
 * One read for all of them, and a second one, without text, when any is a
 * reply. Used by the review queue and by Answers; the text is never logged or
 * audited.
 */
export async function questionsOfAnswers(
  prisma: PrismaService,
  answers: ReadonlyArray<{ messageId: string; chatId: string; createdAt: Date; isReply: boolean }>,
): Promise<Map<string, AnswerQuestion>> {
  if (answers.length === 0) return new Map();
  const latest = answers.reduce((max, a) => (a.createdAt > max ? a.createdAt : max), answers[0].createdAt);
  const userMessages = await prisma.dataChatMessage.findMany({
    where: { chatId: { in: [...new Set(answers.map((a) => a.chatId))] }, role: 'user', createdAt: { lte: latest } },
    select: { chatId: true, content: true, createdAt: true },
    orderBy: { createdAt: 'asc' },
  });
  const byChat = groupByChat((userMessages ?? []).map((m) => ({ ...m, status: null })));
  const ordered = await chatsInOrder(prisma, answers.filter((a) => a.isReply).map((a) => a.chatId), latest, byChat);
  return new Map(
    answers.map((a) => {
      const asked = (byChat.get(a.chatId) ?? []).filter((m) => m.createdAt <= a.createdAt);
      const last = asked.at(-1);
      const question = last && a.isReply ? withClarifiedQuestion(ordered.get(a.chatId) ?? [], last) : (last?.content ?? null);
      return [a.messageId, { question, followUp: asked.length > 1 }];
    }),
  );
}

/** Every message of these chats up to `latest` as the chat shows them: by time, a question before its answer. */
async function chatsInOrder(
  prisma: PrismaService,
  chatIds: string[],
  latest: Date,
  userMessages: Map<string, ChatMessage[]>,
): Promise<Map<string, ChatMessage[]>> {
  if (chatIds.length === 0) return new Map();
  const rows = await prisma.dataChatMessage.findMany({
    where: { chatId: { in: [...new Set(chatIds)] }, role: 'assistant', createdAt: { lte: latest } },
    select: { chatId: true, status: true, createdAt: true },
    orderBy: { createdAt: 'asc' },
  });
  const assistant = groupByChat((rows ?? []).map((m) => ({ ...m, content: null })));
  return new Map(
    [...assistant].map(([chatId, messages]) => [
      chatId,
      // The sort is stable: at the same time the user message stays first
      [...(userMessages.get(chatId) ?? []), ...messages].sort((a, b) => a.createdAt.getTime() - b.createdAt.getTime()),
    ]),
  );
}

/**
 * The question a bare reply ("ship date") completes, with every reply of the
 * chain, in the form the clarification card sends.
 *
 * The server form of `askedQuestion` in
 * apps/web/src/components/data-agent/clarificationReply.ts, which the chat
 * uses to prefill "Save as verified query" (#860): keep the two in step.
 */
function withClarifiedQuestion(messages: ChatMessage[], reply: ChatMessage): string | null {
  let i = messages.indexOf(reply);
  if (i < 0) return reply.content;
  const replies: string[] = [];
  // A message with a marker carries its question already
  while (
    !REPLY_MARKER.test(messages[i].content ?? '') &&
    messages[i - 1]?.status === 'clarification_needed' &&
    typeof messages[i - 2]?.content === 'string'
  ) {
    replies.unshift((messages[i].content ?? '').trim());
    i -= 2;
  }
  return [messages[i].content, ...replies.map((text) => `Clarification: ${text}`)].join('\n\n');
}

function groupByChat(messages: ChatMessage[]): Map<string, ChatMessage[]> {
  const byChat = new Map<string, ChatMessage[]>();
  for (const m of messages) {
    const list = byChat.get(m.chatId);
    if (list) list.push(m);
    else byChat.set(m.chatId, [m]);
  }
  return byChat;
}
