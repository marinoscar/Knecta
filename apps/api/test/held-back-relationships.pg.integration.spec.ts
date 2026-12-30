/**
 * #1345: a relationship whose check could not tell is in the graph, marked, and
 * joins no answer until a person accepts it, without a rebuild. Against a real
 * PostgreSQL and a real Neo4j. Opt-in; CI runs it in the job `model-integration`:
 *
 *   BUSINESS_IT_DATABASE=appdb GRAPH_NEO4J_URL=bolt://localhost:7687 GRAPH_NEO4J_PASSWORD=... \
 *     npx jest --config ./test/jest.config.js held-back-relationships.pg
 *
 * It deletes what it creates, in both databases.
 */
import { randomUUID } from 'crypto';
import { PrismaClient } from '@prisma/client';
import { NeoGraphService } from '../src/neo-graph/neo-graph.service';
import { JoinPathResolverService } from '../src/ontologies/join-paths/join-path-resolver.service';
import { NeoOntologyService } from '../src/ontologies/neo-ontology.service';
import { heldBackRelationships, UNPROVEN_RELATIONSHIPS_INCLUDE } from '../src/ontologies/sources/held-back-relationships';
import { fakeGraphFence } from './helpers/graph-fence';

const database = process.env.BUSINESS_IT_DATABASE;
const url = process.env.GRAPH_NEO4J_URL;
const maybe = database && url ? describe : describe.skip;

const dataset = (name: string) => ({ name, source: `db.public.${name}`, fields: [{ name: 'id', expression: { dialects: [{ dialect: 'ANSI_SQL', expression: 'id' }] } }] });
const relationship = (name: string, to: string) => ({ name, from: 'orders', to, from_columns: ['id'], to_columns: ['id'] });
const model = {
  semantic_model: [
    {
      name: 'held',
      datasets: [dataset('orders'), dataset('customers'), dataset('stores')],
      relationships: [relationship('orders_customers', 'customers'), relationship('orders_stores', 'stores')],
      metrics: [],
    },
  ],
};

maybe('held-back relationships on PostgreSQL and Neo4j (#1345)', () => {
  let prisma: PrismaClient;
  let graph: NeoGraphService;
  let neo: NeoOntologyService;
  const [connectionId, semanticModelId, ontologyId] = [randomUUID(), randomUUID(), randomUUID()];

  beforeAll(async () => {
    const user = encodeURIComponent(process.env.POSTGRES_USER || 'postgres');
    const password = encodeURIComponent(process.env.POSTGRES_PASSWORD || '');
    prisma = new PrismaClient({ datasourceUrl: `postgresql://${user}:${password}@${process.env.POSTGRES_HOST || '127.0.0.1'}:${process.env.POSTGRES_PORT || '5432'}/${database}` });
    const parsed = new URL(url!);
    const config: Record<string, unknown> = {
      'neo4j.host': parsed.hostname,
      'neo4j.port': Number(parsed.port || 7687),
      'neo4j.user': process.env.GRAPH_NEO4J_USER ?? 'neo4j',
      'neo4j.password': process.env.GRAPH_NEO4J_PASSWORD ?? '',
    };
    graph = new NeoGraphService({ get: (k: string) => config[k] } as never);
    await graph.onModuleInit();
    neo = new NeoOntologyService(graph, {} as never, {} as never);
    (neo as any).indexesEnsured = true; // leave the database schema alone
    neo.fence = fakeGraphFence() as never;

    await prisma.dataConnection.create({ data: { id: connectionId, name: `held-it-${connectionId}`, dbType: 'postgresql', host: 'localhost', port: 5432 } as never });
    await prisma.semanticModel.create({
      data: { id: semanticModelId, name: `held-it-${semanticModelId}`, connectionId, databaseName: 'db', status: 'ready', model: model as never },
    });
    await prisma.semanticModelElement.create({
      data: { semanticModelId, kind: 'relationship', key: 'orders_customers', origin: 'inferred', checkStatus: 'inconclusive', reviewStatus: 'needs_review', inModel: true } as never,
    });
    await prisma.semanticModelElement.create({
      data: { semanticModelId, kind: 'relationship', key: 'orders_stores', origin: 'inferred', checkStatus: 'not_checked', reviewStatus: 'needs_review', inModel: true } as never,
    });
    await prisma.ontology.create({ data: { id: ontologyId, name: `held-it-${ontologyId}`, semanticModelId, status: 'ready' } as never });
  });

  afterAll(async () => {
    if (graph) await neo.deleteGraph(ontologyId).catch(() => undefined);
    if (prisma) {
      await prisma.ontology.deleteMany({ where: { id: ontologyId } });
      await prisma.semanticModel.deleteMany({ where: { id: semanticModelId } });
      await prisma.dataConnection.deleteMany({ where: { id: connectionId } });
      await prisma.$disconnect();
    }
    await graph?.onModuleDestroy();
  });

  it('writes the edge with its mark, leaves it out of joins, and joins on it once a person accepts it', async () => {
    const stored = await prisma.semanticModel.findUniqueOrThrow({ where: { id: semanticModelId }, include: { elements: UNPROVEN_RELATIONSHIPS_INCLUDE } });
    const loaded = await neo.loadGraph(ontologyId, stored.model as never, { heldBack: heldBackRelationships(stored.elements) });
    expect(loaded.heldBackCount).toBe(1);

    const view = await neo.getGraph(ontologyId);
    const marks = Object.fromEntries(view.edges.filter((e) => e.type === 'RELATES_TO').map((e) => [e.properties.name, e.properties.heldBack ?? null]));
    expect(marks).toEqual({ orders_customers: true, orders_stores: null });

    const resolver = new JoinPathResolverService(graph, prisma as never);
    // Another server, which has the graph in memory from before the decisions
    const other = new JoinPathResolverService(graph, prisma as never);
    const names = async () => {
      const [here, there] = await Promise.all([resolver, other].map(async (r) => (await r.getTopology(ontologyId)).edges.map((e) => e.relationshipName).sort()));
      expect(there).toEqual(here);
      return here;
    };
    expect(await names()).toEqual(['orders_stores']);
    expect((await resolver.resolve(ontologyId, ['orders', 'customers'])).status).toBe('not_connected');

    // Accepted by a check is not accepted by a person
    const where = { semanticModelId, key: 'orders_customers' };
    await prisma.semanticModelElement.updateMany({ where, data: { reviewStatus: 'accepted' } });
    expect(await names()).toEqual(['orders_stores']);
    await prisma.semanticModelElement.updateMany({ where, data: { decidedAt: new Date() } });
    expect(await names()).toEqual(['orders_customers', 'orders_stores']);
    expect((await resolver.resolve(ontologyId, ['orders', 'customers'])).status).toBe('ok');

    await prisma.semanticModelElement.updateMany({ where, data: { reviewStatus: 'rejected' } });
    expect(await names()).toEqual(['orders_stores']);
    // No decision needed another version of the graph
    expect((await prisma.ontology.findUniqueOrThrow({ where: { id: ontologyId } })).graphVersion).toBe(0);
  });
});
