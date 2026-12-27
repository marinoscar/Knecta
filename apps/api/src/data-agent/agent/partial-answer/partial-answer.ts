/**
 * Attributes a question needs that the business model defines and that have no
 * data (BF.6, #1233). Pure: no I/O and no model call.
 *
 * `gapsOf` finds them among what the concept coverage check left unresolved.
 * `decidePartialAnswer` is the one place that decides whether the rest of the
 * question is answered, in mode `on` of `dataAgent.guards.partialAnswer` only.
 *
 * Spec: docs/specs/DATA_AGENT.md, "Partial answers and data gaps".
 */
import type { ContextPack } from '../../../ontologies/grounding/grounding.types';
import { normalizeText, questionTerms, scoreTerms, tokenize } from '../../../ontologies/grounding/lexical';
import type { AttributeNames, ConceptAttributes } from '../../../ontologies/business/business-attribute-terms';
import type { CannotAnswerArtifact, GapItem, PartialGap, RequiredConcept, RequiredConceptKind } from '../types';
import {
  type ConceptCoverageResult,
  GENERIC_WORDS,
  MAX_DEFINITION_CHARS,
  NO_DATA_YET,
  phraseMatchesTerm,
  relatedDatasets,
} from '../utils/concept-coverage';
import { noDataYetSentence } from '../utils/result-caveats';

/** What the check needs of a finished run. Held in memory only: the question is never logged. */
export interface NeededConcepts {
  /** The list of the Planner, else the Router's, as the model wrote it. */
  requiredConcepts: unknown;
  pack: ContextPack | null | undefined;
  question: string;
}

/** An unresolved attribute or filter value of the question, and the business attribute it names. */
export interface NeededGap {
  phrase: string;
  kind: RequiredConceptKind;
  gap: GapItem;
}

/** What an answer in mode `on` leaves out. */
export interface PartialAnswer {
  gaps: PartialGap[];
  /** The words of the question that name them. */
  phrases: string[];
  /** The words of the question that name what has data. */
  known: string[];
}

/** Attributes of different concepts one phrase may name, when the question names none of the concepts. */
const MAX_SAME_NAME = 3;

const words = (text: string): string[] => [...questionTerms(text).tokens];
const sameWords = (a: string[], b: string[]): boolean => a.length === b.length && a.every((w) => b.includes(w));
const within = (a: string[], b: string[]): boolean => a.length > 0 && a.every((w) => b.includes(w));

/** 0: the phrase does not name the attribute. 1: some of its words do. 2: exactly. 3: with its concept ("supplier risk level"). */
function strength(item: RequiredConcept, concept: ConceptAttributes, attribute: AttributeNames): number {
  const p = words(item.phrase);
  if (p.length === 0 || p.every((w) => GENERIC_WORDS.has(w))) return 0;
  const names = attribute.names.map(words);
  const withConcept = concept.names.some((name) => {
    const c = words(name);
    const rest = p.filter((w) => !c.includes(w));
    return rest.length > 0 && rest.length < p.length && names.some((n) => sameWords(rest, n));
  });
  if (withConcept) return 3;
  if (names.some((n) => sameWords(p, n))) return 2;
  if (attribute.names.some((n) => phraseMatchesTerm(item.phrase, n))) return 1;
  // A value is said with its attribute: "high risk level"
  const said = item.kind === 'filter_value' && names.some((n) => within(n, p) && !n.every((w) => GENERIC_WORDS.has(w)));
  return said ? 1 : 0;
}

const oneLine = (text: string | null): string | null => {
  const t = text?.replace(/\s+/g, ' ').trim() ?? '';
  return t.length > MAX_DEFINITION_CHARS ? `${t.slice(0, MAX_DEFINITION_CHARS - 1)}…` : t || null;
};

const gapItem = (concept: ConceptAttributes, attribute: AttributeNames): GapItem => ({
  kind: attribute.kind,
  name: attribute.key,
  displayName: attribute.sentence ?? `${concept.title} · ${attribute.title}`,
  definition: oneLine(attribute.definition),
});

/**
 * The business attributes and links without data that the unresolved items
 * name. A phrase that also names one with data, or an attribute of several
 * concepts the question does not tell apart, gives none of the uncertain ones.
 */
