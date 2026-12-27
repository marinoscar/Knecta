/** The answers written in code (BF.5, #1232). Pure; nothing here is logged. */
import type { CannotAnswerArtifact, GapItem } from '../types';
import type { FollowUp } from '../suggestions/follow-ups';
import { MAX_DEFINITION_CHARS, NO_DATA_YET, NO_MATCHING_DATA } from '../utils/concept-coverage';
import { definitionQuestion } from '../../../ontologies/suggestions/definition-questions';
import { itemDefinition, itemKey, itemTitle, type MatchedItem, type MatchResult } from './match';
import { clip } from './prompts';
import type { BusinessTerms } from './terms';

export interface CodeAnswer {
  text: string;
  cannotAnswer?: CannotAnswerArtifact;
  /** Of a refusal: what the question needs that has no data (BF.6). */
  dataGaps?: GapItem[];
}

export const MAX_BUSINESS_FOLLOW_UPS = 2;
const LISTED_TERMS = 10;
const LISTED_PHRASES = 5;

export const SOURCE_LINE = 'Source: the business model of this ontology. No data was queried.';
export const BY_WORDS_CAVEAT = 'The question was matched to the business model by its words only, because the AI model did not give a usable reply.';
export const DEFINITIONS_CAVEAT = 'The definitions are shown as the business model has them, because the AI model did not write an explanation.';

export const CONVERSATIONAL_ANSWER =
  'This ontology has a business model and no data yet. You can ask me what a term means and how terms relate to each other.';

function joined(names: string[]): string {
  return names.length < 2 ? (names[0] ?? '') : `${names.slice(0, -1).join(', ')} and ${names[names.length - 1]}`;
}

const quoted = (phrases: string[]): string => joined(phrases.slice(0, LISTED_PHRASES).map((p) => `"${p}"`));

/** "**Supplier** (business model): …", one line per item, for a refusal and when no model wrote the explanation. */
export function definitionLines(items: readonly MatchedItem[]): string {
  return items
    .map((i) => {
      const definition = itemDefinition(i);
      return `- **${itemTitle(i)}** (business model): ${definition ? clip(definition, MAX_DEFINITION_CHARS) : 'no definition is recorded.'}`;
    })
    .join('\n');
}

/** What the business model does not hold, never explained with another term. */
export function notDefined(phrases: string[]): string {
  return phrases.length === 0 ? '' : `The business model does not define ${quoted(phrases)}.`;
}

/** A word that is no name of the business model, with the term the model took it for. */
export function closestLines(closest: MatchResult['closest']): string {
  return closest
    .map(({ phrase, item }) => `The business model has no term called "${phrase}". The closest term it has:\n\n${definitionLines([item])}`)
    .join('\n\n');
}

/** Names only, after "does not define": terms that hold the word, never their definitions. */
export function relatedLine(related: readonly MatchedItem[]): string {
  return related.length === 0 ? '' : `Terms with a similar name: ${related.slice(0, LISTED_PHRASES).map(itemTitle).join(', ')}.`;
}

function termsLine(terms: BusinessTerms): string {
  if (terms.concepts.length === 0) return 'The business model of this ontology has no terms yet.';
  const titles = terms.concepts.slice(0, LISTED_TERMS).map((c) => c.title);
  const all = !terms.more && terms.concepts.length <= LISTED_TERMS;
  return all ? `It defines ${joined(titles)}.` : `Some of the terms it defines: ${titles.join(', ')}.`;
}

/** The refusal of a data question: every item it needs, by name and definition. */
export function noDataAnswer(match: MatchResult, terms: BusinessTerms): CodeAnswer {
  if (match.items.length === 0) return noMatchAnswer(match.unmatched, terms);
  const titles = match.items.map(itemTitle);
  const dataGaps = match.items.map((i): GapItem => {
    const definition = itemDefinition(i);
    return { kind: i.attribute ? 'attribute' : 'concept', name: itemKey(i), displayName: itemTitle(i), definition: definition ? clip(definition, MAX_DEFINITION_CHARS) : null };
  });
  const it = titles.length === 1 ? 'it' : 'them';
  const text = [
    [`The business model defines ${joined(titles)}, but no data is mapped to ${it}.`, notDefined(match.unmatched), 'No query was run.'].filter(Boolean).join(' '),
    definitionLines(match.items),
  ].join('\n\n');
  return {
    text,
    cannotAnswer: {
      reason: NO_DATA_YET,
      detail: 'The business model defines what the question needs, but no data is mapped to it.',
      missingConcepts: [...titles, ...match.unmatched],
      concepts: dataGaps.map(({ name, displayName, definition }) => ({ name, displayName, definition })),
    },
    dataGaps,
  };
}

/** Nothing the question names is in the business model. */
export function noMatchAnswer(phrases: string[], terms: BusinessTerms, related: readonly MatchedItem[] = []): CodeAnswer {
  const first = notDefined(phrases) || 'I found no term of the business model in this question.';
  return {
    text: `${first} No data is mapped to this ontology and no query was run.\n\n${[relatedLine(related), termsLine(terms)].filter(Boolean).join('\n\n')}`,
    cannotAnswer: {
      reason: NO_MATCHING_DATA,
      detail: 'The business model of the ontology does not define what the question needs.',
      missingConcepts: [...phrases],
    },
  };
}

/** "What does this business model hold?" */
export function overviewAnswer(terms: BusinessTerms): CodeAnswer {
  if (terms.concepts.length === 0) return { text: `${termsLine(terms)} No data is mapped to it.` };
  const shown = terms.concepts.slice(0, LISTED_TERMS);
  const intro =
    terms.more || terms.concepts.length > shown.length ? 'These are some of the terms of the business model:' : 'These are the terms of the business model:';
  return { text: `${intro}\n\n${definitionLines(shown.map((concept) => ({ concept })))}\n\n${SOURCE_LINE}` };
}

/** Definition questions about other terms: those linked to the answer's first, then the next of the list. Never one just defined. */
export function definitionFollowUps(items: readonly MatchedItem[], terms: BusinessTerms): FollowUp[] {
  const answered = new Set(items.map((i) => i.concept.key));
  const linked = new Set(items.flatMap((i) => i.concept.links.flatMap((l) => l.concepts)));
  const others = terms.concepts.filter((c) => c.definition && !answered.has(c.key));
  return [...others.filter((c) => linked.has(c.key)), ...others.filter((c) => !linked.has(c.key))]
    .slice(0, MAX_BUSINESS_FOLLOW_UPS)
    .map((c) => ({ text: definitionQuestion(c.title), kind: 'detail' }));
}
