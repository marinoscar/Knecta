import { Inject, Injectable, NotFoundException, Optional, forwardRef } from '@nestjs/common';
import type { OntologyBusinessModel, Prisma } from '@prisma/client';
import { dump } from 'js-yaml';
import { yieldToEventLoop } from '../../common/utils/yield-to-event-loop';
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
import { listDomains, type DomainList } from './business-domains';
import { deriveStatus, type ConceptStatus, type MappedSource, type MappingStatus, type MappingStatusReason } from './mapping-status';
// Circular file import (the projection builds its own reader): resolved lazily through forwardRef.
import { BusinessProjectionService } from './business-projection.service';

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
    /** True after a failed projection refresh (BO.6). */
    projectionStale: boolean;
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
  /** True while the Neo4j projection is behind Postgres (a refresh failed; reads retry it). */
  projectionStale: boolean;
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
  /** Derived mapping status (BO.6); null for calculated relationships and those of value types. */
  status: MappingStatus | null;
  statusReason: MappingStatusReason | null;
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
  /** Derived mapping status (epic 4.5, BO.6); null for value types and calculated concepts. */
  status: MappingStatus | null;
  /** The first of `statusReasons`; null when mapped or without status. */
  statusReason: MappingStatusReason | null;
  statusReasons: MappingStatusReason[];
  /** Datasets the mapping reads (`known: false` when the semantic model lacks one). */
  sources: MappedSource[];
  updatedAt: Date;
}

export type ExportFormat = 'yaml' | 'json';

/**
 * Concepts read per query by `loadLayer` (#712). The database engine holds
 * the rows of one query several times over outside the JavaScript heap, so
 * the page, not the layer, sets what a read costs there.
 */
export const LAYER_PAGE_SIZE = 1000;

/** Reads of a layer that a write overtook before the last one is returned as it is. */
const LAYER_READ_ATTEMPTS = 3;

// What the documents and the bookkeeping need: not the read copies (domain,
// display name, synonyms), the authors or the creation times.
const CONCEPT_COLUMNS = {
  id: true,
  name: true,
  type: true,
  description: true,
  extends: true,
  identifyBy: true,
  derivedBy: true,
  requires: true,
  iri: true,
  annotations: true,
  origin: true,
  reviewStatus: true,
  position: true,
  version: true,
  updatedAt: true,
} as const;
const RELATIONSHIP_COLUMNS = {
  conceptId: true,
  name: true,
  description: true,
  roles: true,
  multiplicity: true,
  verbalizes: true,
  derivedBy: true,
  requires: true,
  iri: true,
  annotations: true,
  position: true,
} as const;
const MAPPING_COLUMNS = { conceptId: true, objectMappings: true, linkMappings: true } as const;

/**
 * Reads of the business layer (epic #202, BO.4). No method here writes, so
 * this service may be used by the grounding service, MCP read tools and the
 * slice endpoints. Writes live in BusinessOntologyService, reachable only
 * from BusinessOntologyController (and the seed of BO.5).
 */
@Injectable()
export class BusinessOntologyReadService {
  constructor(
    private readonly prisma: PrismaService,
    /** Set by Nest; absent when constructed by hand (the projection's own reader, tests). */
    @Optional() @Inject(forwardRef(() => BusinessProjectionService)) private readonly projection?: InstanceType<typeof BusinessProjectionService>,
  ) {}

  /**
   * Load the whole layer. Throws 404 when the ontology does not exist.
   * Concepts, relationships and mappings are read in pages of
   * `LAYER_PAGE_SIZE` concepts, each as a flat query; requests are answered
   * between pages. A read of several pages outside a transaction starts
   * again when a write changed the layer meanwhile (its version moved). Inside one, the
   * writer's compare-and-set on the version it read finds that out.
   */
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