export function gapsOf(unresolved: readonly RequiredConcept[], question: string, concepts: readonly ConceptAttributes[]): NeededGap[] {
  const asked = questionTerms(question);
  const named = new Set(concepts.filter((c) => scoreTerms(asked, c.names) >= 2).map((c) => c.key));
  return unresolved.flatMap((item) => {
    const found = concepts.flatMap((concept) =>
      concept.attributes
        .map((attribute) => ({ concept, attribute, score: strength(item, concept, attribute) }))
        .filter((f) => f.score > 0),
    );
    const ofNamed = found.filter((f) => named.has(f.concept.key));
    const candidates = ofNamed.length > 0 ? ofNamed : found;
    const best = Math.max(0, ...candidates.map((f) => f.score));
    const chosen = candidates.filter((f) => f.score === best);
    if (chosen.length === 0 || chosen.some((f) => f.attribute.status !== 'none')) return [];
    if (ofNamed.length === 0 && chosen.length > MAX_SAME_NAME) return [];
    return chosen.map((f) => ({ phrase: item.phrase, kind: item.kind, gap: gapItem(f.concept, f.attribute) }));
  });
}

/** The gaps for `metadata.dataGaps`, each once. */
export function dataGapsOf(needed: readonly NeededGap[]): GapItem[] {
  return [...new Map(needed.map((n) => [n.gap.name, n.gap])).values()];
}

// ─── The decision (mode `on`) ───

export type PartialDecision =
  | { kind: 'as_today' }
  | { kind: 'answer_the_rest'; partial: PartialAnswer }
  | { kind: 'refuse'; gaps: GapItem[] };

/** True only when every entry of the model's list for this phrase says `essential: false`. */
function isExtra(requiredConcepts: unknown, item: Pick<NeededGap, 'phrase' | 'kind'>): boolean {
  const entries = (Array.isArray(requiredConcepts) ? requiredConcepts : []).filter(
    (c) => c?.kind === item.kind && typeof c.phrase === 'string' && normalizeText(c.phrase) === normalizeText(item.phrase),
  );
  return entries.length > 0 && entries.every((c) => c.essential === false);
}

/** True when the question says the value beside the attribute: "risk level is high", "high risk level". */
function saidTogether(question: string, attribute: string, value: string): boolean {
  const sequence = tokenize(question);
  const at = (phrase: string): number[] => {
    const p = tokenize(phrase);
    return p.length === 0 ? [] : sequence.flatMap((_, i) => (p.every((w, j) => sequence[i + j] === w) ? [i, i + p.length - 1] : []));
  };
  return at(attribute).some((a) => at(value).some((v) => Math.abs(a - v) <= 2));
}

/**
 * Whether the rest of the question is answered without the attributes that
 * have no data. The question is refused as a whole unless the main thing asked
 * has data and the model marked every such attribute as not essential: a
 * missing or unclear mark counts as essential.
 */
export function decidePartialAnswer(
  requiredConcepts: unknown,
  coverage: Pick<ConceptCoverageResult, 'covered' | 'missing' | 'unresolved'>,
  gaps: readonly NeededGap[],
  question: string,
): PartialDecision {
  if (gaps.length === 0) return { kind: 'as_today' };
  const mainHasData =
    coverage.missing.length === 0 && coverage.covered.some((c) => (c.kind === 'measure' || c.kind === 'entity') && c.object !== null);
  if (!mainHasData || !gaps.every((g) => isExtra(requiredConcepts, g))) return { kind: 'refuse', gaps: dataGapsOf(gaps) };

  const matched = new Set(gaps.map((g) => normalizeText(g.phrase)));
  const values = coverage.unresolved.filter((c) => c.kind === 'filter_value' && !matched.has(normalizeText(c.phrase)));
  const valuesOf = (g: NeededGap) => values.filter((v) => saidTogether(question, g.phrase, v.phrase)).map((v) => v.phrase);
  const filtered = (g: NeededGap) => g.kind === 'filter_value' || valuesOf(g).length > 0;
  return {
    kind: 'answer_the_rest',
    partial: {
      gaps: dataGapsOf(gaps).map((gap) => ({
        ...gap,
        leftOut: gaps.some((g) => g.gap.name === gap.name && filtered(g)) ? 'filter' : 'column',
      })),
      phrases: [...new Set(gaps.flatMap((g) => [g.phrase, ...valuesOf(g)]))],
      known: coverage.covered.map((c) => c.phrase),
    },
  };
}

