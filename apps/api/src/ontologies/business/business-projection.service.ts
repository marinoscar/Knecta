import { Injectable, Logger, NotFoundException } from '@nestjs/common';
import neo4j, { type ManagedTransaction } from 'neo4j-driver';
import { PrismaService } from '../../prisma/prisma.service';
import { NeoGraphService } from '../../neo-graph/neo-graph.service';
import { NeoVectorService } from '../../neo-graph/neo-vector.service';
import { EmbeddingService } from '../../embedding/embedding.service';
import type { EmbeddingProvider } from '../../embedding/providers/embedding-provider.interface';
import { BusinessOntologyReadService } from './business-ontology-read.service';
import {
  affectedConcepts,
  buildBusinessProjection,
  embeddingHash,
  type BusinessProjection,
  type ProjectedConcept,
  type ProjectedRelationship,
} from './business-projection-plan';

/** Vector index names (epic #202, BO.6). Search (BO.8) queries these labels. */
export const CONCEPT_EMBEDDING_INDEX = 'concept_embedding';
export const CONCEPT_RELATIONSHIP_EMBEDDING_INDEX = 'concept_relationship_embedding';

/** Range indexes of the business projection. Names are stable for IF NOT EXISTS. */
export const BUSINESS_GRAPH_INDEXES = [
  'CREATE INDEX concept_ontology_id IF NOT EXISTS FOR (n:Concept) ON (n.ontologyId)',
  'CREATE INDEX concept_ontology_id_name IF NOT EXISTS FOR (n:Concept) ON (n.ontologyId, n.name)',
  'CREATE INDEX concept_ontology_id_domain IF NOT EXISTS FOR (n:Concept) ON (n.ontologyId, n.domain)',
  'CREATE INDEX concept_relationship_ontology_id IF NOT EXISTS FOR (n:ConceptRelationship) ON (n.ontologyId)',
  'CREATE INDEX concept_relationship_ontology_id_key IF NOT EXISTS FOR (n:ConceptRelationship) ON (n.ontologyId, n.key)',
  'CREATE INDEX concept_relationship_ontology_id_owner IF NOT EXISTS FOR (n:ConceptRelationship) ON (n.ontologyId, n.owner)',
];

const EMBEDDING_BATCH_SIZE = 100;

type EmbeddingAction = 'keep' | 'set' | 'clear';
interface EmbeddingChange {
  action: EmbeddingAction;
  embedding: number[] | null;
  embeddingHash: string | null;
}

/** What one refresh did; returned for tests and logs. */
export interface ProjectionRefreshResult {
  full: boolean;
  /** Concepts written (named + referrers, or all). */
  projected: string[];
  /** Concepts whose nodes were removed (partial refresh only; a full refresh removes by difference). */
  removed: string[];
  /** Texts sent to the embedding provider. */
  embedded: number;
}

// ---------------------------------------------------------------------------
// Cypher. None of these writes a Dataset, Field or Metric node: Dataset is
// only MATCHed, as the target of MAPS_TO (test: business-projection.service.spec.ts).
// ---------------------------------------------------------------------------

