import { Injectable, NotFoundException } from '@nestjs/common';
import type { Prisma } from '@prisma/client';
import { dump } from 'js-yaml';
import { PrismaService } from '../../prisma/prisma.service';
import {
  BUILT_IN_ENTITY_ROOT,
  OSSIE_SPEC_VERSION,
  type AIContext,
  type Annotations,
  type ConceptDocument,
  type ConceptMapping,
  type ConceptMappingRowData,
  type MappingDocument,
  type OntologyDocument,
  type RelationshipDocument,
  type RelationshipKind,
  type RelationshipRowData,
} from './business.types';
import { businessModelRowToOntology, buildMappingDocument, rowToConcept, rowToConceptMapping } from './business-rows';
import { classifyRelationship } from './business-validator';
import { conceptReferences } from './business-edit';

/** A Prisma client or an interactive transaction client. */
export type BusinessDbClient = PrismaService | Prisma.TransactionClient;

/** One stored concept with its bookkeeping. */
export interface StoredConcept {
  id: string;
  name: string;
  version: number;
  origin: 'seeded' | 'user' | 'import';
  reviewStatus: 'draft' | 'reviewed';
  position: number;
  updatedAt: Date;
  document: ConceptDocument;
  mapping: ConceptMapping | null;
}

/** The whole business layer of an ontology, read from Postgres. */
export interface BusinessLayer {
  ontology: {
    id: string;
    name: string;
    description: string | null;
    semanticModelName: string | null;
    /** The stored semantic model JSON (only when asked for). */
    semanticModel?: unknown;
  };
  /** The ontology_business_models row; null until the first write (or seed). */
  model: {
    id: string;
    version: number;
    updatedAt: Date;
    name: string;
    description: string | null;
    aiContext: AIContext | null;
    prefixes: Record<string, string> | null;
    requires: string[];
    annotations: Annotations | null;
    specVersion: string;
  } | null;
  /** The ontology document: root fields and every concept, in position order. */
  document: OntologyDocument;
  concepts: StoredConcept[];
  /** Stored concept mappings, in concept order. */
  mappings: ConceptMapping[];
}

export interface BusinessModelSummary {
  ontologyId: string;
  /** False until the first write (or seed, BO.5) creates the record. */
  exists: boolean;
  name: string;
  description: string | null;
  aiContext: AIContext | null;
  prefixes: Record<string, string> | null;
  requires: string[];
  annotations: Annotations | null;
  specVersion: string;
  /** Layer version, incremented on every write; 0 before the first. */
  version: number;
  counts: {
    concepts: number;
    entityTypes: number;
    valueTypes: number;
    relationships: number;
    mappings: number;
  };
  updatedAt: Date | null;
}

export interface ConceptRelationshipView {
  /** `Concept.relationship` */
  key: string;
  name: string;
  kind: RelationshipKind;
  /** Concepts of the additional roles, in order. */
  concepts: string[];
  verbalizes: string[];
  multiplicity: RelationshipDocument['multiplicity'] | null;
  calculated: boolean;
}

export interface ConceptDetail {
  name: string;
  type: ConceptDocument['type'];
  /** Concept version; send it as If-Match on PUT. */
  version: number;
  origin: StoredConcept['origin'];
  reviewStatus: StoredConcept['reviewStatus'];
  displayName: string | null;
  domain: string | null;
  synonyms: string[];
  calculated: boolean;
  /** The concept in the Ossie shape. */
  document: ConceptDocument;
  attributes: ConceptRelationshipView[];
  links: ConceptRelationshipView[];
  flags: ConceptRelationshipView[];
  /** `requires` of the concept. */
  rules: string[];
  /** Supertypes, nearest first (transitive). */
  kindOf: string[];
  /** Concepts that extend this one directly. */
  subtypes: string[];
  /** Relationships owned by a supertype, with the owner. */
  inherited: Array<ConceptRelationshipView & { owner: string }>;
  /** Other concepts whose document or mapping names this one. */
  referencedBy: string[];
  hasMapping: boolean;
  updatedAt: Date;
}

