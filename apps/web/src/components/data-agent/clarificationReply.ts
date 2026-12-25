import type { DataChatMessage } from '../../types';

/**
 * The message sent when a person answers a clarification from its card (#850):
 * the original question, then exactly one marker. After several rounds the
 * question is the one asked before the first round, never an earlier reply, so
 * markers do not nest. The API works out the question from the chat history
 * itself (`resolve-question.ts`) and reads the same markers.
 */
const CLARIFICATION_MARKER = 'Clarification:';
const ASSUMPTIONS_MARKER = 'Proceed with these assumptions:';

/** The first marker line and everything after it. */
const REPLY_SUFFIX = new RegExp(`\\n\\s*(?:${CLARIFICATION_MARKER}|${ASSUMPTIONS_MARKER})[\\s\\S]*$`, 'i');

/** The question that the clarification at `index` is about, from before the first round of its chain. */
export function clarifiedQuestion(messages: DataChatMessage[], index: number): string {
  let question = '';
  for (let i = index; i > 0 && messages[i].status === 'clarification_needed'; i -= 2) {
    if (messages[i - 1].role !== 'user') break;
    question = messages[i - 1].content;
  }
  return question.replace(REPLY_SUFFIX, '').trimEnd();
}

export function clarificationAnswer(question: string, answer: string): string {
  return `${question}\n\n${CLARIFICATION_MARKER} ${answer}`;
}

export function assumptionsAnswer(question: string, assumptions: string): string {
  return `${question}\n\n${ASSUMPTIONS_MARKER} ${assumptions}`;
}

/**
 * The question the answer at `index` answers (#860): the user message before
 * it. When that message is a bare reply to a clarification ("ship date"),
 * which means nothing alone, the question it replied to with every reply of
 * the chain, in the form the card sends. Null without a user message; the
 * message as it is when the clarified question is not in `messages`.
 */
export function askedQuestion(messages: DataChatMessage[], index: number): string | null {
  let i = index - 1;
  while (i >= 0 && messages[i].role !== 'user') i--;
  if (i < 0) return null;
  if (!messages[index]?.metadata?.resolvedQuestion?.isReply) return messages[i].content;
  const replies: string[] = [];
  // A message with a marker carries its question already
  while (!REPLY_SUFFIX.test(messages[i].content) && messages[i - 1]?.status === 'clarification_needed' && messages[i - 2]?.role === 'user') {
    replies.unshift(messages[i].content.trim());
    i -= 2;
  }
  return replies.reduce(clarificationAnswer, messages[i].content);
}
