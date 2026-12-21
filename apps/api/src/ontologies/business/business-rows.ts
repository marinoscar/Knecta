/**
 * Pure conversions between the Ossie document shapes and the database row
 * shapes of the business layer (epic #202, 4.2). Annotations are stored
 * whole, so unknown keys survive a round trip; `domain`, `display_name` and
 * `synonyms` are read-optimised copies taken from the `knecta:` annotations.
 *
 * Empty lists and null columns are left out of the documents written back,
 * so `extends: []` reads back as absent (the same meaning in Ossie).
 */
import {
  OSSIE_SPEC_VERSION,
  type Annotations,
  type BusinessModelRowData,
  type ConceptDocument,
  type ConceptMapping,
  type ConceptMappingRowData,
  type ConceptRowData,
  type DocumentReference,
  type MappingDocument,
  type Multiplicity,
  type MultiplicityRow,
  type OntologyDocument,
  type RelationshipDocument,
  type RelationshipRowData,
  type RoleDocument,
} from './business.types';
import { knectaAnnotations } from './business-validator';

const MULTIPLICITY_TO_ROW: Record<Multiplicity, MultiplicityRow> = {
  ManyToOne: 'many_to_one',
  OneToOne: 'one_to_one',
};
const MULTIPLICITY_FROM_ROW: Record<MultiplicityRow, Multiplicity> = {
  many_to_one: 'ManyToOne',
  one_to_one: 'OneToOne',
};

function clone<T>(v: T): T {
  return v === undefined ? v : (JSON.parse(JSON.stringify(v)) as T);
}

function list(v: string[] | undefined | null): string[] {
  return Array.isArray(v) ? [...v] : [];
}

function annotationsOrNull(a: Annotations | undefined | null): Annotations | null {
  return a && typeof a === 'object' && Object.keys(a).length > 0 ? clone(a) : null;
}

/** Copy into `out[key]` only when the list is non-empty. */
function putList<T extends object>(out: T, key: keyof T, v: string[] | null | undefined): void {
  if (Array.isArray(v) && v.length > 0) (out as Record<string, unknown>)[key as string] = [...v];
}

// ---------------------------------------------------------------------------
// Ontology root <-> ontology_business_models
// ---------------------------------------------------------------------------

export function ontologyToBusinessModelRow(doc: OntologyDocument): BusinessModelRowData {
  return {
    name: doc.name,
    description: doc.description ?? null,
    aiContext: doc.ai_context === undefined ? null : clone(doc.ai_context),
    prefixes: doc.prefixes && Object.keys(doc.prefixes).length > 0 ? { ...doc.prefixes } : null,
    requires: list(doc.requires),
    annotations: annotationsOrNull(doc.annotations),
    specVersion: OSSIE_SPEC_VERSION,
  };
}

/** The ontology document of a stored business model; concepts in the given order. */
export function businessModelRowToOntology(
  row: Pick<BusinessModelRowData, 'name' | 'description' | 'aiContext' | 'prefixes' | 'requires' | 'annotations'>,
  concepts: ConceptDocument[],
): OntologyDocument {
  const out = { version: OSSIE_SPEC_VERSION, name: row.name } as OntologyDocument;
  if (row.description !== null && row.description !== undefined) out.description = row.description;
  if (row.aiContext !== null && row.aiContext !== undefined) out.ai_context = clone(row.aiContext);
  if (row.prefixes && Object.keys(row.prefixes).length > 0) out.prefixes = { ...row.prefixes };
  putList(out, 'requires', row.requires);
  if (row.annotations && Object.keys(row.annotations).length > 0) out.annotations = clone(row.annotations);
  out.concepts = concepts;
  return out;
}

// ---------------------------------------------------------------------------
// Concept <-> ontology_concepts + ontology_concept_relationships
// ---------------------------------------------------------------------------

export function relationshipToRow(rel: RelationshipDocument, position: number): RelationshipRowData {
  return {
    name: rel.name,
    description: rel.description ?? null,
    roles: (rel.roles ?? []).map((r) => clone(r)),
    multiplicity: rel.multiplicity ? MULTIPLICITY_TO_ROW[rel.multiplicity] : null,
    verbalizes: list(rel.verbalizes),
    derivedBy: list(rel.derived_by),
    requires: list(rel.requires),
    iri: rel.iri ?? null,
    annotations: annotationsOrNull(rel.annotations),
    position,
  };
}

