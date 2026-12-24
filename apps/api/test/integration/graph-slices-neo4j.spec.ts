/**
 * Live Neo4j check of the graph overview (OB.8) over a model of two sources
 * (#648). Skipped unless GRAPH_NEO4J_URL is set (CI has no Neo4j for it):
 *
 *   GRAPH_NEO4J_URL=bolt://localhost:7688 GRAPH_NEO4J_PASSWORD=changeme123 \
 *     npx jest --config ./test/jest.config.js test/integration/graph-slices-neo4j
 *
 * Writes a small graph with the real `loadGraph` and reads it with the real
 * statements. Deletes only the nodes of its throwaway ontology ids.
 */
import { randomUUID } from 'crypto';
import { NeoGraphService } from '../../src/neo-graph/neo-graph.service';
import { GraphSlicesService } from '../../src/ontologies/graph-slices.service';
import { NeoOntologyService } from '../../src/ontologies/neo-ontology.service';

const url = process.env.GRAPH_NEO4J_URL;
const maybe = url ? describe : describe.skip;

const expression = (sql: string) => ({ dialects: [{ dialect: 'ANSI_SQL', expression: sql }] });
const dataset = (name: string, database: string) => ({
  name,
  source: `${database}.public.${name}`,
  fields: [{ name: 'customer_id', expression: expression('customer_id') }],
});
const relationship = (name: string, from: string, to: string) => ({
  name,
  from,
  to,
  from_columns: ['customer_id'],
  to_columns: ['customer_id'],
});
const MODEL = {
  semantic_model: [
    {
      name: 'm',
      // `refunds` is in a database that no source names
      datasets: [dataset('customers', 'ops'), dataset('orders', 'shop'), dataset('order_lines', 'shop'), dataset('refunds', 'elsewhere')],
      relationships: [
        relationship('lines_to_orders', 'order_lines', 'orders'),
        relationship('orders_to_customers', 'orders', 'customers'),
        relationship('refunds_to_orders', 'refunds', 'orders'),
      ],
    },
  ],
};
const source = (key: string) => ({ key, connectionId: `connection-${key}`, databaseName: key, dbType: 'postgresql' });

maybe('graph overview against a live Neo4j', () => {
  const TWO = randomUUID();
  const NONE = randomUUID();
  let graph: NeoGraphService;
  let ontologies: NeoOntologyService;
  let slices: GraphSlicesService;

  beforeAll(async () => {
    const parsed = new URL(url!);
    const values: Record<string, unknown> = {
      'neo4j.host': parsed.hostname,
      'neo4j.port': Number(parsed.port || 7687),
      'neo4j.user': process.env.GRAPH_NEO4J_USER ?? 'neo4j',
      'neo4j.password': process.env.GRAPH_NEO4J_PASSWORD ?? '',
    };
    graph = new NeoGraphService({ get: (k: string) => values[k] } as any);
    await graph.onModuleInit();
    ontologies = new NeoOntologyService(graph, {} as any, {} as any);
    slices = new GraphSlicesService({ ontology: { findUnique: async () => ({ status: 'ready' }) } } as any, graph);
  }, 60_000);

  afterAll(async () => {
    if (!graph) return;
    await ontologies.deleteGraph(TWO);
    await ontologies.deleteGraph(NONE);
    await graph.onModuleDestroy();
  }, 60_000);

  const overviewOf = async (id: string) => {
    const overview = await slices.overview(id);
    return {
      datasets: Object.fromEntries(overview.datasets.map((d) => [d.name, 'sourceKey' in d ? d.sourceKey : 'absent'])),
      relationships: Object.fromEntries(overview.relationships.map((r) => [r.name, 'crossSource' in r ? r.crossSource : 'absent'])),
    };
  };

  it('has the source of each dataset and marks only the relationship between two sources', async () => {
    await ontologies.loadGraph(TWO, MODEL, { sources: [source('shop'), source('ops')] });

    expect(await overviewOf(TWO)).toEqual({
      datasets: { customers: 'ops', order_lines: 'shop', orders: 'shop', refunds: 'absent' },
      relationships: { lines_to_orders: 'absent', orders_to_customers: true, refunds_to_orders: 'absent' },
    });
  }, 60_000);

  it('has neither for a graph loaded without sources', async () => {
    await ontologies.loadGraph(NONE, MODEL);

    const overview = await overviewOf(NONE);
    expect(new Set(Object.values(overview.datasets))).toEqual(new Set(['absent']));
    expect(new Set(Object.values(overview.relationships))).toEqual(new Set(['absent']));
  }, 60_000);
});
