/**
 * Matching of a question to the business model in code (BF.5, #1232), with
 * the word rules of the concept coverage check and of grounding.
 */
import { GENERIC_WORDS, namesOnlyCalculation, phraseMatchesTerm } from '../utils/concept-coverage';
import { type QuestionTerms, questionTerms, scoreTerms, tokenize } from '../../../ontologies/grounding/lexical';
import {
  askedNames,
  contentWords,
  countedThing,
  hasCountingWord,
  holds,
  isBeyondAscii,
  isName,
  isNameWithin,
  isPronoun,
  keyWords,
  nameWords,
  nounOf,
  withoutCounts,
  withoutSpent,
} from './names';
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

/**
 * A question or a phrase, read for one name at a time. A word that counts
 * ("number of contracts") is read only for a name that counts too ("Number of
 * contracts"), never for "Contract number".
 */
class Said {
  private readonly nouns: string[][];
  private readonly read = new Map<string, string>();

  constructor(
    readonly text: string,
    private readonly concepts: readonly ConceptTerm[],
    /** The question a phrase is from, and what was said before it. */
    private readonly asked?: Said,
    private readonly conversation = '',
  ) {
    this.nouns = concepts.flatMap((c) => c.names.map(nounOf));
  }

  /** A phrase of this question. */
  phrase(text: string, conversation: string): Said {
    return new Said(text, this.concepts, this, conversation);
  }

  for(name: string): string {
    // Names without a counting word are all read the same way
    const key = hasCountingWord(name) ? name : '';
    let text = this.read.get(key);
    if (text === undefined) this.read.set(key, (text = this.readFor(key)));
    return text;
  }

  private readFor(name: string): string {
    const thing = countedThing(name);
    const nouns = thing.length > 0 ? [...this.nouns, thing] : this.nouns;
    if (withoutCounts(name, nouns) !== name) return this.text;
    const phrase = withoutCounts(this.text, nouns, name);
    const counted = this.asked?.for(name);
    return !this.asked || !counted || counted === this.asked.text ? phrase : withoutSpent(phrase, this.asked.text, `${counted} ${this.conversation}`);
  }

  /** True when the phrase is only a word that counts something else of the question. */
  get isSpent(): boolean {
    return this.for('') === '';
  }

  /** True when the words count what the name is about, and are not the name. */
  counts(name: string): boolean {
    return this.for(name) !== this.text;
  }
}

export const itemKey = (item: MatchedItem): string => item.attribute?.key ?? item.concept.key;
export const itemTitle = (item: MatchedItem): string =>
  item.attribute ? `${item.concept.title} · ${item.attribute.title}` : item.concept.title;
export const itemDefinition = (item: MatchedItem): string | null => (item.attribute ?? item.concept).definition;

/**
 * 0: the phrase does not name it. 2: with a part of its name. 3: exactly. 4:
 * exactly, with its concept ("contract end date").
 */
function strengthOf(phrase: string, name: string): number {
  if (isName(phrase, [name])) return 3;
  const content = contentWords(phrase);
  if (content.length === 0) return 0;
  const said = new Set(nameWords(phrase));
  const key = keyWords(name);
  if (content.every((w) => key.includes(w)) && key.every((w) => said.has(w))) return 3;
  // "value" names "Total value", though the word alone is a generic one
  const thing = countedThing(name);
  return phraseMatchesTerm(phrase, name) || (thing.length === content.length && thing.every((w) => content.includes(w))) ? 2 : 0;
}

const strength = (said: Said, names: string[]): number => Math.max(0, ...names.map((n) => strengthOf(said.for(n), n)));

/** An attribute is named only with a word its name has beyond the concept's: "contracts" is not "Contract number". */
function attributeStrength(said: Said, concept: ConceptTerm, attribute: AttributeTerm): number {
  const strengths = attribute.names.map((name) => {
    const phrase = said.for(name);
    if (isName(phrase, concept.names)) return 0;
    if (isNameWithin(phrase, [name], concept.names)) return 4;
    const all = new Set(nameWords(phrase));
    const content = contentWords(phrase);
    const key = keyWords(name);
    const withConcept = concept.names.some((n) => {
      const c = keyWords(n);
      const own = key.filter((w) => !c.includes(w));
      return own.length > 0 && own.every((w) => all.has(w)) && c.some((w) => all.has(w)) && content.every((w) => c.includes(w) || own.includes(w));
    });
    if (withConcept) return 4;
    const strength = strengthOf(phrase, name);
    const onlyConcept = concept.names.some((n) => {
      const c = keyWords(n);
      return content.every((w) => c.includes(w)) && !key.some((w) => !c.includes(w) && all.has(w));
    });
    return strength < 3 && onlyConcept ? 0 : strength;
  });
  return Math.max(0, ...strengths);
}

