/**
 * Types of the business layer of an ontology (epic #202, BO.3).
 *
 * The document types mirror the Apache Ossie ontology and mapping drafts,
 * `ontology/ontology.json` and `ontology/mapping.json` at commit
 * 5c13e62a31513dc7dd44e9b5e241878016a282b3 (specification version 0.3.0.dev0),
 * vendored unchanged in `./spec/`. Field names keep the Ossie snake_case so a
 * parsed YAML or JSON document is assignable as is.
 *
 * Knecta-only data lives in `annotations` under `knecta:` keys
 * (`KNECTA_ANNOTATION`); unknown annotation keys must be preserved.
 */

/** The Ossie draft Knecta reads and writes (`version` of both documents). */
export const OSSIE_SPEC_VERSION = '0.3.0.dev0';

/** Built-in value types every ontology includes implicitly. */
export const BUILT_IN_VALUE_TYPES = [
  'Boolean',
  'Date',
  'DateTime',
  'Decimal',
  'Float',
  'Integer',
  'String',
] as const;

/** The built-in root of all entity types. */
export const BUILT_IN_ENTITY_ROOT = 'Any';

/** Every built-in concept, referable by name without being declared. */
export const BUILT_IN_CONCEPTS: readonly string[] = [BUILT_IN_ENTITY_ROOT, ...BUILT_IN_VALUE_TYPES];

export type BuiltInValueType = (typeof BUILT_IN_VALUE_TYPES)[number];

export type ConceptType = 'EntityType' | 'ValueType';

export type Multiplicity = 'ManyToOne' | 'OneToOne';

/** Open key/value map. Values may be any JSON; unknown keys are preserved. */
export type Annotations = Record<string, unknown>;

/** Ossie `AIContext`: a string or an object with optional instructions, synonyms, examples. */
export type AIContext =
  | string
  | {
      instructions?: string;
      synonyms?: string[];
      examples?: string[];
      [key: string]: unknown;
    };

/** An additional role of a relationship (the first role is the owning concept). */
export interface RoleDocument {
  concept: string;
  name?: string;
  annotations?: Annotations;
}

/** A relationship, grouped under the concept that plays its first role. */
export interface RelationshipDocument {
  name: string;
  description?: string;
  roles?: RoleDocument[];
  multiplicity?: Multiplicity;
  derived_by?: string[];
  requires?: string[];
  /** Required: one or more sentence patterns with {Concept} or {Concept:role} placeholders. */
  verbalizes: string[];
  annotations?: Annotations;
  iri?: string;
}

/** Ossie `OntologyComponent`: one concept and the relationships it owns. */
export interface ConceptDocument {
  name: string;
  type: ConceptType;
  description?: string;
  extends?: string[];
  derived_by?: string[];
  identify_by?: string[];
  requires?: string[];
  relationships?: RelationshipDocument[];
  annotations?: Annotations;
  iri?: string;
}

/** The Ossie ontology document. */
export interface OntologyDocument {
  version?: string;
  name: string;
  description?: string;
  ai_context?: AIContext;
  requires?: string[];
  concepts: ConceptDocument[];
  /** Deprecated upstream; accepted on read, never written by Knecta. */
  ontology_mappings?: unknown[];
  annotations?: Annotations;
  prefixes?: Record<string, string>;
}

/** Maps to a relationship used to reference an entity type. */
export interface ReferentMapping {
  relationship: string;
  expression?: string;
  referent_mappings?: ReferentMapping[];
}

/** Finds objects of a concept: an expression, or referent mappings over identifying relationships. */
export interface ObjectMapping {
  concept?: string;
  referent_mappings?: ReferentMapping[];
  expression?: string;
}

/** Populates relationships of the mapped concept; a tree whose level is the arity. */
export interface LinkMapping {
  relationship?: string;
  object_mapping: ObjectMapping;
  children?: LinkMapping[];
}

/** How one concept and the relationships grouped under it are populated. */
export interface ConceptMapping {
  concept: string;
  object_mappings?: ObjectMapping[];
  link_mappings?: LinkMapping[];
}

export interface DocumentReference {
  name: string;
  iri?: string;
}

/** The standalone Ossie mapping document: one ontology, one semantic model. */
export interface MappingDocument {
  version: string;
  name: string;
  description?: string;
  ontology_ref: DocumentReference;
  semantic_model_ref: DocumentReference;
  concept_mappings: ConceptMapping[];
  nonportable_extensions?: unknown[];
}

