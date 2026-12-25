/**
 * Preferences captured from the user's reply to a clarification (#188).
 *
 * The web client replies to a clarification in one of three ways:
 * - Answer:  `${originalQuestion}\n\nClarification: ${answerText}`
 * - Proceed: `${originalQuestion}\n\nProceed with these assumptions: ${assumptions}`
 * - A free reply typed in the chat box (no marker).
 *
 * Older chats hold nested markers (one per round), and an API client may send
 * a marker with no question before it. The last marker is the reply (#850).
 *
 * An answered reply stores what the user said, never the agent's assumption.
 * Only a reply that proceeds with the assumptions stores the assumptions,
 * marked `auto_assumed` so the user can tell them apart.
 *
 * Pure functions: question text and values are user data and are never logged.
 */

export interface ClarificationQuestionLike {
  question: string;
  assumption: string;
}

export type ClarificationReplyKind = 'answered' | 'proceeded';

export type CapturedPreferenceSource = 'auto_captured' | 'auto_assumed';

export interface CapturedPreference {
  key: string;
  value: string;
  source: CapturedPreferenceSource;
}

const REPLY_MARKER = /(?:^|\n)\s*(Clarification|Proceed with these assumptions):\s*/gi;
const NUMBERED_LINE = /^\s*(\d+)\s*[.)]\s*(.+)$/;

/** Words that only agree. Before a phrase below they add nothing; alone they can answer a yes or no question. */
const AGREEMENT = /^(?:yes|yeah|yep|ok|okay|sure|fine|si|claro|vale|bueno|dale|de acuerdo|please|por favor)(?: |$)/;

/** Short replies with no content of their own, without accents and punctuation: use the assumptions (#850). */
const PROCEED_PHRASES = new Set([
  'go ahead',
  'go on',
  'go for it',
  'proceed',
  'continue',
  'your call',
  'up to you',
  'you decide',
  'you choose',
  'no preference',
  'sounds good',
  'that is fine',
  'that s fine',
  'use the defaults',
  'use your defaults',
  ...['use', 'proceed with', 'go with', 'go ahead with', 'continue with'].flatMap((verb) =>
    ['your', 'the', 'these', 'those'].flatMap((which) => [`${verb} ${which} assumptions`, `${verb} ${which} assumption`]),
  ),
  'adelante',
  'procede',
  'proceda',
  'continua',
  'sigue',
  'siga',
  'tu decides',
  'usted decide',
  'decide tu',
  'como prefieras',
  'como prefiera',
  'esta bien',
  'asi esta bien',
  'sin preferencia',
  ...['usa', 'use', 'procede con', 'proceda con', 'continua con', 'continue con', 'sigue con', 'adelante con'].flatMap((verb) =>
    ['tus', 'sus', 'los', 'esos', 'estos'].map((which) => `${verb} ${which} supuestos`),
  ),
  ...['usa', 'use', 'procede con', 'proceda con', 'continua con', 'continue con', 'sigue con', 'adelante con'].flatMap((verb) =>
    ['tus', 'sus', 'las', 'esas', 'estas'].map((which) => `${verb} ${which} suposiciones`),
  ),
]);

const YES_NO_VERBS = [
  'should|shall|do|does|did|is|are|am|was|were|can|could|will|would|may|has|have|had',
  'debe|deben|debo|debemos|debería|deberían|deberíamos|es|son|está|están|era|eran|fue|fueron|hay|tiene|tienen|puede|pueden|puedo|podemos',
  'quiere|quieres|quieren|prefiere|prefieres|desea|deseas|incluye|incluyen|incluyo|incluimos|excluyo|excluimos|uso|usamos|cuento|contamos|refiere|refieres',
].join('|');

/** A clause that starts with one of the verbs, in Spanish optionally after a pronoun ("¿Se debe...", "¿Los incluyo..."). */
const YES_NO_CLAUSE = new RegExp(`^(?:(?:no|se|te|le|lo|la|los|las) )*(?:${YES_NO_VERBS})(?!\\p{L})`, 'u');