export const PROJECTION_CYPHER = {
  priorNeighbours: `
    MATCH (c:Concept {ontologyId: $ontologyId})-[:PLAYS]->(:ConceptRelationship {ontologyId: $ontologyId})<-[:PLAYS]-(n:Concept {ontologyId: $ontologyId})
    WHERE c.name IN $names
    RETURN collect(DISTINCT n.name) AS names`,
  existingHashes: `
    MATCH (n {ontologyId: $ontologyId})
    WHERE (n:Concept AND ($full OR n.name IN $names)) OR (n:ConceptRelationship AND ($full OR n.owner IN $names))
    RETURN CASE WHEN n:Concept THEN 'c:' + n.name ELSE 'r:' + n.key END AS id, n.embeddingHash AS hash`,
  removeRelationshipsOfRemoved: `
    MATCH (r:ConceptRelationship {ontologyId: $ontologyId})
    WHERE CASE WHEN $full THEN NOT r.owner IN $keep ELSE r.owner IN $removed END
    DETACH DELETE r`,
  removeConcepts: `
    MATCH (c:Concept {ontologyId: $ontologyId})
    WHERE CASE WHEN $full THEN NOT c.name IN $keep ELSE c.name IN $removed END
    DETACH DELETE c`,
  removeStaleRelationships: `
    MATCH (r:ConceptRelationship {ontologyId: $ontologyId})
    WHERE r.owner IN $project AND NOT r.key IN $keys
    DETACH DELETE r`,
  removeOutgoingEdges: `
    MATCH (c:Concept {ontologyId: $ontologyId})-[e:EXTENDS|MAPS_TO]->()
    WHERE c.name IN $project
    DELETE e`,
  removePlays: `
    MATCH ()-[p:PLAYS]->(r:ConceptRelationship {ontologyId: $ontologyId})
    WHERE r.owner IN $project
    DELETE p`,
  upsertConcepts: `
    UNWIND $rows AS row
    MERGE (c:Concept {ontologyId: $ontologyId, name: row.name})
    SET c += row.props
    FOREACH (_ IN CASE WHEN row.action = 'set' THEN [1] ELSE [] END |
      SET c.embedding = row.embedding, c.embeddingHash = row.embeddingHash)
    FOREACH (_ IN CASE WHEN row.action = 'clear' THEN [1] ELSE [] END |
      REMOVE c.embedding, c.embeddingHash)`,
  upsertRelationships: `
    UNWIND $rows AS row
    MERGE (r:ConceptRelationship {ontologyId: $ontologyId, key: row.key})
    SET r += row.props
    FOREACH (_ IN CASE WHEN row.action = 'set' THEN [1] ELSE [] END |
      SET r.embedding = row.embedding, r.embeddingHash = row.embeddingHash)
    FOREACH (_ IN CASE WHEN row.action = 'clear' THEN [1] ELSE [] END |
      REMOVE r.embedding, r.embeddingHash)`,
  createPlays: `
    UNWIND $rows AS row
    MATCH (c:Concept {ontologyId: $ontologyId, name: row.concept})
    MATCH (r:ConceptRelationship {ontologyId: $ontologyId, key: row.key})
    CREATE (c)-[:PLAYS {position: row.position, roleName: row.roleName}]->(r)`,
  createExtends: `
    UNWIND $rows AS row
    MATCH (a:Concept {ontologyId: $ontologyId, name: row.from})
    MATCH (b:Concept {ontologyId: $ontologyId, name: row.to})
    CREATE (a)-[:EXTENDS]->(b)`,
  createMapsTo: `
    UNWIND $rows AS row
    MATCH (c:Concept {ontologyId: $ontologyId, name: row.concept})
    MATCH (d:Dataset {ontologyId: $ontologyId, name: row.dataset})
    CREATE (c)-[:MAPS_TO {via: row.via}]->(d)`,
  updateCounts: `
    UNWIND $rows AS row
    MATCH (c:Concept {ontologyId: $ontologyId, name: row.name})
    SET c.linkCount = row.linkCount, c.degree = row.degree`,
  removeAll: `
    MATCH (n {ontologyId: $ontologyId})
    WHERE n:Concept OR n:ConceptRelationship
    DETACH DELETE n`,
} as const;

function int(n: number) {
  return neo4j.int(n);
}

function conceptProps(c: ProjectedConcept): Record<string, unknown> {
  return {
    type: c.type,
    displayName: c.displayName,
    description: c.description,
    domain: c.domain,
    synonyms: c.synonyms,
    extends: c.extends,
    calculated: c.calculated,
    status: c.status,
    statusReason: c.statusReason,
    statusReasons: c.statusReasons,
    attributeCount: int(c.attributeCount),
    linkCount: int(c.linkCount),
    degree: int(c.degree),
  };
}

function relationshipProps(r: ProjectedRelationship): Record<string, unknown> {
  return {
    owner: r.owner,
    name: r.name,
    kind: r.kind,
    description: r.description,
    verbalizes: r.verbalizes,
    multiplicity: r.multiplicity,
    arity: int(r.arity),
    roleConcepts: r.roleConcepts,
    calculated: r.calculated,
    status: r.status,
    statusReason: r.statusReason,
  };
}

/**
 * The Neo4j projection of the business layer (epic #202, 4.4; BO.6).
 *
 * Postgres is the source of truth; the projection is rebuilt from it, never
 * edited in place. One refresh is one Neo4j write transaction: a failure
 * leaves the previous projection and marks the business model
 * `projection_stale`, so the next refresh or read re-projects the whole
 * layer. Refreshes of one ontology run one at a time.
 */
