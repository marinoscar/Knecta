/**
 * What `NeoOntologyService.loadGraph` reads and deletes, answered from the
 * statements it sent (OB.3): the node and edge counts it checks at the end, and
 * the batched deletion of a failed load.
 */
import neo4j from 'neo4j-driver';
import { graphPayloadCounts, type GraphCounts } from '../../src/ontologies/utils/graph-payload.util';

export interface SentStatement {
  query: string;
  params?: any;
}

/** The counts Neo4j would hold after `sent`, as the records of `PHYSICAL_COUNTS`. */
export function countRecords(sent: SentStatement[], over: GraphCounts = {}) {
  const rows = (param: string) => sent.flatMap((s) => s.params?.[param] ?? []);
  const counts = {
    ...graphPayloadCounts({
      datasetNodes: rows('datasets'),
      fieldNodes: rows('fields'),
      relationshipEdges: rows('relationships'),
      metricNodes: rows('metrics'),
    }),
    ...over,
  };
  return Object.entries(counts).map(([kind, total]) => ({
    get: (key: string) => (key === 'kind' ? kind : neo4j.int(total)),
  }));
}

/** A Neo4j that keeps the statements of each committed write transaction and applies the batched deletions. */
export function fakeGraphStore(options: { failWrite?: (query: string, nth: number) => Error | undefined; counts?: GraphCounts } = {}) {
  let committed: SentStatement[] = [];
  const transactions: SentStatement[][] = [];
  const deletions: string[] = [];
  const nodes: Record<string, number> = { Dataset: 0, Field: 0, Metric: 0, OntologyMeta: 0 };
  const seen = new Map<string, number>();
  const PARAM: Record<string, string> = { Dataset: 'datasets', Field: 'fields', Metric: 'metrics', OntologyMeta: 'meta' };

  const neoGraph = {
    writeTransaction: jest.fn(async (work: any) => {
      const sent: SentStatement[] = [];
      const result = await work({
        run: async (query: string, params: any = {}) => {
          const label = /^\s*MATCH \(n:(\w+) /.exec(query)?.[1];
          if (label && query.includes('DETACH DELETE')) {
            const deleted = Math.min(nodes[label], params.limit.toNumber());
            nodes[label] -= deleted;
            deletions.push(label);
            return { records: [{ get: () => neo4j.int(deleted) }] };
          }
          const nth = (seen.get(query) ?? 0) + 1;
          seen.set(query, nth);
          const error = options.failWrite?.(query, nth);
          if (error) throw error;
          sent.push({ query, params });
          return { records: [] };
        },
      });
      for (const s of sent) {
        for (const [label, param] of Object.entries(PARAM)) {
          const rows = s.params?.[param];
          if (rows) nodes[label] += Array.isArray(rows) ? rows.length : 1;
        }
      }
      if (sent.length > 0) transactions.push(sent);
      committed = committed.concat(sent);
      return result;
    }),
    readTransaction: jest.fn(async (work: any) =>
      work({ run: async () => ({ records: countRecords(committed, options.counts) }) }),
    ),
  };
  return { neoGraph, transactions, deletions, nodes };
}