/** The refusal of a question that needs these: the one of a concept without data. */
export function gapRefusal(gaps: readonly GapItem[], phrases: string[], pack: ContextPack | null | undefined, queriesRan = false): CannotAnswerArtifact {
  return {
    reason: NO_DATA_YET,
    detail: gaps.map(noDataYetSentence).join(' '),
    missingConcepts: phrases,
    availableDatasets: relatedDatasets(pack).map((d) => d.name),
    concepts: gaps.map(({ name, displayName, definition }) => ({ name, displayName, definition })),
    ...(queriesRan ? { queriesRan: true } : {}),
  };
}

// ─── What the answer says ───

const titleOf = (gap: GapItem): string => gap.displayName.split(' · ').pop()!;
/** "Risk level" -> "risk level"; "VAT rate" stays. */
const inSentence = (title: string): string => (/^[A-Z][a-z]/.test(title) ? title.charAt(0).toLowerCase() + title.slice(1) : title);

/** One sentence per left-out item, written in code; filters first, because they change which rows come back. */
export function leftOutSentences(partial: PartialAnswer | null | undefined): string[] {
  const gaps = partial?.gaps ?? [];
  const sentence = (gap: PartialGap): string => {
    const name = gap.kind === 'relationship' ? `"${gap.displayName}"` : inSentence(titleOf(gap));
    if (gap.leftOut === 'filter') return `This list is not filtered by ${name}: it has no data yet.`;
    return `${gap.kind === 'relationship' ? name : `The ${name}`} is not shown: it has no data yet.`;
  };
  return [...new Set([...gaps.filter((g) => g.leftOut === 'filter'), ...gaps.filter((g) => g.leftOut === 'column')].map(sentence))];
}

// ─── The check of the SQL ───

/** What was generated: statements, output columns, and the assumptions the answer would state. */
export interface Generated {
  statements: string[];
  columns: string[];
  assumptions: string[];
}

const LITERAL = /'((?:[^']|'')*)'/g;
const ALIAS = /\bAS\s+(?:"([^"]+)"|`([^`]+)`|\[([^\]]+)\]|([A-Za-z_]\w*))/gi;
const SAYS_LEFT_OUT = /\b(not|no|without|left out|omit\w*|ignor\w*|exclud\w*|missing|unavailable|cannot)\b/i;
const SAYS_REPLACED = /\b(instead|proxy|approximat\w*|using|used|use|treat\w*|interpret\w*|based on|means?|as the|stand\w* for|deriv\w*|assum\w*|equals?)\b|=/i;

/**
 * True when something that was generated stands for a left-out item: an output
 * column with its name, a filter on the value the question gave for it, or an
 * assumption about it that is more than "left out". The question is then
 * refused: another column in place of the one asked for is never an answer.
 */
export function usesLeftOut(generated: Generated, partial: PartialAnswer, question: string): boolean {
  // A link is shown as a sentence, which names concepts that have data: here it goes by its key and the words of the question
  const titles = partial.gaps.flatMap((g) => [...(g.kind === 'relationship' ? partial.phrases : [titleOf(g)]), g.name.replace(/^.*\./, '')]);
  const isKnown = (text: string) => partial.known.some((k) => sameWords(words(k), words(text)));
  const isNamed = (text: string) => !isKnown(text) && titles.some((t) => phraseMatchesTerm(t, text) || normalizeText(t) === normalizeText(text));
  const aliases = generated.statements.flatMap((sql) => [...sql.matchAll(ALIAS)].map((m) => m[1] ?? m[2] ?? m[3] ?? m[4]));
  if ([...generated.columns, ...aliases].some(isNamed)) return true;

  const asked = words(question);
  const left = partial.phrases.flatMap(words);
  const known = partial.known.flatMap(words);
  const literals = generated.statements.flatMap((sql) => [...sql.matchAll(LITERAL)].map((m) => words(m[1]))).filter((w) => w.some((t) => /[a-z]/.test(t)));
  if (literals.some((w) => within(w, left) || (within(w, asked) && !within(w, known)))) return true;

  return generated.assumptions.some((a) => isNamed(a) && (!SAYS_LEFT_OUT.test(a) || SAYS_REPLACED.test(a)));
}