@Injectable()
export class BusinessProjectionService {
  private readonly logger = new Logger(BusinessProjectionService.name);
  private readonly reader: BusinessOntologyReadService;
  private readonly queues = new Map<string, Promise<unknown>>();
  /** Bumped after every refresh or removal of an ontology's projection (BO.7 slice cache key). */
  private readonly generations = new Map<string, number>();
  private rangeIndexesEnsured = false;
  private readonly vectorIndexesEnsured = new Set<number>();

  constructor(
    private readonly prisma: PrismaService,
    private readonly neoGraph: NeoGraphService,
    private readonly neoVector: NeoVectorService,
    private readonly embeddingService: EmbeddingService,
  ) {
    // Its own reader: the read service calls retryIfStale, so it cannot be injected here.
    this.reader = new BusinessOntologyReadService(prisma);
  }

  /**
   * Re-project the named concepts and every concept that references them
   * (its document or mapping names one of them). Names may include concepts
   * that no longer exist (deleted, the old name of a rename): their nodes are
   * removed. Without names, or while the projection is stale, the whole
   * ontology. Throws after marking the projection stale when Neo4j fails.
   */
  async refresh(ontologyId: string, conceptNames?: string[]): Promise<ProjectionRefreshResult | null> {
    return this.serialize(ontologyId, () => this.doRefresh(ontologyId, conceptNames));
  }

  /** Remove the whole business projection of an ontology (its Concept and ConceptRelationship nodes). */
  async removeAll(ontologyId: string): Promise<void> {
    await this.serialize(ontologyId, () =>
      this.neoGraph.writeTransaction(async (tx) => {
        await tx.run(PROJECTION_CYPHER.removeAll, { ontologyId });
      }),
    );
    this.logger.log(`Removed the business projection of ontology ${ontologyId}`);
  }

  /**
   * Re-project the whole layer when the last refresh failed. Never throws.
   * Pass `stale` when the caller already read the flag (saves a query).
   * Returns true when a retry ran and succeeded.
   */
  async retryIfStale(ontologyId: string, stale?: boolean): Promise<boolean> {
    try {
      let isStale = stale;
      if (isStale === undefined) {
        const row = await this.prisma.ontologyBusinessModel.findUnique({
          where: { ontologyId },
          select: { projectionStale: true },
        });
        isStale = row?.projectionStale === true;
      }
      if (!isStale) return false;
      await this.refresh(ontologyId);
      return true;
    } catch (error) {
      this.logger.warn(`Retry of the stale business projection of ontology ${ontologyId} failed: ${message(error)}`);
      return false;
    }
  }

  /**
   * How many refreshes or removals of this ontology's projection finished in
   * this process. Readers that cache what they read from the projection
   * (BusinessSlicesService) key the cache on it, so a re-projection without a
   * layer version change (after a rebuild) is seen.
   */
  generation(ontologyId: string): number {
    return this.generations.get(ontologyId) ?? 0;
  }

  /** True while a refresh or removal of this ontology's projection is queued or running. */
  isRefreshing(ontologyId: string): boolean {
    return this.queues.has(ontologyId);
  }

  // -------------------------------------------------------------------------

  private async serialize<T>(ontologyId: string, work: () => Promise<T>): Promise<T> {
    const previous = this.queues.get(ontologyId) ?? Promise.resolve();
    const next = previous.catch(() => undefined).then(work);
    this.queues.set(ontologyId, next);
    try {
      return await next;
    } finally {
      this.generations.set(ontologyId, (this.generations.get(ontologyId) ?? 0) + 1);
      if (this.queues.get(ontologyId) === next) this.queues.delete(ontologyId);
    }
  }

