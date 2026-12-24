/**
 * The Neo4j projection of the business layer as plain data (epic #202, 4.4).
 * Pure: `BusinessProjectionService` writes what this returns; tests count it.
 *
 * Nodes:   (:Concept)              one per declared concept (value types too, `type: 'value'`)
 *          (:ConceptRelationship)  one per relationship, keyed `Owner.name`
 * Edges:   (:Concept)-[:PLAYS {position, roleName}]->(:ConceptRelationship)
 *              position 0 is the owner; a role played by a built-in (String, Date, Any...) has no node, so no edge
 *          (:Concept)-[:EXTENDS]->(:Concept)         declared supertypes only (not built-ins)
 *          (:Concept)-[:MAPS_TO {via}]->(:Dataset)   every dataset of the semantic model a mapping expression reads
 *
 * The physical nodes (Dataset, Field, Metric) are never written; MAPS_TO only
 * points at existing Dataset nodes.
 */
import { createHash } from 'crypto';
import type { ConceptDocument, ConceptMapping, OntologyDocument, RelationshipDocument, RelationshipKind } from './business.types';
import { knectaAnnotations } from './business-validator';
import { conceptReferences } from './business-edit';
import { deriveStatus, type ConceptStatus, type MappingStatus, type MappingStatusReason } from './mapping-status';
import { indexSemanticModel } from './business-expressions';

/** Characters of a concept description that go into its embedding text (epic L6). */
export const EMBEDDING_DESCRIPTION_CHARS = 2000;

export interface ProjectedConcept {
  name: string;
  type: 'entity' | 'value';
  displayName: string | null;
  description: string | null;
  domain: string | null;
  synonyms: string[];
  extends: string[];
  calculated: boolean;
  status: MappingStatus | null;
  statusReason: MappingStatusReason | null;
  statusReasons: MappingStatusReason[];
  /** Owned relationships of kind attribute. */
  attributeCount: number;
  /** Link relationships the concept plays any role in (owned or not). */
  linkCount: number;
  /** Distinct other entity concepts it shares a link with. */
  degree: number;
  embeddingText: string;
}

export interface ProjectedRelationship {
  /** `Owner.name` */
  key: string;
  owner: string;
  name: string;
  kind: RelationshipKind;
  description: string | null;
  verbalizes: string[];
  multiplicity: 'ManyToOne' | 'OneToOne' | null;
  /** Number of roles, the owner included (a flag has 1). */
  arity: number;
  /** Concepts of every role, owner first. */
  roleConcepts: string[];
  calculated: boolean;
  status: MappingStatus | null;
  statusReason: MappingStatusReason | null;
  embeddingText: string;
}

export interface ProjectedPlays {
  concept: string;
  key: string;
  position: number;
  roleName: string | null;
}

export interface ProjectedExtends {
  from: string;
  to: string;
}

export interface ProjectedMapsTo {
  concept: string;
  dataset: string;
  /** `object` and/or relationship names whose mapping reads the dataset. */
  via: string[];
}

export interface BusinessProjection {
  concepts: ProjectedConcept[];
  relationships: ProjectedRelationship[];
  plays: ProjectedPlays[];
  extends: ProjectedExtends[];
  mapsTo: ProjectedMapsTo[];
}

export interface ProjectionInput {
  document: Pick<OntologyDocument, 'concepts'> & Partial<OntologyDocument>;
  mappings: ConceptMapping[];
  /** The stored semantic model JSON; null skips dataset checks and MAPS_TO resolution. */
  semanticModel: unknown;
}

const PLACEHOLDER = /\{([^}:]+)(?::([^}]+))?\}/g;

function humanize(s: string): string {
  return s.replace(/_+/g, ' ').trim();
}

/** Concept embedding text: display name, name, synonyms, description (first 2,000 characters). */
export function conceptEmbeddingText(doc: ConceptDocument): string {
  const k = knectaAnnotations(doc);
  const parts = [k.displayName, doc.name, k.synonyms.length > 0 ? k.synonyms.join(', ') : undefined];
  if (doc.description) parts.push(doc.description.slice(0, EMBEDDING_DESCRIPTION_CHARS));
  return parts.filter((p): p is string => typeof p === 'string' && p.trim().length > 0).join('\n');
}

/**
 * Relationship embedding text: its verbalizations with display names
 * substituted (`{Concept}` → display name or name, `{Concept:role}` → the
 * role name), then its description.
 */
export function relationshipEmbeddingText(rel: RelationshipDocument, displayNames: ReadonlyMap<string, string>): string {
  const sentences = (rel.verbalizes ?? []).map((v) =>
    v.replace(PLACEHOLDER, (_m, concept: string, role?: string) =>
      role ? humanize(role) : displayNames.get(concept) ?? concept,
    ),
  );
  const parts = [...sentences];
  if (rel.description) parts.push(rel.description.trim());
  return parts.filter((p) => p.trim().length > 0).join('\n');
}

/** Hash stored next to an embedding; includes the provider so a new provider re-embeds. */
export function embeddingHash(text: string, provider: string, dimensions: number): string {
  return createHash('sha256').update(`${provider}:${dimensions}\n${text}`).digest('hex');
}

/**
 * The concepts a refresh of `names` re-projects: the named concepts that
 * still exist, and every concept whose document or mapping references one of
 * them. Names that no longer exist are returned in `removed`.
 */
