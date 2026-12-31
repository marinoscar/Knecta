import { Inject, Injectable, NotFoundException, Optional, UnprocessableEntityException, forwardRef } from '@nestjs/common';
import type { OntologyBusinessModel, Prisma } from '@prisma/client';
import { dump } from 'js-yaml';
import { itemNotFound } from '../../access/access-items';
import { yieldToEventLoop } from '../../common/utils/yield-to-event-loop';
import { PrismaService } from '../../prisma/prisma.service';
import { joinSets, shortTransaction } from '../../prisma/short-transaction';
import { definitionOf } from '../../semantic-models/elements/element-document';
import { semanticModelExportFileName } from '../../semantic-models/export-file-name';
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
import { exportAnnotation, mappingExtension, withExportAnnotation } from './file-facts';
import { hereModel } from './here-model';
import { businessModelRowToOntology, buildMappingDocument, rowToConcept, rowToConceptMapping } from './business-rows';
import { classifyRelationship } from './business-validator';
import { composedConcept, ComposeInvalid, rolesOf, type ComposedConcept } from './business-compose';
import { conceptReferences } from './business-edit';
import { attributeWords, conceptTerms, mappedDatasets, type ConceptAttributes } from './business-attribute-terms';
import { listDomains, listedDomains, type DomainList, type ListedDomain } from './business-domains';
import type { SemanticModelIndex } from './business-expressions';
import {
  LAYER_ORDER,
  readAttributeOwners,
  readAttributeDisplayNames,
  readConceptsById,
  readConceptsByName,
  readReferrers,
  readRoleTypes,
  readSemanticModelIndex,
  readSharedValueTypes,
  readFieldTerms,
  readSubtypes,
  readSupertypes,
  readValueTypeUsers,
  type ValueTypeUser,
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
  /** SHA-256 of the description the seed wrote (#1139); null for a concept a person made and for one seeded before it was recorded. */
  seedDescriptionHash?: string | null;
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
    /** Null: business concepts only (BF.1). */
    semanticModelId?: string | null;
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

/** The listed domains in the stored root annotations. */
function listedOf(annotations: unknown): ListedDomain[] {
  return listedDomains({ annotations: (annotations ?? undefined) as Record<string, unknown> | undefined });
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
    /** Listed domains and those a concept names. */
    domains: number;
  };
  /** True while the Neo4j projection is behind Postgres (a refresh failed; reads retry it). */
  projectionStale: boolean;
  updatedAt: Date | null;
}

/** A concept without what other concepts say about it: no hierarchy, no referrers. */
export type ConceptSummary = Omit<ConceptDetail, 'kindOf' | 'subtypes' | 'inherited' | 'referencedBy'>;

/** A stored concept with its derived status (#732). */
export interface ConceptStatusRead {
  stored: StoredConcept;
  /** Null for value types and calculated concepts. */
  status: MappingStatus | null;
  /** Value types: the entity concepts whose attribute it is, in layer order. */
  users: ValueTypeUser[];
}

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