  private async doRefresh(ontologyId: string, conceptNames?: string[]): Promise<ProjectionRefreshResult | null> {
    let layer;
    try {
      layer = await this.reader.loadLayer(ontologyId, { withSemanticModel: true });
    } catch (error) {
      if (error instanceof NotFoundException) return null;
      throw error;
    }
    const wasStale = layer.model?.projectionStale === true;
    const full = conceptNames === undefined || wasStale;
    const input = { document: layer.document, mappings: layer.mappings, semanticModel: layer.ontology.semanticModel ?? null };
    const allNames = layer.document.concepts.map((c) => c.name);
    const { project, removed } = full ? { project: allNames, removed: [] as string[] } : affectedConcepts(input, conceptNames);
    if (!full && project.length === 0 && removed.length === 0) {
      return { full, projected: [], removed: [], embedded: 0 };
    }

    const whole = buildBusinessProjection(input);
    const projectSet = new Set(project);
    const relationships = whole.relationships.filter((r) => projectSet.has(r.owner));
    const keys = new Set(relationships.map((r) => r.key));
    const plan: BusinessProjection = {
      concepts: whole.concepts.filter((c) => projectSet.has(c.name)),
      relationships,
      plays: whole.plays.filter((p) => keys.has(p.key)),
      extends: whole.extends.filter((e) => projectSet.has(e.from)),
      mapsTo: whole.mapsTo.filter((m) => projectSet.has(m.concept)),
    };

    try {
      await this.ensureRangeIndexes();
      const provider = this.provider();
      if (provider) await this.ensureVectorIndexes(provider);
      const { changes, embedded } = await this.embeddingChanges(ontologyId, plan, full, project, provider);

      await this.neoGraph.writeTransaction(async (tx) => {
        await this.write(tx, ontologyId, { full, project, removed, keep: allNames, plan, whole, changes });
      });

      if (wasStale) await this.setStale(ontologyId, false);
      this.logger.log(
        `Projected business layer of ontology ${ontologyId}: ${full ? 'full' : 'partial'}, ${project.length} concepts, ${removed.length} removed, ${embedded} embedded`,
      );
      return { full, projected: project, removed, embedded };
    } catch (error) {
      await this.setStale(ontologyId, true).catch((e) =>
        this.logger.error(`Could not mark the business projection of ontology ${ontologyId} stale: ${message(e)}`),
      );
      throw error;
    }
  }

  private async write(
    tx: ManagedTransaction,
    ontologyId: string,
    args: {
      full: boolean;
      project: string[];
      removed: string[];
      keep: string[];
      plan: BusinessProjection;
      whole: BusinessProjection;
      changes: Map<string, EmbeddingChange>;
    },
  ): Promise<void> {
    const { full, project, removed, keep, plan, whole, changes } = args;
    const p = { ontologyId };

    // Concepts whose link counts may change without being re-projected:
    // the old and new partners of the re-projected concepts.
    let partners = new Set<string>();
    if (!full) {
      const prior = await tx.run(PROJECTION_CYPHER.priorNeighbours, { ...p, names: [...project, ...removed] });
      const names = (prior.records[0]?.get('names') as string[] | undefined) ?? [];
      partners = new Set(names);
      for (const r of plan.relationships) {
        if (r.kind === 'link') for (const c of r.roleConcepts) partners.add(c);
      }
      for (const n of project) partners.delete(n);
    }

    if (full || removed.length > 0) {
      await tx.run(PROJECTION_CYPHER.removeRelationshipsOfRemoved, { ...p, full, keep, removed });
      await tx.run(PROJECTION_CYPHER.removeConcepts, { ...p, full, keep, removed });
    }
    if (project.length > 0) {
      const keys = plan.relationships.map((r) => r.key);
      await tx.run(PROJECTION_CYPHER.removeStaleRelationships, { ...p, project, keys });
      await tx.run(PROJECTION_CYPHER.removeOutgoingEdges, { ...p, project });
      await tx.run(PROJECTION_CYPHER.removePlays, { ...p, project });
    }

    const keepChange: EmbeddingChange = { action: 'keep', embedding: null, embeddingHash: null };
    const run = async (cypher: string, rows: unknown[]) => {
      if (rows.length > 0) await tx.run(cypher, { ...p, rows });
    };
    await run(
      PROJECTION_CYPHER.upsertConcepts,
      plan.concepts.map((c) => ({ name: c.name, props: conceptProps(c), ...(changes.get(`c:${c.name}`) ?? keepChange) })),
    );
    await run(
      PROJECTION_CYPHER.upsertRelationships,
      plan.relationships.map((r) => ({ key: r.key, props: relationshipProps(r), ...(changes.get(`r:${r.key}`) ?? keepChange) })),
    );
    await run(
      PROJECTION_CYPHER.createPlays,
      plan.plays.map((x) => ({ ...x, position: int(x.position) })),
    );
    await run(PROJECTION_CYPHER.createExtends, plan.extends);
    await run(PROJECTION_CYPHER.createMapsTo, plan.mapsTo);
    if (partners.size > 0) {
      await run(
        PROJECTION_CYPHER.updateCounts,
        whole.concepts
          .filter((c) => partners.has(c.name))
          .map((c) => ({ name: c.name, linkCount: int(c.linkCount), degree: int(c.degree) })),
      );
    }
  }

