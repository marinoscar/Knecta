/**
 * Matching of a question to the business model in code (BF.5, #1232), with
 * the word rules of the concept coverage check and of grounding.
 */
import { GENERIC_WORDS, namesOnlyCalculation, phraseMatchesTerm } from '../utils/concept-coverage';
import { questionTerms, scoreTerms, tokenize } from '../../../ontologies/grounding/lexical';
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
  if (p.length === 0) return 0;
  if (names.some((n) => sameWords(p, words(n)))) return 3;
  return names.some((n) => phraseMatchesTerm(phrase, n)) ? 2 : 0;
}

function attributeStrength(phrase: string, concept: ConceptTerm, attribute: AttributeTerm): number {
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
  const full = (names: string[]) => scoreTerms(q, names.filter((n) => words(n).some((w) => !GENERIC_WORDS.has(w)))) >= 2;
  const named = new Set(concepts.filter((c) => full(c.names)).map((c) => c.key));
  const attributes = concepts.flatMap((concept) => concept.attributes.filter((a) => full(a.names)).map((attribute) => ({ concept, attribute })));
  return concepts.flatMap((concept): MatchedItem[] => [
    ...(named.has(concept.key) ? [{ concept }] : []),
    ...attributes.filter((a) => a.concept === concept && (named.has(concept.key) || attributes.length === 1)),
  ]);
}

/**
 * The things a question needs, found in the business model.
 *
 * A phrase that is in neither the question nor the conversation is ignored:
 * the model made it up; one of the conversation only counts when it is found. A
 * phrase names a term by its words. For a data question the term the model
 * chose for the user's words is taken too, as the coverage check does with
 * `mappedTo`: the answer is a refusal either way. For a definition it is not,
 * so a term the model does not hold is never explained with another one. "It"
 * and "their" have no words of their own: they stand for a term of the
 * conversation.
 */
export function matchNeeds(
  question: Pick<BusinessQuestion, 'kind' | 'needs'>,
  asked: string,
  conversation: string,
  concepts: readonly ConceptTerm[],
): MatchResult {
  const askedWords = new Set(tokenize(asked));
  const saidWords = new Set(tokenize(conversation));
  const needs = question.needs
    .map((n) => ({ phrase: n.phrase.replace(/\s+/g, ' ').trim().slice(0, 200), term: n.term }))
    .map((n) => ({ ...n, asked: tokenize(n.phrase).some((w) => askedWords.has(w)) }))
    .filter((n) => n.asked || (words(n.phrase).length > 0 && words(n.phrase).every((w) => saidWords.has(w))));
  const found = needs.map((need) => {
    const chosen = listed(need.term, concepts);
    if (words(need.phrase).length === 0) {
      const mentioned = chosen && (matchWords(conversation, [chosen.concept]).length > 0 || matchWords(asked, [chosen.concept]).length > 0);
      return { phrase: need.phrase, items: mentioned ? [chosen] : [], silent: true };
    }
    const byWords = matchPhrase(need.phrase, concepts);
    const silent = !need.asked;
    if (byWords.length > 0) return { phrase: need.phrase, items: byWords, silent };
    if (question.kind === 'definition') return { phrase: need.phrase, items: [], silent };
    // "suppliers in the north" is about suppliers
    return { phrase: need.phrase, items: chosen ? [chosen] : matchWords(need.phrase, concepts), silent };
  });
  const byWords = matchWords(asked, concepts);
  const named = new Set([...byWords.map((i) => i.concept.key), ...found.flatMap((f) => f.items.filter((i) => !i.attribute).map((i) => i.concept.key))]);

  const items = new Map<string, MatchedItem>();
  const keep = (item: MatchedItem) => {
    if (!items.has(itemKey(item))) items.set(itemKey(item), item);
  };
  for (const f of found) narrowed(f.items, named).forEach(keep);
  // A refusal names every missing item, also one the model left out
  if (question.kind !== 'definition' || needs.length === 0) {
    const have = new Set([...items.values()].map((i) => i.concept.key));
    byWords.filter((i) => i.attribute || !have.has(i.concept.key)).forEach(keep);
  }
  const unmatched = found
    .filter((f) => f.items.length === 0 && !f.silent && !namesOnlyCalculation(f.phrase))
    .map((f) => f.phrase);
  return { items: [...items.values()], unmatched: [...new Set(unmatched)] };
}
