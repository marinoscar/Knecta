import { Injectable, Logger } from '@nestjs/common';
import neo4j, { type Integer, type Session } from 'neo4j-driver';
import { NeoGraphService } from '../../neo-graph/neo-graph.service';
import { orAborted } from '../../semantic-models/catalog/catalog-listing';
import type { GraphCounts } from '../utils/graph-payload.util';

/** Time limit of a read: connecting, retries and the query together. */
export const GRAPH_COUNT_TIMEOUT_MS = 10_000;

/** `check_failed`: the comparison itself broke, before or after the read (`DoctorPipeline`). */
export type GraphUnreachableReason = 'timeout' | 'unavailable' | 'access_denied' | 'query_failed' | 'check_failed';

/** The counts Neo4j holds for one ontology. Every label and type below is present, 0 included. */
export type GraphCountResult =
  | { reachable: true; physical: GraphCounts; business: GraphCounts }
  | { reachable: false; reason: GraphUnreachableReason };

/**
 * One row per label that has nodes. Read-only; every statement starts at a label with its
 * `ontologyId`, which has a range index, and counts the relationships from the
 * nodes found: as a pattern of their own they were planned as a scan of the
 * datasets of every ontology. No USING INDEX hint, unlike the projection's
 * statements: those look up thousands of names, these read one ontologyId, and
 * a hint fails on a graph where nothing has been projected yet and the index
 * does not exist.
 */
export const GRAPH_COUNT_CYPHER = `
  MATCH (n:Dataset {ontologyId: $ontologyId})
  RETURN 'physical' AS part, {
    Dataset: count(n),
    HAS_FIELD: sum(COUNT { (n)-[:HAS_FIELD]->() }),
    RELATES_TO: sum(COUNT { (n)-[:RELATES_TO]->() })
  } AS counts
  UNION ALL
  MATCH (n:Field {ontologyId: $ontologyId}) RETURN 'physical' AS part, {Field: count(n)} AS counts
  UNION ALL
  MATCH (n:Metric {ontologyId: $ontologyId})
  RETURN 'physical' AS part, {Metric: count(n), USES: sum(COUNT { (n)-[:USES]->() })} AS counts
  UNION ALL
  MATCH (n:OntologyMeta {ontologyId: $ontologyId}) RETURN 'physical' AS part, {OntologyMeta: count(n)} AS counts
  UNION ALL
  MATCH (n:Concept {ontologyId: $ontologyId}) RETURN 'business' AS part, {Concept: count(n)} AS counts
  UNION ALL
  MATCH (n:ConceptRelationship {ontologyId: $ontologyId}) RETURN 'business' AS part, {ConceptRelationship: count(n)} AS counts`;

/** OD.18 (#586): what Neo4j really holds for an ontology, for `checks/graph-checks.ts`. Counts only; writes nothing. */
@Injectable()
export class GraphCountReader {
  private readonly logger = new Logger(GraphCountReader.name);

  constructor(private readonly neoGraph: NeoGraphService) {}

  /** Rejects only when `signal` aborts; any other failure is `reachable: false`. */
  async read(ontologyId: string, options: { signal?: AbortSignal; timeoutMs?: number } = {}): Promise<GraphCountResult> {
    const { signal, timeoutMs = GRAPH_COUNT_TIMEOUT_MS } = options;
    signal?.throwIfAborted();
    // The driver alone keeps retrying a server that is down for much longer than this
    const deadline = AbortSignal.timeout(timeoutMs);
    let session: Session | undefined;
    try {
      session = this.neoGraph.getSession();
      const query = session.executeRead((tx) => tx.run(GRAPH_COUNT_CYPHER, { ontologyId }), { timeout: timeoutMs });
      const { records } = await orAborted(query, signal ? AbortSignal.any([signal, deadline]) : deadline);
      // A label without nodes gives no row
      const counts: { physical: GraphCounts; business: GraphCounts } = {
        physical: { Dataset: 0, Field: 0, Metric: 0, OntologyMeta: 0, HAS_FIELD: 0, RELATES_TO: 0, USES: 0 },
        business: { Concept: 0, ConceptRelationship: 0 },
      };
      for (const record of records) {
        const part = counts[record.get('part') as 'physical' | 'business'];
        for (const [name, count] of Object.entries(record.get('counts') as Record<string, Integer>)) part[name] = neo4j.integer.toNumber(count);
      }
      return { reachable: true, ...counts };
    } catch (error) {
      signal?.throwIfAborted();
      const reason = deadline.aborted ? 'timeout' : unreachableReason(error);
      this.logger.warn(`Graph counts of ontology ${ontologyId} could not be read (${reason})`);
      return { reachable: false, reason };
    } finally {
      // Not awaited: it ends the retries and the query, and waits for a server that may not answer
      void closeQuietly(session);
    }
  }
}

/** Never throws or rejects: a failed close must not replace the counts already read. */
async function closeQuietly(session: Session | undefined): Promise<void> {
  try {
    await session?.close();
  } catch {
    // The driver drops the connection
  }
}

function unreachableReason(error: unknown): GraphUnreachableReason {
  const code = String((error as { code?: unknown } | null)?.code ?? '');
  if (code.startsWith('Neo.ClientError.Security.')) return 'access_denied';
  if (code.includes('TransactionTimedOut')) return 'timeout';
  if (code === neo4j.error.SERVICE_UNAVAILABLE || code === neo4j.error.SESSION_EXPIRED) return 'unavailable';
  return 'query_failed';
}
