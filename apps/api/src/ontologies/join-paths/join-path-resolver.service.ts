import { Injectable, Logger } from '@nestjs/common';
import { PrismaService } from '../../prisma/prisma.service';
import { NeoGraphService } from '../../neo-graph/neo-graph.service';
import { readGraphVersion } from '../graph-version';
import {
  DirectionLabels,
  JoinResolution,
  JoinTree,
  OntologyTopology,
  ResolveOptions,
  StoredTopology,
  TopologyEdge,
  labelDirections,
  resolveJoinTree,
} from './join-path-resolver';

/** Maximum number of ontology topologies kept in memory (least recently used evicted). */
export const TOPOLOGY_CACHE_SIZE = 50;

/** Parse a column list stored either as a JSON string or as an array. */
function parseColumns(value: unknown): string[] {
  if (Array.isArray(value)) return value.map(String);
  if (typeof value !== 'string' || value === '') return [];
  try {
    const parsed = JSON.parse(value);
    return Array.isArray(parsed) ? parsed.map(String) : [];
  } catch {
    return [];
  }
}

/**
 * Deterministic join path resolution over an ontology's declared relationships
 * (DA2.5). Loads the dataset topology from Neo4j once per ontology and graph
 * version, caches it in memory (bounded, LRU), and runs the pure algorithm in
 * `join-path-resolver.ts`. No LLM.
 *
 * A cached topology is used only while `ontologies.graph_version` is the one
 * read before its load (SRV.1), so a rebuild on any server is seen on the next
 * read. `invalidate` only frees memory at once on the server that did the work.
 */
@Injectable()
export class JoinPathResolverService {
  private readonly logger = new Logger(JoinPathResolverService.name);
  /** Insertion order is recency order: the first key is the least recently used. */
  private readonly cache = new Map<string, { version: number; topology: Promise<StoredTopology> }>();

  constructor(
    private readonly neoGraphService: NeoGraphService,
    private readonly prisma: PrismaService,
  ) {}

  /** `ontologies.graph_version` now, for a caller that reads several things at one version. */
  readGraphVersion(ontologyId: string): Promise<number | null> {
    return readGraphVersion(this.prisma, ontologyId);
  }

  /**
   * Dataset names and the RELATES_TO edges an answer may join on. An edge held
   * back because its check was inconclusive (#1345) is left out until a person
   * accepts the relationship, or a later check proves it; that is read each
   * time, so the decision counts at once on every server, with no rebuild and
   * no new graph version. `graphVersion` is the one the caller read before;
   * without it, it is read here.
   */
  async getTopology(ontologyId: string, graphVersion?: number | null): Promise<OntologyTopology> {
    const { heldBack, ...topology } = await this.storedTopology(ontologyId, graphVersion);
    if (!heldBack) return topology;
    const released = await this.released(ontologyId, heldBack.map((e) => e.relationshipName));
    return { ...topology, edges: [...topology.edges, ...heldBack.filter((e) => released.has(e.relationshipName))] };
  }

  /** The names among these that a person accepted, or that a check proved, since the graph was built. */
  private async released(ontologyId: string, names: string[]): Promise<Set<string>> {
    const rows = await this.prisma.semanticModelElement.findMany({
      where: {
        kind: 'relationship',
        key: { in: names },
        inModel: true,
        semanticModel: { ontologies: { some: { id: ontologyId } } },
        OR: [{ checkStatus: 'passed', reviewStatus: { not: 'rejected' } }, { reviewStatus: 'accepted', decidedAt: { not: null } }],
      },
      select: { key: true },
    });
    return new Set(rows.map((r) => r.key));
  }

  /** The graph's own topology, cached under the graph version. */
  private async storedTopology(ontologyId: string, graphVersion?: number | null): Promise<StoredTopology> {
    const version = graphVersion === undefined ? await this.readGraphVersion(ontologyId) : graphVersion;
    const cached = this.cache.get(ontologyId);
    if (cached && cached.version === version) {
      this.cache.delete(ontologyId);
      this.cache.set(ontologyId, cached);
      return cached.topology;
    }

    const pending = this.loadTopology(ontologyId);
    // Not kept without the ontology, nor over a copy of a newer version
    if (version === null) {
      this.cache.delete(ontologyId);
      return pending;
    }
    if (cached && cached.version > version) return pending;
    this.cache.set(ontologyId, { version, topology: pending });
    this.evict();

    try {
      const topology = await pending;
      // An empty topology usually means the graph is not built yet: do not keep it.
      if (topology.datasets.length === 0 && this.cache.get(ontologyId)?.topology === pending) {
        this.cache.delete(ontologyId);
      }
      return topology;
    } catch (error) {
      if (this.cache.get(ontologyId)?.topology === pending) this.cache.delete(ontologyId);
      throw error;
    }
  }