export type ExportFormat = 'yaml' | 'json';

const CONCEPT_INCLUDE = { relationships: true, mapping: true } as const;

/**
 * Reads of the business layer (epic #202, BO.4). No method here writes, so
 * this service may be used by the grounding service, MCP read tools and the
 * slice endpoints. Writes live in BusinessOntologyService, reachable only
 * from BusinessOntologyController (and the seed of BO.5).
 */
@Injectable()
export class BusinessOntologyReadService {
  constructor(private readonly prisma: PrismaService) {}

  /** Load the whole layer. Throws 404 when the ontology does not exist. */
  async loadLayer(
    ontologyId: string,
    options: { withSemanticModel?: boolean; client?: BusinessDbClient } = {},
  ): Promise<BusinessLayer> {
    const db = options.client ?? this.prisma;
    const ontology = await db.ontology.findUnique({
      where: { id: ontologyId },
      select: {
        id: true,
        name: true,
        description: true,
        semanticModel: { select: { name: true, ...(options.withSemanticModel ? { model: true } : {}) } },
      },
    });
    if (!ontology) throw new NotFoundException(`Ontology with ID ${ontologyId} not found`);
    const [modelRow, conceptRows] = await Promise.all([
      db.ontologyBusinessModel.findUnique({ where: { ontologyId } }),
      db.ontologyConcept.findMany({
        where: { ontologyId },
        include: CONCEPT_INCLUDE,
        orderBy: [{ position: 'asc' }, { name: 'asc' }],
      }),
    ]);

    const concepts: StoredConcept[] = conceptRows.map((row) => {
      const relationships = (row.relationships ?? []).map((r) => ({
        ...(r as unknown as RelationshipRowData),
        roles: (r.roles ?? []) as unknown as RelationshipRowData['roles'],
        annotations: (r.annotations ?? null) as Annotations | null,
      }));
      const document = rowToConcept(
        { ...(row as unknown as Parameters<typeof rowToConcept>[0]), annotations: (row.annotations ?? null) as Annotations | null },
        relationships,
      );
      const mapping = row.mapping
        ? rowToConceptMapping(row.name, {
            objectMappings: (row.mapping.objectMappings ?? []) as unknown as ConceptMappingRowData['objectMappings'],
            linkMappings: (row.mapping.linkMappings ?? []) as unknown as ConceptMappingRowData['linkMappings'],
          })
        : null;
      return {
        id: row.id,
        name: row.name,
        version: row.version,
        origin: row.origin,
        reviewStatus: row.reviewStatus,
        position: row.position,
        updatedAt: row.updatedAt,
        document,
        mapping,
      };
    });

    const model = modelRow
      ? {
          id: modelRow.id,
          version: modelRow.version,
          updatedAt: modelRow.updatedAt,
          name: modelRow.name,
          description: modelRow.description,
          aiContext: (modelRow.aiContext ?? null) as AIContext | null,
          prefixes: (modelRow.prefixes ?? null) as Record<string, string> | null,
          requires: modelRow.requires ?? [],
          annotations: (modelRow.annotations ?? null) as Annotations | null,
          specVersion: modelRow.specVersion,
        }
      : null;

    const root = model ?? {
      name: ontology.name,
      description: null,
      aiContext: null,
      prefixes: null,
      requires: [],
      annotations: null,
    };
    const document = businessModelRowToOntology(root, concepts.map((c) => c.document));
    const semanticModel = ontology.semanticModel as { name?: string; model?: unknown } | null;
    return {
      ontology: {
        id: ontology.id,
        name: ontology.name,
        description: ontology.description ?? null,
        semanticModelName: semanticModel?.name ?? null,
        ...(options.withSemanticModel ? { semanticModel: semanticModel?.model ?? null } : {}),
      },
      model,
      document,
      concepts,
      mappings: concepts.filter((c) => c.mapping).map((c) => c.mapping as ConceptMapping),
    };
  }

