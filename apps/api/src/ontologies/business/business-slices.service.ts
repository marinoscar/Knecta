import { Injectable, Logger, NotFoundException, ServiceUnavailableException } from '@nestjs/common';
import neo4j, { type ManagedTransaction, type Record as Neo4jRecord } from 'neo4j-driver';
import { itemNotFound } from '../../access/access-items';
import { PrismaService } from '../../prisma/prisma.service';
import { NeoGraphService } from '../../neo-graph/neo-graph.service';
import { BusinessProjectionService } from './business-projection.service';
import type { MappingStatus, MappingStatusReason } from './mapping-status';
import type { RelationshipKind } from './business.types';
import {
  SUMMARY_CHARS,
  NO_STRINGS,
  SliceIndex,
  buildOverview,
  buildSummary,
  withListedSummaryDomains,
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
  type LayerCounts,
  type LayerNotice,
  type NeighbourhoodQuery,
  type SliceConceptRow,
  type SliceRelationshipRow,
} from './business-slices';
import { listedDomains, shownDomains } from './business-domains';

/**
 * Safety limit of one ontology's index (#699), above the size the product
 * guarantees: 2,000 tables are 42,000 concepts. Above it the slices are cut
 * from the entity concepts and links first, and every one says so
 * (`layerTruncated`, `layerTotals`).
 */
export const SLICE_MAX_CONCEPTS = 100000;
export const SLICE_MAX_RELATIONSHIPS = 250000;
/** Rows one page of the projection reads. */
export const SLICE_PAGE_ROWS = 5000;
/** Ontologies whose slice index is kept in memory. */
export const SLICE_CACHE_SIZE = 16;
/**
 * Concepts and relationships of all kept indexes together: least recently
 * used ones go first, the newest always stays.
 */
export const SLICE_CACHE_MAX_ROWS = 250000;

export interface SliceLimits {
  concepts: number;
  relationships: number;
  pageRows: number;
  cacheRows: number;
}

/**
 * Read-only Cypher of the slice endpoints. Every statement filters by
 * `ontologyId` and reads one page: the rows after key `$after`, with an
 * explicit LIMIT (test: business-slices.service.spec.ts).
 * No embedding is read, and a description only as its first 160 characters.
 * ORDER BY names both keys of the range index: a page is then read in index
 * order, where ordering by the name alone sorted the whole layer per page.
 */
export const SLICE_CYPHER = {
  concepts: `
    MATCH (c:Concept {ontologyId: $ontologyId})
    WHERE c.name > $after AND coalesce(c.type = 'value', false) = $values
    WITH c ORDER BY c.ontologyId, c.name LIMIT $limit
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
    WHERE r.key > $after AND coalesce(r.kind = 'link', false) = $links
    WITH r ORDER BY r.ontologyId, r.key LIMIT $limit
    WITH r, [(r)<-[p:PLAYS]-(c) WHERE c.ontologyId = $ontologyId | {position: p.position, roleName: p.roleName}] AS plays
    RETURN r.key AS key, r.owner AS owner, r.name AS name, r.kind AS kind, r.verbalizes AS verbalizes,
           r.multiplicity AS multiplicity, r.roleConcepts AS roleConcepts, r.calculated AS calculated,
           r.status AS status, r.statusReason AS statusReason, plays
    ORDER BY key
    LIMIT $limit`,
} as const;

/** The true counts of the projection, whatever the limits. */
export const SLICE_COUNTS_CYPHER = `
    MATCH (c:Concept {ontologyId: $ontologyId})
    RETURN CASE WHEN c.type = 'value' THEN 'value' ELSE 'entity' END AS kind, count(*) AS count
    UNION ALL
    MATCH (r:ConceptRelationship {ontologyId: $ontologyId})
    RETURN r.kind AS kind, count(*) AS count`;

interface CacheEntry {
  key: string;
  /** Layer version the index was read at (0 before the first write). */
  version: number;
  index: SliceIndex;
  /** Names of the listed domains at that version. */
  listed: string[];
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
  return Array.isArray(v) && v.length > 0 ? v.filter((x): x is string => typeof x === 'string') : NO_STRINGS;
}

function str(v: unknown): string | null {
  return typeof v === 'string' ? v : null;
}

