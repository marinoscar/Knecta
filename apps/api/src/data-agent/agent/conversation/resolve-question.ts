/**
 * The question of a message, worked out in code (#850).
 *
 * A message that answers a clarification ("Use your assumptions.", "ship
 * date") means nothing on its own: every stage of both modes works on the
 * question that was clarified plus what the user replied. Several rounds in a
 * row are one chain, and the replies of all its rounds count.
 *
 * Pure functions, no model call. Question text is user data and is never logged.
 */
import { hasReplyMarker, parseClarificationReply, withoutReplyMarkers, type ClarificationReplyKind } from '../utils/clarification-preferences';
import type { ConversationMessage } from './conversation-context';

export interface ResolvedQuestion {
  /** What every stage works on. */
  question: string;
  /** The question that was clarified, when this message is a reply (null when it is no longer in the history). */
  original: string | null;
  /** The reply to the pending clarification, or null when the message is not a reply. */
  reply: { kind: ClarificationReplyKind; answer: string } | null;
  /** The pending clarification's assumptions, when the reply proceeds with them. */
  assumptions: string[];
  /** Clarification rounds of the current chain, 0 when the message is not a reply. */
  rounds: number;
}

/**
 * @param latest the user's message
 * @param previousMessages the chat's messages, oldest first. The stored
 *   history ends with the latest message itself; a trailing user message is
 *   read as that one.
 */
export function resolveQuestion(latest: string, previousMessages: ConversationMessage[]): ResolvedQuestion {
  const history = previousMessages.at(-1)?.role === 'user' ? previousMessages.slice(0, -1) : [...previousMessages];
  const messages = [...history, { role: 'user', content: latest }];

  // Walk back from the latest reply to the question asked before the first clarification of the chain
  const replies: Array<{ reply: NonNullable<ResolvedQuestion['reply']>; assumptions: string[] }> = [];
  let original: string | null = latest;
  let index = messages.length - 1;
  for (let answered = clarificationAnsweredBy(messages, index); answered !== null; answered = clarificationAnsweredBy(messages, index)) {
    const questions = questionsOf(messages[answered]);
    const reply = parseClarificationReply(messages[index].content, questions);
    replies.unshift({ reply, assumptions: reply.kind === 'proceeded' ? assumptionsOf(questions) : [] });
    index = answered - 1;
    if (messages[index]?.role !== 'user') {
      original = null;
      break;
    }
    original = messages[index].content;
  }

  const last = replies.at(-1);
  if (!last) return { question: latest, original: null, reply: null, assumptions: [], rounds: 0 };

  // The question fell out of the history: a reply sent from the clarification card carries it
  if (original === null) {
    const carried = withoutReplyMarkers(latest);
    if (carried !== latest.trim()) original = carried;
  }
  if (original !== null) original = withoutReplyMarkers(original);

  return {
    question: original === null ? latest : [original, ...replies.map(replyText).filter(Boolean)].join('\n\n'),
    original,
    reply: last.reply,
    assumptions: last.assumptions,
    rounds: replies.length,
  };
}

function replyText({ reply, assumptions }: { reply: NonNullable<ResolvedQuestion['reply']>; assumptions: string[] }): string {
  if (reply.kind === 'answered') return `Clarification: ${reply.answer}`;
  return assumptions.length ? `Assumptions to use: ${assumptions.join('; ')}` : '';
}

function isClarification(message: ConversationMessage | undefined): boolean {
  return message?.role === 'assistant' && message.status === 'clarification_needed';
}

/**
 * Index of the clarification the user message at `index` replies to, or null.
 * Normally the message right before it. Failed answers are not in the history,
 * so a reply sent again after a failure follows user messages; and
 * "Investigate further" sends the text of an earlier reply again.
 */
function clarificationAnsweredBy(messages: ConversationMessage[], index: number): number | null {
  const text = messages[index].content.trim();
  const marked = hasReplyMarker(text);
  let before = index - 1;
  while (messages[before]?.role === 'user' && (marked || messages[before].content.trim() === text)) before--;
  if (isClarification(messages[before])) return before;
  if (!marked) return null;
  for (let i = before; i > 0; i--) {
    if (messages[i].role === 'user' && messages[i].content.trim() === text) return clarificationAnsweredBy(messages, i);
  }
  return null;
}

type PendingQuestion = { question?: unknown; assumption?: unknown };

function questionsOf(clarification: ConversationMessage): PendingQuestion[] {
  const questions = (clarification.metadata as { clarificationQuestions?: unknown } | null | undefined)?.clarificationQuestions;
  return Array.isArray(questions) ? questions.filter((q) => q && typeof q === 'object') : [];
}

function assumptionsOf(questions: PendingQuestion[]): string[] {
  return questions
    .map((q) => (typeof q.assumption === 'string' ? q.assumption.trim() : ''))
    .filter(Boolean);
}