    for (let attempt = 1; ; attempt++) {
      // The version is read before the concepts, so a write in between always shows.
      const modelRow = await db.ontologyBusinessModel.findUnique({ where: { ontologyId } });
      const concepts = await this.readConcepts(db, ontologyId);
      if (!options.client && attempt < LAYER_READ_ATTEMPTS && concepts.length > LAYER_PAGE_SIZE) {
        if ((await this.getLayerVersion(ontologyId)) !== (modelRow?.version ?? 0)) continue;
      }
      return this.assembleLayer(ontology, modelRow, concepts, options.withSemanticModel === true);
    }
  }

  /** One stored concept as `loadLayer` returns it, without reading the layer; null when there is none. */
  async loadStoredConcept(ontologyId: string, name: string): Promise<StoredConcept | null> {
    const rows = await this.prisma.ontologyConcept.findMany({ where: { ontologyId, name }, select: { id: true } });
    return rows.length > 0 ? ((await this.readConceptPage(this.prisma, [rows[0].id]))[0] ?? null) : null;
  }

  /** Every concept of the layer, in position order. */
  private async readConcepts(db: BusinessDbClient, ontologyId: string): Promise<StoredConcept[]> {
    // The database decides the order once; the pages follow the ids.
    const order = await db.ontologyConcept.findMany({
      where: { ontologyId },
      select: { id: true },
      orderBy: [{ position: 'asc' }, { name: 'asc' }],
    });
    const concepts: StoredConcept[] = [];
    for (let i = 0; i < order.length; i += LAYER_PAGE_SIZE) {
      if (i > 0) await yieldToEventLoop();
      const page = await this.readConceptPage(db, order.slice(i, i + LAYER_PAGE_SIZE).map((c) => c.id));
      for (const c of page) concepts.push(c);
    }
    return concepts;
  }

  /** The concepts of these ids with their relationships and mappings, in the order of the ids. */
  private async readConceptPage(db: BusinessDbClient, ids: string[]): Promise<StoredConcept[]> {
    const [rows, relationshipRows, mappingRows] = await Promise.all([
      db.ontologyConcept.findMany({ where: { id: { in: ids } }, select: CONCEPT_COLUMNS }),
      db.ontologyConceptRelationship.findMany({ where: { conceptId: { in: ids } }, select: RELATIONSHIP_COLUMNS }),
      db.ontologyConceptMapping.findMany({ where: { conceptId: { in: ids } }, select: MAPPING_COLUMNS }),
    ]);
    const rowById = new Map(rows.map((r) => [r.id, r]));
    const mappingOf = new Map(mappingRows.map((m) => [m.conceptId, m]));
    const relationshipsOf = new Map<string, typeof relationshipRows>();
    for (const r of relationshipRows) {
      const list = relationshipsOf.get(r.conceptId);
      if (list) list.push(r);
      else relationshipsOf.set(r.conceptId, [r]);
    }
    const out: StoredConcept[] = [];
    for (const id of ids) {
      const row = rowById.get(id);
      if (!row) continue; // Deleted since the ids were read.
      const document = rowToConcept(
        row as unknown as Parameters<typeof rowToConcept>[0],
        (relationshipsOf.get(id) ?? []) as unknown as RelationshipRowData[],
      );
      const mapping = mappingOf.get(id);
      out.push({
        id: row.id,
        name: row.name,
        version: row.version,
        origin: row.origin,
        reviewStatus: row.reviewStatus,
        position: row.position,
        updatedAt: row.updatedAt,
        document,
        mapping: mapping ? rowToConceptMapping(row.name, mapping as unknown as ConceptMappingRowData) : null,
      });
    }
    return out;
  }

  private assembleLayer(
    ontology: { id: string; name: string; description: string | null; semanticModel: unknown },
    modelRow: OntologyBusinessModel | null,
    concepts: StoredConcept[],
    withSemanticModel: boolean,
  ): BusinessLayer {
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
          projectionStale: modelRow.projectionStale === true,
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
        ...(withSemanticModel ? { semanticModel: semanticModel?.model ?? null } : {}),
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
    const projectionStale = row?.projectionStale === true && !(await this.retryProjection(ontologyId, true));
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
        projectionStale: false,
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
      projectionStale,
      updatedAt: row.updatedAt,
    };
  }

  /**
   * `GET /domains` (SMQ.20): the domains concepts name, with their entity
   * concept counts, and the entity concepts without one. Reads the `domain`
   * column, never the documents.
   */
  async getDomains(ontologyId: string): Promise<{ layerVersion: number } & DomainList> {
    const ontology = await this.prisma.ontology.findUnique({ where: { id: ontologyId }, select: { id: true } });
    if (!ontology) throw new NotFoundException(`Ontology with ID ${ontologyId} not found`);
    const [model, groups] = await Promise.all([
      this.prisma.ontologyBusinessModel.findUnique({ where: { ontologyId }, select: { version: true } }),
      this.prisma.ontologyConcept.groupBy({ by: ['type', 'domain'], where: { ontologyId }, _count: { _all: true } }),
    ]);
    const list = listDomains(
      groups.map((g) => ({ type: g.type === 'value' ? ('value' as const) : ('entity' as const), domain: g.domain, count: g._count._all })),
    );
    return { layerVersion: model?.version ?? 0, ...list };
  }

  /** Which of these names are concepts of the ontology, by exact name. Reads names only, never the layer. */
  async existingConceptNames(ontologyId: string, names: readonly string[]): Promise<string[]> {
    if (names.length === 0) return [];
    const rows = await this.prisma.ontologyConcept.findMany({
      where: { ontologyId, name: { in: [...names] } },
      select: { name: true },
    });
    return rows.map((r) => r.name);
  }

  /** `GET /concepts/:name`: one concept with its relationships, rules and hierarchy. */
  async getConcept(ontologyId: string, name: string): Promise<ConceptDetail> {
    const layer = await this.loadLayer(ontologyId, { withSemanticModel: true });
    const stored = findConcept(layer, name);
    if (layer.model?.projectionStale) await this.retryProjection(ontologyId, true);
    return describeConcept(layer, stored);
  }

  /** Re-project a stale layer (BO.6). Never throws; true when the retry succeeded. */
  private async retryProjection(ontologyId: string, stale: boolean): Promise<boolean> {
    return this.projection ? this.projection.retryIfStale(ontologyId, stale) : false;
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

  /** The layer version alone (one indexed read); 0 before the first write. */
  async getLayerVersion(ontologyId: string): Promise<number> {
    const model = await this.prisma.ontologyBusinessModel.findUnique({ where: { ontologyId }, select: { version: true } });
    return model?.version ?? 0;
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

function relationshipView(
  owner: string,
  rel: RelationshipDocument,
  concepts: ReadonlyArray<Pick<ConceptDocument, 'name' | 'type'>>,
  status?: ConceptStatus,
): ConceptRelationshipView {
  const rs = status?.relationships.find((r) => r.name === rel.name);
  return {
    key: `${owner}.${rel.name}`,
    name: rel.name,
    kind: classifyRelationship(rel, concepts),
    concepts: (rel.roles ?? []).map((r) => r.concept),
    verbalizes: rel.verbalizes ?? [],
    multiplicity: rel.multiplicity ?? null,
    calculated: (rel.derived_by ?? []).length > 0,
    status: rs?.status ?? null,
    statusReason: rs?.reason ?? null,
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
  // Without the semantic model (not loaded) the dataset and field checks cannot run.
  const semanticModel = layer.ontology.semanticModel ?? null;
  const mappingOf = (n: string) => layer.mappings.find((m) => m.concept === n) ?? null;
  const status = deriveStatus(doc, stored.mapping, semanticModel, docs);
  const views = (doc.relationships ?? []).map((r) => relationshipView(doc.name, r, docs, status));
  const kindOf = supertypesOf(docs, doc.name);
  const inherited = kindOf.flatMap((owner) => {
    const ownerDoc = docs.find((d) => d.name === owner);
    if (!ownerDoc) return [];
    const ownerStatus = deriveStatus(ownerDoc, mappingOf(owner), semanticModel, docs);
    return (ownerDoc.relationships ?? []).map((r) => ({ ...relationshipView(owner, r, docs, ownerStatus), owner }));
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
    status: status.status,
    statusReason: status.reason,
    statusReasons: status.reasons,
    sources: status.sources,
    updatedAt: stored.updatedAt,
  };
}