/** Lets waiting requests and timers run. */
const pause = () => new Promise<void>((resolve) => setImmediate(resolve));

/**
 * One copy of a string however often it is read: a concept's name comes back
 * in each of its relationships.
 */
function interner(): <T extends string | null>(v: T) => T {
  const seen = new Map<string, string>();
  return <T extends string | null>(v: T): T => {
    if (v === null) return v;
    const known = seen.get(v);
    if (known !== undefined) return known as T;
    seen.set(v, v);
    return v;
  };
}

type Intern = ReturnType<typeof interner>;

/** Concepts carry the listed spelling of their domain, so every slice groups and filters by it (#1291). */
function withShownDomains(index: SliceIndex, listed: readonly string[]): SliceIndex {
  if (listed.length === 0) return index;
  const shown = shownDomains(listed);
  for (const c of index.concepts) if (c.domain !== null) c.domain = shown(c.domain);
  return index;
}

function conceptRow(r: Neo4jRecord, one: Intern): SliceConceptRow {
  const sources = strings(r.get('sources'));
  return {
    name: one(r.get('name') as string),
    type: r.get('type') === 'value' ? 'value' : 'entity',
    displayName: one(str(r.get('displayName'))),
    summary: str(r.get('summary')),
    domain: one(str(r.get('domain'))),
    synonyms: strings(r.get('synonyms')),
    extends: strings(r.get('extends')).map(one),
    calculated: r.get('calculated') === true,
    status: one(str(r.get('status')) as MappingStatus | null),
    statusReason: one(str(r.get('statusReason')) as MappingStatusReason | null),
    sources: sources.length > 0 ? [...new Set(sources)].sort().map(one) : NO_STRINGS,
    attributeCount: num(r.get('attributeCount')),
    linkCount: num(r.get('linkCount')),
    degree: num(r.get('degree')),
  };
}

function relationshipRow(r: Neo4jRecord, one: Intern): SliceRelationshipRow {
  const roleNames = new Map<number, string | null>();
  for (const p of (r.get('plays') as Array<{ position: unknown; roleName: unknown }> | null) ?? []) {
    roleNames.set(num(p.position), str(p.roleName));
  }
  const multiplicity = str(r.get('multiplicity'));
  return {
    key: r.get('key') as string,
    owner: one(r.get('owner') as string),
    name: one(r.get('name') as string),
    kind: one(r.get('kind') as RelationshipKind),
    verbalizes: strings(r.get('verbalizes')),
    multiplicity: multiplicity === 'ManyToOne' || multiplicity === 'OneToOne' ? multiplicity : null,
    roles: strings(r.get('roleConcepts')).map((concept, position) => ({
      concept: one(concept),
      roleName: one(roleNames.get(position) ?? null),
      position,
    })),
    calculated: r.get('calculated') === true,
    status: one(str(r.get('status')) as MappingStatus | null),
    statusReason: one(str(r.get('statusReason')) as MappingStatusReason | null),
  };
}

/**
 * The slice endpoints of the business layer (epic #202, 4.6; BO.7): summary,
 * overview, paged list, neighbourhood and hierarchy, served from the Neo4j
 * projection (BO.6).
 *
 * Each request reads the layer version from Postgres, retries a stale
 * projection first, then cuts the slice from an in-memory index of the
 * projection. The index, the summary and the overview are cached per
 * ontology, layer version, graph version and projection
 * generation, so an edit or a re-projection (after a rebuild) is seen on the
 * next read, also when another server made it (SRV.1). Nothing is cached
 * while a refresh runs or the projection is stale. The cache is per process,
 * and bounded by the rows it holds as well as by the number of ontologies.
 *
 * The projection is read in pages by key (#699): each page is turned into
 * compact rows before the next is read, and the index is built in steps, so
 * a layer of 42,000 concepts loads whole without blocking other requests.
 */
@Injectable()
export class BusinessSlicesService {
  private readonly logger = new Logger(BusinessSlicesService.name);
  private readonly cache = new Map<string, CacheEntry>();
  /** Loads under way: requests that arrive together (a page asks for several slices) share one. */
  private readonly loading = new Map<string, { key: string; entry: Promise<CacheEntry> }>();
  /** Tests lower these to reach the safety limit with a small fixture. */
  limits: SliceLimits = {
    concepts: SLICE_MAX_CONCEPTS,
    relationships: SLICE_MAX_RELATIONSHIPS,
    pageRows: SLICE_PAGE_ROWS,
    cacheRows: SLICE_CACHE_MAX_ROWS,
  };