  /** `GET /business`: the record and counts; an empty model before the first write. */
  async getModel(ontologyId: string): Promise<BusinessModelSummary> {
    const ontology = await this.prisma.ontology.findUnique({
      where: { id: ontologyId },
      select: { id: true, name: true, description: true },
    });
    if (!ontology) throw new NotFoundException(`Ontology with ID ${ontologyId} not found`);
    const [row, entityTypes, valueTypes, relationships, mappings] = await Promise.all([
      this.prisma.ontologyBusinessModel.findUnique({ where: { ontologyId } }),
      this.prisma.ontologyConcept.count({ where: { ontologyId, type: 'entity' } }),
      this.prisma.ontologyConcept.count({ where: { ontologyId, type: 'value' } }),
      this.prisma.ontologyConceptRelationship.count({ where: { ontologyId } }),
      this.prisma.ontologyConceptMapping.count({ where: { ontologyId } }),
    ]);
    const counts = { concepts: entityTypes + valueTypes, entityTypes, valueTypes, relationships, mappings };
    if (!row) {
      return {
        ontologyId,
        exists: false,
        name: ontology.name,
        description: ontology.description ?? null,
        aiContext: null,
        prefixes: null,
        requires: [],
        annotations: null,
        specVersion: OSSIE_SPEC_VERSION,
        version: 0,
        counts,
        updatedAt: null,
      };
    }
    return {
      ontologyId,
      exists: true,
      name: row.name,
      description: row.description,
      aiContext: (row.aiContext ?? null) as AIContext | null,
      prefixes: (row.prefixes ?? null) as Record<string, string> | null,
      requires: row.requires ?? [],
      annotations: (row.annotations ?? null) as Annotations | null,
      specVersion: row.specVersion,
      version: row.version,
      counts,
      updatedAt: row.updatedAt,
    };
  }

  /** `GET /concepts/:name`: one concept with its relationships, rules and hierarchy. */
  async getConcept(ontologyId: string, name: string): Promise<ConceptDetail> {
    const layer = await this.loadLayer(ontologyId);
    const stored = findConcept(layer, name);
    return describeConcept(layer, stored);
  }

  /** `GET /concepts/:name/mapping`: the concept mapping in the Ossie shape (null when none). */
  async getConceptMapping(
    ontologyId: string,
    name: string,
  ): Promise<{ concept: string; version: number; mapping: ConceptMapping | null }> {
    const layer = await this.loadLayer(ontologyId);
    const stored = findConcept(layer, name);
    return { concept: stored.name, version: stored.version, mapping: stored.mapping };
  }

  /** The whole Ossie ontology document. */
  async exportOntology(ontologyId: string): Promise<OntologyDocument> {
    return (await this.loadLayer(ontologyId)).document;
  }

  /** The whole Ossie mapping document (concept mappings in concept order). */
  async exportMapping(ontologyId: string): Promise<MappingDocument> {
    return mappingDocumentOf(await this.loadLayer(ontologyId));
  }

  /** One concept in the Ossie shape, with its version. */
  async exportConcept(ontologyId: string, name: string): Promise<{ document: ConceptDocument; version: number }> {
    const stored = findConcept(await this.loadLayer(ontologyId), name);
    return { document: stored.document, version: stored.version };
  }
}

// ---------------------------------------------------------------------------
// Pure helpers (shared with the write service)
// ---------------------------------------------------------------------------

export function findConcept(layer: BusinessLayer, name: string): StoredConcept {
  const stored = layer.concepts.find((c) => c.name === name);
  if (!stored) throw new NotFoundException(`Concept "${name}" not found in this ontology`);
  return stored;
}

/** The mapping document of a layer; its name is `<ontology name>_mapping`. */
export function mappingDocumentOf(layer: Pick<BusinessLayer, 'document' | 'ontology' | 'mappings'>, mappings = layer.mappings): MappingDocument {
  return buildMappingDocument({
    name: `${fileStem(layer.document.name).toLowerCase()}_mapping`,
    ontologyRef: { name: layer.document.name },
    semanticModelRef: { name: layer.ontology.semanticModelName ?? layer.ontology.name },
    conceptMappings: mappings,
  });
}