  /** Which nodes get a new embedding, keep theirs, or lose it. Never throws. */
  private async embeddingChanges(
    ontologyId: string,
    plan: BusinessProjection,
    full: boolean,
    names: string[],
    provider: EmbeddingProvider | null,
  ): Promise<{ changes: Map<string, EmbeddingChange>; embedded: number }> {
    const changes = new Map<string, EmbeddingChange>();
    if (!provider) return { changes, embedded: 0 };
    const providerName = provider.getProviderName();
    const dims = provider.getDimensions();

    const existing = new Map<string, string | null>();
    const result = await this.neoGraph.readTransaction((tx) =>
      tx.run(PROJECTION_CYPHER.existingHashes, { ontologyId, full, names }),
    );
    for (const record of result?.records ?? []) {
      existing.set(record.get('id') as string, (record.get('hash') as string | null) ?? null);
    }

    const pending: Array<{ id: string; text: string; hash: string }> = [];
    const consider = (id: string, text: string) => {
      if (!text.trim()) {
        if (existing.get(id)) changes.set(id, { action: 'clear', embedding: null, embeddingHash: null });
        return;
      }
      const hash = embeddingHash(text, providerName, dims);
      if (existing.get(id) === hash) return; // unchanged: keep
      pending.push({ id, text, hash });
    };
    for (const c of plan.concepts) consider(`c:${c.name}`, c.embeddingText);
    for (const r of plan.relationships) consider(`r:${r.key}`, r.embeddingText);

    let embedded = 0;
    for (let i = 0; i < pending.length; i += EMBEDDING_BATCH_SIZE) {
      const chunk = pending.slice(i, i + EMBEDDING_BATCH_SIZE);
      try {
        const vectors = await provider.generateEmbeddings(chunk.map((x) => x.text));
        chunk.forEach((x, j) => changes.set(x.id, { action: 'set', embedding: vectors[j], embeddingHash: x.hash }));
        embedded += chunk.length;
      } catch (error) {
        // A stale vector would mislead search; drop it, the next refresh retries.
        this.logger.warn(`Embedding ${chunk.length} business texts of ontology ${ontologyId} failed: ${message(error)}`);
        chunk.forEach((x) => changes.set(x.id, { action: 'clear', embedding: null, embeddingHash: null }));
      }
    }
    return { changes, embedded };
  }

  private provider(): EmbeddingProvider | null {
    try {
      return this.embeddingService.getProvider();
    } catch {
      return null; // no embedding provider configured: project without vectors
    }
  }

  private async ensureRangeIndexes(): Promise<void> {
    if (this.rangeIndexesEnsured) return;
    try {
      await this.neoGraph.writeTransaction(async (tx) => {
        for (const statement of BUSINESS_GRAPH_INDEXES) await tx.run(statement);
      });
      this.rangeIndexesEnsured = true;
    } catch (error) {
      this.logger.warn(`Failed to ensure business graph indexes: ${message(error)}`);
    }
  }

  private async ensureVectorIndexes(provider: EmbeddingProvider): Promise<void> {
    const dims = provider.getDimensions();
    if (this.vectorIndexesEnsured.has(dims)) return;
    try {
      await this.neoVector.ensureVectorIndex(CONCEPT_EMBEDDING_INDEX, 'Concept', 'embedding', dims, 'cosine');
      await this.neoVector.ensureVectorIndex(
        CONCEPT_RELATIONSHIP_EMBEDDING_INDEX,
        'ConceptRelationship',
        'embedding',
        dims,
        'cosine',
      );
      this.vectorIndexesEnsured.add(dims);
    } catch (error) {
      this.logger.warn(`Failed to ensure business vector indexes: ${message(error)}`);
    }
  }

  /** Raw SQL so the business model's updatedAt (a user-visible edit time) is not touched. */
  private async setStale(ontologyId: string, stale: boolean): Promise<void> {
    await this.prisma.$executeRaw`UPDATE ontology_business_models SET projection_stale = ${stale} WHERE ontology_id = ${ontologyId}::uuid`;
  }
}

function message(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