  constructor(
    private readonly prisma: PrismaService,
    private readonly neoGraph: NeoGraphService,
    private readonly projection: BusinessProjectionService,
  ) {}

  async summary(ontologyId: string): Promise<BusinessSummary> {
    const entry = await this.entry(ontologyId);
    entry.summary ??= withListedSummaryDomains(buildSummary(entry.index), entry.listed);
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
    const { index } = await this.entry(ontologyId);
    const result = neighbourhood(index, name, query);
    if (!result) throw conceptNotFound(index, name);
    return result;
  }

  async hierarchy(ontologyId: string, parent?: string, limit?: number): Promise<{ rows: HierarchyRow[]; total: number } & LayerNotice> {
    const { index } = await this.entry(ontologyId);
    if (parent !== undefined && !index.byName.has(parent)) {
      throw conceptNotFound(index, parent);
    }
    return { ...hierarchy(index, parent, limit), ...index.notice };
  }

  /**
   * The first attributes of up to 100 concepts for the cards of the "every
   * concept" view (#512): `items` in the order asked, unknown names left out.
   * Which attributes identify a concept is not in the projection, so
   * `identify_by` is read from Postgres once per cached index.
   */
  async attributes(ontologyId: string, concepts: readonly string[]): Promise<{ items: ConceptAttributes[]; layerVersion: number } & LayerNotice> {
    const entry = await this.entry(ontologyId);
    const identifiers = await this.identifiers(ontologyId, entry);
    return { items: conceptAttributes(entry.index, concepts, (name) => identifiers.get(name)), layerVersion: entry.version, ...entry.index.notice };
  }

