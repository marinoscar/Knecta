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
  /** Values and words that may say a left-out attribute: a filter on one of them is not known. Absent when there is none. */
  doubtful?: string[];
  /** Of `known`, those that name a measure, an entity or an attribute, not a value. */
  things: string[];
  /** The metrics, fields and datasets that hold the measures of the question. Absent when there is none. */
  measures?: string[];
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

/**
 * Words that say a level of an attribute: "high" beside "risk" is a risk level.
 * Any other word may make another thing of it: a "credit card" is no credit rating.
 */
const LEVELS = new Set(
  tokenize(
    'high higher highest low lower lowest medium moderate intermediate critical severe extreme elevated minor major top good better best bad worse worst poor strong weak ' +
      'alto alta altos altas bajo baja bajos bajas medio media medios medias mediano mediana moderado moderada crítico crítica críticos críticas grave graves severo severa ' +
      'extremo extrema elevado elevada mayor menor máximo máxima mínimo mínima bueno buena malo mala mejor peor fuerte débil',
  ),
);

/** The words of a name without its generic word, or null when it has none or nothing else is left. */
function withoutGeneric(name: string[]): string[] | null {
  const last = name.length - 1;
  const at = OPTIONAL_LAST.has(name[last]) || OPTIONAL_SPANISH.has(name[last]) ? last : OPTIONAL_SPANISH.has(name[0]) ? 0 : -1;
  if (at < 0) return null;
  const rest = name.filter((w, i) => i !== at && !JOINING.has(w));
  return rest.length > 0 && !rest.every((w) => GENERIC_WORDS.has(w)) ? rest : null;
}

const isLevel = (word: string): boolean => LEVELS.has(word);

/** How surely a phrase names an attribute. */
const enum Fit {
  None = 0,
  /** A level with the name but for its generic word: "high risk". Counts only when nothing else fits. */
  WithoutGeneric = 1,
  /** An attribute by some of its words, or the whole name with a value: "high risk level". */
  Part = 2,
  Exact = 3,
  /** "supplier risk level" */
  WithConcept = 4,
}

/** The words of a phrase or a name. Splitting is what costs time, so it is done once for each. */
interface Words {
  all: string[];
  /** Without its generic word, or null (`withoutGeneric`). */
  short: string[] | null;
  /** Generic words only ("name", "id"), or none: it names nothing. */
  empty: boolean;
}
const wordsOf = (name: string): Words => {
  const all = words(name);
  return { all, short: withoutGeneric(all), empty: all.every((w) => GENERIC_WORDS.has(w)) };
};

interface PreparedConcept {
  concept: ConceptAttributes;
  names: string[][];
  ofConcept: ReadonlySet<string>;
  attributes: Array<{ attribute: AttributeNames; names: Words[] }>;
  /** The words of its fields; split when an attribute of it is chosen. */
  fields?: string[][];
}

function prepare(concept: ConceptAttributes): PreparedConcept {
  const names = concept.names.map(words);
  return { concept, names, ofConcept: new Set(names.flat()), attributes: concept.attributes.map((attribute) => ({ attribute, names: attribute.names.map(wordsOf) })) };
}

function fitOf(phrase: Words, isFilter: boolean, { names: conceptNames, ofConcept }: PreparedConcept, names: readonly Words[]): Fit {
  const p = phrase.all;
  if (phrase.empty) return Fit.None;
  const withConcept = conceptNames.some((c) => {
    const rest = p.filter((w) => !c.includes(w));
    return rest.length > 0 && rest.length < p.length && names.some((n) => sameWords(rest, n.all));
  });
  if (withConcept) return Fit.WithConcept;
  if (names.some((n) => sameWords(p, n.all))) return Fit.Exact;
  // "top supplier" is about the supplier itself, not its rank
  if (p.every((w) => ofConcept.has(w))) return Fit.None;
  // As `phraseMatchesTerm`: every word of the phrase is in the name
  if (!isFilter && names.some((n) => within(p, n.all))) return Fit.Part;
  // A filter names an attribute only with all of its name: "active" is not "Active since"
  const besideALevel = (name: string[]) => {
    const rest = p.filter((w) => !name.includes(w));
    return rest.some(isLevel) && rest.every((w) => isLevel(w) || ofConcept.has(w));
  };
  if (names.some((n) => !n.empty && within(n.all, p) && (isFilter || besideALevel(n.all)))) return Fit.Part;
  const short = names.some((n) => n.short !== null && within(n.short, p) && !n.short.every((w) => ofConcept.has(w)) && besideALevel(n.short));
  return short ? Fit.WithoutGeneric : Fit.None;
}

