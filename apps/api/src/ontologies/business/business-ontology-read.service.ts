import { Inject, Injectable, NotFoundException, Optional, forwardRef } from '@nestjs/common';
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
import { listDomains, type DomainList } from './business-domains';
import {
  LAYER_ORDER,
  readConceptsById,
  readConceptsByName,
  readReferrers,
  readRoleTypes,
  readSemanticModelIndex,
  readSubtypes,
  readSupertypes,
} from './business-concept-reads';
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

/** A concept without what other concepts say about it: no hierarchy, no referrers. */
export type ConceptSummary = Omit<ConceptDetail, 'kindOf' | 'subtypes' | 'inherited' | 'referencedBy'>;

export interface ConceptPageQuery {
  /** Exact, letter case ignored. */
  domain?: string;
  /** Part of the name or display name, letter case ignored. */
  query?: string;
  offset: number;
  limit: number;
}

export interface ConceptPage {
  /** Concepts that match, on every page. */
  total: number;
  /** One page, in layer order. */
  concepts: ConceptSummary[];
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

const CONCEPT_INCLUDE = { relationships: true, mapping: true } as const;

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

  /**
   * `GET /concepts/:name`: one concept with its relationships, rules and
   * hierarchy. Reads the concept, its supertypes and what refers to it, never
   * the whole layer; the answer is that of `describeConcept` over the layer.
   */
  async getConcept(ontologyId: string, name: string): Promise<ConceptDetail> {
    const stored = await this.readConcept(ontologyId, name);
    const db = this.prisma;
    const [model, supertypes, semanticModel, subtypes] = await Promise.all([
      db.ontologyBusinessModel.findUnique({ where: { ontologyId }, select: { projectionStale: true } }),
      readSupertypes(db, ontologyId, stored),
      readSemanticModelIndex(db, ontologyId),
      readSubtypes(db, ontologyId, stored.name),
    ]);
    const known = [stored, ...supertypes];
    const [types, referencedBy] = await Promise.all([
      readRoleTypes(db, ontologyId, known.map((c) => c.document)),
      readReferrers(db, ontologyId, stored.name, subtypes),
    ]);
    if (model?.projectionStale) await this.retryProjection(ontologyId, true);
    return conceptDetail(stored, { known, types, semanticModel, subtypes, referencedBy });
  }

  /**
   * One page of concepts in layer order (MCP `list_concepts`). Filters on
   * names, display names and domains alone, then reads only the concepts of
   * the page.
   */
  async listConcepts(ontologyId: string, q: ConceptPageQuery): Promise<ConceptPage> {
    const db = this.prisma;
    await this.requireOntology(ontologyId);
    const domain = q.domain?.trim().toLowerCase();
    const query = q.query?.trim().toLowerCase();
    let total: number;
    let ids: string[];
    if (domain || query) {
      // One flat read of short columns; letter case is compared here, not by the database's locale.
      const rows = await db.ontologyConcept.findMany({
        where: { ontologyId },
        select: { id: true, name: true, displayName: true, domain: true },
        orderBy: LAYER_ORDER,
      });
      const matching = rows.filter(
        (c) =>
          (!domain || (c.domain ?? '').toLowerCase() === domain) &&
          (!query || c.name.toLowerCase().includes(query) || (c.displayName ?? '').toLowerCase().includes(query)),
      );
      total = matching.length;
      ids = matching.slice(q.offset, q.offset + q.limit).map((c) => c.id);
    } else {
      const [count, rows] = await Promise.all([
        db.ontologyConcept.count({ where: { ontologyId } }),
        db.ontologyConcept.findMany({ where: { ontologyId }, select: { id: true }, orderBy: LAYER_ORDER, skip: q.offset, take: q.limit }),
      ]);
      total = count;
      ids = rows.map((r) => r.id);
    }
    if (ids.length === 0) return { total, concepts: [] };
    const [stored, semanticModel] = await Promise.all([readConceptsById(db, ontologyId, ids), readSemanticModelIndex(db, ontologyId)]);
    const types = await readRoleTypes(db, ontologyId, stored.map((c) => c.document));
    return { total, concepts: stored.map((c) => summarizeConcept(c, types, semanticModel)) };
  }

  private async requireOntology(ontologyId: string): Promise<void> {
    const ontology = await this.prisma.ontology.findUnique({ where: { id: ontologyId }, select: { id: true } });
    if (!ontology) throw new NotFoundException(`Ontology with ID ${ontologyId} not found`);
  }