// ---------------------------------------------------------------------------
// Knecta annotations (epic 4.3)
// ---------------------------------------------------------------------------

export const KNECTA_ANNOTATION = {
  domain: 'knecta:domain',
  /** The listed domains, in the annotations of the ontology document only (#1291). */
  domains: 'knecta:domains',
  displayName: 'knecta:display_name',
  synonyms: 'knecta:synonyms',
  preferredSource: 'knecta:preferred_source',
} as const;

/** The Knecta-only data read from a concept's (or relationship's) annotations. */
export interface KnectaAnnotations {
  domain?: string;
  displayName?: string;
  synonyms: string[];
  preferredSource?: string;
}

/** How the UI shows a relationship (epic 4.3). */
export type RelationshipKind = 'attribute' | 'flag' | 'link';

// ---------------------------------------------------------------------------
// Validation
// ---------------------------------------------------------------------------

export type ProblemCode =
  /** An import keeps the data a concept has (OSL.8). */
  | 'already_connected'
  | 'shape'
  | 'duplicate_name'
  | 'unknown_reference'
  | 'bad_extends'
  | 'bad_verbalization'
  | 'ambiguous_role'
  | 'bad_multiplicity'
  | 'bad_iri'
  | 'bad_identifier'
  | 'unknown_mapping_target';

export interface Problem {
  severity: 'error' | 'warning';
  code: ProblemCode;
  message: string;
  /** JSON pointer (RFC 6901) into `document`, so an editor can find the line. */
  path: string;
  /** Which document the path points into. */
  document: 'ontology' | 'mapping';
  /** Closest declared name, when a reference is unknown. */
  suggestion?: string;
}

/**
 * The parts of a semantic model the validator reads: dataset and field names.
 * Accepts the stored Knecta 0.1.1 shape (`{ semantic_model: [{ datasets }] }`)
 * and a bare `{ datasets }` (the Ossie core document).
 */
export interface SemanticModelLike {
  semantic_model?: Array<{ datasets?: Array<{ name?: unknown; fields?: Array<{ name?: unknown }> }> }>;
  datasets?: Array<{ name?: unknown; fields?: Array<{ name?: unknown }> }>;
}

export interface BusinessValidationInput {
  /** The whole ontology document (after the change being validated). */
  ontology: unknown;
  /**
   * Set for a whole document given by a person (import, validate): the
   * `version` it had, which must be the spec version. Left out for a document
   * put together in code, whose version is checked only when present.
   */
  givenVersion?: { version: unknown };
  /** The mapping document, if any. */
  mapping?: unknown;
  /** The stored semantic model JSON, for `dataset.field` checks in mapping expressions. */
  semanticModel?: unknown;
}

export interface BusinessValidationResult {
  problems: Problem[];
}

// ---------------------------------------------------------------------------
// Database row shapes (Prisma models OntologyBusinessModel, OntologyConcept,
// OntologyConceptRelationship, OntologyConceptMapping), without ids, owners
// and bookkeeping columns. JSON columns are typed as plain JSON here; cast to
// Prisma.InputJsonValue when writing.
// ---------------------------------------------------------------------------

export type ConceptTypeRow = 'entity' | 'value';
export type MultiplicityRow = 'many_to_one' | 'one_to_one';

export interface BusinessModelRowData {
  name: string;
  description: string | null;
  aiContext: AIContext | null;
  prefixes: Record<string, string> | null;
  requires: string[];
  annotations: Annotations | null;
  specVersion: string;
}

export interface ConceptRowData {
  name: string;
  type: ConceptTypeRow;
  description: string | null;
  extends: string[];
  identifyBy: string[];
  derivedBy: string[];
  requires: string[];
  iri: string | null;
  annotations: Annotations | null;
  domain: string | null;
  displayName: string | null;
  synonyms: string[];
}

export interface RelationshipRowData {
  name: string;
  description: string | null;
  roles: RoleDocument[];
  multiplicity: MultiplicityRow | null;
  verbalizes: string[];
  derivedBy: string[];
  requires: string[];
  iri: string | null;
  annotations: Annotations | null;
  position: number;
}

export interface ConceptMappingRowData {
  objectMappings: ObjectMapping[];
  linkMappings: LinkMapping[];
}
