import { Injectable, Logger, NotFoundException, ServiceUnavailableException } from '@nestjs/common';
import neo4j from 'neo4j-driver';
import { PrismaService } from '../../prisma/prisma.service';
import { NeoGraphService } from '../../neo-graph/neo-graph.service';
import { BusinessProjectionService } from './business-projection.service';
import type { MappingStatus, MappingStatusReason } from './mapping-status';
import type { RelationshipKind } from './business.types';
import {
  SUMMARY_CHARS,
  SliceIndex,
  buildOverview,
  buildSummary,
  conceptAttributes,
  hierarchy,
  listConcepts,
  neighbourhood,
  type BusinessNeighbourhood,
  type BusinessOverview,
  type BusinessSummary,
  type ConceptAttributes,
  type ConceptListPage,
  type ConceptListQuery,
  type HierarchyRow,
  type NeighbourhoodQuery,
  type SliceConceptRow,
  type SliceRelationshipRow,
} from './business-slices';

/** Most rows one slice query reads; far above the 3,000-concept target of epic 4.9. */
export const SLICE_MAX_CONCEPTS = 20000;
export const SLICE_MAX_RELATIONSHIPS = 50000;
/** Ontologies whose slice index is kept in memory. */
export const SLICE_CACHE_SIZE = 16;

/**
 * Read-only Cypher of the slice endpoints. Every statement filters by
 * `ontologyId` and has an explicit LIMIT (test: business-slices.service.spec.ts).
 * No embedding is read, and a description only as its first 160 characters.
 */
export const SLICE_CYPHER = {
  concepts: `
    MATCH (c:Concept {ontologyId: $ontologyId})
    RETURN c.name AS name, c.type AS type, c.displayName AS displayName,
           left(c.description, $summaryChars) AS summary, c.domain AS domain,
           c.synonyms AS synonyms, c.extends AS extends, c.calculated AS calculated,
           c.status AS status, c.statusReason AS statusReason,
           c.attributeCount AS attributeCount, c.linkCount AS linkCount, c.degree AS degree,
           [(c)-[:MAPS_TO]->(d:Dataset) WHERE d.ontologyId = $ontologyId | d.name] AS sources
    ORDER BY name
    LIMIT $limit`,
  relationships: `
    MATCH (r:ConceptRelationship {ontologyId: $ontologyId})
    WITH r, [(r)<-[p:PLAYS]-(c) WHERE c.ontologyId = $ontologyId | {position: p.position, roleName: p.roleName}] AS plays
    RETURN r.key AS key, r.owner AS owner, r.name AS name, r.kind AS kind, r.verbalizes AS verbalizes,
           r.multiplicity AS multiplicity, r.roleConcepts AS roleConcepts, r.calculated AS calculated,
           r.status AS status, r.statusReason AS statusReason, plays
    ORDER BY key
    LIMIT $limit`,
} as const;

interface CacheEntry {
  key: string;
  /** Layer version the index was read at (0 before the first write). */
  version: number;
  index: SliceIndex;
  /** `identify_by` of the concepts that have one, read from Postgres on first use (#512). */
  identifiers?: Promise<Map<string, string[]>>;
  summary?: BusinessSummary;
  overview?: BusinessOverview;
}

function num(v: unknown): number {
  if (neo4j.isInt(v)) return (v as { toNumber(): number }).toNumber();
  return typeof v === 'number' ? v : 0;
}

function strings(v: unknown): string[] {
  return Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : [];
}

function str(v: unknown): string | null {
  return typeof v === 'string' ? v : null;
}

/**
 * The slice endpoints of the business layer (epic #202, 4.6; BO.7): summary,
 * overview, paged list, neighbourhood and hierarchy, served from the Neo4j
 * projection (BO.6).
 *
 * Each request reads the layer version from Postgres, retries a stale
 * projection first, then cuts the slice from an in-memory index of the
 * projection. The index, the summary and the overview are cached per
 * ontology, layer version and projection generation, so an edit or a
 * re-projection (after a rebuild) is seen on the next read. Nothing is cached
 * while a refresh runs or the projection is stale. The cache is per process.
 */
