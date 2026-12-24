import neo4j from 'neo4j-driver';
import type { BusinessProjection } from '../../src/ontologies/business/business-projection-plan';
import { SLICE_COUNTS_CYPHER, SLICE_CYPHER } from '../../src/ontologies/business/business-slices.service';

/**
 * In-memory stand-in for the Neo4j reads of BusinessSlicesService (BO.7).
 * Answers the paged SLICE_CYPHER statements and the counts from projection plans
 * (`buildBusinessProjection`), one per ontology id, the way the real
 * projection stores them (integers as neo4j ints, null properties absent).
 * `test/integration/business-slices-neo4j.spec.ts` checks that a real
 * Neo4j gives the same slices.
 */
export interface FakeBusinessGraph {
  projections: Map<string, BusinessProjection>;
  /** Every statement run, with its parameters. */
  runs: Array<{ cypher: string; params: Record<string, unknown> }>;
  /** Make the next reads fail (Neo4j down). */
  failing: boolean;
  readTransaction: jest.Mock;
}

function record(values: Record<string, unknown>) {
  return { get: (k: string) => (k in values ? values[k] : null), keys: Object.keys(values) };
}

const int = (n: number) => neo4j.int(n);

export function fakeBusinessGraph(projections: Record<string, BusinessProjection> = {}): FakeBusinessGraph {
  const graph: FakeBusinessGraph = {
    projections: new Map(Object.entries(projections)),
    runs: [],
    failing: false,
    readTransaction: jest.fn(),
  };

  const run = async (cypher: string, params: Record<string, any>) => {
    graph.runs.push({ cypher, params });
    if (graph.failing) throw new Error('Neo4j unavailable');
    const p = graph.projections.get(params.ontologyId);
    const limit = neo4j.isInt(params.limit) ? params.limit.toNumber() : Number(params.limit);
    if (!p) return { records: [] };
    const group = <T, K>(items: T[], key: (x: T) => K) => {
      const m = new Map<K, T[]>();
      for (const x of items) {
        const list = m.get(key(x));
        if (list) list.push(x);
        else m.set(key(x), [x]);
      }
      return m;
    };
    if (cypher === SLICE_COUNTS_CYPHER) {
      const kinds = [...p.concepts.map((c) => c.type), ...p.relationships.map((r) => r.kind)];
      return { records: [...group(kinds, (k) => k)].map(([kind, all]) => record({ kind, count: int(all.length) })) };
    }
    if (cypher === SLICE_CYPHER.concepts) {
      const chars = neo4j.isInt(params.summaryChars) ? params.summaryChars.toNumber() : Number(params.summaryChars);
      const maps = group(p.mapsTo, (m) => m.concept);
      const rows = p.concepts
        .filter((c) => c.name > params.after && (c.type === 'value') === params.values)
        .sort((a, b) => (a.name < b.name ? -1 : 1))
        .slice(0, limit)
        .map((c) =>
          record({
            name: c.name,
            type: c.type,
            displayName: c.displayName,
            summary: c.description === null ? null : c.description.slice(0, chars),
            domain: c.domain,
            synonyms: c.synonyms,
            extends: c.extends,
            calculated: c.calculated,
            status: c.status,
            statusReason: c.statusReason,
            attributeCount: int(c.attributeCount),
            linkCount: int(c.linkCount),
            degree: int(c.degree),
            sources: (maps.get(c.name) ?? []).map((m) => m.dataset),
          }),
        );
      return { records: rows };
    }
    if (cypher === SLICE_CYPHER.relationships) {
      const plays = group(p.plays, (x) => x.key);
      const rows = p.relationships
        .filter((r) => r.key > params.after && (r.kind === 'link') === params.links)
        .sort((a, b) => (a.key < b.key ? -1 : 1))
        .slice(0, limit)
        .map((r) =>
          record({
            key: r.key,
            owner: r.owner,
            name: r.name,
            kind: r.kind,
            verbalizes: r.verbalizes,
            multiplicity: r.multiplicity,
            roleConcepts: r.roleConcepts,
            calculated: r.calculated,
            status: r.status,
            statusReason: r.statusReason,
            plays: (plays.get(r.key) ?? []).map((x) => ({ position: int(x.position), roleName: x.roleName })),
          }),
        );
      return { records: rows };
    }
    throw new Error(`Unexpected Cypher in the fake business graph: ${cypher.slice(0, 80)}`);
  };

  graph.readTransaction.mockImplementation(async (work: (tx: { run: typeof run }) => Promise<unknown>) => work({ run }));
  return graph;
}