/** True when "yes" answers the question itself, also after a lead-in ("For revenue, should ..."). */
function isYesNoQuestion(question: string): boolean {
  return question
    .normalize('NFC')
    .toLowerCase()
    .split(/[^\p{L}\p{N}\s'’]+/u)
    .some((clause) => YES_NO_CLAUSE.test(clause.trim().replace(/\s+/g, ' ')));
}

/** What a reply with no content of its own is: bare agreement ("yes"), a phrase that proceeds ("go ahead"), or null when it says something. */
function emptyReplyKind(answer: string): 'agreement' | 'proceed' | null {
  // One line per question is an answer to each of them
  if (/\r?\n/.test(answer)) return null;
  let text = answer
    .normalize('NFD')
    .replace(/\p{M}/gu, '')
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim();
  if (!text) return null;
  while (AGREEMENT.test(text)) text = text.replace(AGREEMENT, '');
  text = text.replace(/ (?:please|por favor)$/, '');
  if (!text) return 'agreement';
  return PROCEED_PHRASES.has(text) ? 'proceed' : null;
}

/** True when the message carries a reply marker, with or without a question before it. */
export function hasReplyMarker(message: string): boolean {
  return message.search(REPLY_MARKER) !== -1;
}

/** The text before the first reply marker; the whole text when nothing comes before one. */
export function withoutReplyMarkers(message: string): string {
  const text = message.trim();
  const first = [...text.matchAll(REPLY_MARKER)][0];
  return (first && text.slice(0, first.index).trim()) || text;
}

/**
 * Classify the user's reply to a clarification. Pass the pending questions
 * when they are known: a bare "yes" to "Should cancelled orders be included?"
 * is an answer, not agreement with the assumption, which may be the opposite.
 */
export function parseClarificationReply(
  userMessage: string,
  questions: ReadonlyArray<{ question?: unknown }> = [],
): {
  kind: ClarificationReplyKind;
  answer: string;
} {
  const message = userMessage ?? '';
  const last = [...message.matchAll(REPLY_MARKER)].at(-1);

  if (last && last[1].toLowerCase() !== 'clarification') {
    return { kind: 'proceeded', answer: '' };
  }

  const answer = (last ? message.slice(last.index + last[0].length) : message).trim();
  const empty = answer ? emptyReplyKind(answer) : 'proceed';
  const proceeds =
    empty === 'proceed' ||
    (empty === 'agreement' && !questions.some((q) => typeof q?.question === 'string' && isYesNoQuestion(q.question)));
  return proceeds ? { kind: 'proceeded', answer: '' } : { kind: 'answered', answer };
}

function isBlank(value: unknown): boolean {
  return typeof value !== 'string' || value.trim() === '';
}

/** Preferences to store for a clarification, from the user's reply. */
export function preferencesFromClarification(
  questions: ClarificationQuestionLike[],
  userMessage: string,
): CapturedPreference[] {
  const valid = (questions ?? []).filter((q) => q && !isBlank(q.question));
  if (valid.length === 0) return [];

  const reply = parseClarificationReply(userMessage, valid);

  if (reply.kind === 'proceeded') {
    return valid
      .filter((q) => !isBlank(q.assumption))
      .map((q) => ({ key: q.question, value: q.assumption, source: 'auto_assumed' as const }));
  }

  const { answer } = reply;

  if (valid.length === 1) {
    return [{ key: valid[0].question, value: answer, source: 'auto_captured' }];
  }

  const lines = answer.split(/\r?\n/);

  // 1. Numbered lines map to questions by number (1-based)
  const numbered = new Map<number, string>();
  for (const line of lines) {
    const match = NUMBERED_LINE.exec(line);
    if (match) {
      const value = match[2].trim();
      if (value) numbered.set(Number(match[1]), value);
    }
  }
  if (numbered.size > 0) {
    const prefs: CapturedPreference[] = [];
    valid.forEach((q, i) => {
      const value = numbered.get(i + 1);
      if (value) prefs.push({ key: q.question, value, source: 'auto_captured' });
    });
    return prefs;
  }

  // 2. One non-empty line per question maps in order
  const nonEmpty = lines.map((l) => l.trim()).filter((l) => l !== '');
  if (nonEmpty.length === valid.length) {
    return valid.map((q, i) => ({ key: q.question, value: nonEmpty[i], source: 'auto_captured' as const }));
  }

  // 3. Otherwise the whole answer applies to every question
  return valid.map((q) => ({ key: q.question, value: answer, source: 'auto_captured' as const }));
}
