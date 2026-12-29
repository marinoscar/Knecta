import { Injectable, Logger } from '@nestjs/common';
import neo4j, { type Integer, type Session } from 'neo4j-driver';
import { itemNotFound } from '../../access/access-items';
import { errorKind } from '../../common/utils/error-kind';
import { NeoGraphService } from '../../neo-graph/neo-graph.service';
import { PrismaService } from '../../prisma/prisma.service';
import { orAborted } from '../../semantic-models/catalog/catalog-listing';
import { isRunning, ONTOLOGY_BUILDING } from '../build/ontology-build.service';
import { ONTOLOGY_DELETING } from './deletion-guard';

/** Time limit of the graph read: connecting, retries and the query together. */
export const PREVIEW_GRAPH_TIMEOUT_MS = 3_000;

export interface PreviewGraph {
  datasets: number;
  fields: number;
  metrics: number;
  relationships: number;
}

/** What deleting an ontology would remove: counts only, never a title, question or person (#749). */
export interface DeletionPreview {
  /** Without benchmark chats. `people`: their owners; `activeShares`: links neither revoked nor expired. */
  chats: { count: number; people: number; yours: number; activeShares: number };
  /** `byPeople`: added or reviewed by a person. An edit of a seeded draft changes neither column. */
  concepts: { count: number; byPeople: number };
  verifiedQueries: number;
  /** Null when Neo4j did not answer in time, or there is no graph: never shown as 0. */
  graph: PreviewGraph | null;
  checkups: number;
  /** Stays when the ontology goes. */
  /** Null: business concepts only (BF.1). */
  semanticModel: { id: string; name: string } | null;
  blockedBy: typeof ONTOLOGY_BUILDING | typeof ONTOLOGY_DELETING | null;
}

/**
 * One row per label, read through the label's index on ontologyId. The
 * relationships are counted from the datasets found, as in the Doctor's
 * GRAPH_COUNT_CYPHER. OntologyMeta tells a graph without datasets from no graph.
 */
const GRAPH_CYPHER = `
  MATCH (n:Dataset {ontologyId: $ontologyId})
  RETURN 'datasets' AS part, count(n) AS nodes, sum(COUNT { (n)-[:RELATES_TO]->() }) AS relationships
  UNION ALL
  MATCH (n:Field {ontologyId: $ontologyId}) RETURN 'fields' AS part, count(n) AS nodes, 0 AS relationships
  UNION ALL
  MATCH (n:Metric {ontologyId: $ontologyId}) RETURN 'metrics' AS part, count(n) AS nodes, 0 AS relationships
  UNION ALL
  MATCH (n:OntologyMeta {ontologyId: $ontologyId}) RETURN 'meta' AS part, count(n) AS nodes, 0 AS relationships`;

@Injectable()
export class DeletionPreviewService {
  private readonly logger = new Logger(DeletionPreviewService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly neoGraph: NeoGraphService,
  ) {}

  async preview(ontologyId: string, userId: string): Promise<DeletionPreview> {
    const ontology = await this.prisma.ontology.findUnique({
      where: { id: ontologyId },
      select: {
        status: true,
        build: { select: { kind: true, status: true } },
        semanticModel: { select: { id: true, name: true } },
      },
    });
    if (!ontology) throw itemNotFound('ontology', ontologyId);

    const chatsOfPeople = { ontologyId, benchmarkId: null };
    const [owners, activeShares, concepts, byPeople, verifiedQueries, checkups, graph] = await Promise.all([
      this.prisma.dataChat.groupBy({ by: ['ownerId'], where: chatsOfPeople, _count: { _all: true } }),
      this.prisma.dataChatShare.count({
        where: { chat: chatsOfPeople, isActive: true, OR: [{ expiresAt: null }, { expiresAt: { gt: new Date() } }] },
      }),
      this.prisma.ontologyConcept.count({ where: { ontologyId } }),
      this.prisma.ontologyConcept.count({
        where: { ontologyId, OR: [{ origin: { not: 'seeded' } }, { reviewStatus: 'reviewed' }] },
      }),
      this.prisma.dataAgentVerifiedQuery.count({ where: { ontologyId } }),
      this.prisma.ontologyDoctorRun.count({ where: { ontologyId } }),
      this.graphCounts(ontologyId),
    ]);

    return {
      chats: {
        count: owners.reduce((sum, owner) => sum + owner._count._all, 0),
        people: owners.length,
        yours: owners.find((owner) => owner.ownerId === userId)?._count._all ?? 0,
        activeShares,
      },
      concepts: { count: concepts, byPeople },
      verifiedQueries,
      graph,
      checkups,
      semanticModel: ontology.semanticModel,
      blockedBy: ontology.status === 'deleting' ? ONTOLOGY_DELETING : isRunning(ontology) ? ONTOLOGY_BUILDING : null,
    };
  }

  /** Never rejects: null when the counts could not be read in time, or nothing was ever built. */
  private async graphCounts(ontologyId: string): Promise<PreviewGraph | null> {
    // The driver alone keeps retrying a server that is down for much longer than this
    const deadline = AbortSignal.timeout(PREVIEW_GRAPH_TIMEOUT_MS);
    let session: Session | undefined;
    try {
      session = this.neoGraph.getSession();
      const query = session.executeRead((tx) => tx.run(GRAPH_CYPHER, { ontologyId }), { timeout: PREVIEW_GRAPH_TIMEOUT_MS });
      const { records } = await orAborted(query, deadline);
      const counts: Record<string, number> = { datasets: 0, fields: 0, metrics: 0, meta: 0, relationships: 0 };
      for (const record of records) {
        counts[record.get('part') as string] = neo4j.integer.toNumber(record.get('nodes') as Integer);
        counts.relationships += neo4j.integer.toNumber(record.get('relationships') as Integer);
      }
      const { datasets, fields, metrics, meta, relationships } = counts;
      return datasets + fields + metrics + meta > 0 ? { datasets, fields, metrics, relationships } : null;
    } catch (error) {
      const reason = deadline.aborted ? 'timeout' : errorKind(error);
      this.logger.warn(`Graph of ontology ${ontologyId} could not be counted for its deletion preview (${reason})`);
      return null;
    } finally {
      // Not awaited: it ends the retries and the query, and waits for a server that may not answer
      void session?.close().catch(() => undefined);
    }
  }
}
