import type { ConceptDocument, RelationshipDocument } from './business.types';
import { classifyRelationship, knectaAnnotations } from './business-validator';

/** The concepts of the business model by name: at least those that play a role in the relationship. */
export type ConceptDocuments = ReadonlyMap<string, ConceptDocument>;

/**
 * What a person reads for an item of a business model (BF.7, #1234), the same
 * in the list of data gaps and in an answer: "Supplier" for a concept,
 * "Supplier · Risk level" for an attribute, "Supplier signs Contract" for a
 * relationship. Without `relationship` it is the title of the concept.
 */
export function businessItemTitle(concept: ConceptDocument, relationship: RelationshipDocument | null, documents: ConceptDocuments): string {
  const title = titleOf(concept);
  if (!relationship) return title;
  if (classifyRelationship(relationship, documents) === 'link') return sentenceOf(concept, relationship, documents);
  return `${title} · ${attributeTitle(concept, relationship, documents)}`;
}

const titleOf = (concept: ConceptDocument): string => knectaAnnotations(concept).displayName ?? concept.name;

/** As an answer names it (`data-agent/agent/business-only/terms.ts`): a value type two attributes of the concept use names neither. */
function attributeTitle(concept: ConceptDocument, rel: RelationshipDocument, documents: ConceptDocuments): string {
  const own = knectaAnnotations(rel).displayName;
  if (own) return own;
  const value = rel.roles?.[0]?.concept;
  const document = value ? documents.get(value) : undefined;
  const ofType = document && knectaAnnotations(document).displayName;
  const uses = ofType ? (concept.relationships ?? []).filter((r) => r.roles?.[0]?.concept === value && classifyRelationship(r, documents) !== 'link').length : 0;
  return ofType && uses < 2 ? ofType : humanize(rel.name);
}

/** "has_risk_level" as "Risk level" */
function humanize(name: string): string {
  const words = name
    .replace(/[_-]+/g, ' ')
    .replace(/([a-z0-9])([A-Z])/g, '$1 $2')
    .replace(/\s+/g, ' ')
    .trim()
    .toLowerCase()
    .replace(/^has (?=\S)/, '');
  return words.charAt(0).toUpperCase() + words.slice(1);
}

/** "Supplier is rated by Risk assessment" */
function sentenceOf(concept: ConceptDocument, rel: RelationshipDocument, documents: ConceptDocuments): string {
  const named = (name: string): string => {
    const document = name === concept.name ? concept : documents.get(name);
    return document ? titleOf(document) : name;
  };
  const written = rel.verbalizes?.[0]?.replace(/\{([^}:]+)(?::[^}]+)?\}/g, (_all, name: string) => named(name)).replace(/\s+/g, ' ').trim();
  if (written) return written;
  const verb = (knectaAnnotations(rel).displayName ?? humanize(rel.name)).toLowerCase();
  return [titleOf(concept), verb, ...(rel.roles ?? []).map((r) => named(r.concept))].join(' ');
}