/** What one phrase names, best matches only. */
function matchPhrase(phrase: Said, concepts: readonly ConceptTerm[]): MatchedItem[] {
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
function namedExactly(phrase: Said, concepts: readonly ConceptTerm[]): MatchedItem[] {
  // "Number of contracts" is no name of Contract, nor of its number
  const names = (all: string[]) => all.filter((n) => !phrase.counts(n));
  const called = concepts.filter((c) => isName(phrase.text, names(c.names))).map((concept): MatchedItem => ({ concept }));
  if (called.length > 0) return called;
  const parts = concepts.flatMap((concept) =>
    [...concept.attributes, ...concept.links.map(({ key, sentence, definition, names }) => ({ key, title: names[0], definition: definition ?? sentence, names }))].map(
      (attribute) => ({ concept, attribute }),
    ),
  );
  const within = parts.filter((p) => isNameWithin(phrase.text, names(p.attribute.names), p.concept.names));
  return within.length > 0 ? within : parts.filter((p) => isName(phrase.text, names(p.attribute.names)));
}

/** The term the model chose, or its concept when the phrase only counts: "number of contracts" is not "Contract number". */
function chosenFor(phrase: Said, term: string | null, concepts: readonly ConceptTerm[]): MatchedItem | null {
  const item = listed(term, concepts);
  const names = item?.attribute?.names.filter(hasCountingWord) ?? [];
  return item && names.length > 0 && names.every((n) => phrase.counts(n)) ? { concept: item.concept } : item;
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
  const said = new Said(question, concepts);
  const read = new Map<string, { terms: QuestionTerms; words: Set<string> }>();
  const readingOf = (text: string) => {
    if (!read.has(text)) read.set(text, { terms: questionTerms(text), words: new Set(nameWords(text)) });
    return read.get(text)!;
  };
  const full = (names: string[]) =>
    names.some((name) => {
      const text = said.for(name);
      const reading = readingOf(text);
      const scored = words(name).some((w) => !GENERIC_WORDS.has(w)) && scoreTerms(reading.terms, [name]) >= 2 && keyWords(name).every((w) => reading.words.has(w));
      return scored || (isBeyondAscii(name) && holds(text, name));
    });
  const named = new Set(concepts.filter((c) => full(c.names)).map((c) => c.key));
  const attributes = concepts.flatMap((concept) => concept.attributes.filter((a) => full(a.names.filter((n) => !isName(n, concept.names)))).map((attribute) => ({ concept, attribute })));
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
    const said = new Said(phrase, concepts);
    const chosen = chosenFor(said, term, concepts);
    if (isPronoun(phrase)) return { phrase, said, silent: true, chosen: null, items: standsFor(chosen, asked, conversation) };
    return { phrase, said, silent, chosen, items: namedExactly(said, concepts) };
  });
  const named = new Set([...byWords, ...found.flatMap((f) => f.items).filter((i) => !i.attribute)].map((i) => i.concept.key));
  for (const f of found) {
    narrowed(f.items, named).forEach(keep);
    if (f.items.length > 0 || f.silent) continue;
    if (f.chosen) closest.set(f.phrase, f.chosen);
    else {
      unmatched.add(f.phrase);
      for (const item of matchPhrase(f.said, concepts)) related.set(itemKey(item), item);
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
  const saidByPerson = new Said(asked, concepts);
  const found = phrasesOf(question, asked, conversation).map(({ phrase, term, silent }) => {
    const said = saidByPerson.phrase(phrase, conversation);
    const chosen = chosenFor(said, term, concepts);
    if (isPronoun(phrase)) return { phrase, items: standsFor(chosen, asked, conversation), silent: true };
    const byWords = matchPhrase(said, concepts);
    if (byWords.length > 0) return { phrase, items: byWords, silent };
    // "suppliers in the north" is about suppliers. "How many" alone names nothing
    const nothing = said.isSpent || (tokenize(phrase).length > 0 && words(phrase).length === 0 && !isBeyondAscii(phrase));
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
