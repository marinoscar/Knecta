/**
 * Matching of a question to the business model in code (BF.5, #1232), with
 * the word rules of the concept coverage check and of grounding.
 */
import { GENERIC_WORDS, namesOnlyCalculation, phraseMatchesTerm } from '../utils/concept-coverage';
import { questionTerms, scoreTerms, tokenize } from '../../../ontologies/grounding/lexical';
import { askedNames, holds, isBeyondAscii, isName, isNameWithin, isPronoun, nameWords } from './names';
import { plain } from './plain';
import type { BusinessQuestion } from './schema';
import type { AttributeTerm, ConceptTerm } from './terms';

/** A concept the question needs, or one attribute of it. */
export interface MatchedItem {
  concept: ConceptTerm;
  attribute?: AttributeTerm;
}

export interface MatchResult {
  items: MatchedItem[];
  /** Phrases of the question the business model has nothing for. */
  unmatched: string[];
  /** Definition only: what the model took a phrase for that is no name of the business model. */
  closest: Array<{ phrase: string; item: MatchedItem }>;
  /** Definition only: terms whose longer name holds an unmatched phrase. */
  related: MatchedItem[];
}

/** Attributes of different concepts one phrase may name, at most. */
const MAX_SAME_NAME = 3;

const words = (text: string): string[] => [...questionTerms(text).tokens];
const sameWords = (a: string[], b: string[]): boolean => a.length === b.length && a.every((w) => b.includes(w));

export const itemKey = (item: MatchedItem): string => item.attribute?.key ?? item.concept.key;
export const itemTitle = (item: MatchedItem): string =>
  item.attribute ? `${item.concept.title} · ${item.attribute.title}` : item.concept.title;
export const itemDefinition = (item: MatchedItem): string | null => (item.attribute ?? item.concept).definition;

/** 0: the phrase does not name it. 3: exactly. 4: exactly, with its concept ("contract end date"). */
function strength(phrase: string, names: string[]): number {
  const p = words(phrase);
  if (isName(phrase, names)) return 3;
  if (p.length === 0) return 0;
  if (names.some((n) => sameWords(p, words(n)))) return 3;
  return names.some((n) => phraseMatchesTerm(phrase, n)) ? 2 : 0;
}

function attributeStrength(phrase: string, concept: ConceptTerm, attribute: AttributeTerm): number {
  if (isNameWithin(phrase, attribute.names, concept.names)) return 4;
  const own = strength(phrase, attribute.names);
  const p = words(phrase);
  const withConcept = concept.names.some((name) => {
    const c = words(name);
    const rest = p.filter((w) => !c.includes(w));
    return rest.length > 0 && rest.length < p.length && attribute.names.some((n) => sameWords(rest, words(n).filter((w) => !c.includes(w))));
  });
  return withConcept ? 4 : own;
}

/** What one phrase names, best matches only. */
export function matchPhrase(phrase: string, concepts: readonly ConceptTerm[]): MatchedItem[] {
  let best = 0;
  let items: MatchedItem[] = [];
  const add = (score: number, item: MatchedItem) => {
    if (score === 0 || score < best || items.some((i) => itemKey(i) === itemKey(item))) return;
    if (score > best) items = [];
    best = score;
    items.push(item);
  };
  for (const concept of concepts) {
    add(strength(phrase, concept.names), { concept });
    for (const attribute of concept.attributes) add(attributeStrength(phrase, concept, attribute), { concept, attribute });
    // "signed by" is a link of Contract: the thing without data is the concept
    if (concept.links.some((l) => strength(phrase, l.names) > 0)) add(1, { concept });
  }
  return items;
}