/** A safe file name stem: letters, digits, dot, dash and underscore. */
export function fileStem(name: string): string {
  const stem = name.trim().replace(/[^A-Za-z0-9._-]+/g, '_').replace(/^[._]+|_+$/g, '');
  return stem.length > 0 ? stem.slice(0, 120) : 'ontology';
}

/** Serialise a document as YAML or JSON, with the content type. */
export function serializeDocument(doc: unknown, format: ExportFormat): { body: string; contentType: string; extension: string } {
  if (format === 'json') {
    return { body: `${JSON.stringify(doc, null, 2)}\n`, contentType: 'application/json; charset=utf-8', extension: 'json' };
  }
  return {
    body: dump(doc, { noRefs: true, lineWidth: -1 }),
    contentType: 'application/yaml; charset=utf-8',
    extension: 'yaml',
  };
}

function relationshipView(owner: string, rel: RelationshipDocument, concepts: ReadonlyArray<Pick<ConceptDocument, 'name' | 'type'>>): ConceptRelationshipView {
  return {
    key: `${owner}.${rel.name}`,
    name: rel.name,
    kind: classifyRelationship(rel, concepts),
    concepts: (rel.roles ?? []).map((r) => r.concept),
    verbalizes: rel.verbalizes ?? [],
    multiplicity: rel.multiplicity ?? null,
    calculated: (rel.derived_by ?? []).length > 0,
  };
}

/** Supertypes of a concept, nearest first, cycle-safe; the built-in root is left out. */
export function supertypesOf(documents: ConceptDocument[], name: string): string[] {
  const byName = new Map(documents.map((d) => [d.name, d]));
  const out: string[] = [];
  const seen = new Set<string>([name]);
  const queue = [...(byName.get(name)?.extends ?? [])];
  while (queue.length > 0) {
    const n = queue.shift() as string;
    if (seen.has(n)) continue;
    seen.add(n);
    if (n !== BUILT_IN_ENTITY_ROOT) out.push(n);
    queue.push(...(byName.get(n)?.extends ?? []));
  }
  return out;
}

export function describeConcept(layer: BusinessLayer, stored: StoredConcept): ConceptDetail {
  const docs = layer.document.concepts;
  const doc = stored.document;
  const views = (doc.relationships ?? []).map((r) => relationshipView(doc.name, r, docs));
  const kindOf = supertypesOf(docs, doc.name);
  const inherited = kindOf.flatMap((owner) => {
    const ownerDoc = docs.find((d) => d.name === owner);
    return (ownerDoc?.relationships ?? []).map((r) => ({ ...relationshipView(owner, r, docs), owner }));
  });
  const annotations = doc.annotations ?? {};
  const referencedBy = [
    ...new Set(
      conceptReferences(layer.document, layer.mappings, doc.name)
        .map((r) => r.concept)
        .filter((c): c is string => typeof c === 'string'),
    ),
  ].sort();
  const str = (v: unknown) => (typeof v === 'string' && v.trim() ? v.trim() : null);
  return {
    name: doc.name,
    type: doc.type,
    version: stored.version,
    origin: stored.origin,
    reviewStatus: stored.reviewStatus,
    displayName: str(annotations['knecta:display_name']),
    domain: str(annotations['knecta:domain']),
    synonyms: Array.isArray(annotations['knecta:synonyms'])
      ? (annotations['knecta:synonyms'] as unknown[]).filter((s): s is string => typeof s === 'string')
      : [],
    calculated: (doc.derived_by ?? []).length > 0,
    document: doc,
    attributes: views.filter((v) => v.kind === 'attribute'),
    links: views.filter((v) => v.kind === 'link'),
    flags: views.filter((v) => v.kind === 'flag'),
    rules: doc.requires ?? [],
    kindOf,
    subtypes: docs.filter((d) => (d.extends ?? []).includes(doc.name)).map((d) => d.name),
    inherited,
    referencedBy,
    hasMapping: stored.mapping !== null,
    updatedAt: stored.updatedAt,
  };
}
