/**
 * #749 on a real PostgreSQL and Neo4j: the counts of the deletion preview for
 * an ontology with chats of several people, a benchmark chat and links in every
 * state, beside a second ontology that must not be counted; and its answer when
 * Neo4j is down.
 *
 * Opt-in: runs only when ONTOLOGY_DELETION_IT_DATABASE names a database with all
 * migrations applied (POSTGRES_HOST / POSTGRES_PORT / POSTGRES_USER /
 * POSTGRES_PASSWORD; Neo4j: NEO4J_HOST, NEO4J_PORT, NEO4J_USER, NEO4J_PASSWORD).
 * It deletes what it creates.
 *   ONTOLOGY_DELETION_IT_DATABASE=appdb POSTGRES_PASSWORD=postgres NEO4J_PASSWORD=neo4j \
 *     npx jest --config ./test/jest.config.js ontology-deletion-preview.pg
 */
import { randomUUID } from 'crypto';
import type { ConfigService } from '@nestjs/config';
import { PrismaClient } from '@prisma/client';
import { NeoGraphService } from '../src/neo-graph/neo-graph.service';
import { DeletionPreviewService, PREVIEW_GRAPH_TIMEOUT_MS } from '../src/ontologies/deletion/deletion-preview.service';
import { NeoOntologyService } from '../src/ontologies/neo-ontology.service';
import type { PrismaService } from '../src/prisma/prisma.service';

const database = process.env.ONTOLOGY_DELETION_IT_DATABASE;
const describeIfDb = database ? describe : describe.skip;

function graphService(port = parseInt(process.env.NEO4J_PORT || '7687', 10)): NeoGraphService {
  const env: Record<string, unknown> = {
    'neo4j.host': process.env.NEO4J_HOST || '127.0.0.1',
    'neo4j.port': port,
    'neo4j.user': process.env.NEO4J_USER || 'neo4j',
    'neo4j.password': process.env.NEO4J_PASSWORD || 'neo4j',
  };
  return new NeoGraphService({ get: (key: string) => env[key] } as unknown as ConfigService);
}

