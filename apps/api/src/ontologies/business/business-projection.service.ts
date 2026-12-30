import { Injectable, Logger, NotFoundException } from '@nestjs/common';
import neo4j, { type ManagedTransaction } from 'neo4j-driver';
import { errorKind } from '../../common/utils/error-kind';
import { yieldToEventLoop } from '../../common/utils/yield-to-event-loop';
import { withAiUsageDefault } from '../../ai-usage/ai-usage-context';
import { PrismaService } from '../../prisma/prisma.service';
import { NeoGraphService } from '../../neo-graph/neo-graph.service';
import { NeoVectorService } from '../../neo-graph/neo-vector.service';
import { NEO_BATCH_ROWS, batchesOf, breather, deleteInBatches, toCount, writeWith, type BatchHooks } from '../../neo-graph/neo-batch.util';
import { embedInBatches } from '../../embedding/embed-in-batches';
import { EmbeddingService } from '../../embedding/embedding.service';
import type { EmbeddingProvider } from '../../embedding/providers/embedding-provider.interface';
import { embeddingOutcome, type EmbeddingOutcome, type EmbeddingProgress } from '../build/embedding-outcome';
import { BusinessOntologyReadService } from './business-ontology-read.service';
import { GraphFence, ProjectionSupersededError } from '../build/graph-fence';
import { bumpGraphVersion } from '../graph-version';
import {
  affectedConcepts,
  buildBusinessProjectionInSlices,
  embeddingHash,
  type BusinessProjection,
  type ProjectedConcept,
  type ProjectedRelationship,
} from './business-projection-plan';
import { outsideRequestBudget, waitWithinBudget } from '../../common/request-budget';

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

/** Wait (at most 300 s) until the indexes are online: a new index on a large graph populates in the background. */
const AWAIT_INDEXES = 'CALL db.awaitIndexes(300)';

/** What a read keeps of its time to answer after it waited for a refresh. */
const READ_RESERVE_MS = 15_000;

const EMBEDDING_BATCH_SIZE = 100;

/** Most concepts a refresh writes, or removes, in one transaction; above that it writes in batches (OB.3). */
export const SINGLE_TRANSACTION_CONCEPTS = 1000;

/** Progress of a refresh, for whoever waits for it. */
export interface ProjectionHooks {
  /** Awaited before each transaction that writes nodes or vectors; what it throws ends the refresh, which leaves the projection stale (#772). */
  beforeBatch?: BatchHooks['beforeBatch'];
  /** Awaited first in each of those transactions. A `WriteRefusedError` ends the refresh like `beforeBatch`. */
  inWrite?: BatchHooks['inWrite'];
  /** Concepts fully written (node, relationships and edges) and concepts to write; after each batch. */
  onProjectProgress?: (done: number, total: number) => void;
  /** The main write has committed; the vectors of the new and changed texts come next. */
  onProjected?: () => void;
  onEmbedProgress?: EmbeddingProgress;
}

/** What the main write does to a node's vector: leave it, or remove it (and its hash). */
type EmbeddingAction = 'keep' | 'clear';

/** A node whose text is new or changed: embedded after the main write, in batches. */
interface PendingEmbedding {
  kind: 'concept' | 'relationship';
  /** Concept name or relationship key. */
  key: string;
  text: string;
  hash: string;
}

/** What one refresh did; returned for tests and logs. */
export interface ProjectionRefreshResult {
  full: boolean;
  /** Concepts written (named + referrers, or all). */
  projected: string[];
  /** Concepts whose nodes were removed (partial refresh only; a full refresh removes by difference). */
  removed: string[];
  /** Vectors stored (texts embedded and written to their nodes). */
  embedded: number;
  /** The embedding phase: texts that were new or changed, and what became of them. */
  embedding: EmbeddingOutcome;
}

const NOTHING_TO_EMBED: EmbeddingOutcome = { total: 0, stored: 0, failed: 0, noProvider: false, errorCode: null };

/** The ontology is being deleted, or is gone: the refresh ends without an error (#747). */
class OntologyGoingError extends Error {}

// ---------------------------------------------------------------------------
// Cypher. None of these writes a Dataset, Field or Metric node: Dataset is
// only MATCHed, as the target of MAPS_TO (test: business-projection.service.spec.ts).
//
// Speed (BO.18, #235; times in docs/specs/ONTOLOGY.md): every statement is
// anchored on a composite range index, and statements that find Concept or
// ConceptRelationship nodes by name or key carry a USING INDEX SEEK hint.
// Neo4j plans from statistics that lag behind a refresh that has just created
// thousands of nodes: without the hint it chose an index scan plus a filter
// for every UNWIND row (3,000 x 3,000 = 9M rows; a plain USING INDEX hint
// was satisfied the same way), and one full refresh of the 3,000-concept
// fixture took 7 to 26 s. Nodes are created by a MATCH-then-CREATE pair
// rather than MERGE, because MERGE takes no hint. Dataset nodes are written
// in an earlier transaction, so their statistics are current and the planner
// finds their index without a hint (which would fail on a graph that lacks
// the index). The statements of one transaction are pipelined (see write()).
//
// Batches (#690, OB.3): a refresh of more than SINGLE_TRANSACTION_CONCEPTS
// concepts runs the same statements over batches, one transaction each, and
// finds the nodes to remove in code: `NOT ... IN $keep` over a whole layer
// is what the *ByName and *ByKey deletions replace (see writeInBatches()).
//
// Memory (#535): the main write carries no vector. setConceptEmbeddings and
// setRelationshipEmbeddings store the vectors of one embedding batch, in a
// transaction of their own (see storeEmbeddings()).
// ---------------------------------------------------------------------------

