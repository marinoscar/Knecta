/**
 * The terms an answer may use (BF.5, #1232): concepts of the business model
 * with their attributes and links, read through the business read services.
 * The whole layer is never read: a small one fits; of a large one the existing
 * business search picks the concepts that match the question.
 */
import type { BusinessOntologyReadService, StoredConcept } from '../../../ontologies/business/business-ontology-read.service';
import type { BusinessSearchService } from '../../../ontologies/business/business-search.service';
import type { RelationshipDocument } from '../../../ontologies/business/business.types';
import { classifyRelationship, knectaAnnotations } from '../../../ontologies/business/business-validator';
import { plain } from './plain';
import { DEFINITION_CANDIDATES } from '../../../ontologies/suggestions/definition-questions';

export type BusinessReads = Pick<BusinessOntologyReadService, 'listConcepts' | 'loadStoredConcepts'>;
export type BusinessSearch = Pick<BusinessSearchService, 'search'>;

/** Concepts given to a model call, and read for matching, at most. */
export const MAX_TERMS = 20;
/** Results asked from the business search; several can belong to one concept. */
const SEARCH_RESULTS = 50;
/** Longest text searched for: a pasted document is not a list of terms. */
const MAX_SEARCH_CHARS = 2000;

export interface AttributeTerm {
  /** `Concept.relationship` */
  key: string;
  title: string;
  definition: string | null;
  /** Everything it is called: display name, other names, name of the relationship. */
  names: string[];
}

export interface LinkTerm {
  key: string;
  /** "Supplier signs Contract" */
  sentence: string;
  definition: string | null;
  /** The other concepts, by name. */
  concepts: string[];
  names: string[];
}

export interface ConceptTerm {
  key: string;
  title: string;
  definition: string | null;
  names: string[];
  attributes: AttributeTerm[];
  links: LinkTerm[];
}

export interface BusinessTerms {
  /** At most `MAX_TERMS`, those that match the question first. */
  concepts: ConceptTerm[];
  /** True when the business model has more concepts than were read. */
  more: boolean;
}

/** "has_end_date" → "End date" */
export function humanize(name: string): string {
  const text = name
    .replace(/[_-]+/g, ' ')
    .replace(/([a-z0-9])([A-Z])/g, '$1 $2')
    .replace(/\s+/g, ' ')
    .trim()
    .toLowerCase()
    .replace(/^has (?=\S)/, '');
  return text.charAt(0).toUpperCase() + text.slice(1);
}

const text = (value: string | null | undefined): string | null => (value ? plain(value) || null : null);
const unique = (names: Array<string | null | undefined>): string[] => [...new Set(names.filter((n): n is string => !!n?.trim()))];
/** Names as an answer and a prompt show them. */
const shown = (names: Array<string | null | undefined>): string[] => unique(names.map((n) => n && plain(n)));

const titleOf = (c: StoredConcept): string => plain(knectaAnnotations(c.document).displayName ?? '') || c.name;

function attributeTerm(concept: StoredConcept, rel: RelationshipDocument, value: StoredConcept | undefined, shared: boolean): AttributeTerm {
  const own = knectaAnnotations(rel);
  const type = value ? knectaAnnotations(value.document) : null;
  // A value type two attributes of the concept use names neither of them
  const title = text(own.displayName) ?? (shared ? null : text(type?.displayName)) ?? humanize(rel.name);
  return {
    key: `${concept.name}.${rel.name}`,
    title,
    definition: text(rel.description) ?? text(value?.document.description),
    names: shown([title, humanize(rel.name), ...own.synonyms, ...(shared ? [] : (type?.synonyms ?? []))]),
  };
}

