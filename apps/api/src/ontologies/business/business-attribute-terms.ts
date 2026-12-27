/**
 * What the attributes and links of a concept are called (#1233), for matching
 * the words of a question. Pure.
 */
import { questionTerms } from '../grounding/lexical';
import { conceptDisplayName } from './business-compose';
import type { StoredConcept } from './business-ontology-read.service';
import type { ConceptDocument, RelationshipDocument } from './business.types';
import { classifyRelationship, knectaAnnotations } from './business-validator';
import { deriveStatus, type MappingStatus } from './mapping-status';

export interface AttributeNames {
  /** `Concept.relationship` */
  key: string;
  kind: 'attribute' | 'relationship';
  /** "Risk level" */
  title: string;
  /** Of a link only: "Supplier holds Contract". */
  sentence?: string;
  definition: string | null;
  /** Everything it is called: display name, name in words, other names. */
  names: string[];
  /** Null for a calculated one, which takes no status. */
  status: MappingStatus | null;
}

export interface ConceptAttributes {
  key: string;
  title: string;
  names: string[];
  attributes: AttributeNames[];
}

const text = (value: string | null | undefined): string | null => value?.replace(/\s+/g, ' ').trim() || null;
const unique = (names: Array<string | null | undefined>): string[] => [...new Set(names.filter((n): n is string => !!n?.trim()))];

/** "has_end_date" -> "End date" */
function inWords(name: string): string {
  const words = name
    .replace(/[_-]+/g, ' ')
    .replace(/([a-z0-9])([A-Z])/g, '$1 $2')
    .replace(/\s+/g, ' ')
    .trim()
    .toLowerCase()
    .replace(/^has (?=\S)/, '');
  return words.charAt(0).toUpperCase() + words.slice(1);
}

/** "Supplier holds Contract": the first sentence of the link with the titles of its concepts, else concept, verb and the others. */
function sentenceOf(concept: ConceptDocument, rel: RelationshipDocument, documents: ReadonlyMap<string, ConceptDocument>): string {
  const titleOf = (name: string): string => {
    const doc = name === concept.name ? concept : documents.get(name);
    return doc ? conceptDisplayName(doc) : name;
  };
  const written = text(rel.verbalizes?.[0]?.replace(/\{([^}:]+)(?::[^}]+)?\}/g, (_all, name: string) => titleOf(name)));
  if (written) return written;
  const verb = (knectaAnnotations(rel).displayName ?? inWords(rel.name)).toLowerCase();
  return [titleOf(concept.name), verb, ...(rel.roles ?? []).map((r) => titleOf(r.concept))].join(' ');
}

/** The content words of a text as the database looks for them: `category` also has to find `categories`. */
export function attributeWords(value: string): string[] {
  return [...questionTerms(value).tokens].map((w) => (w.length > 4 && w.endsWith('y') ? w.slice(0, -1) : w)).slice(0, 50);
}

/** `documents`: the concepts that play a role; `shared`: value types more than one relationship uses, whose name is not an attribute's. */
export function conceptTerms(
  concept: StoredConcept,
  documents: ReadonlyMap<string, ConceptDocument>,
  shared: ReadonlySet<string>,
): ConceptAttributes {
  const doc = concept.document;
  // Whether a relationship is mapped at all does not depend on the semantic model
  const status = new Map(deriveStatus(doc, concept.mapping, null).relationships.map((r) => [r.name, r.status]));
  const title = conceptDisplayName(doc);
  return {
    key: concept.name,
    title,
    names: unique([title, concept.name, ...knectaAnnotations(doc).synonyms]),
    attributes: (doc.relationships ?? []).map((rel) => {
      const link = classifyRelationship(rel, documents) === 'link';
      const role = rel.roles?.[0]?.concept;
      const valueType = !link && role && !shared.has(role) ? documents.get(role) : undefined;
      const own = knectaAnnotations(rel);
      const ofType = valueType ? knectaAnnotations(valueType) : null;
      const name = inWords(rel.name);
      const called = text(own.displayName) ?? text(ofType?.displayName) ?? name;
      return {
        key: `${concept.name}.${rel.name}`,
        kind: link ? ('relationship' as const) : ('attribute' as const),
        title: called,
        ...(link ? { sentence: sentenceOf(doc, rel, documents) } : {}),
        definition: text(rel.description) ?? text(valueType?.description),
        names: unique([called, name, ...own.synonyms, ...(ofType?.synonyms ?? [])]),
        status: status.get(rel.name) ?? null,
      };
    }),
  };
}
