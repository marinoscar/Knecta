/**
 * Attributes a question needs that the business model defines and that have no
 * data (BF.6, #1233). Pure: no I/O and no model call.
 *
 * `matchAttributes` finds them among what the concept coverage check left
 * unresolved.
 * `decidePartialAnswer` is the one place that decides whether the rest of the
 * question is answered, in mode `on` of `dataAgent.guards.partialAnswer` only.
 *
 * Spec: docs/specs/DATA_AGENT.md, "Partial answers and data gaps".
 */
import type { ContextPack } from '../../../ontologies/grounding/grounding.types';
import { normalizeText, questionTerms, scoreTerms, tokenize } from '../../../ontologies/grounding/lexical';
import type { AttributeNames, ConceptAttributes } from '../../../ontologies/business/business-attribute-terms';
import type { CannotAnswerArtifact, GapItem, PartialGap, PlanArtifact, RequiredConcept, RequiredConceptKind, RoutingInfo } from '../types';
import {
  checkConceptCoverage,
  type ConceptCoverageResult,
  GENERIC_WORDS,
  MAX_DEFINITION_CHARS,
  NO_DATA_YET,
  NO_MATCHING_DATA,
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

/** What of a question no data was found for, before it is looked up in the business model. */
export interface UnresolvedConcepts {
  unresolved: readonly RequiredConcept[];
  pack: ContextPack | null | undefined;
  question: string;
}

/**
 * Whether the question asks for data: not for a definition or a talk, and it
 * is not asked back. The same rule for what is recorded and for mode `on`.
 */
export function wantsData({ plan, routing }: {
  plan?: Partial<PlanArtifact> | null;
  routing?: Pick<RoutingInfo, 'tier'> | null;
}): boolean {
  if (routing && ['information', 'conversational', 'write_request'].includes(routing.tier)) return false;
  return plan ? !plan.shouldClarify && ['simple', 'analytical'].includes(plan.complexity ?? '') : routing?.tier === 'analytical';
}

/** An unresolved attribute or filter value of the question, and the business attribute it names. */
export interface NeededGap {
  phrase: string;
  kind: RequiredConceptKind;
  gap: GapItem;
}

/** What the business model says of the unresolved items of a question. */
export interface MatchedAttributes {
  gaps: NeededGap[];
  /** Phrases that name a business attribute which is not known to lack data: it has some, or several attributes fit. */
  uncertain: string[];
}

/** What an answer in mode `on` leaves out. */
export interface PartialAnswer {
  gaps: PartialGap[];
  /** The words of the question that name them. */
  phrases: string[];
  /** The words of the question that name what has data. */
  known: string[];
  /** Of `known`, those that name a measure, an entity or an attribute, not a value. */
  things: string[];
  /** The question; for a follow-up with the turns before it. */
  asked: string;
}

/** Attributes of different concepts one phrase may name, when the question names none of the concepts. */
const MAX_SAME_NAME = 3;

const words = (text: string): string[] => [...questionTerms(text).tokens];
const sameWords = (a: string[], b: string[]): boolean => a.length === b.length && a.every((w) => b.includes(w));
const within = (a: string[], b: string[]): boolean => a.length > 0 && a.every((w) => b.includes(w));

/** Last word of a name that a value is said without: "high risk" says a "Risk level". */
const OPTIONAL_LAST = new Set(words('level status state type category rating score class classification grade rank tier kind'));
/** The same in Spanish, where the word comes first ("nivel de riesgo") or last. */
const OPTIONAL_SPANISH = new Set(words('nivel estado estatus tipo categoría categoria clasificación clasificacion calificación calificacion clase puntaje puntuación puntuacion grado rango'));
const JOINING = new Set(['de', 'del', 'la', 'el', 'las', 'los']);

/** The words of a name without its generic word, or null when it has none or nothing else is left. */
function withoutGeneric(name: string[]): string[] | null {
  const last = name.length - 1;
  const at = OPTIONAL_LAST.has(name[last]) || OPTIONAL_SPANISH.has(name[last]) ? last : OPTIONAL_SPANISH.has(name[0]) ? 0 : -1;
  if (at < 0) return null;
  const rest = name.filter((w, i) => i !== at && !JOINING.has(w));
  return rest.length > 0 && !rest.every((w) => GENERIC_WORDS.has(w)) ? rest : null;
}

/** How surely a phrase names an attribute. */
const enum Fit {
  None = 0,
  /** A filter with the name but for its generic word: "high risk". Counts only when nothing else fits. */
  WithoutGeneric = 1,
  /** An attribute by some of its words, or a filter with the whole name and a value: "high risk level". */
  Part = 2,
  Exact = 3,
  /** "supplier risk level" */
  WithConcept = 4,
}

function fitOf(item: RequiredConcept, concept: ConceptAttributes, attribute: AttributeNames): Fit {
  const p = words(item.phrase);
  if (p.length === 0 || p.every((w) => GENERIC_WORDS.has(w))) return Fit.None;
  const names = attribute.names.map(words);
  const conceptNames = concept.names.map(words);
  const withConcept = conceptNames.some((c) => {
    const rest = p.filter((w) => !c.includes(w));
    return rest.length > 0 && rest.length < p.length && names.some((n) => sameWords(rest, n));
  });
  if (withConcept) return Fit.WithConcept;
  if (names.some((n) => sameWords(p, n))) return Fit.Exact;
  if (item.kind !== 'filter_value') return attribute.names.some((n) => phraseMatchesTerm(item.phrase, n)) ? Fit.Part : Fit.None;
  // A filter names an attribute only with all of its name: "active" is not "Active since"
  if (names.some((n) => within(n, p) && !n.every((w) => GENERIC_WORDS.has(w)))) return Fit.Part;
  // "with a contract" is about the contract itself, not its type
  const short = names.some((n) => {
    const rest = withoutGeneric(n);
    return rest !== null && within(rest, p) && !conceptNames.some((c) => sameWords(c, rest));
  });
  return short ? Fit.WithoutGeneric : Fit.None;
}

/** The semantic model has a field of that name in a dataset of the concept, which the context pack left out. */
function hasField(item: RequiredConcept, concept: ConceptAttributes, attribute: AttributeNames): boolean {
  const names = attribute.names.map(words);
  return concept.fields.some((f) => phraseMatchesTerm(item.phrase, f) || names.some((n) => sameWords(n, words(f))));
}

const oneLine = (text: string | null): string | null => {
  const t = text?.replace(/\s+/g, ' ').trim() ?? '';
  return t.length > MAX_DEFINITION_CHARS ? `${t.slice(0, MAX_DEFINITION_CHARS - 1)}…` : t || null;
};

const gapItem = (attribute: AttributeNames): GapItem => ({
  kind: attribute.kind,
  name: attribute.key,
  displayName: attribute.displayName,
  definition: oneLine(attribute.definition),
});

/**
 * The business attributes and links without data that the unresolved items
 * name. A phrase that also names one with data, or an attribute of several
 * concepts the question does not tell apart, gives none of the uncertain ones:
 * it is in `uncertain`.
 */
export function matchAttributes(unresolved: readonly RequiredConcept[], question: string, concepts: readonly ConceptAttributes[]): MatchedAttributes {
  const asked = questionTerms(question);
  const named = new Set(concepts.filter((c) => scoreTerms(asked, c.names) >= 2).map((c) => c.key));
  const matched: MatchedAttributes = { gaps: [], uncertain: [] };
  for (const item of unresolved) {
    const found = concepts.flatMap((concept) =>
      concept.attributes.map((attribute) => ({ concept, attribute, fit: fitOf(item, concept, attribute) })).filter((f) => f.fit !== Fit.None),
    );
    const ofNamed = found.filter((f) => named.has(f.concept.key));
    const candidates = ofNamed.length > 0 ? ofNamed : found;
    const best = Math.max(0, ...candidates.map((f) => f.fit));
    const chosen = candidates.filter((f) => f.fit === best);
    if (chosen.length === 0) continue;
    const tooMany = best === Fit.WithoutGeneric ? ofNamed.length !== 1 : ofNamed.length === 0 && chosen.length > MAX_SAME_NAME;
    const mayHaveData = chosen.some((f) => f.attribute.status !== 'none' || hasField(item, f.concept, f.attribute));
    if (tooMany || mayHaveData) matched.uncertain.push(item.phrase);
    else matched.gaps.push(...chosen.map((f) => ({ phrase: item.phrase, kind: item.kind, gap: gapItem(f.attribute) })));
  }
  return matched;
}

/** The gaps for `metadata.dataGaps`, each once. */
export function dataGapsOf(needed: readonly NeededGap[]): GapItem[] {
  return [...new Map(needed.map((n) => [n.gap.name, n.gap])).values()];
}

// ─── The decision (mode `on`) ───

export type PartialDecision =
  | { kind: 'as_today' }
  | { kind: 'answer_the_rest'; partial: PartialAnswer }
  | { kind: 'refuse'; gaps: GapItem[] }
  /** Extras the models were told to leave out, and that code cannot name as without data: nothing would say so. */
  | { kind: 'refuse_unmatched'; phrases: string[] };

const listOf = (concepts: unknown): RequiredConcept[] => (Array.isArray(concepts) ? concepts : []).filter((c) => c && typeof c.phrase === 'string');
const keyOf = (c: Pick<RequiredConcept, 'phrase' | 'kind'>): string => `${c.kind}:${normalizeText(c.phrase)}`;

/** The lists of the Router and of the Planner as one: an item only one of them has counts. */
export const mergedConcepts = (...lists: unknown[]): RequiredConcept[] => lists.flatMap(listOf);

/** What the user said, in the conversation as the prompts have it. An answer is not taken: its values are not the user's words. */
const USER_LINE = /^(?:Question|User): (.+)$/gm;

/** The question, and for an item whose words are only in an earlier turn ("and for 2025?") what the user said in those too. */
export function askedText(concepts: readonly RequiredConcept[], question: string, conversation: string | null | undefined): string {
  const said = new Set(tokenize(question));
  if (concepts.every((c) => tokenize(c.phrase).some((w) => said.has(w)))) return question;
  return [question, ...new Set([...(conversation ?? '').matchAll(USER_LINE)].map((m) => m[1]))].join('\n');
}

/** The coverage of both lists: covered by one is covered, but for an item the other found no data for. */
export function mergedCoverage(lists: readonly unknown[], pack: ContextPack | null | undefined, asked: string): Pick<ConceptCoverageResult, 'covered' | 'missing' | 'unresolved'> {
  const all = lists.map((list) => checkConceptCoverage(list, pack, asked));
  const once = <T extends RequiredConcept>(items: T[]): T[] => [...new Map(items.map((c) => [keyOf(c), c])).values()];
  return {
    covered: once(all.flatMap((c) => c.covered)),
    missing: once(all.flatMap((c) => c.missing)),
    unresolved: once(all.flatMap((c) => c.unresolved)),
  };
}

/** True only when every entry of the models' lists for this phrase says `essential: false`. */
function isExtra(requiredConcepts: unknown, item: Pick<NeededGap, 'phrase' | 'kind'>): boolean {
  const entries = listOf(requiredConcepts).filter((c) => keyOf(c) === keyOf(item));
  return entries.length > 0 && entries.every((c) => c.essential === false);
}

/**
 * True when the model that wrote last (the Planner, when it listed the item)
 * was told to leave it out: not essential, and no data found, by the model
 * itself or by the coverage check.
 */
function isLeftOut(requiredConcepts: unknown, item: RequiredConcept, hasData: boolean): boolean {
  const last = listOf(requiredConcepts).filter((c) => keyOf(c) === keyOf(item)).pop() as (RequiredConcept & { essential?: unknown }) | undefined;
  return last?.essential === false && (!last.mappedTo?.trim() || !hasData);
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
 * has data and the models marked every such attribute as not essential: a
 * missing or unclear mark counts as essential, and one that says essential wins.
 *
 * The models leave out every attribute they found no data for and marked as
 * not essential. One that is not among the gaps would be missing without a
 * word, so the question is refused. A value alone ("gold") is never left out.
 *
 * `matched` null: the business model could not be read.
 */
export function decidePartialAnswer(
  requiredConcepts: unknown,
  coverage: Pick<ConceptCoverageResult, 'covered' | 'missing' | 'unresolved'>,
  attributes: MatchedAttributes | null,
  question: string,
): PartialDecision {
  const gaps = attributes?.gaps ?? [];
  const mainHasData =
    coverage.missing.length === 0 && coverage.covered.some((c) => (c.kind === 'measure' || c.kind === 'entity') && c.object !== null);
  if (gaps.length > 0 && (!mainHasData || !gaps.every((g) => isExtra(requiredConcepts, g)))) return { kind: 'refuse', gaps: dataGapsOf(gaps) };

  const named = new Set(gaps.map(keyOf));
  const hasData = new Set(coverage.covered.map(keyOf));
  // Unread, a filter of several words may say an attribute
  const saysAttribute = (c: RequiredConcept) => (attributes ? attributes.uncertain.includes(c.phrase) : words(c.phrase).length > 1);
  // Every attribute of the lists, also one in words that are not the question's, which the coverage check passes over
  const items = [...coverage.unresolved, ...listOf(requiredConcepts).filter((c) => c.kind === 'attribute' && !c.mappedTo?.trim())];
  const unmatched = items.filter(
    (c) => !named.has(keyOf(c)) && isLeftOut(requiredConcepts, c, hasData.has(keyOf(c))) && (c.kind === 'attribute' || saysAttribute(c)),
  );
  if (unmatched.length > 0) return { kind: 'refuse_unmatched', phrases: [...new Set([...unmatched, ...gaps].map((c) => c.phrase))] };
  if (gaps.length === 0) return { kind: 'as_today' };

  const matched = new Set(gaps.map((g) => normalizeText(g.phrase)));
  const values = coverage.unresolved.filter((c) => c.kind === 'filter_value' && !matched.has(normalizeText(c.phrase)));
  const valuesOf = (g: NeededGap) => values.filter((v) => saidTogether(question, g.phrase, v.phrase)).map((v) => v.phrase);
  // An extra value the question says further away may belong to any of them: then "not filtered by" is said, which is true either way
  const loose = values.some((v) => isExtra(requiredConcepts, v) && !gaps.some((g) => saidTogether(question, g.phrase, v.phrase)));
  const filtered = (g: NeededGap) => g.kind === 'filter_value' || valuesOf(g).length > 0 || loose;
  return {
    kind: 'answer_the_rest',
    partial: {
      gaps: dataGapsOf(gaps).map((gap) => ({
        ...gap,
        leftOut: gaps.some((g) => g.gap.name === gap.name && filtered(g)) ? 'filter' : 'column',
      })),
      phrases: [...new Set(gaps.flatMap((g) => [g.phrase, ...valuesOf(g)]))],
      known: coverage.covered.map((c) => c.phrase),
      things: coverage.covered.filter((c) => c.kind !== 'filter_value').map((c) => c.phrase),
      asked: question,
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

/** The refusal of a question with an extra that code cannot match to the data or to a business attribute without data. */
export function unmatchedRefusal(phrases: string[], pack: ContextPack | null | undefined): CannotAnswerArtifact {
  return {
    reason: NO_MATCHING_DATA,
    detail: `Not matched to the data: ${phrases.join(', ')}`,
    missingConcepts: phrases,
    availableDatasets: relatedDatasets(pack).map((d) => d.name),
    unmatched: true,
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
export function usesLeftOut(generated: Generated, partial: PartialAnswer): boolean {
  // A link is shown as a sentence, which names concepts that have data: here it goes by its key and the words of the question
  const titles = partial.gaps.flatMap((g) => [...(g.kind === 'relationship' ? partial.phrases : [titleOf(g)]), g.name.replace(/^.*\./, '')]);
  const isKnown = (text: string) => partial.known.some((k) => sameWords(words(k), words(text)));
  const isNamed = (text: string) => !isKnown(text) && titles.some((t) => phraseMatchesTerm(t, text) || normalizeText(t) === normalizeText(text));
  const aliases = generated.statements.flatMap((sql) => [...sql.matchAll(ALIAS)].map((m) => m[1] ?? m[2] ?? m[3] ?? m[4]));
  if ([...generated.columns, ...aliases].some(isNamed)) return true;

  const asked = words(partial.asked);
  const left = partial.phrases.flatMap(words);
  const known = partial.known.flatMap(words);
  const literals = generated.statements.flatMap((sql) => [...sql.matchAll(LITERAL)].map((m) => words(m[1]))).filter((w) => w.some((t) => /[a-z]/.test(t)));
  if (literals.some((w) => within(w, left) || (within(w, asked) && !within(w, known)))) return true;

  return generated.assumptions.some((a) => isNamed(a) && (!SAYS_LEFT_OUT.test(a) || SAYS_REPLACED.test(a)));
}