export const PROJECTION_CYPHER = {
  priorNeighbours: `
    MATCH (c:Concept {ontologyId: $ontologyId}) USING INDEX SEEK c:Concept(ontologyId, name)
    WHERE c.name IN $names
    MATCH (c)-[:PLAYS]->(r:ConceptRelationship)<-[:PLAYS]-(n:Concept)
    WHERE r.ontologyId = $ontologyId AND n.ontologyId = $ontologyId
    RETURN collect(DISTINCT n.name) AS names`,
  existingHashes: `
    MATCH (n:Concept {ontologyId: $ontologyId})
    RETURN 'c:' + n.name AS id, n.embeddingHash AS hash
    UNION ALL
    MATCH (n:ConceptRelationship {ontologyId: $ontologyId})
    RETURN 'r:' + n.key AS id, n.embeddingHash AS hash`,
  existingHashesOf: `
    MATCH (n:Concept {ontologyId: $ontologyId}) USING INDEX SEEK n:Concept(ontologyId, name)
    WHERE n.name IN $names
    RETURN 'c:' + n.name AS id, n.embeddingHash AS hash
    UNION ALL
    MATCH (n:ConceptRelationship {ontologyId: $ontologyId}) USING INDEX SEEK n:ConceptRelationship(ontologyId, owner)
    WHERE n.owner IN $names
    RETURN 'r:' + n.key AS id, n.embeddingHash AS hash`,
  removeRelationshipsOfRemoved: `
    MATCH (r:ConceptRelationship {ontologyId: $ontologyId})
    WHERE CASE WHEN $full THEN NOT r.owner IN $keep ELSE r.owner IN $removed END
    DETACH DELETE r`,
  removeConcepts: `
    MATCH (c:Concept {ontologyId: $ontologyId})
    WHERE CASE WHEN $full THEN NOT c.name IN $keep ELSE c.name IN $removed END
    DETACH DELETE c`,
  removeStaleRelationships: `
    MATCH (r:ConceptRelationship {ontologyId: $ontologyId}) USING INDEX SEEK r:ConceptRelationship(ontologyId, owner)
    WHERE r.owner IN $project AND NOT r.key IN $keys
    DETACH DELETE r`,
  removeOutgoingEdges: `
    MATCH (c:Concept {ontologyId: $ontologyId}) USING INDEX SEEK c:Concept(ontologyId, name)
    WHERE c.name IN $project
    MATCH (c)-[e:EXTENDS|MAPS_TO]->()
    DELETE e`,
  removePlays: `
    MATCH (r:ConceptRelationship {ontologyId: $ontologyId}) USING INDEX SEEK r:ConceptRelationship(ontologyId, owner)
    WHERE r.owner IN $project
    MATCH ()-[p:PLAYS]->(r)
    DELETE p`,
  createConcepts: `
    UNWIND $names AS name
    OPTIONAL MATCH (c:Concept {ontologyId: $ontologyId, name: name}) USING INDEX SEEK c:Concept(ontologyId, name)
    WITH name WHERE c IS NULL
    CREATE (:Concept {ontologyId: $ontologyId, name: name})`,
  upsertConcepts: `
    UNWIND $rows AS row
    MATCH (c:Concept {ontologyId: $ontologyId, name: row.name}) USING INDEX SEEK c:Concept(ontologyId, name)
    SET c += row.props`,
  createRelationships: `
    UNWIND $keys AS key
    OPTIONAL MATCH (r:ConceptRelationship {ontologyId: $ontologyId, key: key}) USING INDEX SEEK r:ConceptRelationship(ontologyId, key)
    WITH key WHERE r IS NULL
    CREATE (:ConceptRelationship {ontologyId: $ontologyId, key: key})`,
  upsertRelationships: `
    UNWIND $rows AS row
    MATCH (r:ConceptRelationship {ontologyId: $ontologyId, key: row.key}) USING INDEX SEEK r:ConceptRelationship(ontologyId, key)
    SET r += row.props`,
  createPlays: `
    UNWIND $rows AS row
    MATCH (c:Concept {ontologyId: $ontologyId, name: row.concept}) USING INDEX SEEK c:Concept(ontologyId, name)
    MATCH (r:ConceptRelationship {ontologyId: $ontologyId, key: row.key}) USING INDEX SEEK r:ConceptRelationship(ontologyId, key)
    CREATE (c)-[:PLAYS {position: row.position, roleName: row.roleName}]->(r)`,
  createExtends: `
    UNWIND $rows AS row
    MATCH (a:Concept {ontologyId: $ontologyId, name: row.from}) USING INDEX SEEK a:Concept(ontologyId, name)
    MATCH (b:Concept {ontologyId: $ontologyId, name: row.to}) USING INDEX SEEK b:Concept(ontologyId, name)
    CREATE (a)-[:EXTENDS]->(b)`,
  createMapsTo: `
    UNWIND $rows AS row
    MATCH (c:Concept {ontologyId: $ontologyId, name: row.concept}) USING INDEX SEEK c:Concept(ontologyId, name)
    MATCH (d:Dataset {ontologyId: $ontologyId, name: row.dataset})
    CREATE (c)-[:MAPS_TO {via: row.via}]->(d)`,
  updateCounts: `
    UNWIND $rows AS row
    MATCH (c:Concept {ontologyId: $ontologyId, name: row.name}) USING INDEX SEEK c:Concept(ontologyId, name)
    SET c.linkCount = row.linkCount, c.degree = row.degree`,
  setConceptEmbeddings: `
    UNWIND $rows AS row
    MATCH (c:Concept {ontologyId: $ontologyId, name: row.name}) USING INDEX SEEK c:Concept(ontologyId, name)
    SET c.embedding = row.embedding, c.embeddingHash = row.embeddingHash`,
  setRelationshipEmbeddings: `
    UNWIND $rows AS row
    MATCH (r:ConceptRelationship {ontologyId: $ontologyId, key: row.key}) USING INDEX SEEK r:ConceptRelationship(ontologyId, key)
    SET r.embedding = row.embedding, r.embeddingHash = row.embeddingHash`,
  removeRelationshipsByKey: `
    MATCH (r:ConceptRelationship {ontologyId: $ontologyId}) USING INDEX SEEK r:ConceptRelationship(ontologyId, key)
    WHERE r.key IN $keys
    DETACH DELETE r`,
  removeConceptsByName: `
    MATCH (c:Concept {ontologyId: $ontologyId}) USING INDEX SEEK c:Concept(ontologyId, name)
    WHERE c.name IN $names
    DETACH DELETE c`,
  removeSomeRelationships: `
    MATCH (r:ConceptRelationship {ontologyId: $ontologyId})
    WITH r LIMIT $limit
    DETACH DELETE r
    RETURN count(*) AS deleted`,
  removeSomeConcepts: `
    MATCH (c:Concept {ontologyId: $ontologyId})
    WITH c LIMIT $limit
    DETACH DELETE c
    RETURN count(*) AS deleted`,
  countNodes: `
    MATCH (n:Concept {ontologyId: $ontologyId}) RETURN count(n) AS nodes
    UNION ALL
    MATCH (n:ConceptRelationship {ontologyId: $ontologyId}) RETURN count(n) AS nodes`,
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
 * One row of upsertConcepts or upsertRelationships. It never carries a
 * vector (#535): when the node's text is new, changed or empty, the old
 * vector and hash are removed by nulls folded into the SET map (a null
 * removes the property); otherwise they are left as they are. `action`
 * repeats that for tests; Cypher reads only `props`.
 */
function upsertRow<K extends Record<string, string>>(
  id: K,
  props: Record<string, unknown>,
  clear: boolean,
): K & { props: Record<string, unknown>; action: EmbeddingAction } {
  if (!clear) return { ...id, props, action: 'keep' };
  return { ...id, props: { ...props, embedding: null, embeddingHash: null }, action: 'clear' };
}

/**
 * The Neo4j projection of the business layer (epic #202, 4.4; BO.6).
 *
 * Postgres is the source of truth; the projection is rebuilt from it, never
 * edited in place. A refresh is one main Neo4j write transaction (nodes,
 * properties and edges, no vector), or several batches when it covers more
 * than SINGLE_TRANSACTION_CONCEPTS concepts (OB.3), then one small write
 * transaction per embedding batch: the memory a refresh needs for vectors is
 * that of the running batches, not the whole layer (#535). A refresh that writes sets `projection_stale` on
 * the business model before its slow work and clears it once the main write
 * has committed and the embedding batches are done: a refresh that fails, or
 * whose process is killed, leaves the flag set, so the next refresh or read
 * re-projects the whole layer (and embeds only the nodes that still have no
 * matching hash). Refreshes of one ontology run one at a time in a process;
 * across processes their write transactions run one at a time, one that read an
 * older layer version than what is written reads it again, and the flag stays
 * set when the layer changed meanwhile (SRV.1, `GraphFence.serialize`).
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
  private readonly fence: GraphFence;

  constructor(
    private readonly prisma: PrismaService,
    private readonly neoGraph: NeoGraphService,
    private readonly neoVector: NeoVectorService,
    private readonly embeddingService: EmbeddingService,
  ) {
    // Its own reader: the read service calls retryIfStale, so it cannot be injected here.
    this.reader = new BusinessOntologyReadService(prisma);
    this.fence = new GraphFence(neoGraph);
  }

  /**
   * Re-project the named concepts and every concept that references them
   * (its document or mapping names one of them). Names may include concepts
   * that no longer exist (deleted, the old name of a rename): their nodes are
   * removed. The whole ontology without names, when the names cover every
   * concept, or while the projection is stale. Throws, leaving the projection
   * marked stale, when it fails. Null when the ontology is gone or is being
   * deleted, also when that began during the refresh: its nodes are then removed.
   */
  async refresh(
    ontologyId: string,
    conceptNames?: string[],
    hooks: ProjectionHooks = {},
  ): Promise<ProjectionRefreshResult | null> {
    // The embedding calls belong to whoever started the work: a build, a request, an answer
    return withAiUsageDefault({ userId: null, feature: 'ontology_build', sourceType: 'ontology', sourceId: ontologyId }, () =>
      this.serialize(ontologyId, () => this.refreshUnlessGoing(ontologyId, conceptNames, hooks)),
    );
  }

  /** Remove the whole business projection of an ontology (its Concept and ConceptRelationship nodes). */
  async removeAll(ontologyId: string, hooks?: BatchHooks): Promise<void> {
    await this.serialize(ontologyId, () => this.removeNodes(ontologyId, hooks));
    this.logger.log(`Removed the business projection of ontology ${ontologyId}`);
  }

  /** Nodes of the business projection, read now: what `removeAll` would remove. */
  async countNodes(ontologyId: string): Promise<number> {
    const result = await this.neoGraph.readTransaction((tx) => tx.run(PROJECTION_CYPHER.countNodes, { ontologyId }));
    return result.records.reduce((sum, record) => sum + toCount(record.get('nodes')), 0);
  }

  /** Resolves when no refresh or removal of this process is queued or running for the ontology. Never rejects. */
  async whenIdle(ontologyId: string): Promise<void> {
    for (let work = this.queues.get(ontologyId); work; work = this.queues.get(ontologyId)) {
      await work.catch(() => undefined);
      // `serialize` drops the finished work from the queue in the turns that follow
      await yieldToEventLoop();
    }
  }

  /**
   * Re-project the whole layer when the last refresh failed or was cut short.
   * Never throws. Pass `stale` when the caller already read the flag (saves a
   * query). Returns true when a retry ran and succeeded. While a refresh of
   * the ontology is queued or running the flag is its in-progress mark, not a
   * failure: nothing is queued behind it and the answer is false.
   */
  async retryIfStale(ontologyId: string, stale?: boolean): Promise<boolean> {
    if (this.isRefreshing(ontologyId)) return false;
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
      // Null: the ontology is gone or is being deleted
      let refreshed = false;
      // A read answers from the stale projection, and says so, rather than not at all (#828)
      await waitWithinBudget(
        this.refresh(ontologyId).then((result) => {
          refreshed = result !== null;
        }),
        READ_RESERVE_MS,
      );
      return refreshed;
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

  /**
   * True when the ontology is being deleted or is gone (#747). Asked before
   * every transaction that creates nodes, and once more after them (see
   * `refreshUnlessGoing`): a refresh that waited behind the removal, or one of
   * another process, must not put them back.
   */
  private async isGoing(ontologyId: string): Promise<boolean> {
    const ontology = await this.prisma.ontology.findUnique({ where: { id: ontologyId }, select: { status: true } });
    return !ontology || ontology.status === 'deleting';
  }

  private async stopIfGoing(ontologyId: string): Promise<void> {
    if (await this.isGoing(ontologyId)) throw new OntologyGoingError('the ontology is being deleted');
  }

  private async removeNodes(ontologyId: string, hooks?: BatchHooks): Promise<void> {
    await deleteInBatches(this.neoGraph, PROJECTION_CYPHER.removeSomeRelationships, ontologyId, hooks);
    await deleteInBatches(this.neoGraph, PROJECTION_CYPHER.removeSomeConcepts, ontologyId, hooks);
    // The ontology is going: the lock node of `inWrite` goes with its projection
    await this.fence.remove(ontologyId);
  }

  /**
   * A refresh that takes back what it wrote when the ontology began to go
   * meanwhile. The check before a write cannot see a deletion that another
   * process starts, and even finishes, while that write is open: its nodes
   * would then belong to no ontology for ever. So once a write was sent,
   * however the refresh ended, the status is read again. A deletion that
   * starts after that reading finds the committed nodes itself, because
   * nothing after the main write creates one.
   */
  private async refreshUnlessGoing(
    ontologyId: string,
    conceptNames: string[] | undefined,
    hooks: ProjectionHooks,
  ): Promise<ProjectionRefreshResult | null> {
    const sent = { write: false };
    let result: ProjectionRefreshResult | null = null;
    let failure: { error: unknown } | null = null;
    try {
      result = await this.refreshLatest(ontologyId, conceptNames, hooks, sent).finally(async () => {
        if (sent.write) await this.raiseGraphVersion(ontologyId);
      });
    } catch (error) {
      if (!(error instanceof OntologyGoingError)) failure = { error };
    }
    if (sent.write && (await this.removedBecauseGoing(ontologyId))) return null;
    if (failure) throw failure.error;
    return result;
  }

  /** `doRefresh`, again with the layer as it is now when another process wrote a newer one meanwhile (SRV.1). */
  private async refreshLatest(
    ontologyId: string,
    conceptNames: string[] | undefined,
    hooks: ProjectionHooks,
    sent: { write: boolean },
  ): Promise<ProjectionRefreshResult | null> {
    let written = 0;
    for (;;) {
      try {
        return await this.doRefresh(ontologyId, conceptNames, hooks, sent, written);
      } catch (error) {
        // Each further round needs a version that is newer again
        if (!(error instanceof ProjectionSupersededError) || error.written <= written) throw error;
        written = error.written;
      }
    }
  }

  /** Removes the projection of an ontology that is going, and says whether it is. In the turn of the caller, not queued behind it. Never throws. */
  private async removedBecauseGoing(ontologyId: string): Promise<boolean> {
    try {
      if (!(await this.isGoing(ontologyId))) return false;
    } catch {
      this.logger.warn(`Could not check whether ontology ${ontologyId} was deleted during the refresh of its business projection`);
      return false;
    }
    try {
      await this.removeNodes(ontologyId);
      this.logger.log(`Removed the business projection of ontology ${ontologyId}, deleted during its refresh`);
    } catch (error) {
      this.logger.warn(
        `Could not remove the business projection of ontology ${ontologyId}, deleted during its refresh (${errorKind(error)})`,
      );
    }
    return true;
  }

  private async serialize<T>(ontologyId: string, work: () => Promise<T>): Promise<T> {
    const previous = this.queues.get(ontologyId) ?? Promise.resolve();
    // The queue is everybody's: the end of one request does not touch the work (#828)
    const next = outsideRequestBudget(() => previous.catch(() => undefined).then(work));
    this.queues.set(ontologyId, next);
    try {
      return await next;
    } finally {
      this.generations.set(ontologyId, (this.generations.get(ontologyId) ?? 0) + 1);
      if (this.queues.get(ontologyId) === next) this.queues.delete(ontologyId);
    }
  }

  private async doRefresh(
    ontologyId: string,
    conceptNames: string[] | undefined,
    hooks: ProjectionHooks,
    /** `write` becomes true when the first transaction of the main write is sent: a failed one may have committed. */
    sent: { write: boolean },
    /** The layer version another process was seen to have written: an older layer now is PostgreSQL's truth. */
    superseded: number,
  ): Promise<ProjectionRefreshResult | null> {
    if (await this.isGoing(ontologyId)) return null;
    let layer;
    try {
      layer = await this.reader.loadLayer(ontologyId, { withSemanticModel: true });
    } catch (error) {
      if (error instanceof NotFoundException) return null;
      throw error;
    }
    const wasStale = layer.model?.projectionStale === true;
    const input = { document: layer.document, mappings: layer.mappings, semanticModel: layer.ontology.semanticModel ?? null };
    const allNames = layer.document.concepts.map((c) => c.name);
    // Names that cover the whole layer (a new ontology, a replacing import)
    // make a full refresh: every concept is written anyway, so there are no
    // referrers to look for (#692).
    const requested = new Set(conceptNames);
    const full = conceptNames === undefined || wasStale || (allNames.length > 0 && allNames.every((n) => requested.has(n)));
    const { project, removed } = full ? { project: allNames, removed: [] as string[] } : affectedConcepts(input, conceptNames);
    if (!full && project.length === 0 && removed.length === 0) {
      return { full, projected: [], removed: [], embedded: 0, embedding: NOTHING_TO_EMBED };
    }

    const version = layer.model?.version ?? 0;
    // In every write transaction: one process at a time, and never an older layer over a newer one
    const inWrite = async (tx: Pick<ManagedTransaction, 'run'>) => {
      await this.fence.serialize(tx, ontologyId, version, superseded > version);
      await hooks.inWrite?.(tx);
    };
    // True once this refresh has set the flag itself (it was not set before).
    let marked = false;
    try {
      // Mark the projection stale before the slow work and clear it after
      // the write commits and the embedding batches are done: a process
      // killed in between never reaches the catch below, and the mark is what
      // makes the next refresh or read re-project the whole layer. `full` was decided from `wasStale`, read
      // before this mark, so a partial refresh stays partial. Without a
      // business model row the UPDATE changes nothing.
      if (!wasStale) {
        await this.setStale(ontologyId, true);
        marked = true;
      }
      await this.ensureRangeIndexes();
      await this.fence.ensureConstraint();
      const projectSet = new Set(project);
      // A partial refresh builds only what it writes: the re-projected concepts
      // and the concepts whose link counts may change (their old partners, read
      // from the projection, and their new ones). Counts and statuses are still
      // computed over the whole layer. Refreshes of one ontology run one at a
      // time, so the partners read here are those the write replaces.
      let partnerCandidates: string[] = [];
      if (!full) {
        const prior = await this.neoGraph.readTransaction((tx) =>
          tx.run(PROJECTION_CYPHER.priorNeighbours, { ontologyId, names: [...project, ...removed] }),
        );
        partnerCandidates = (prior?.records[0]?.get('names') as string[] | undefined) ?? [];
      }
      const roleConcepts = layer.document.concepts
        .filter((c) => projectSet.has(c.name))
        .flatMap((c) => (c.relationships ?? []).flatMap((r) => (r.roles ?? []).map((role) => role.concept)));
      const built = await buildBusinessProjectionInSlices(
        input,
        full ? undefined : new Set([...project, ...partnerCandidates, ...roleConcepts]),
        breather(),
      );
      const relationships = built.relationships.filter((r) => projectSet.has(r.owner));
      const keys = new Set(relationships.map((r) => r.key));
      const plan: BusinessProjection = {
        concepts: built.concepts.filter((c) => projectSet.has(c.name)),
        relationships,
        plays: built.plays.filter((p) => keys.has(p.key)),
        extends: built.extends.filter((e) => projectSet.has(e.from)),
        mapsTo: built.mapsTo.filter((m) => projectSet.has(m.concept)),
      };
      // Concepts whose link counts may change without being re-projected:
      // the old and new partners of the re-projected concepts.
      const partners = new Set(partnerCandidates);
      for (const r of plan.relationships) {
        if (r.kind === 'link') for (const c of r.roleConcepts) partners.add(c);
      }
      for (const n of project) partners.delete(n);
      const counts = full ? [] : built.concepts.filter((c) => partners.has(c.name));

      const provider = this.provider();
      if (provider) await this.ensureVectorIndexes(provider);
      const named = [...project, ...removed];
      const existing =
        provider || full || named.length > SINGLE_TRANSACTION_CONCEPTS
          ? await this.existingHashes(ontologyId, full, named)
          : new Map<string, string | null>();
      const { clear, pending } = await this.embeddingPlan(plan, existing, provider);

      // The main write: no vector in it. A node whose text is new or changed
      // loses its old vector and hash here and gets the new ones below.
      const gone = full ? conceptsNotIn(existing, projectSet) : removed;
      if (project.length + gone.length > SINGLE_TRANSACTION_CONCEPTS) {
        await this.writeInBatches(ontologyId, { project, gone, existing, plan, counts, clear }, { ...hooks, inWrite }, sent);
      } else {
        await this.stopIfGoing(ontologyId);
        await hooks.beforeBatch?.();
        sent.write = true;
        await writeWith(this.neoGraph, inWrite, async (tx) => {
          await this.write(tx, ontologyId, { full, project, removed, keep: allNames, plan, counts, clear });
        });
        hooks.onProjectProgress?.(project.length, project.length);
      }

      // The vectors can take minutes: the nodes of a deleted ontology do not wait for them.
      await this.stopIfGoing(ontologyId);
      hooks.onProjected?.();

      // Throws only for the hooks: a batch that fails leaves its nodes without a vector,
      // and without a hash they are pending again at the next refresh.
      const embedding = provider
        ? await this.storeEmbeddings(ontologyId, provider, pending, { ...hooks, inWrite })
        : { ...NOTHING_TO_EMBED, noProvider: true };
      const embedded = embedding.stored;

      // A newer build may project now: its mark is not ours to clear
      await hooks.beforeBatch?.();
      await this.clearStale(ontologyId, version);
      this.logger.log(
        `Projected business layer of ontology ${ontologyId}: ${full ? 'full' : 'partial'}, ${project.length} concepts, ${removed.length} removed, ${embedded} embedded`,
      );
      return { full, projected: project, removed, embedded, embedding };
    } catch (error) {
      // Already set by the mark above; written again only when that did not happen.
      if (!marked) {
        await this.setStale(ontologyId, true).catch((e) =>
          this.logger.error(`Could not mark the business projection of ontology ${ontologyId} stale: ${message(e)}`),
        );
      }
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
      /** Concepts not re-projected whose linkCount and degree are rewritten. */
      counts: ProjectedConcept[];
      /** Ids (`c:<name>`, `r:<key>`) of the nodes whose vector and hash are removed. */
      clear: Set<string>;
    },
  ): Promise<void> {
    const { full, project, removed, keep, plan, counts, clear } = args;
    const p = { ontologyId };

    // No statement reads what an earlier one returns, so they are sent
    // back to back (pipelined) and awaited together: Neo4j runs them in
    // order in the one transaction, and the refresh pays one round trip
    // instead of one per statement (BO.18). The first failure rejects the
    // whole write, which rolls the transaction back.
    const sent: Array<Promise<unknown>> = [];
    const send = (cypher: string, params: Record<string, unknown>) => {
      const run = Promise.resolve(tx.run(cypher, { ...p, ...params }));
      // A failure while later statements are still being sent is not unhandled: `Promise.all` below reports it.
      run.catch(() => undefined);
      sent.push(run);
    };
    // Serializing the rows of a large layer is synchronous: requests are answered between statements.
    const sendRows = async (cypher: string, rows: unknown[]) => {
      if (rows.length === 0) return;
      send(cypher, { rows });
      await yieldToEventLoop();
    };

    if (full || removed.length > 0) {
      send(PROJECTION_CYPHER.removeRelationshipsOfRemoved, { full, keep, removed });
      send(PROJECTION_CYPHER.removeConcepts, { full, keep, removed });
    }
    if (project.length > 0) {
      send(PROJECTION_CYPHER.removeStaleRelationships, { project, keys: plan.relationships.map((r) => r.key) });
      send(PROJECTION_CYPHER.removeOutgoingEdges, { project });
      send(PROJECTION_CYPHER.removePlays, { project });
    }

    // Create the missing nodes, then set every property in one SET: an
    // embedding of null removes the property ('clear'); 'keep' leaves it.
    // No row holds a vector, so the rows cost little beyond the plan they
    // are built from (the strings are shared).
    if (plan.concepts.length > 0) {
      // Distinct: MATCH-then-CREATE, unlike MERGE, would create a repeated name twice.
      send(PROJECTION_CYPHER.createConcepts, { names: [...new Set(plan.concepts.map((c) => c.name))] });
    }
    await sendRows(
      PROJECTION_CYPHER.upsertConcepts,
      plan.concepts.map((c) => upsertRow({ name: c.name }, conceptProps(c), clear.has(`c:${c.name}`))),
    );
    if (plan.relationships.length > 0) {
      send(PROJECTION_CYPHER.createRelationships, { keys: [...new Set(plan.relationships.map((r) => r.key))] });
    }
    await sendRows(
      PROJECTION_CYPHER.upsertRelationships,
      plan.relationships.map((r) => upsertRow({ key: r.key }, relationshipProps(r), clear.has(`r:${r.key}`))),
    );
    await sendRows(
      PROJECTION_CYPHER.createPlays,
      plan.plays.map((x) => ({ ...x, position: int(x.position) })),
    );
    await sendRows(PROJECTION_CYPHER.createExtends, plan.extends);
    await sendRows(PROJECTION_CYPHER.createMapsTo, plan.mapsTo);
    await sendRows(
      PROJECTION_CYPHER.updateCounts,
      counts.map((c) => ({ name: c.name, linkCount: int(c.linkCount), degree: int(c.degree) })),
    );
    await Promise.all(sent);
  }

  /**
   * The main write of a large refresh, in batches that run one after another,
   * each in its own transaction (OB.3): removals, then every concept node (an
   * edge needs both ends), then the relationship nodes and edges of a group of
   * concepts at a time. A group drops its old edges in the transaction that
   * writes the new ones, so each concept changes at once and a batch that the
   * driver repeats after an uncertain commit writes nothing twice. The layer
   * can be read half-written meanwhile: `projection_stale` stays set until the
   * refresh ends, and a refresh that fails here is repeated in full.
   */
  private async writeInBatches(
    ontologyId: string,
    args: {
      project: string[];
      /** Concepts whose nodes are removed. */
      gone: string[];
      /** Ids of the nodes the projection holds (of the concepts in `project` and `gone`, or all). */
      existing: ReadonlyMap<string, string | null>;
      plan: BusinessProjection;
      counts: ProjectedConcept[];
      clear: ReadonlySet<string>;
    },
    hooks: ProjectionHooks,
    sent: { write: boolean },
  ): Promise<void> {
    const { project, gone, existing, plan, counts, clear } = args;
    const commit = async (statements: Array<[cypher: string, params: Record<string, unknown>]>) => {
      await this.stopIfGoing(ontologyId);
      await hooks.beforeBatch?.();
      sent.write = true;
      await writeWith(this.neoGraph, hooks.inWrite, (tx) =>
        Promise.all(statements.map(([cypher, params]) => tx.run(cypher, { ontologyId, ...params }))),
      );
    };

    const planned = new Set(plan.relationships.map((r) => r.key));
    const staleKeys = [...existing.keys()].filter((id) => id.startsWith('r:') && !planned.has(id.slice(2))).map((id) => id.slice(2));
    for await (const keys of batchesOf(staleKeys)) await commit([[PROJECTION_CYPHER.removeRelationshipsByKey, { keys }]]);
    for await (const names of batchesOf(gone)) await commit([[PROJECTION_CYPHER.removeConceptsByName, { names }]]);

    for await (const batch of batchesOf(plan.concepts)) {
      await commit([
        [PROJECTION_CYPHER.createConcepts, { names: [...new Set(batch.map((c) => c.name))] }],
        [
          PROJECTION_CYPHER.upsertConcepts,
          { rows: batch.map((c) => upsertRow({ name: c.name }, conceptProps(c), clear.has(`c:${c.name}`))) },
        ],
      ]);
    }

    const relationshipsOf = groupBy(plan.relationships, (r) => r.owner);
    const playsOf = groupBy(plan.plays, (x) => x.key);
    const extendsOf = groupBy(plan.extends, (e) => e.from);
    const mapsToOf = groupBy(plan.mapsTo, (m) => m.concept);
    const edgesOf = (name: string) =>
      (relationshipsOf.get(name) ?? []).reduce((n, r) => n + (playsOf.get(r.key)?.length ?? 0), 0) +
      (extendsOf.get(name)?.length ?? 0) +
      (mapsToOf.get(name)?.length ?? 0);
    let done = 0;
    hooks.onProjectProgress?.(done, project.length);
    for await (const owners of batchesOf(project, { weigh: edgesOf, maxWeight: NEO_BATCH_ROWS })) {
      const relationships = owners.flatMap((o) => relationshipsOf.get(o) ?? []);
      const keys = [...new Set(relationships.map((r) => r.key))];
      await commit([
        [PROJECTION_CYPHER.removeOutgoingEdges, { project: owners }],
        [PROJECTION_CYPHER.removePlays, { project: owners }],
        [PROJECTION_CYPHER.createRelationships, { keys }],
        [
          PROJECTION_CYPHER.upsertRelationships,
          { rows: relationships.map((r) => upsertRow({ key: r.key }, relationshipProps(r), clear.has(`r:${r.key}`))) },
        ],
        [
          PROJECTION_CYPHER.createPlays,
          { rows: keys.flatMap((k) => playsOf.get(k) ?? []).map((x) => ({ ...x, position: int(x.position) })) },
        ],
        [PROJECTION_CYPHER.createExtends, { rows: owners.flatMap((o) => extendsOf.get(o) ?? []) }],
        [PROJECTION_CYPHER.createMapsTo, { rows: owners.flatMap((o) => mapsToOf.get(o) ?? []) }],
      ]);
      done += owners.length;
      hooks.onProjectProgress?.(done, project.length);
    }

    for await (const batch of batchesOf(counts)) {
      const rows = batch.map((c) => ({ name: c.name, linkCount: int(c.linkCount), degree: int(c.degree) }));
      await commit([[PROJECTION_CYPHER.updateCounts, { rows }]]);
    }
  }

  /** The nodes the projection holds, by id (`c:<name>`, `r:<key>`), with their embedding hash: all, or those of `names`. */
  private async existingHashes(ontologyId: string, full: boolean, names: string[]): Promise<Map<string, string | null>> {
    const existing = new Map<string, string | null>();
    const result = await this.neoGraph.readTransaction((tx) =>
      full
        ? tx.run(PROJECTION_CYPHER.existingHashes, { ontologyId })
        : tx.run(PROJECTION_CYPHER.existingHashesOf, { ontologyId, names }),
    );
    for (const record of result?.records ?? []) {
      existing.set(record.get('id') as string, (record.get('hash') as string | null) ?? null);
    }
    return existing;
  }

  /**
   * Which nodes lose their vector in the main write (`clear`: text new,
   * changed or empty) and which are embedded after it (`pending`: text new
   * or changed). A node whose stored hash matches its text is in neither and
   * keeps its vector. Calls no embedding provider.
   */
  private async embeddingPlan(
    plan: BusinessProjection,
    existing: ReadonlyMap<string, string | null>,
    provider: EmbeddingProvider | null,
  ): Promise<{ clear: Set<string>; pending: PendingEmbedding[] }> {
    const clear = new Set<string>();
    const pending: PendingEmbedding[] = [];
    if (!provider) return { clear, pending };
    const providerName = provider.getProviderName();
    const dims = provider.getDimensions();

    const consider = (kind: PendingEmbedding['kind'], key: string, text: string) => {
      const id = `${kind === 'concept' ? 'c' : 'r'}:${key}`;
      if (!text.trim()) {
        if (existing.get(id)) clear.add(id);
        return;
      }
      const hash = embeddingHash(text, providerName, dims);
      if (existing.get(id) === hash) return; // unchanged: keep
      // A stale vector would mislead search: it goes in the main write.
      clear.add(id);
      pending.push({ kind, key, text, hash });
    };
    const breathe = breather();
    for (const c of plan.concepts) {
      consider('concept', c.name, c.embeddingText);
      await breathe();
    }
    for (const r of plan.relationships) {
      consider('relationship', r.key, r.embeddingText);
      await breathe();
    }
    return { clear, pending };
  }

  /**
   * Embed the pending texts with `embedInBatches` and store each batch's
   * vectors and hashes in a write transaction of its own: the vectors held in
   * memory are those of the running batches (#535, #697). The nodes of a batch
   * that fails have no vector and no hash (the main write removed them), so
   * the next refresh embeds them again. Throws only what the hooks throw.
   */
  private async storeEmbeddings(
    ontologyId: string,
    provider: EmbeddingProvider,
    pending: PendingEmbedding[],
    { onEmbedProgress: onProgress, beforeBatch, inWrite }: ProjectionHooks,
  ): Promise<EmbeddingOutcome> {
    onProgress?.(0, pending.length);
    const result = await embedInBatches({
      provider,
      items: pending,
      textOf: (x) => x.text,
      batchSize: EMBEDDING_BATCH_SIZE,
      onProgress,
      beforeStore: beforeBatch,
      storeBatch: async (chunk, vectors) => {
        const concepts: Array<{ name: string; embedding: number[]; embeddingHash: string }> = [];
        const relationships: Array<{ key: string; embedding: number[]; embeddingHash: string }> = [];
        chunk.forEach((x, j) => {
          if (x.kind === 'concept') concepts.push({ name: x.key, embedding: vectors[j], embeddingHash: x.hash });
          else relationships.push({ key: x.key, embedding: vectors[j], embeddingHash: x.hash });
        });
        await writeWith(this.neoGraph, inWrite, async (tx) => {
          const sent: Array<Promise<unknown>> = [];
          if (concepts.length > 0) {
            sent.push(tx.run(PROJECTION_CYPHER.setConceptEmbeddings, { ontologyId, rows: concepts }));
          }
          if (relationships.length > 0) {
            sent.push(tx.run(PROJECTION_CYPHER.setRelationshipEmbeddings, { ontologyId, rows: relationships }));
          }
          await Promise.all(sent);
        });
      },
    });
    if (result.failed > 0) {
      // Counts and the kind of error only: a provider may echo its input in the message.
      this.logger.warn(
        `Business projection of ontology ${ontologyId}: ${result.failedBatches} embedding batches failed (${result.errorKind}${result.stopped ? ', stopped early' : ''}), ${result.failed} of ${result.total} nodes left without a vector; the next refresh retries them`,
      );
    }
    return embeddingOutcome(result);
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
      // The statements hint these indexes (USING INDEX), so they must be online.
      await this.neoGraph.readTransaction((tx) => tx.run(AWAIT_INDEXES));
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

  /**
   * The end of a refresh of layer `version`. Cleared first and then compared:
   * when the layer changed meanwhile (on another server), the mark is set again,
   * so that it is projected again also if the refresh of that change never ends
   * (SRV.1). A change after the comparison marks the projection itself.
   */
  private async clearStale(ontologyId: string, version: number): Promise<void> {
    await this.setStale(ontologyId, false);
    const now = await this.prisma.ontologyBusinessModel.findUnique({ where: { ontologyId }, select: { version: true } });
    if ((now?.version ?? version) > version) await this.setStale(ontologyId, true);
  }

  /**
   * After a refresh that wrote to Neo4j, however it ended: every server then
   * reads the graph again, and drops the slices it may have read between the
   * change in PostgreSQL and this write (SRV.1).
   */
  private async raiseGraphVersion(ontologyId: string): Promise<void> {
    await bumpGraphVersion(this.prisma, ontologyId).catch((error) =>
      this.logger.error(`Could not raise the graph version of ontology ${ontologyId}: ${message(error)}`),
    );
  }
}

/** The concepts among the ids of `existingHashes` that `names` lacks. */
function conceptsNotIn(existing: ReadonlyMap<string, unknown>, names: ReadonlySet<string>): string[] {
  const out: string[] = [];
  for (const id of existing.keys()) if (id.startsWith('c:') && !names.has(id.slice(2))) out.push(id.slice(2));
  return out;
}

function groupBy<T>(rows: readonly T[], keyOf: (row: T) => string): Map<string, T[]> {
  const groups = new Map<string, T[]>();
  for (const row of rows) {
    const group = groups.get(keyOf(row));
    if (group) group.push(row);
    else groups.set(keyOf(row), [row]);
  }
  return groups;
}

function message(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