export function affectedConcepts(
  input: Pick<ProjectionInput, 'document' | 'mappings'>,
  names: string[],
): { project: string[]; removed: string[] } {
  const declared = new Set(input.document.concepts.map((c) => c.name));
  const project = new Set<string>();
  const removed: string[] = [];
  for (const name of new Set(names)) {
    if (declared.has(name)) project.add(name);
    else removed.push(name);
    for (const ref of conceptReferences(input.document as OntologyDocument, input.mappings, name)) {
      if (ref.concept && declared.has(ref.concept)) project.add(ref.concept);
    }
  }
  // Document order, so writes are deterministic.
  return { project: input.document.concepts.map((c) => c.name).filter((n) => project.has(n)), removed };
}

/**
 * Build the projection of the whole layer, or only of the concepts in `only`
 * (their nodes, owned relationships, outgoing edges). Counts and statuses are
 * always computed over the whole layer.
 */
export function buildBusinessProjection(input: ProjectionInput, only?: ReadonlySet<string>): BusinessProjection {
  const steps = projectionSteps(input, only);
  for (;;) {
    const step = steps.next();
    if (step.done) return step.value;
  }
}

/**
 * The same, awaiting `breathe` between concepts: a layer of tens of thousands
 * of concepts takes seconds, and other requests must run meanwhile (#690).
 */
export async function buildBusinessProjectionInSlices(
  input: ProjectionInput,
  only: ReadonlySet<string> | undefined,
  breathe: () => Promise<void> | undefined,
): Promise<BusinessProjection> {
  const steps = projectionSteps(input, only);
  for (;;) {
    const step = steps.next();
    if (step.done) return step.value;
    const pause = breathe();
    if (pause) await pause;
  }
}

/** Builds the projection; yields after each concept so that a caller can pause. */
function* projectionSteps(input: ProjectionInput, only?: ReadonlySet<string>): Generator<void, BusinessProjection> {
  const docs = input.document.concepts;
  const declared = new Map(docs.map((d) => [d.name, d]));
  const mappingOf = new Map(input.mappings.map((m) => [m.concept, m]));
  const index = indexSemanticModel(input.semanticModel);
  const model = index ?? null;
  const displayNames = new Map(docs.map((d) => [d.name, knectaAnnotations(d).displayName ?? d.name]));

  // Counts over the whole layer.
  const linkCount = new Map<string, number>();
  const neighbours = new Map<string, Set<string>>();
  // Name to type, first declaration winning as a search of the array would: one
  // lookup per role instead of a scan of the layer (BO.18).
  const types = new Map<string, ConceptDocument['type']>();
  for (const d of docs) if (!types.has(d.name)) types.set(d.name, d.type);
  const statuses = new Map<string, ConceptStatus>();
  for (const d of docs) {
    statuses.set(d.name, deriveStatus(d, mappingOf.get(d.name) ?? null, model, types));
    yield;
  }
  for (const doc of docs) {
    yield;
    const st = statuses.get(doc.name)!;
    for (const rel of st.relationships) {
      if (rel.kind !== 'link') continue;
      const relDoc = (doc.relationships ?? []).find((r) => r.name === rel.name)!;
      const participants = [doc.name, ...(relDoc.roles ?? []).map((r) => r.concept)].filter((c) => declared.has(c));
      const distinct = [...new Set(participants)];
      for (const c of distinct) {
        linkCount.set(c, (linkCount.get(c) ?? 0) + 1);
        const set = neighbours.get(c) ?? new Set<string>();
        for (const o of distinct) if (o !== c && declared.get(o)?.type === 'EntityType') set.add(o);
        neighbours.set(c, set);
      }
    }
  }

  const out: BusinessProjection = { concepts: [], relationships: [], plays: [], extends: [], mapsTo: [] };
  for (const doc of docs) {
    yield;
    if (only && !only.has(doc.name)) continue;
    const k = knectaAnnotations(doc);
    const st = statuses.get(doc.name)!;
    out.concepts.push({
      name: doc.name,
      type: doc.type === 'ValueType' ? 'value' : 'entity',
      displayName: k.displayName ?? null,
      description: doc.description ?? null,
      domain: k.domain ?? null,
      synonyms: k.synonyms,
      extends: doc.extends ?? [],
      calculated: (doc.derived_by ?? []).length > 0,
      status: st.status,
      statusReason: st.reason,
      statusReasons: st.reasons,
      attributeCount: st.relationships.filter((r) => r.kind === 'attribute').length,
      linkCount: linkCount.get(doc.name) ?? 0,
      degree: neighbours.get(doc.name)?.size ?? 0,
      embeddingText: conceptEmbeddingText(doc),
    });

    (doc.relationships ?? []).forEach((rel, i) => {
      const rs = st.relationships[i];
      const key = `${doc.name}.${rel.name}`;
      const roles = rel.roles ?? [];
      out.relationships.push({
        key,
        owner: doc.name,
        name: rel.name,
        kind: rs.kind,
        description: rel.description ?? null,
        verbalizes: rel.verbalizes ?? [],
        multiplicity: rel.multiplicity ?? null,
        arity: roles.length + 1,
        roleConcepts: [doc.name, ...roles.map((r) => r.concept)],
        calculated: (rel.derived_by ?? []).length > 0,
        status: rs.status,
        statusReason: rs.reason,
        embeddingText: relationshipEmbeddingText(rel, displayNames),
      });
      out.plays.push({ concept: doc.name, key, position: 0, roleName: null });
      roles.forEach((role, j) => {
        if (role && declared.has(role.concept)) {
          out.plays.push({ concept: role.concept, key, position: j + 1, roleName: role.name ?? null });
        }
      });
    });

    for (const sup of doc.extends ?? []) {
      if (declared.has(sup) && sup !== doc.name) out.extends.push({ from: doc.name, to: sup });
    }
    for (const src of st.sources) {
      if (src.known) out.mapsTo.push({ concept: doc.name, dataset: src.dataset, via: src.via });
    }
  }
  return out;
}