/** `GET /concepts/:name/compose`. */
export interface ComposedConceptRead extends ComposedConcept {
  /** Send it as If-Match on an edit. */
  layerVersion: number;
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
  seedDescriptionHash: true,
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
        semanticModelId: true,
        semanticModel: { select: { name: true, ...(options.withSemanticModel ? { model: true } : {}) } },
      },
    });
    if (!ontology) throw itemNotFound('ontology', ontologyId);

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
    return (await readConceptsByName(this.prisma, ontologyId, [name]))[0] ?? null;
  }

  /** The named concepts that exist, as `loadLayer` returns them, without reading the layer; in layer order. */
  async loadStoredConcepts(ontologyId: string, names: readonly string[]): Promise<StoredConcept[]> {
    return readConceptsByName(this.prisma, ontologyId, names);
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
      const page = await this.loadConceptPage(db, order.slice(i, i + LAYER_PAGE_SIZE).map((c) => c.id));
      for (const c of page) concepts.push(c);
    }
    return concepts;
  }

  /** The concepts of these ids with their relationships and mappings, in the order of the ids; at most `LAYER_PAGE_SIZE`. */
  async loadConceptPage(db: BusinessDbClient, ids: string[]): Promise<StoredConcept[]> {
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
        seedDescriptionHash: row.seedDescriptionHash,
        position: row.position,
        updatedAt: row.updatedAt,
        document,
        mapping: mapping ? rowToConceptMapping(row.name, mapping as unknown as ConceptMappingRowData) : null,
      });
    }
    return out;
  }

  private assembleLayer(
    ontology: { id: string; name: string; description: string | null; semanticModelId: string | null; semanticModel: unknown },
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
        semanticModelId: ontology.semanticModelId,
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
    if (!ontology) throw itemNotFound('ontology', ontologyId);
    const [row, entityTypes, valueTypes, relationships, mappings, groups] = await Promise.all([
      this.prisma.ontologyBusinessModel.findUnique({ where: { ontologyId } }),
      this.prisma.ontologyConcept.count({ where: { ontologyId, type: 'entity' } }),
      this.prisma.ontologyConcept.count({ where: { ontologyId, type: 'value' } }),
      this.prisma.ontologyConceptRelationship.count({ where: { ontologyId } }),
      this.prisma.ontologyConceptMapping.count({ where: { ontologyId } }),
      this.domainGroups(ontologyId),
    ]);
    const domains = listDomains(groups, listedOf(row?.annotations)).domains.length;
    const counts = { concepts: entityTypes + valueTypes, entityTypes, valueTypes, relationships, mappings, domains };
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
   * `GET /domains` (SMQ.20, #1291): the listed domains and those concepts
   * name, with their entity concept counts, and the entity concepts without
   * one. Reads the `domain` column and the root annotations, never a concept
   * document.
   */
  async getDomains(ontologyId: string): Promise<{ layerVersion: number } & DomainList> {
    const ontology = await this.prisma.ontology.findUnique({ where: { id: ontologyId }, select: { id: true } });
    if (!ontology) throw itemNotFound('ontology', ontologyId);
    const [model, groups] = await Promise.all([
      this.prisma.ontologyBusinessModel.findUnique({ where: { ontologyId }, select: { version: true, annotations: true } }),
      this.domainGroups(ontologyId),
    ]);
    return { layerVersion: model?.version ?? 0, ...listDomains(groups, listedOf(model?.annotations)) };
  }

  /** Concepts counted by type and domain column. */
  private async domainGroups(ontologyId: string): Promise<Array<{ type: 'entity' | 'value'; domain: string | null; count: number }>> {
    const groups = await this.prisma.ontologyConcept.groupBy({ by: ['type', 'domain'], where: { ontologyId }, _count: { _all: true } });
    return groups.map((g) => ({ type: g.type === 'value' ? ('value' as const) : ('entity' as const), domain: g.domain, count: g._count._all }));
  }

  /**
   * How many concepts the ontology has, value types included, and the distinct
   * domains they name, by first use in layer order (#732). Counts in the
   * database; reads no document.
   */
  async getConceptOverview(ontologyId: string): Promise<{ conceptCount: number; domains: string[] }> {
    await this.requireOntology(ontologyId);
    const groups = await this.prisma.ontologyConcept.groupBy({
      by: ['domain'],
      where: { ontologyId },
      _count: { _all: true },
      _min: { position: true },
    });
    groups.sort((a, b) => (a._min.position ?? 0) - (b._min.position ?? 0));
    return {
      conceptCount: groups.reduce((n, g) => n + g._count._all, 0),
      domains: groups.map((g) => g.domain).filter((d): d is string => !!d),
    };
  }

  /** Dataset and field names of the ontology's semantic model, for `getConceptStatuses`; null without a readable one. */
  async getSemanticModelIndex(ontologyId: string): Promise<SemanticModelIndex | null> {
    return readSemanticModelIndex(this.prisma, ontologyId);
  }

  /**
   * The named concepts that exist, with the status `describeConcept` gives
   * them over the whole layer (#732). Reads these concepts and, for a value
   * type, the entity concepts that use it; never the layer.
   */
  async getConceptStatuses(
    ontologyId: string,
    names: readonly string[],
    semanticModel: SemanticModelIndex | null,
  ): Promise<Map<string, ConceptStatusRead>> {
    const stored = await readConceptsByName(this.prisma, ontologyId, names);
    const valueTypes = stored.filter((c) => c.document.type === 'ValueType').map((c) => c.name);
    const users = await readValueTypeUsers(this.prisma, ontologyId, valueTypes, semanticModel);
    return new Map(
      stored.map((c) => [
        c.name,
        { stored: c, status: deriveStatus(c.document, c.mapping, semanticModel).status, users: users.get(c.name) ?? [] },
      ]),
    );
  }

  /**
   * The entity concepts with an attribute or link that one of these phrases may
   * name, each with all its attributes and links, their names, definition and
   * mapping status, and the fields of the datasets it is mapped to (#1233). At
   * most 20 concepts per phrase; never the layer. The caller decides which one
   * a phrase names.
   *
   * It runs beside answers, so the database itself ends it (`SHORT_TRANSACTION`):
   * `TimeLimitError` past the time, `PoolBusyError` with no free connection.
   */
  async attributesNamed(ontologyId: string, phrases: readonly string[], question: string): Promise<ConceptAttributes[]> {
    return shortTransaction(this.prisma, async (db, limited) => {
      await joinSets(db);
      const owners = await limited(() => readAttributeOwners(db, ontologyId, phrases.map(attributeWords), attributeWords(question)));
      if (owners.length === 0) return [];
      const known = new Set(owners);
      const stored = await limited(() => readConceptsByName(db, ontologyId, owners));
      const roles = new Set(stored.flatMap((c) => [...rolesOf(c.document)]));
      const played = await limited(() => readConceptsByName(db, ontologyId, [...roles].filter((r) => !known.has(r))));
      const valueTypes = new Set(played.filter((c) => c.document.type === 'ValueType').map((c) => c.name));
      const shared = await limited(() => readSharedValueTypes(db, ontologyId, valueTypes, { joined: true }));
      const documents = new Map([...stored, ...played].map((c) => [c.name, c.document]));
      const mapped = new Map(stored.map((c) => [c.name, mappedDatasets(c)]));
      const fields = await limited(() => readFieldTerms(db, ontologyId, new Set([...mapped.values()].flat())));
      return stored.map((c) => conceptTerms(c, documents, shared, mapped.get(c.name)!.flatMap((d) => fields.get(d) ?? [])));
    });
  }

  /** The names of every concept of the ontology, in layer order. Reads names only, never the layer. */
  async conceptNames(ontologyId: string): Promise<string[]> {
    const rows = await this.prisma.ontologyConcept.findMany({ where: { ontologyId }, select: { name: true }, orderBy: LAYER_ORDER });
    return rows.map((r) => r.name);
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
   * `GET /concepts/:name/compose` (#1230): one entity concept as a person
   * writes it. Reads the concept, those its relationships name and who else
   * uses their value types, never the whole layer.
   */
  async getComposedConcept(ontologyId: string, name: string): Promise<ComposedConceptRead> {
    // The version first: a write in between makes it stale, so an edit that follows is refused
    const layerVersion = await this.getLayerVersion(ontologyId);
    const { document, mapping } = await this.readConcept(ontologyId, name);
    const roles = rolesOf(document);
    const [played, shared] = await Promise.all([
      readConceptsByName(this.prisma, ontologyId, [...roles]),
      readSharedValueTypes(this.prisma, ontologyId, roles),
    ]);
    const byName = new Map(played.map((c) => [c.name, c.document]));
    try {
      return { ...composedConcept(document, { conceptOf: (n) => byName.get(n), isShared: (n) => shared.has(n), mapping }), layerVersion };
    } catch (error) {
      throw composeError(error);
    }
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
    if (!ontology) throw itemNotFound('ontology', ontologyId);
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
    const layer = await this.loadLayer(ontologyId, { withSemanticModel: false });
    return ontologyExportDocument(layer, ontologyId, new Date());
  }

  /**
   * The whole Ossie mapping document (concept mappings in concept order). Its
   * references carry, at export only, the `iri` of the file Knecta's own
   * downloads give the ontology and the 0.3 export of the semantic model in
   * the same format. `semantic_model_ref.name` is the name inside that export,
   * which can differ from the model's name in Knecta; without a stored model
   * the reference is the name alone. For a reader who may not use the model
   * (`mayName`), it is as without one: the name of the ontology, and no data
   * link. `nonportable_extensions` says where the file came from (OSL.8).
   */
  async exportMapping(ontologyId: string, format: ExportFormat, mayName: (semanticModelId: string) => Promise<boolean>): Promise<MappingDocument> {
    const layer = await this.loadLayer(ontologyId, { withSemanticModel: true });
    const { semanticModelId } = layer.ontology;
    const model = await hereModel(this.prisma, semanticModelId, mayName);
    if (model?.hidden) {
      layer.ontology.semanticModelName = null;
    }
    return mappingExportDocument(layer, ontologyId, {
      model: model?.hidden ? null : model,
      mappings: model?.hidden ? [] : undefined,
      ontologyIri: `./${businessExportFileName(layer.document.name, 'ontology', format)}`,
      semanticModelIri: (name) => `./${semanticModelExportFileName(name, '0.3', format)}`,
      at: new Date(),
    });
  }

  /** The layer version alone (one indexed read); 0 before the first write. */
  async getLayerVersion(ontologyId: string): Promise<number> {
    const model = await this.prisma.ontologyBusinessModel.findUnique({ where: { ontologyId }, select: { version: true } });
    return model?.version ?? 0;
  }

  /**
   * Display names of the attributes the fields of these datasets are mapped to
   * (#856), by `dataset.field` in lower case; a field without one is absent.
   * For the names in suggested questions; never the whole layer.
   */
  async attributeDisplayNames(ontologyId: string, datasets: readonly string[]): Promise<Map<string, string>> {
    return readAttributeDisplayNames(this.prisma, ontologyId, datasets);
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

/** What a person is told when a form cannot be saved or shown: 422 with the problems; any other error as it is. */
export function composeError(error: unknown): unknown {
  if (!(error instanceof ComposeInvalid)) return error;
  const { length } = error.problems;
  return new UnprocessableEntityException({
    message: `The concept is not valid: ${length} error${length === 1 ? '' : 's'}`,
    details: { problems: error.problems },
  });
}

export function findConcept(layer: BusinessLayer, name: string): StoredConcept {
  const stored = layer.concepts.find((c) => c.name === name);
  if (!stored) throw conceptNotFound(name);
  return stored;
}

function conceptNotFound(name: string): NotFoundException {
  return new NotFoundException(`Concept "${name}" not found in this ontology`);
}

/** The ontology document as a file holds it: the layer's document and where it came from. */
export function ontologyExportDocument(layer: Pick<BusinessLayer, 'document' | 'model'>, ontologyId: string, at: Date): OntologyDocument {
  return withExportAnnotation(layer.document, exportAnnotation(ontologyId, layer.model?.version ?? 0, at));
}

/**
 * The mapping document as a file holds it, for the downloads and the ontology
 * package. `model` is the semantic model the file may name; the two `iri`s are
 * the files that lie beside it.
 */
export function mappingExportDocument(
  layer: Pick<BusinessLayer, 'document' | 'model' | 'ontology' | 'mappings'>,
  ontologyId: string,
  file: {
    model: { id: string; name: string; version: number } | null;
    mappings?: BusinessLayer['mappings'];
    ontologyIri: string;
    semanticModelIri: (semanticModelName: string) => string;
    at: Date;
  },
): MappingDocument {
  const doc = mappingDocumentOf(layer, file.mappings);
  doc.nonportable_extensions = [
    ...(doc.nonportable_extensions ?? []),
    mappingExtension(exportAnnotation(ontologyId, layer.model?.version ?? 0, file.at), file.model),
  ];
  doc.ontology_ref.iri = file.ontologyIri;
  const name = definitionOf(layer.ontology.semanticModel)?.name;
  if (layer.ontology.semanticModelName !== null && typeof name === 'string' && name.length > 0) {
    doc.semantic_model_ref = { name, iri: file.semanticModelIri(layer.ontology.semanticModelName) };
  }
  return doc;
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

/** The file name of a business export; the download and the `ontology_ref` of an exported mapping both use it. */
export function businessExportFileName(ontologyName: string, part: 'ontology' | 'mapping', format: ExportFormat): string {
  return `${fileStem(ontologyName)}.${part}.${format}`;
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
  const mappingOf = new Map(layer.mappings.map((m) => [m.concept, m]));
  return conceptDetail(stored, {
    // From the documents: a layer that a write just left has no stored rows (#712).
    known: docs.map((d) => ({ document: d, mapping: mappingOf.get(d.name) ?? null })),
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