/** What a phrase is the name of, whole. A link is explained as a property of its concept. */
function namedExactly(phrase: string, concepts: readonly ConceptTerm[]): MatchedItem[] {
  const called = concepts.filter((c) => isName(phrase, c.names)).map((concept): MatchedItem => ({ concept }));
  if (called.length > 0) return called;
  const parts = concepts.flatMap((concept) =>
    [...concept.attributes, ...concept.links.map(({ key, sentence, definition, names }) => ({ key, title: names[0], definition: definition ?? sentence, names }))].map(
      (attribute) => ({ concept, attribute }),
    ),
  );
  const within = parts.filter((p) => isNameWithin(phrase, p.attribute.names, p.concept.names));
  return within.length > 0 ? within : parts.filter((p) => isName(phrase, p.attribute.names));
}

/** Of the attributes with one name, those of a concept the question names; without one, the first few. */
function narrowed(items: MatchedItem[], named: ReadonlySet<string>): MatchedItem[] {
  const ofNamed = items.filter((i) => named.has(i.concept.key));
  return ofNamed.length > 0 && items.length > 1 ? ofNamed : items.slice(0, MAX_SAME_NAME);
}

/** The listed term a key names, letter case ignored. */
function listed(key: string | null, concepts: readonly ConceptTerm[]): MatchedItem | null {
  const wanted = key?.trim().toLowerCase();
  if (!wanted) return null;
  for (const concept of concepts) {
    if (concept.key.toLowerCase() === wanted) return { concept };
    const attribute = concept.attributes.find((a) => a.key.toLowerCase() === wanted);
    if (attribute) return { concept, attribute };
  }
  return null;
}

/**
 * What the words of a question name, without a model: every concept named in
 * full, and every attribute named in full whose concept is named too or that
 * only one concept has.
 */
export function matchWords(question: string, concepts: readonly ConceptTerm[]): MatchedItem[] {
  const q = questionTerms(question);
  const full = (names: string[]) =>
    scoreTerms(q, names.filter((n) => words(n).some((w) => !GENERIC_WORDS.has(w)))) >= 2 || names.some((n) => isBeyondAscii(n) && holds(question, n));
  const named = new Set(concepts.filter((c) => full(c.names)).map((c) => c.key));
  const attributes = concepts.flatMap((concept) => concept.attributes.filter((a) => full(a.names)).map((attribute) => ({ concept, attribute })));
  return concepts.flatMap((concept): MatchedItem[] => [
    ...(named.has(concept.key) ? [{ concept }] : []),
    ...attributes.filter((a) => a.concept === concept && (named.has(concept.key) || attributes.length === 1)),
  ]);
}

type Needed = Pick<BusinessQuestion, 'kind' | 'needs'>;

/**
 * The phrases of a question to look up. A phrase that is in neither the
 * question nor the conversation is left out: the model made it up; one of the
 * conversation only counts when it is found.
 */
function phrasesOf(question: Needed, asked: string, conversation: string): Array<{ phrase: string; term: string | null; silent: boolean }> {
  const askedWords = new Set([...tokenize(asked), ...nameWords(asked)]);
  const saidWords = new Set([...tokenize(conversation), ...nameWords(conversation)]);
  const needs = question.needs
    .map((n) => ({ phrase: plain(n.phrase).slice(0, 200), term: n.term }))
    .map((n) => ({ ...n, silent: !nameWords(n.phrase).some((w) => askedWords.has(w)) && !holds(asked, n.phrase) }))
    .filter((n) => !n.silent || (nameWords(n.phrase).length > 0 && (nameWords(n.phrase).every((w) => saidWords.has(w)) || holds(conversation, n.phrase))));
  if (needs.length > 0 || question.kind !== 'definition') return needs;
  return askedNames(asked).map((name) => ({ phrase: plain(name).slice(0, 200), term: null, silent: false }));
}

/** "It" and "their" stand for the term the model chose, when the conversation or the question names it. */
function standsFor(chosen: MatchedItem | null, asked: string, conversation: string): MatchedItem[] {
  return chosen && [conversation, asked].some((text) => matchWords(text, [chosen.concept]).length > 0) ? [chosen] : [];
}