function linkTerm(concept: StoredConcept, rel: RelationshipDocument, titles: ReadonlyMap<string, string>): LinkTerm {
  const own = knectaAnnotations(rel);
  const title = text(own.displayName) ?? humanize(rel.name);
  const sentence = text(rel.verbalizes?.[0]?.replace(/\{([^}:]+)(?::[^}]+)?\}/g, (_all, name: string) => titles.get(name) ?? name));
  return {
    key: `${concept.name}.${rel.name}`,
    sentence: sentence ?? `${titles.get(concept.name)} ${title.toLowerCase()}`,
    definition: text(rel.description),
    concepts: (rel.roles ?? []).map((r) => r.concept),
    names: shown([title, humanize(rel.name), ...own.synonyms]),
  };
}

/** The named concepts that exist, as terms, in the order of the names. */
export async function readTerms(reads: BusinessReads, ontologyId: string, names: readonly string[]): Promise<ConceptTerm[]> {
  if (names.length === 0) return [];
  const stored = new Map((await reads.loadStoredConcepts(ontologyId, names)).map((c) => [c.name, c]));
  const roles = unique([...stored.values()].flatMap((c) => (c.document.relationships ?? []).flatMap((r) => (r.roles ?? []).map((role) => role.concept))));
  const others = await reads.loadStoredConcepts(ontologyId, roles.filter((n) => !stored.has(n)));
  const byName = new Map([...stored.values(), ...others].map((c) => [c.name, c]));
  const types = new Map([...byName.values()].map((c) => [c.name, c.document.type]));
  const titles = new Map([...byName.values()].map((c) => [c.name, titleOf(c)]));
  return names.flatMap((name) => {
    const concept = stored.get(name);
    if (!concept) return [];
    const relationships = concept.document.relationships ?? [];
    const isLink = (r: RelationshipDocument) => classifyRelationship(r, types) === 'link';
    const uses = (value: string | undefined) => relationships.filter((r) => !isLink(r) && r.roles?.[0]?.concept === value).length;
    const title = titleOf(concept);
    return [
      {
        key: concept.name,
        title,
        definition: text(concept.document.description),
        names: shown([title, concept.name, ...knectaAnnotations(concept.document).synonyms]),
        attributes: relationships.filter((r) => !isLink(r)).map((r) => {
          const value = r.roles?.[0]?.concept;
          return attributeTerm(concept, r, value ? byName.get(value) : undefined, !!value && uses(value) > 1);
        }),
        links: relationships.filter(isLink).map((r) => linkTerm(concept, r, titles)),
      },
    ];
  });
}

/**
 * Names of the concepts the existing business search finds, best first. By
 * words only (names, other names, definitions, links): an answer makes at most
 * two model calls, so the search makes no embedding call.
 */
export async function searchConcepts(search: BusinessSearch, ontologyId: string, q: string): Promise<string[]> {
  if (!q.trim()) return [];
  const { results } = await search.search(
    ontologyId,
    { q: q.slice(0, MAX_SEARCH_CHARS), types: ['concept', 'relationship'], limit: SEARCH_RESULTS },
    { vector: null, degraded: 'by_words' },
  );
  // An attribute is found by its value type: the concept that has it is the term
  return unique(results.map((r) => (r.conceptKind === 'value' ? (r.ownerConcept ?? r.key) : r.concept)));
}

/**
 * The terms for a question. At most `MAX_TERMS` entity concepts are all taken;
 * of more, those the business search finds, then the first of the layer.
 */
export async function termsFor(reads: BusinessReads, search: BusinessSearch, ontologyId: string, question: string): Promise<BusinessTerms> {
  const page = await reads.listConcepts(ontologyId, { offset: 0, limit: DEFINITION_CANDIDATES });
  const entities = page.concepts.filter((c) => c.type === 'EntityType').map((c) => c.name);
  const whole = page.total <= page.concepts.length && entities.length <= MAX_TERMS;
  const found = whole ? [] : await searchConcepts(search, ontologyId, question);
  const names = unique([...found, ...entities]).slice(0, MAX_TERMS);
  return { concepts: await readTerms(reads, ontologyId, names), more: !whole };
}
