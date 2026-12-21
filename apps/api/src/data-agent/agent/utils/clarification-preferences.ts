/**
 * Preferences captured from the user's reply to a clarification (#188).
 *
 * The web client replies to a clarification in one of three ways:
 * - Answer:  `${originalQuestion}\n\nClarification: ${answerText}`
 * - Proceed: `${originalQuestion}\n\nProceed with these assumptions: ${assumptions}`
 * - A free reply typed in the chat box (no marker).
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

const PROCEED_MARKER = /\n\s*Proceed with these assumptions:/i;
const CLARIFICATION_MARKER = /\n\s*Clarification:\s*/gi;
const NUMBERED_LINE = /^\s*(\d+)\s*[.)]\s*(.+)$/;

/** Classify the user's reply to a clarification. */
export function parseClarificationReply(userMessage: string): {
  kind: ClarificationReplyKind;
  answer: string;
} {
  const message = userMessage ?? '';

  if (PROCEED_MARKER.test(message)) {
    return { kind: 'proceeded', answer: '' };
  }

  let answer: string;
  const markers = [...message.matchAll(CLARIFICATION_MARKER)];
  if (markers.length > 0) {
    const last = markers[markers.length - 1];
    answer = message.slice((last.index ?? 0) + last[0].length).trim();
  } else {
    answer = message.trim();
  }

  if (!answer) {
    return { kind: 'proceeded', answer: '' };
  }
  return { kind: 'answered', answer };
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

  const reply = parseClarificationReply(userMessage);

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