/**
 * A question about meaning. Only a whole name counts (name, display name,
 * other name, plural): a term the business model does not hold is never
 * explained with another one. For a word that is no name, the term the model
 * took it for is given apart, as the closest one: it can be the same thing in
 * another language, or the wrong thing, and code cannot tell which.
 */
function matchDefinition(question: Needed, asked: string, conversation: string, concepts: readonly ConceptTerm[]): MatchResult {
  const phrases = phrasesOf(question, asked, conversation);
  const byWords = matchWords(asked, concepts);
  const items = new Map<string, MatchedItem>();
  const keep = (item: MatchedItem) => void (items.has(itemKey(item)) || items.set(itemKey(item), item));
  const closest = new Map<string, MatchedItem>();
  const unmatched = new Set<string>();
  const related = new Map<string, MatchedItem>();
  if (phrases.length === 0) byWords.forEach(keep);

  const found = phrases.map(({ phrase, term, silent }) => {
    const chosen = listed(term, concepts);
    if (isPronoun(phrase)) return { phrase, silent: true, chosen: null, items: standsFor(chosen, asked, conversation) };
    return { phrase, silent, chosen, items: namedExactly(phrase, concepts) };
  });
  const named = new Set([...byWords, ...found.flatMap((f) => f.items).filter((i) => !i.attribute)].map((i) => i.concept.key));
  for (const f of found) {
    narrowed(f.items, named).forEach(keep);
    if (f.items.length > 0 || f.silent) continue;
    if (f.chosen) closest.set(f.phrase, f.chosen);
    else {
      unmatched.add(f.phrase);
      for (const item of matchPhrase(f.phrase, concepts)) related.set(itemKey(item), item);
    }
  }
  return {
    items: [...items.values()],
    unmatched: [...unmatched],
    closest: [...closest].map(([phrase, item]) => ({ phrase, item })),
    related: [...related.values()].filter((i) => !items.has(itemKey(i))),
  };
}

/**
 * The things a question needs, found in the business model.
 *
 * For a data question a phrase names a term by its words, and the term the
 * model chose for the person's words is taken too, as the coverage check does
 * with `mappedTo`: the answer is a refusal either way.
 */
export function matchNeeds(question: Needed, asked: string, conversation: string, concepts: readonly ConceptTerm[]): MatchResult {
  if (question.kind === 'definition') return matchDefinition(question, asked, conversation, concepts);
  const found = phrasesOf(question, asked, conversation).map(({ phrase, term, silent }) => {
    const chosen = listed(term, concepts);
    if (isPronoun(phrase)) return { phrase, items: standsFor(chosen, asked, conversation), silent: true };
    const byWords = matchPhrase(phrase, concepts);
    if (byWords.length > 0) return { phrase, items: byWords, silent };
    // "suppliers in the north" is about suppliers. "How many" alone names nothing
    const nothing = tokenize(phrase).length > 0 && words(phrase).length === 0 && !isBeyondAscii(phrase);
    return { phrase, items: chosen ? [chosen] : matchWords(phrase, concepts), silent: silent || nothing };
  });
  const byWords = matchWords(asked, concepts);
  const named = new Set([...byWords.map((i) => i.concept.key), ...found.flatMap((f) => f.items.filter((i) => !i.attribute).map((i) => i.concept.key))]);

  const items = new Map<string, MatchedItem>();
  const keep = (item: MatchedItem) => {
    if (!items.has(itemKey(item))) items.set(itemKey(item), item);
  };
  for (const f of found) narrowed(f.items, named).forEach(keep);
  // A refusal names every missing item, also one the model left out
  const have = new Set([...items.values()].map((i) => i.concept.key));
  byWords.filter((i) => i.attribute || !have.has(i.concept.key)).forEach(keep);
  const unmatched = found.filter((f) => f.items.length === 0 && !f.silent && !namesOnlyCalculation(f.phrase)).map((f) => f.phrase);
  return { items: [...items.values()], unmatched: [...new Set(unmatched)], closest: [], related: [] };
}