/** Row data of a concept and its relationships (positions follow the document order). */
export function conceptToRow(doc: ConceptDocument): { concept: ConceptRowData; relationships: RelationshipRowData[] } {
  const k = knectaAnnotations(doc);
  return {
    concept: {
      name: doc.name,
      type: doc.type === 'ValueType' ? 'value' : 'entity',
      description: doc.description ?? null,
      extends: list(doc.extends),
      identifyBy: list(doc.identify_by),
      derivedBy: list(doc.derived_by),
      requires: list(doc.requires),
      iri: doc.iri ?? null,
      annotations: annotationsOrNull(doc.annotations),
      domain: k.domain ?? null,
      displayName: k.displayName ?? null,
      synonyms: k.synonyms,
    },
    relationships: (doc.relationships ?? []).map((r, i) => relationshipToRow(r, i)),
  };
}

export function rowToRelationship(row: Omit<RelationshipRowData, 'position'> & { position?: number }): RelationshipDocument {
  const out = { name: row.name } as RelationshipDocument;
  if (row.description !== null && row.description !== undefined) out.description = row.description;
  const roles = Array.isArray(row.roles) ? (row.roles as RoleDocument[]) : [];
  if (roles.length > 0) out.roles = roles.map((r) => clone(r));
  if (row.multiplicity) out.multiplicity = MULTIPLICITY_FROM_ROW[row.multiplicity];
  putList(out, 'derived_by', row.derivedBy);
  putList(out, 'requires', row.requires);
  out.verbalizes = list(row.verbalizes);
  if (row.iri) out.iri = row.iri;
  if (row.annotations && Object.keys(row.annotations).length > 0) out.annotations = clone(row.annotations);
  return out;
}

/**
 * The Ossie concept of a stored concept and its relationships. Relationships
 * are ordered by `position`, then name. The `domain`/`display_name`/`synonyms`
 * columns are not read: the annotations are the source.
 */
export function rowToConcept(
  row: Omit<ConceptRowData, 'domain' | 'displayName' | 'synonyms'> & Partial<ConceptRowData>,
  relationships: Array<Omit<RelationshipRowData, 'position'> & { position?: number }> = [],
): ConceptDocument {
  const out = { name: row.name, type: row.type === 'value' ? 'ValueType' : 'EntityType' } as ConceptDocument;
  if (row.description !== null && row.description !== undefined) out.description = row.description;
  putList(out, 'extends', row.extends);
  putList(out, 'identify_by', row.identifyBy);
  putList(out, 'derived_by', row.derivedBy);
  putList(out, 'requires', row.requires);
  if (row.iri) out.iri = row.iri;
  if (row.annotations && Object.keys(row.annotations).length > 0) out.annotations = clone(row.annotations);
  if (relationships.length > 0) {
    out.relationships = [...relationships]
      .sort((a, b) => (a.position ?? 0) - (b.position ?? 0) || a.name.localeCompare(b.name))
      .map(rowToRelationship);
  }
  return out;
}

// ---------------------------------------------------------------------------
// Concept mapping <-> ontology_concept_mappings
// ---------------------------------------------------------------------------

export function conceptMappingToRow(cm: ConceptMapping): ConceptMappingRowData {
  return {
    objectMappings: clone(cm.object_mappings ?? []),
    linkMappings: clone(cm.link_mappings ?? []),
  };
}

export function rowToConceptMapping(conceptName: string, row: ConceptMappingRowData): ConceptMapping {
  const out: ConceptMapping = { concept: conceptName };
  if (Array.isArray(row.objectMappings) && row.objectMappings.length > 0) out.object_mappings = clone(row.objectMappings);
  if (Array.isArray(row.linkMappings) && row.linkMappings.length > 0) out.link_mappings = clone(row.linkMappings);
  return out;
}

/** A whole Ossie mapping document from stored concept mappings. */
export function buildMappingDocument(args: {
  name: string;
  description?: string;
  ontologyRef: DocumentReference;
  semanticModelRef: DocumentReference;
  conceptMappings: ConceptMapping[];
}): MappingDocument {
  const doc: MappingDocument = {
    version: OSSIE_SPEC_VERSION,
    name: args.name,
    ontology_ref: { ...args.ontologyRef },
    semantic_model_ref: { ...args.semanticModelRef },
    concept_mappings: args.conceptMappings,
  };
  if (args.description) doc.description = args.description;
  return doc;
}