/** The semantic model has a field of that name in a dataset of the concept, which the context pack left out. */
function hasField(phrase: Words, prepared: PreparedConcept, names: readonly Words[]): boolean {
  prepared.fields ??= prepared.concept.fields.map(words);
  return prepared.fields.some((f) => (!phrase.empty && within(phrase.all, f)) || names.some((n) => sameWords(n.all, f)));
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
  const steps = matchingAttributes(unresolved, question, concepts);
  let step = steps.next();
  while (!step.done) step = steps.next();
  return step.value;
}

/**
 * `matchAttributes` in short steps, one concept each: a large business model
 * must not hold the process, so the caller lets other work run between them.
 */
export function* matchingAttributes(
  unresolved: readonly RequiredConcept[],
  question: string,
  concepts: readonly ConceptAttributes[],
): Generator<void, MatchedAttributes> {
  const asked = questionTerms(question);
  const named = new Set<PreparedConcept>();
  const prepared: PreparedConcept[] = [];
  for (const concept of concepts) {
    const one = prepare(concept);
    prepared.push(one);
    if (scoreTerms(asked, concept.names) >= 2) named.add(one);
    yield;
  }
  const matched: MatchedAttributes = { gaps: [], uncertain: [] };
  for (const item of unresolved) {
    const phrase = wordsOf(item.phrase);
    const found: Array<{ of: PreparedConcept; attribute: AttributeNames; names: Words[]; fit: Fit }> = [];
    for (const of of prepared) {
      for (const { attribute, names } of of.attributes) {
        const fit = fitOf(phrase, item.kind === 'filter_value', of, names);
        if (fit !== Fit.None) found.push({ of, attribute, names, fit });
      }
      yield;
    }
    const ofNamed = found.filter((f) => named.has(f.of));
    const candidates = ofNamed.length > 0 ? ofNamed : found;
    const best = candidates.reduce<Fit>((most, f) => (f.fit > most ? f.fit : most), Fit.None);
    const chosen = candidates.filter((f) => f.fit === best);
    if (chosen.length === 0) continue;
    const tooMany = best === Fit.WithoutGeneric ? ofNamed.length !== 1 : ofNamed.length === 0 && chosen.length > MAX_SAME_NAME;
    let mayHaveData = tooMany || chosen.some((f) => f.attribute.status !== 'none');
    for (const f of chosen) {
      if (mayHaveData) break;
      mayHaveData = hasField(phrase, f.of, f.names);
      yield;
    }
    if (mayHaveData) matched.uncertain.push(item.phrase);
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

/** Words that name a time: a unit, a month, a day counted from today. */
const TIMES = new Set(
  tokenize(
    'day week month quarter semester year today yesterday tomorrow january february march april may june july august september october november december ' +
      'día semana mes trimestre semestre año hoy ayer mañana enero febrero marzo abril mayo junio julio agosto septiembre octubre noviembre diciembre',
  ).filter((w) => w.length > 1),
);
const AROUND_A_TIME = new Set(
  tokenize('last previous prior past this current next first second third fourth half ago to date in of the during since until from del de el la en desde hasta último última últimos últimas pasado pasada este esta primer primero segundo tercer cuarto'),
);
const isTime = (word: string): boolean => TIMES.has(word) || /^(?:(?:19|20)\d\d|q[1-4])$/.test(word);
/** True when a phrase is a period and nothing else: "last month", "Q2 2025". */
const isPeriod = (phrase: string): boolean => {
  const p = tokenize(phrase);
  return p.some(isTime) && p.every((w) => isTime(w) || AROUND_A_TIME.has(w) || /^\d+$/.test(w));
};

/** Words of a phrase that only names units of time: a breakdown "by month" keeps to it as well as a condition does. */
const UNITS = new Set(tokenize('day week month quarter semester year día semana mes trimestre semestre año daily weekly monthly quarterly yearly').filter((w) => w.length > 1));
export const isUnitOfTime = (phrase: string): boolean => tokenize(phrase).every((w) => UNITS.has(w));

/** The periods the models marked as not essential and without data: they may be missing in the SQL, and nothing would say so. */
export function leftOutPeriods(requiredConcepts: unknown): string[] {
  const last = new Map(listOf(requiredConcepts).map((c) => [keyOf(c), c as RequiredConcept & { essential?: unknown }]));
  const open = [...last.values()].filter((c) => MAY_BE_LEFT_OUT.has(c.kind) && c.essential === false && !c.mappedTo?.trim() && isPeriod(c.phrase));
  return [...new Set(open.map((c) => c.phrase))];
}

/** What the models were told to leave out: the refusal when the check itself fails. */
export function extrasWithoutData(requiredConcepts: unknown): string[] {
  const extras = listOf(requiredConcepts).filter((c) => MAY_BE_LEFT_OUT.has(c.kind) && c.essential === false && !c.mappedTo?.trim());
  return [...new Set(extras.map((c) => c.phrase))];
}
const MAY_BE_LEFT_OUT = new Set<unknown>(['attribute', 'filter_value']);

/** Words that may stand between an attribute and its value: "the risk level is high", "nivel de riesgo es alto". */
const BETWEEN = new Set([...JOINING, ...tokenize('is are was were be equal equals to of the a an or es son sea ser igual o')]);
/** Words beside an attribute that only ask for it: "including the current risk level". */
const ASKING = new Set(tokenize('including include includes plus also alongside along together compare display see current own full respective incluyendo incluye también junto además actual muestra mostrar con y'));
/** An attribute that is a date: a period of the question may be its value. */
const DATE_WORDS = new Set(
  tokenize('date day month year time period since until start end begin beginning expiry expiration expires renewal deadline due birthday birth anniversary fecha día mes periodo desde hasta inicio fin vence vencimiento renovación plazo nacimiento'),
);
const titleOf = (gap: Pick<GapItem, 'displayName'>): string => gap.displayName.split(' · ').pop()!;
const isDate = (g: NeededGap): boolean => tokenize(`${titleOf(g.gap)} ${g.phrase}`).some((w) => DATE_WORDS.has(w));

/** The words of an attribute without the generic one: "risk" of "risk level". */
const coreOf = (g: NeededGap): string[] =>
  [g.phrase, titleOf(g.gap)].flatMap((name) => {
    const w = words(name);
    return (withoutGeneric(w) ?? w).filter((x) => !isLevel(x));
  });

/** What the question says right beside the words of an attribute, in each direction, up to the next word that is not the attribute's. */
const besideOf = (question: string, g: NeededGap): number[] => [...new Set(placesBeside(question, g).flat())];

/** The same for each place where the question says the attribute. */
function placesBeside(question: string, g: NeededGap): number[][] {
  const sequence = tokenize(question);
  const core = new Set(coreOf(g));
  const own = new Set([...core, ...words(g.phrase), ...words(titleOf(g.gap)), ...OPTIONAL_LAST, ...OPTIONAL_SPANISH].filter((w) => !isLevel(w)));
  const next = (from: number, step: 1 | -1): number => {
    let i = from + step;
    while (i >= 0 && i < sequence.length && (own.has(sequence[i]) || BETWEEN.has(sequence[i]))) i += step;
    return i;
  };
  return sequence.flatMap((w, i) => (core.has(w) ? [[next(i, -1), next(i, 1)].filter((at) => at >= 0 && at < sequence.length)] : []));
}

/** The question says the whole name somewhere without a value beside it: "with their risk level" asks to see it, "a high risk level" does not. */
function asksToSee(question: string, g: NeededGap, valueWords: ReadonlySet<string>): boolean {
  const sequence = tokenize(question);
  const title = words(titleOf(g.gap));
  const core = withoutGeneric(title);
  // "gold loyalty tier", listed as one value
  const inPhrase = new Set(g.kind === 'filter_value' ? words(g.phrase).filter((w) => !title.includes(w)) : []);
  const isValue = (word: string) => isLevel(word) || valueWords.has(word) || inPhrase.has(word);
  const named = core === null || title.some((w) => !core.includes(w) && sequence.includes(w));
  return named && placesBeside(question, { ...g, phrase: titleOf(g.gap) }).some((around) => !around.some((i) => isValue(sequence[i])));
}

/** Where the question says a phrase, whole and in order; empty when it does not. */
function placesOf(question: string, phrase: string): number[] {
  const sequence = tokenize(question);
  const p = tokenize(phrase);
  return p.length === 0 ? [] : [...new Set(sequence.flatMap((_, i) => (p.every((w, j) => sequence[i + j] === w) ? p.map((_w, j) => i + j) : [])))];
}

/**
 * The values of the question, by what they may be about. A value is about
 * something else only when its own words say so: they name an attribute that
 * has data ("region North"), or a period while no left-out attribute is a date.
 */
function readValues(items: readonly RequiredConcept[], covered: Coverage['covered'], gaps: readonly NeededGap[], question: string) {
  const beside = new Set(gaps.flatMap((g) => besideOf(question, g)));
  const ofGap = new Set(gaps.flatMap(coreOf));
  const attributes = covered.filter((c) => c.kind === 'attribute' && c.object !== null).map((c) => words(c.phrase).filter((w) => !GENERIC_WORDS.has(w)));
  const matched = new Set(gaps.map((g) => normalizeText(g.phrase)));
  const hasData = new Set(covered.map(keyOf));
  /** Said right beside a left-out attribute: its value. */
  const attached: string[] = [];
  /** Nothing tells what they are about. */
  const doubtful: string[] = [];
  let refused = false;
  for (const item of items) {
    if (item.kind !== 'filter_value' || matched.has(normalizeText(item.phrase))) continue;
    const own = words(item.phrase);
    const places = placesOf(question, item.phrase);
    const isBeside = places.some((i) => beside.has(i));
    if (isPeriod(item.phrase)) {
      // "last year's loyalty tier": whose year it is cannot be told
      if (isBeside) refused = true;
      continue;
    }
    if (places.length > 0 && !own.some((w) => ofGap.has(w)) && attributes.some((a) => within(a, own) && a.length < own.length)) continue;
    if (isBeside) attached.push(item.phrase);
    else if (hasData.has(keyOf(item))) refused = true;
    else doubtful.push(item.phrase);
  }
  return { attached, doubtful, refused };
}

/** Words right beside a left-out attribute that no entry of the lists has: "high" when only "risk level" is listed. */
function unlistedBeside(items: readonly RequiredConcept[], gaps: readonly NeededGap[], question: string): string[] {
  const sequence = tokenize(question);
  const listed = new Set([...items.flatMap((c) => tokenize(c.phrase)), ...gaps.flatMap((g) => tokenize(g.gap.displayName))].filter((w) => !isLevel(w)));
  const levelsListed = new Set(items.filter((c) => c.kind === 'filter_value').flatMap((c) => tokenize(c.phrase)));
  const content = new Set(words(question));
  return gaps
    .flatMap((g) => besideOf(question, g))
    .map((i) => sequence[i])
    .filter((w) => !levelsListed.has(w) && (isLevel(w) || (content.has(w) && !listed.has(w) && !ASKING.has(w))));
}

type Coverage = Pick<ConceptCoverageResult, 'covered' | 'missing' | 'unresolved'>;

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
 * A value of the question may be one of a left-out attribute ("high" of "risk
 * level"), also when the data has the same word for something else. Unless its
 * own words say what it is about, the attribute counts as a filter, and a
 * value with data that is not said beside it refuses the question.
 *
 * A period is left out by no answer: the question is refused when the query is
 * written and has no date condition for it.
 *
 * `attributes` null: the business model could not be read.
 */
export function decidePartialAnswer(
  requiredConcepts: unknown,
  coverage: Coverage,
  attributes: MatchedAttributes | null,
  question: string,
  /** The fields of the data the query returns under their own names, when it is written already. */
  shown: readonly string[] = [],
  /** The query keeps to the periods of the question (`keepsToAPeriod`); null when it is not written yet. */
  dated: boolean | null = null,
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
  // The query returns the field itself; a period is looked for in the query (`dated`)
  const isThere = (c: RequiredConcept) => isPeriod(c.phrase) || shown.some((column) => sameWords(words(c.phrase), words(column)));
  const unmatched = items.filter(
    (c) => !named.has(keyOf(c)) && isLeftOut(requiredConcepts, c, hasData.has(keyOf(c))) && (c.kind === 'attribute' || saysAttribute(c)) && !isThere(c),
  );
  const periods = dated === false ? leftOutPeriods(requiredConcepts) : [];
  if (unmatched.length + periods.length > 0) return { kind: 'refuse_unmatched', phrases: [...new Set([...[...unmatched, ...gaps].map((c) => c.phrase), ...periods])] };
  if (gaps.length === 0) return { kind: 'as_today' };

  const ofDates = new Set(gaps.filter(isDate).flatMap((g) => tokenize(`${g.phrase} ${titleOf(g.gap)}`)));
  if (ofDates.size > 0 && tokenize(question).some((w) => isTime(w) && !ofDates.has(w))) return { kind: 'refuse', gaps: dataGapsOf(gaps) };
  const listed = [...new Map([...coverage.covered, ...coverage.unresolved, ...listOf(requiredConcepts)].map((c) => [keyOf(c), c])).values()];
  const values = readValues(listed, coverage.covered, gaps, question);
  if (values.refused) return { kind: 'refuse', gaps: dataGapsOf(gaps) };
  const unlisted = unlistedBeside(listed, gaps, question);
  const doubtful = [...new Set([...values.doubtful, ...unlisted])];
  const said = new Set(tokenize(question));
  // "high risk" says a value, whatever the model calls it, and so may "clients at risk" for a "Risk level"
  const saysValue = (g: NeededGap) =>
    g.kind === 'filter_value' ||
    (withoutGeneric(words(titleOf(g.gap))) !== null && !words(titleOf(g.gap)).some((w) => said.has(w) && (OPTIONAL_LAST.has(w) || OPTIONAL_SPANISH.has(w)))) ||
    words(g.phrase).some((w) => isLevel(w) && !words(titleOf(g.gap)).includes(w));
  // Which of several left-out attributes a value belongs to is not told: "not filtered by" is true of each
  const filtered = values.attached.length > 0 || doubtful.length > 0;
  const unsure = new Set([...values.attached, ...doubtful].map(normalizeText));
  const known = coverage.covered.filter((c) => c.kind !== 'filter_value' || !unsure.has(normalizeText(c.phrase)));
  const measures = [...new Set(known.flatMap((c) => (c.kind === 'measure' && c.object !== null ? [c.object] : [])))];
  const valueWords = new Set([...values.attached, ...doubtful, ...listed.filter((c) => c.kind === 'filter_value').map((c) => c.phrase)].flatMap(tokenize));
  return {
    kind: 'answer_the_rest',
    partial: {
      gaps: dataGapsOf(gaps).map((gap): PartialGap => {
        const of = gaps.filter((g) => g.gap.name === gap.name);
        if (!filtered && !of.some(saysValue)) return { ...gap, leftOut: 'column' };
        return { ...gap, leftOut: 'filter', ...(of.some((g) => asksToSee(question, g, valueWords)) ? { notShown: true as const } : {}) };
      }),
      phrases: [...new Set([...gaps.map((g) => g.phrase), ...values.attached])],
      known: known.map((c) => c.phrase),
      ...(doubtful.length > 0 ? { doubtful } : {}),
      ...(measures.length > 0 ? { measures } : {}),
      things: known.filter((c) => c.kind !== 'filter_value').map((c) => c.phrase),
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

/** "Risk level" -> "risk level"; "VAT rate" stays. */
const inSentence = (title: string): string => (/^[A-Z][a-z]/.test(title) ? title.charAt(0).toLowerCase() + title.slice(1) : title);

/** One sentence per left-out item, written in code; filters first, because they change which rows come back. */
export function leftOutSentences(partial: PartialAnswer | null | undefined): string[] {
  const gaps = partial?.gaps ?? [];
  const sentence = (gap: PartialGap): string => {
    const name = gap.kind === 'relationship' ? `"${gap.displayName}"` : inSentence(titleOf(gap));
    if (gap.leftOut === 'filter' && gap.notShown) return `${gap.kind === 'relationship' ? name : `The ${name}`} is not shown, and this list is not filtered by it: it has no data yet.`;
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

/** Words that make a name of the same thing, beside the generic ones: "risk band". */
const SAME_THING = new Set([...OPTIONAL_LAST, ...OPTIONAL_SPANISH, ...tokenize('band group segment bucket label flag index indicator points value code name profile factor assessment banda grupo segmento etiqueta indicador indice puntos valor codigo nombre')]);
/** Shortest beginning of a word that says the word: "loyal" of "loyalty". */
const MIN_STEM = 4;

/**
 * Whether an output column has a name like a left-out attribute: its name
 * without the generic word ("risk", "risk_score", "riskiness" for a "Risk
 * level"), or that generic word alone ("level"). Words that the question says
 * of something with data do not count by themselves: with "contracts" known,
 * `contract_count` is no "Contract type", and `contract_kind` is.
 */
function namesLike(titles: readonly string[], partial: PartialAnswer): (column: string) => boolean {
  const known = new Set(partial.known.flatMap(tokenize));
  const names = titles.map(words).flatMap((name) => {
    const core = withoutGeneric(name);
    return core ? [{ core, generic: name.filter((w) => !core.includes(w) && !JOINING.has(w)) }] : [];
  });
  const says = (word: string, of: string) => word === of || (Math.min(word.length, of.length) >= MIN_STEM && (word.startsWith(of) || of.startsWith(word)));
  return (column) => {
    const own = tokenize(column);
    return names.some(({ core, generic }) => {
      if (own.length === 1 && generic.includes(own[0])) return true;
      if (core.some((c) => !known.has(c) && own.some((w) => !known.has(w) && says(w, c)))) return true;
      const rest = own.filter((w) => !core.includes(w));
      return core.every((c) => own.includes(c)) && rest.length > 0 && rest.every((w) => SAME_THING.has(w));
    });
  };
}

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
  const isLike = namesLike(titles, partial);
  const aliases = generated.statements.flatMap((sql) => [...sql.matchAll(ALIAS)].map((m) => m[1] ?? m[2] ?? m[3] ?? m[4]));
  if ([...generated.columns, ...aliases].some((column) => isNamed(column) || (!isKnown(column) && isLike(column)))) return true;

  const asked = words(partial.asked);
  const left = partial.phrases.flatMap(words);
  const known = partial.known.flatMap(words);
  const literals = generated.statements.flatMap((sql) => [...sql.matchAll(LITERAL)].map((m) => words(m[1]))).filter((w) => w.some((t) => /[a-z]/.test(t)));
  if (literals.some((w) => within(w, left) || (within(w, asked) && !within(w, known)))) return true;

  return generated.assumptions.some((a) => isNamed(a) && (!SAYS_LEFT_OUT.test(a) || SAYS_REPLACED.test(a)));
}