  /** One stored concept by its exact name; 404 when the ontology or the concept does not exist. */
  private async readConcept(ontologyId: string, name: string): Promise<StoredConcept> {
    await this.requireOntology(ontologyId);
    const [stored] = await readConceptsByName(this.prisma, ontologyId, [name]);
    if (!stored) throw conceptNotFound(name);
    return stored;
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
    const stored = await this.readConcept(ontologyId, name);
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
    const stored = await this.readConcept(ontologyId, name);
    return { document: stored.document, version: stored.version };
  }
}

// ---------------------------------------------------------------------------
// Pure helpers (shared with the write service)
// ---------------------------------------------------------------------------

export function findConcept(layer: BusinessLayer, name: string): StoredConcept {
  const stored = layer.concepts.find((c) => c.name === name);
  if (!stored) throw conceptNotFound(name);
  return stored;
}

function conceptNotFound(name: string): NotFoundException {
  return new NotFoundException(`Concept "${name}" not found in this ontology`);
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

/** The ontology's concepts, or a map from name to type, to tell attributes from links. */
type ConceptTypes = Parameters<typeof classifyRelationship>[1];

function relationshipView(
  owner: string,
  rel: RelationshipDocument,
  concepts: ConceptTypes,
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

/** What a concept's detail needs from the rest of the layer. */
interface ConceptSurroundings {
  /** At least the concept and its supertypes. */
  known: ReadonlyArray<Pick<StoredConcept, 'document' | 'mapping'>>;
  types: ConceptTypes;
  /** The stored semantic model or an index of it; null skips the dataset and field checks. */
  semanticModel: unknown;
  /** Direct subtypes, in layer order. */
  subtypes: string[];
  /** Names of the referring concepts, sorted. */
  referencedBy: string[];
}

/** The part of a concept's detail that needs no other concept than those playing its roles. */
export function summarizeConcept(stored: StoredConcept, types: ConceptTypes, semanticModel: unknown): ConceptSummary {
  const doc = stored.document;
  const status = deriveStatus(doc, stored.mapping, semanticModel, types);
  const views = (doc.relationships ?? []).map((r) => relationshipView(doc.name, r, types, status));
  const annotations = doc.annotations ?? {};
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
    hasMapping: stored.mapping !== null,
    status: status.status,
    statusReason: status.reason,
    statusReasons: status.reasons,
    sources: status.sources,
    updatedAt: stored.updatedAt,
  };
}

function conceptDetail(stored: StoredConcept, around: ConceptSurroundings): ConceptDetail {
  const { hasMapping, status, statusReason, statusReasons, sources, updatedAt, ...own } = summarizeConcept(
    stored,
    around.types,
    around.semanticModel,
  );
  const kindOf = supertypesOf(around.known.map((c) => c.document), stored.document.name);
  const inherited = kindOf.flatMap((owner) => {
    const from = around.known.find((c) => c.document.name === owner);
    if (!from) return [];
    const ownerStatus = deriveStatus(from.document, from.mapping, around.semanticModel, around.types);
    return (from.document.relationships ?? []).map((r) => ({ ...relationshipView(owner, r, around.types, ownerStatus), owner }));
  });
  return {
    ...own,
    kindOf,
    subtypes: around.subtypes,
    inherited,
    referencedBy: around.referencedBy,
    hasMapping,
    status,
    statusReason,
    statusReasons,
    sources,
    updatedAt,
  };
}

/** One concept of a layer that is already loaded. To read a single concept, use `getConcept`. */
export function describeConcept(layer: BusinessLayer, stored: StoredConcept): ConceptDetail {
  const docs = layer.document.concepts;
  const name = stored.document.name;
  return conceptDetail(stored, {
    known: layer.concepts,
    types: docs,
    // Without the semantic model (not loaded) the dataset and field checks cannot run.
    semanticModel: layer.ontology.semanticModel ?? null,
    subtypes: docs.filter((d) => (d.extends ?? []).includes(name)).map((d) => d.name),
    referencedBy: [
      ...new Set(
        conceptReferences(layer.document, layer.mappings, name)
          .map((r) => r.concept)
          .filter((c): c is string => typeof c === 'string'),
      ),
    ].sort(),
  });
}
