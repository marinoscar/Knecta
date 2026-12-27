/**
 * The elements of one version of a business layer, by concept (#1176): its
 * definition, its mapping and its relationships are elements of their own in
 * the history, and one thing to a person. Pure.
 */
import type { HistoryElement } from '../../../services/changeHistory';

export interface VersionConcept {
  /** Of the concept, also when only a part of it changed. */
  lineageId: string;
  /** The concept or the ontology's own properties; null when only parts of the concept changed. */
  own: HistoryElement | null;
  mapping: HistoryElement | null;
  relationships: HistoryElement[];
}

/** In the order of the version, which has the changed elements first. */
export function versionConcepts(items: readonly HistoryElement[]): VersionConcept[] {
  const concepts = new Map<string, VersionConcept>();
  for (const item of items) {
    const lineageId = item.kind === 'mapping' || item.kind === 'concept_relationship' ? (item.parentLineageId ?? item.lineageId) : item.lineageId;
    const concept = concepts.get(lineageId) ?? { lineageId, own: null, mapping: null, relationships: [] };
    concepts.set(lineageId, concept);
    if (item.kind === 'mapping') concept.mapping = item;
    else if (item.kind === 'concept_relationship') concept.relationships.push(item);
    else concept.own = item;
  }
  return [...concepts.values()];
}

/** Its name, where the version tells it: a relationship alone does not name its concept. */
export const conceptName = ({ own, mapping }: VersionConcept): string | null => own?.key ?? mapping?.key ?? null;

/** The sentence of a relationship, as it was last. */
export function sentencePattern({ before, after }: HistoryElement): string | null {
  const sentences = (after?.fragment ?? before?.fragment)?.verbalizes;
  return Array.isArray(sentences) && typeof sentences[0] === 'string' ? sentences[0] : null;
}
