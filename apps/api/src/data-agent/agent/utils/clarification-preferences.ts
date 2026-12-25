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
  const { proceedMarker, answer } = replyBody(userMessage);
  if (proceedMarker) return { kind: 'proceeded', answer: '' };

  const empty = answer ? emptyReplyKind(answer) : 'proceed';
  const proceeds =
    empty === 'proceed' ||
    (empty === 'agreement' && !questions.some((q) => typeof q?.question === 'string' && isYesNoQuestion(q.question)));
  return proceeds ? { kind: 'proceeded', answer: '' } : { kind: 'answered', answer };
}

/** The reply itself: the text after the last marker, or the whole message without one. */
function replyBody(userMessage: string): { proceedMarker: boolean; answer: string } {
  const message = userMessage ?? '';
  const last = [...message.matchAll(REPLY_MARKER)].at(-1);
  if (last && last[1].toLowerCase() !== 'clarification') return { proceedMarker: true, answer: '' };
  return { proceedMarker: false, answer: (last ? message.slice(last.index + last[0].length) : message).trim() };
}

// ─── The reading a reply picks (#961) ───

/** One reading offered by a clarification (`clarificationQuestions[].options`). */
export interface ClarificationOptionLike {
  label: string;
  interpretation: string;
}

/** How code matched the reply to an option. */
export type ClarificationChoiceHow = 'option' | 'ordinal' | 'proceed';

export interface ClarificationChoice {
  option: ClarificationOptionLike;
  how: ClarificationChoiceHow;
}

/** The options of the first question that has any, each with a label and an interpretation. */
export function clarificationOptionsOf(questions: ReadonlyArray<unknown>): ClarificationOptionLike[] {
  for (const q of questions ?? []) {
    const options = (q as { options?: unknown } | null)?.options;
    if (!Array.isArray(options)) continue;
    const valid = options
      .filter((o) => typeof o?.label === 'string' && typeof o?.interpretation === 'string' && o.label.trim() && o.interpretation.trim())
      .map((o) => ({ label: o.label.trim(), interpretation: o.interpretation.trim() }));
    if (valid.length > 0) return valid;
  }
  return [];
}

/** Without case, accents, punctuation and repeated spaces. */
function plain(text: string): string {
  return text
    .normalize('NFD')
    .replace(/\p{M}/gu, '')
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim();
}

/**
 * A label as it is compared: trimmed, lower case, without a trailing
 * "(selected)" or "(chosen)" and without punctuation. A model that knows the
 * choice sometimes returns the same readings with one marked.
 */
export function normalizeOptionLabel(label: string): string {
  return plain((label ?? '').replace(/\s*[([]\s*(?:selected|chosen|seleccionad[oa]|elegid[oa])\s*[)\]]\s*[.:;!]*\s*$/i, ''));
}

const ORDINAL_WORDS: Record<string, number> = {
  first: 1, '1st': 1, one: 1, primero: 1, primera: 1, primer: 1, uno: 1, una: 1,
  second: 2, '2nd': 2, two: 2, segundo: 2, segunda: 2, dos: 2,
  third: 3, '3rd': 3, three: 3, tercero: 3, tercera: 3, tercer: 3, tres: 3,
  fourth: 4, '4th': 4, four: 4, cuarto: 4, cuarta: 4, cuatro: 4,
  fifth: 5, '5th': 5, five: 5, quinto: 5, quinta: 5, cinco: 5,
  sixth: 6, '6th': 6, six: 6,
  seventh: 7, '7th': 7, seven: 7,
  eighth: 8, '8th': 8, eight: 8,
  ninth: 9, '9th': 9, nine: 9,
  tenth: 10, '10th': 10, ten: 10,
};

const ORDINAL_NOUN = '(?:option|reading|interpretation|alternative|choice|one|opcion|lectura|interpretacion|alternativa)';
const ORDINAL_REPLY = new RegExp(
  '^(?:(?:i (?:mean|want|choose|pick|prefer|d like)|use|take|pick|choose|select|go with|with|usa|use|elijo|escojo|quiero|prefiero) )?' +
    '(?:the |la |el )?' +
    // "no" and "n" are a number prefix only after the noun and before a digit: "no one" and "no 2" reject, they pick nothing
    `(?:${ORDINAL_NOUN} (?:number |numero |no (?=\\d)|n (?=\\d))?|number |numero )?` +
    '([\\p{L}\\p{N}]+)' +
    `(?: ${ORDINAL_NOUN})?` +
    '(?: please| por favor)?$',
  'u',
);

const NUMBER_ABBREVIATION = /(^|[^\p{L}\p{N}])(?:no\.|n\.?\s*[°º])\s*(?=\d)/giu;