@Injectable()
export class BusinessSlicesService {
  private readonly logger = new Logger(BusinessSlicesService.name);
  private readonly cache = new Map<string, CacheEntry>();

  constructor(
    private readonly prisma: PrismaService,
    private readonly neoGraph: NeoGraphService,
    private readonly projection: BusinessProjectionService,
  ) {}

  async summary(ontologyId: string): Promise<BusinessSummary> {
    const entry = await this.entry(ontologyId);
    entry.summary ??= buildSummary(entry.index);
    return entry.summary;
  }

  async overview(ontologyId: string): Promise<BusinessOverview> {
    const entry = await this.entry(ontologyId);
    entry.overview ??= buildOverview(entry.index);
    return entry.overview;
  }

  async list(ontologyId: string, query: ConceptListQuery): Promise<ConceptListPage> {
    return listConcepts((await this.entry(ontologyId)).index, query);
  }

  async neighbourhood(ontologyId: string, name: string, query: NeighbourhoodQuery): Promise<BusinessNeighbourhood> {
    const result = neighbourhood((await this.entry(ontologyId)).index, name, query);
    if (!result) throw new NotFoundException(`Concept "${name}" not found in this ontology`);
    return result;
  }

  async hierarchy(ontologyId: string, parent?: string, limit?: number): Promise<{ rows: HierarchyRow[]; total: number }> {
    const { index } = await this.entry(ontologyId);
    if (parent !== undefined && !index.byName.has(parent)) {
      throw new NotFoundException(`Concept "${parent}" not found in this ontology`);
    }
    return hierarchy(index, parent, limit);
  }

  /**
   * The first attributes of up to 100 concepts for the cards of the "every
   * concept" view (#512): `items` in the order asked, unknown names left out.
   * Which attributes identify a concept is not in the projection, so
   * `identify_by` is read from Postgres once per cached index.
   */
  async attributes(ontologyId: string, concepts: readonly string[]): Promise<{ items: ConceptAttributes[]; layerVersion: number }> {
    const entry = await this.entry(ontologyId);
    const identifiers = await this.identifiers(ontologyId, entry);
    return { items: conceptAttributes(entry.index, concepts, (name) => identifiers.get(name)), layerVersion: entry.version };
  }

  /** Drop the cached index of one ontology (or all). */
  invalidate(ontologyId?: string): void {
    if (ontologyId) this.cache.delete(ontologyId);
    else this.cache.clear();
  }

  // -------------------------------------------------------------------------

  private identifiers(ontologyId: string, entry: CacheEntry): Promise<Map<string, string[]>> {
    entry.identifiers ??= this.prisma.ontologyConcept
      .findMany({
        where: { ontologyId, identifyBy: { isEmpty: false } },
        select: { name: true, identifyBy: true },
        take: SLICE_MAX_CONCEPTS,
      })
      .then((rows) => new Map(rows.map((r) => [r.name, r.identifyBy])));
    // A failed read is not kept: the next request reads again.
    entry.identifiers.catch(() => {
      entry.identifiers = undefined;
    });
    return entry.identifiers;
  }