describeIfDb('Ontology deletion preview (PostgreSQL and Neo4j integration, #749)', () => {
  jest.setTimeout(60_000);

  const run = randomUUID();
  const [ana, luis, marta] = [randomUUID(), randomUUID(), randomUUID()];
  const [ontologyId, otherId, unbuiltId] = [randomUUID(), randomUUID(), randomUUID()];
  let prisma: PrismaClient;
  let neoGraph: NeoGraphService;
  let physical: NeoOntologyService;
  let service: DeletionPreviewService;
  let connectionId: string;
  let modelId: string;
  let benchmarkId: string;

  const newChat = async (ownerId: string, data: Record<string, unknown> = {}) =>
    (await prisma.dataChat.create({ data: { name: 'Titulo secreto', ontologyId, ownerId, ...data } as any })).id;
  const share = (chatId: string, data: Record<string, unknown> = {}) =>
    prisma.dataChatShare.create({ data: { chatId, createdById: ana, shareToken: randomUUID(), ...data } });
  const concept = (name: string, data: Record<string, unknown> = {}, id = ontologyId) =>
    prisma.ontologyConcept.create({ data: { ontologyId: id, name, type: 'entity', origin: 'seeded', ...data } as any });

  beforeAll(async () => {
    const user = encodeURIComponent(process.env.POSTGRES_USER || 'postgres');
    const password = encodeURIComponent(process.env.POSTGRES_PASSWORD || 'postgres');
    prisma = new PrismaClient({
      datasourceUrl: `postgresql://${user}:${password}@${process.env.POSTGRES_HOST || '127.0.0.1'}:${process.env.POSTGRES_PORT || '5432'}/${database}`,
    });
    neoGraph = graphService();
    await neoGraph.onModuleInit();
    const noEmbeddings = { getProvider: () => { throw new Error('no embedding provider in this test'); } };
    physical = new NeoOntologyService(neoGraph, noEmbeddings as any, {} as any);
    service = new DeletionPreviewService(prisma as unknown as PrismaService, neoGraph);

    for (const [id, name] of [[ana, 'Ana Rojas'], [luis, 'Luis Mora'], [marta, 'Marta Solano']]) {
      await prisma.user.create({ data: { id, email: `${id}@example.test`, displayName: name } });
    }
    connectionId = (await prisma.dataConnection.create({ data: { name: `del749-${run}`, dbType: 'postgresql', host: 'none', port: 1 } })).id;
    const field = (name: string) => ({ name, expression: { dialects: [{ dialect: 'ANSI_SQL', expression: name }] } });
    const model = {
      semantic_model: [
        {
          name: 'm',
          datasets: ['orders', 'customers', 'products'].map((name) => ({ name, source: `db.public.${name}`, primary_key: ['id'], fields: [field('id'), field('name')] })),
          relationships: ['customers', 'products'].map((to) => ({ name: `orders_to_${to}`, from: 'orders', to, from_columns: ['id'], to_columns: ['id'] })),
          metrics: [{ name: 'Orders', expression: { dialects: [{ dialect: 'ANSI_SQL', expression: 'COUNT(orders.id)' }] } }],
        },
      ],
    };
    modelId = (await prisma.semanticModel.create({ data: { name: `del749-${run}`, connectionId, databaseName: 'db', status: 'ready', model } })).id;
    for (const id of [ontologyId, otherId, unbuiltId]) {
      await prisma.ontology.create({ data: { id, name: `del749-${id}`, semanticModelId: modelId, status: 'ready' } });
    }
    await physical.loadGraph(ontologyId, model as any, { sources: [] });
    await physical.loadGraph(otherId, model as any, { sources: [] });

    benchmarkId = (await prisma.benchmark.create({ data: { name: `del749-${run}`, suiteKey: 'it', suiteVersion: '1', config: {}, userId: ana } as any })).id;
    const first = await newChat(ana);
    await newChat(ana);
    const third = await newChat(luis);
    await newChat(marta);
    const benchmarkChat = await newChat(ana, { benchmarkId });
    const elsewhere = await newChat(luis, { ontologyId: otherId });
    const [past, future] = [new Date(Date.now() - 60_000), new Date(Date.now() + 3_600_000)];
    await share(first); // never expires
    await share(third, { expiresAt: future });
    await share(first, { expiresAt: past });
    await share(third, { isActive: false });
    await share(benchmarkChat);
    await share(elsewhere);

    await concept('Pedido');
    await concept('Cliente', { reviewStatus: 'reviewed' });
    await concept('Producto', { origin: 'user' });
    await concept('Factura', { origin: 'import', reviewStatus: 'reviewed' });
    await concept('Pedido', {}, otherId);
    for (const [id, status] of [[ontologyId, 'active'], [ontologyId, 'disabled'], [otherId, 'active']]) {
      await prisma.dataAgentVerifiedQuery.create({ data: { ontologyId: id, status, question: 'Pregunta secreta', sql: 'SELECT 1' } });
    }
    for (const id of [ontologyId, ontologyId, ontologyId, otherId]) {
      await prisma.ontologyDoctorRun.create({ data: { ontologyId: id, tier: 'quick', trigger: 'manual', status: 'completed' } });
    }
  });

  afterAll(async () => {
    if (!prisma) return;
    for (const id of [ontologyId, otherId]) await physical?.deleteGraph(id);
    await neoGraph?.onModuleDestroy();
    await prisma.ontology.deleteMany({ where: { id: { in: [ontologyId, otherId, unbuiltId] } } });
    if (benchmarkId) await prisma.benchmark.delete({ where: { id: benchmarkId } });
    if (modelId) await prisma.semanticModel.delete({ where: { id: modelId } });
    if (connectionId) await prisma.dataConnection.delete({ where: { id: connectionId } });
    await prisma.user.deleteMany({ where: { id: { in: [ana, luis, marta] } } });
    await prisma.$disconnect();
  });

  it('counts what goes with the ontology, and nothing of another one', async () => {
    const preview = await service.preview(ontologyId, ana);

    expect(preview).toEqual({
      chats: { count: 4, people: 3, yours: 2, activeShares: 2 },
      concepts: { count: 4, byPeople: 3 },
      verifiedQueries: 2,
      graph: { datasets: 3, fields: 6, metrics: 1, relationships: 2 },
      checkups: 3,
      semanticModel: { id: modelId, name: `del749-${run}` },
      blockedBy: null,
    });
    expect(JSON.stringify(preview)).not.toMatch(/Ana|Rojas|Luis|Mora|Marta|Solano|secret|example\.test/);
    expect((await service.preview(ontologyId, randomUUID())).chats.yours).toBe(0);
  });

  it('graph is null for an ontology that has none', async () => {
    const preview = await service.preview(unbuiltId, ana);
    expect(preview.graph).toBeNull();
    expect(preview.chats).toEqual({ count: 0, people: 0, yours: 0, activeShares: 0 });
  });

  it('answers with graph null while Neo4j is down', async () => {
    const down = graphService(1);
    await expect(down.onModuleInit()).rejects.toThrow();
    const started = Date.now();

    const preview = await new DeletionPreviewService(prisma as unknown as PrismaService, down).preview(ontologyId, ana);

    expect(preview.graph).toBeNull();
    expect(preview.chats.count).toBe(4);
    expect(Date.now() - started).toBeLessThan(PREVIEW_GRAPH_TIMEOUT_MS + 2_000);
    await down.onModuleDestroy();
  });
});