  /** Drop the cached topology of an ontology (call on delete and rebuild). */
  invalidate(ontologyId: string): void {
    if (this.cache.delete(ontologyId)) {
      this.logger.debug(`Join topology cache invalidated for ontology ${ontologyId}`);
    }
  }

  /** Number of cached ontologies (for tests and diagnostics). */
  get cacheSize(): number {
    return this.cache.size;
  }

  /** Resolve the join tree connecting `requiredDatasets` in an ontology. */
  async resolve(
    ontologyId: string,
    requiredDatasets: string[],
    options?: ResolveOptions & { graphVersion?: number | null },
  ): Promise<JoinResolution> {
    const topology = await this.getTopology(ontologyId, options?.graphVersion);
    return resolveJoinTree(options?.sources ? options.sources.markTopology(topology) : topology, requiredDatasets, options);
  }

  /** Label a tree's edges many-to-one / one-to-many as seen from the measure dataset. */
  labelDirections(tree: JoinTree, measureDataset: string): DirectionLabels {
    return labelDirections(tree, measureDataset);
  }

  private evict(): void {
    while (this.cache.size > TOPOLOGY_CACHE_SIZE) {
      const oldest = this.cache.keys().next().value as string;
      this.cache.delete(oldest);
    }
  }

  private async loadTopology(ontologyId: string): Promise<StoredTopology> {
    const started = Date.now();
    const topology = await this.neoGraphService.readTransaction(async (tx) => {
      const result = await tx.run(
        `
        MATCH (d:Dataset {ontologyId: $ontologyId})
        OPTIONAL MATCH (d)-[r:RELATES_TO]->(t:Dataset {ontologyId: $ontologyId})
        RETURN d.name AS name,
               d.sourceKey AS sourceKey,
               collect(CASE WHEN r IS NULL THEN null ELSE {
                 name: r.name,
                 to: t.name,
                 fromColumns: r.fromColumns,
                 toColumns: r.toColumns,
                 aiContext: r.aiContext,
                 crossSource: r.crossSource,
                 heldBack: r.heldBack
               } END) AS rels
        `,
        { ontologyId },
      );

      const datasets: string[] = [];
      const edges: TopologyEdge[] = [];
      const heldBack: TopologyEdge[] = [];
      const sourceKeys: Record<string, string> = {};
      for (const record of result.records) {
        const name = record.get('name') as string;
        datasets.push(name);
        const sourceKey = record.get('sourceKey') as unknown;
        if (typeof sourceKey === 'string' && sourceKey !== '') sourceKeys[name] = sourceKey;
        const rels = (record.get('rels') as Array<Record<string, unknown>>) || [];
        for (const r of rels) {
          if (!r) continue;
          const edge: TopologyEdge = {
            relationshipName: (r.name as string) || '',
            fromDataset: name,
            toDataset: r.to as string,
            fromColumns: parseColumns(r.fromColumns),
            toColumns: parseColumns(r.toColumns),
          };
          if (typeof r.aiContext === 'string' && r.aiContext !== '') {
            edge.aiContext = r.aiContext;
          }
          // Usable only once the connections of the run and the review state say so (`AnswerSources`)
          if (r.crossSource === true) Object.assign(edge, { crossSource: true, usable: false, blockedBy: 'not_checked' });
          (r.heldBack === true ? heldBack : edges).push(edge);
        }
      }
      return { datasets: datasets.sort(), edges, ...(Object.keys(sourceKeys).length > 0 ? { sourceKeys } : {}), ...(heldBack.length > 0 ? { heldBack } : {}) };
    });

    this.logger.debug(
      `Loaded join topology for ontology ${ontologyId}: ${topology.datasets.length} datasets, ${topology.edges.length} relationships (${topology.heldBack?.length ?? 0} held back) in ${Date.now() - started} ms`,
    );
    return topology;
  }
}