  private async entry(ontologyId: string): Promise<CacheEntry> {
    const [ontology, model] = await Promise.all([
      this.prisma.ontology.findUnique({ where: { id: ontologyId }, select: { id: true } }),
      this.prisma.ontologyBusinessModel.findUnique({
        where: { ontologyId },
        select: { version: true, projectionStale: true },
      }),
    ]);
    if (!ontology) throw new NotFoundException(`Ontology with ID ${ontologyId} not found`);

    // A failed refresh left the projection behind Postgres: re-project first.
    let stale = model?.projectionStale === true;
    if (stale) stale = !(await this.projection.retryIfStale(ontologyId, true));

    const generation = this.projection.generation(ontologyId);
    const version = model?.version ?? 0;
    const key = `${version}:${generation}`;
    const cached = this.cache.get(ontologyId);
    if (cached && cached.key === key && !stale) {
      // Most recently used last.
      this.cache.delete(ontologyId);
      this.cache.set(ontologyId, cached);
      return cached;
    }

    const busy = this.projection.isRefreshing(ontologyId);
    const started = Date.now();
    const index = await this.load(ontologyId);
    const entry: CacheEntry = { key, version, index };
    if (!stale && !busy && !this.projection.isRefreshing(ontologyId) && this.projection.generation(ontologyId) === generation) {
      this.cache.delete(ontologyId);
      this.cache.set(ontologyId, entry);
      while (this.cache.size > SLICE_CACHE_SIZE) this.cache.delete(this.cache.keys().next().value as string);
    }
    this.logger.debug(
      `Loaded business slice index of ontology ${ontologyId}: ${index.concepts.length} concepts, ${index.relationships.length} relationships in ${Date.now() - started} ms`,
    );
    return entry;
  }

  private async load(ontologyId: string): Promise<SliceIndex> {
    let records;
    try {
      records = await this.neoGraph.readTransaction(async (tx) => {
        const concepts = await tx.run(SLICE_CYPHER.concepts, {
          ontologyId,
          summaryChars: neo4j.int(SUMMARY_CHARS),
          limit: neo4j.int(SLICE_MAX_CONCEPTS),
        });
        const relationships = await tx.run(SLICE_CYPHER.relationships, {
          ontologyId,
          limit: neo4j.int(SLICE_MAX_RELATIONSHIPS),
        });
        return { concepts: concepts.records, relationships: relationships.records };
      });
    } catch (error) {
      this.logger.error(
        `Reading the business projection of ontology ${ontologyId} failed: ${error instanceof Error ? error.message : String(error)}`,
      );
      throw new ServiceUnavailableException('The business graph could not be read; try again shortly');
    }

    if (records.concepts.length >= SLICE_MAX_CONCEPTS || records.relationships.length >= SLICE_MAX_RELATIONSHIPS) {
      this.logger.warn(`Business projection of ontology ${ontologyId} reached the slice read limit; slices are incomplete`);
    }

    const concepts: SliceConceptRow[] = records.concepts.map((r) => ({
      name: r.get('name') as string,
      type: r.get('type') === 'value' ? 'value' : 'entity',
      displayName: str(r.get('displayName')),
      summary: str(r.get('summary')),
      domain: str(r.get('domain')),
      synonyms: strings(r.get('synonyms')),
      extends: strings(r.get('extends')),
      calculated: r.get('calculated') === true,
      status: (str(r.get('status')) as MappingStatus | null) ?? null,
      statusReason: (str(r.get('statusReason')) as MappingStatusReason | null) ?? null,
      sources: [...new Set(strings(r.get('sources')))].sort(),
      attributeCount: num(r.get('attributeCount')),
      linkCount: num(r.get('linkCount')),
      degree: num(r.get('degree')),
    }));

    const relationships: SliceRelationshipRow[] = records.relationships.map((r) => {
      const roleNames = new Map<number, string | null>();
      for (const p of (r.get('plays') as Array<{ position: unknown; roleName: unknown }> | null) ?? []) {
        roleNames.set(num(p.position), str(p.roleName));
      }
      const multiplicity = str(r.get('multiplicity'));
      return {
        key: r.get('key') as string,
        owner: r.get('owner') as string,
        name: r.get('name') as string,
        kind: r.get('kind') as RelationshipKind,
        verbalizes: strings(r.get('verbalizes')),
        multiplicity: multiplicity === 'ManyToOne' || multiplicity === 'OneToOne' ? multiplicity : null,
        roles: strings(r.get('roleConcepts')).map((concept, position) => ({
          concept,
          roleName: roleNames.get(position) ?? null,
          position,
        })),
        calculated: r.get('calculated') === true,
        status: (str(r.get('status')) as MappingStatus | null) ?? null,
        statusReason: (str(r.get('statusReason')) as MappingStatusReason | null) ?? null,
      };
    });

    return new SliceIndex(concepts, relationships);
  }
}