  /** Drop the cached index of one ontology (or all). */
  invalidate(ontologyId?: string): void {
    // A load under way is answered but not kept.
    for (const map of [this.cache, this.loading]) {
      if (ontologyId) map.delete(ontologyId);
      else map.clear();
    }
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
      this.prisma.ontology.findUnique({ where: { id: ontologyId }, select: { id: true, graphVersion: true } }),
      this.prisma.ontologyBusinessModel.findUnique({
        where: { ontologyId },
        select: { version: true, projectionStale: true, annotations: true },
      }),
    ]);
    if (!ontology) throw itemNotFound('ontology', ontologyId);

    // A failed refresh left the projection behind Postgres: re-project first.
    let stale = model?.projectionStale === true;
    if (stale) stale = !(await this.projection.retryIfStale(ontologyId, true));

    const generation = this.projection.generation(ontologyId);
    const version = model?.version ?? 0;
    // Read with the version, so the listed domains belong to it
    const listed = listedDomains({ annotations: (model?.annotations ?? undefined) as Record<string, unknown> | undefined }).map((d) => d.name);
    // The layer version, then what another server can change without it (SRV.1): a build or a refresh of the projection
    const key = `${version}:${ontology.graphVersion}:${generation}`;
    const cached = this.cache.get(ontologyId);
    if (cached && cached.key === key && !stale) {
      // Most recently used last.
      this.cache.delete(ontologyId);
      this.cache.set(ontologyId, cached);
      return cached;
    }

    const underWay = this.loading.get(ontologyId);
    if (underWay?.key === key) return underWay.entry;

    const keep = !stale && !this.projection.isRefreshing(ontologyId);
    const load = { key, entry: this.load(ontologyId).then((index): CacheEntry => ({ key, version, index: withShownDomains(index, listed), listed })) };
    this.loading.set(ontologyId, load);
    try {
      const entry = await load.entry;
      const current = this.loading.get(ontologyId) === load;
      if (keep && current && !this.projection.isRefreshing(ontologyId) && this.projection.generation(ontologyId) === generation) {
        this.keep(ontologyId, entry);
      }
      return entry;
    } finally {
      if (this.loading.get(ontologyId) === load) this.loading.delete(ontologyId);
    }
  }

  /** Cache an index, then drop the least recently used ones beyond the two bounds. */
  private keep(ontologyId: string, entry: CacheEntry): void {
    this.cache.delete(ontologyId);
    this.cache.set(ontologyId, entry);
    const rows = (e: CacheEntry) => e.index.concepts.length + e.index.relationships.length;
    let total = 0;
    for (const e of this.cache.values()) total += rows(e);
    for (const [id, e] of this.cache) {
      if (this.cache.size === 1 || (this.cache.size <= SLICE_CACHE_SIZE && total <= this.limits.cacheRows)) break;
      this.cache.delete(id);
      total -= rows(e);
    }
  }

  private async load(ontologyId: string): Promise<SliceIndex> {
    const started = Date.now();
    let read;
    try {
      // The driver may run the work again after a transient error: it starts from nothing each time.
      read = await this.neoGraph.readTransaction((tx) => this.readLayer(tx, ontologyId));
    } catch (error) {
      this.logger.error(
        `Reading the business projection of ontology ${ontologyId} failed: ${error instanceof Error ? error.message : String(error)}`,
      );
      throw new ServiceUnavailableException('The business graph could not be read; try again shortly');
    }
    const { counts, concepts, relationships } = read;
    const conceptTotal = counts.entities + counts.valueTypes;
    const relationshipTotal = counts.attributes + counts.links + counts.flags;
    const cut = conceptTotal > this.limits.concepts || relationshipTotal > this.limits.relationships;
    if (cut) {
      this.logger.warn(
        `Business projection of ontology ${ontologyId} is above the slice limit: ${concepts.length} of ${conceptTotal} concepts and ${relationships.length} of ${relationshipTotal} relationships loaded`,
      );
    }
    const index = await SliceIndex.build(concepts, relationships, cut ? counts : undefined, pause);
    this.logger.debug(
      `Loaded business slice index of ontology ${ontologyId}: ${concepts.length} concepts, ${relationships.length} relationships in ${Date.now() - started} ms`,
    );
    return index;
  }

  /** The projection page by page, entity concepts and links first: they are what stays when a limit cuts it. */
  private async readLayer(
    tx: ManagedTransaction,
    ontologyId: string,
  ): Promise<{ counts: LayerCounts; concepts: SliceConceptRow[]; relationships: SliceRelationshipRow[] }> {
    const counts: LayerCounts = { entities: 0, valueTypes: 0, attributes: 0, links: 0, flags: 0 };
    const countOf: Record<string, keyof LayerCounts> = {
      entity: 'entities',
      value: 'valueTypes',
      attribute: 'attributes',
      link: 'links',
      flag: 'flags',
    };
    for (const r of (await tx.run(SLICE_COUNTS_CYPHER, { ontologyId })).records) {
      const field = countOf[r.get('kind') as string];
      if (field) counts[field] = num(r.get('count'));
    }

    const one = interner();
    const concepts: SliceConceptRow[] = [];
    const relationships: SliceRelationshipRow[] = [];
    const readPages = async <T>(
      into: T[],
      max: number,
      cypher: string,
      params: Record<string, unknown>,
      keyOf: (row: T) => string,
      toRow: (r: Neo4jRecord, one: Intern) => T,
    ) => {
      let after = '';
      while (into.length < max) {
        const limit = Math.min(this.limits.pageRows, max - into.length);
        const { records } = await tx.run(cypher, { ontologyId, after, limit: neo4j.int(limit), ...params });
        for (const r of records) into.push(toRow(r, one));
        if (records.length < limit) return;
        after = keyOf(into[into.length - 1]);
      }
    };
    for (const values of [false, true]) {
      const params = { values, summaryChars: neo4j.int(SUMMARY_CHARS) };
      await readPages(concepts, this.limits.concepts, SLICE_CYPHER.concepts, params, (c) => c.name, conceptRow);
    }
    for (const links of [true, false]) {
      await readPages(relationships, this.limits.relationships, SLICE_CYPHER.relationships, { links }, (r) => r.key, relationshipRow);
    }
    return { counts, concepts, relationships };
  }
}

/** A concept above the safety limit exists but was not loaded: the message does not deny it. */
function conceptNotFound(index: SliceIndex, name: string): NotFoundException {
  return new NotFoundException(
    index.cutFrom
      ? `Concept "${name}" is not in the loaded part of this ontology, which is above the size limit of the business screens`
      : `Concept "${name}" not found in this ontology`,
  );
}