/** 1-based position a reply names ("first", "1", "option 2", "the second", "#3"), or null. */
function ordinalOf(answer: string, count: number): number | null {
  if (/\r?\n/.test(answer)) return null;
  // An abbreviation with its mark before a digit ("no. 2", "n° 2", "nº 2") is "number"; `plain` would drop the mark
  let text = plain(answer.replace(NUMBER_ABBREVIATION, '$1number '));
  while (AGREEMENT.test(text)) text = text.replace(AGREEMENT, '');
  const match = ORDINAL_REPLY.exec(text);
  if (!match) return null;
  const word = match[1];
  const position = word === 'last' || word === 'ultima' || word === 'ultimo' ? count : /^\d+$/.test(word) ? Number(word) : ORDINAL_WORDS[word];
  return position && position >= 1 && position <= count ? position : null;
}

/**
 * The option a reply to a clarification picks, matched in code with no model
 * call (#961). In this order:
 * 1. the text the clarification card sends for an option, `label: interpretation`,
 *    or the interpretation alone (`option`);
 * 2. a position: "first", "1", "option 2", "the second", "#3", "the last" (`ordinal`);
 * 3. the label, without case, punctuation or a trailing "(selected)" (`option`);
 * 4. a reply that proceeds ("Use your assumptions.", "go ahead", the card's
 *    "Proceed with these assumptions:"): the first option, the reading ranked
 *    most likely (`proceed`).
 * Null when there are no options or the reply is free text.
 *
 * @param userMessage the reply as sent, with or without a reply marker
 * @param options the options of the clarification it answers
 * @param questions the pending questions, for `parseClarificationReply`
 */
export function matchClarificationOption(
  userMessage: string,
  options: ReadonlyArray<ClarificationOptionLike>,
  questions: ReadonlyArray<{ question?: unknown }> = [],
): ClarificationChoice | null {
  const valid = (options ?? []).filter((o) => o && !isBlank(o.label) && !isBlank(o.interpretation));
  if (valid.length === 0) return null;
  const { proceedMarker, answer } = replyBody(userMessage);

  if (!proceedMarker && answer) {
    const said = plain(answer);
    const card = valid.find((o) => said === plain(`${o.label}: ${o.interpretation}`) || said === plain(o.interpretation));
    if (card) return { option: card, how: 'option' };

    const position = ordinalOf(answer, valid.length);
    if (position) return { option: valid[position - 1], how: 'ordinal' };

    const label = normalizeOptionLabel(answer);
    const byLabel = label ? valid.filter((o) => normalizeOptionLabel(o.label) === label) : [];
    if (byLabel.length === 1) return { option: byLabel[0], how: 'option' };
  }

  return parseClarificationReply(userMessage, questions).kind === 'proceeded' ? { option: valid[0], how: 'proceed' } : null;
}

/**
 * True when every reading of `alternatives` was already put to the user: each
 * label, normalised, is one of `shown`. Such a set is not asked again (#961).
 */
export function sameOptionsAsShown(
  alternatives: ReadonlyArray<{ label: string }>,
  shown: ReadonlyArray<{ label: string }>,
): boolean {
  if (alternatives.length === 0 || shown.length === 0) return false;
  const labels = new Set(shown.map((o) => normalizeOptionLabel(o.label)));
  return alternatives.every((a) => labels.has(normalizeOptionLabel(a.label)));
}

function isBlank(value: unknown): boolean {
  return typeof value !== 'string' || value.trim() === '';
}

/**
 * True when the question offers `options`: a choice between readings of one
 * question. The reply picks a reading of that question and says nothing about
 * later ones, so it is never stored as a preference (#961).
 */
function offersReadings(question: unknown): boolean {
  const options = (question as { options?: unknown } | null)?.options;
  return Array.isArray(options) && options.length > 0;
}

/**
 * Preferences to store for a clarification, from the user's reply. A question
 * that carries `options` gives none; the other questions keep their place in a
 * numbered or line-per-question reply.
 */
export function preferencesFromClarification(
  questions: ClarificationQuestionLike[],
  userMessage: string,
): CapturedPreference[] {
  const valid = (questions ?? []).filter((q) => q && !isBlank(q.question));
  if (valid.length === 0) return [];

  const reply = parseClarificationReply(userMessage, valid);

  if (reply.kind === 'proceeded') {
    return valid
      .filter((q) => !isBlank(q.assumption) && !offersReadings(q))
      .map((q) => ({ key: q.question, value: q.assumption, source: 'auto_assumed' as const }));
  }

  const { answer } = reply;

  if (valid.length === 1) {
    return offersReadings(valid[0]) ? [] : [{ key: valid[0].question, value: answer, source: 'auto_captured' }];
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
      if (value && !offersReadings(q)) prefs.push({ key: q.question, value, source: 'auto_captured' });
    });
    return prefs;
  }

  // 2. One non-empty line per question maps in order
  const nonEmpty = lines.map((l) => l.trim()).filter((l) => l !== '');
  if (nonEmpty.length === valid.length) {
    return valid.flatMap((q, i) => (offersReadings(q) ? [] : [{ key: q.question, value: nonEmpty[i], source: 'auto_captured' as const }]));
  }

  // 3. Otherwise the whole answer applies to every question
  return valid.filter((q) => !offersReadings(q)).map((q) => ({ key: q.question, value: answer, source: 'auto_captured' as const }));
}
