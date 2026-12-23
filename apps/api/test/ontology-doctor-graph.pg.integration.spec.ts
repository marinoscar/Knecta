/**
 * OD.18 (#586) on a real PostgreSQL and Neo4j: the counts the graph really
 * holds (GraphCountReader) against the counts PostgreSQL says it should
 * (graph-checks), for the graph that NeoOntologyService and the business
 * projection write.
 *
 * Opt-in: runs only when ONTOLOGY_DOCTOR_IT=1 (PostgreSQL: see
 * helpers/doctor-pg.helper.ts; Neo4j: NEO4J_HOST, NEO4J_PORT, NEO4J_USER,
 * NEO4J_PASSWORD). It creates, migrates and drops a database of its own, and
 * deletes only the nodes of its own ontology ids.
 *
 *   ONTOLOGY_DOCTOR_IT=1 NEO4J_HOST=127.0.0.1 NEO4J_PASSWORD=... \
 *     npx jest --config ./test/jest.config.js ontology-doctor-graph.pg -w 1
 */
import { randomUUID } from 'crypto';
import { AddressInfo, createServer, Server, Socket } from 'net';
import { PrismaClient } from '@prisma/client';
import type { ConfigService } from '@nestjs/config';
import { NeoGraphService } from '../src/neo-graph/neo-graph.service';
import type { NeoVectorService } from '../src/neo-graph/neo-vector.service';
import type { EmbeddingService } from '../src/embedding/embedding.service';
import type { PrismaService } from '../src/prisma/prisma.service';
import { NeoOntologyService } from '../src/ontologies/neo-ontology.service';
import { BusinessOntologyService } from '../src/ontologies/business/business-ontology.service';
import { BusinessOntologyReadService } from '../src/ontologies/business/business-ontology-read.service';
import { BusinessProjectionService } from '../src/ontologies/business/business-projection.service';
import { BusinessSeedService } from '../src/ontologies/business/business-seed.service';
import { GraphCountReader, GraphCountResult } from '../src/ontologies/doctor/graph-count-reader.service';
import { expectedPhysicalCounts, runGraphChecks } from '../src/ontologies/doctor/checks/graph-checks';
import { datasetIn, doctorFixture, metric, plainField, relationship } from '../src/ontologies/doctor/__tests__/doctor-fixture';
import {
  createFreshDatabase,
  describeDoctorPg,
  dropDatabase,
  migrateDatabase,
  pgSettings,
} from './helpers/doctor-pg.helper';

const DATABASE = 'od_586_graph_it';

const neo4jEnv = {
  'neo4j.host': process.env.NEO4J_HOST || '127.0.0.1',
  'neo4j.port': parseInt(process.env.NEO4J_PORT || '7687', 10),
  'neo4j.user': process.env.NEO4J_USER || 'neo4j',
  'neo4j.password': process.env.NEO4J_PASSWORD || 'neo4j',
};

function graphService(over: Partial<typeof neo4jEnv> = {}): NeoGraphService {
  const env: Record<string, unknown> = { ...neo4jEnv, ...over };
  return new NeoGraphService({ get: (key: string) => env[key] } as unknown as ConfigService);
}

/** The fixture plus what `createGraph` treats specially: dangling ends, an unresolved metric, a shared name. */
function awkwardModel() {
  return doctorFixture((input) => {
    const definition = input.model.semantic_model[0];
    definition.datasets.push({ ...datasetIn(input, 'invoices'), fields: [plainField('note')] });
    definition.relationships!.push(relationship('to_nowhere', 'orders', ['order_id'], 'ghost', ['order_id']));
    definition.metrics!.push(metric('Nothing', 'SUM(ghost.amount)'));
  }).model;
}

/** Without embeddings the graph and the projection are written all the same. */
const noEmbeddings = {
  getProvider: () => {
    throw new Error('no embedding provider in this test');
  },
} as unknown as EmbeddingService;

const CONCEPTS = [
  { name: 'Customer', type: 'EntityType' },
  {
    name: 'Order',
    type: 'EntityType',
    relationships: [{ name: 'placed_by', roles: [{ concept: 'Customer' }], verbalizes: ['{Order} is placed by {Customer}'] }],
  },
];

describeDoctorPg('Ontology Doctor graph check on PostgreSQL and Neo4j', () => {
  let prisma: PrismaClient;
  let neoGraph: NeoGraphService;
  let physical: NeoOntologyService;
  let reader: GraphCountReader;
  let writer: BusinessOntologyService;
  let seed: BusinessSeedService;
  let semanticModelId: string;
  const ontologyIds: string[] = [];

  beforeAll(async () => {
    await createFreshDatabase(DATABASE);
    migrateDatabase(DATABASE);
    const { user, password, host, port } = pgSettings;
    prisma = new PrismaClient({ datasourceUrl: `postgresql://${user}:${password}@${host}:${port}/${DATABASE}` });
    const db = prisma as unknown as PrismaService;

    neoGraph = graphService();
    await neoGraph.onModuleInit();
    physical = new NeoOntologyService(neoGraph, noEmbeddings, {} as NeoVectorService);
    reader = new GraphCountReader(neoGraph);
    const layerReader = new BusinessOntologyReadService(db);
    const projection = new BusinessProjectionService(db, neoGraph, {} as NeoVectorService, noEmbeddings);
    writer = new BusinessOntologyService(db, layerReader, projection);
    seed = new BusinessSeedService(db, writer, layerReader, projection);

    const connection = await prisma.dataConnection.create({
      data: { name: 'od18-it', dbType: 'postgresql', host: 'localhost', port: 5432 },
    });
    const semanticModel = await prisma.semanticModel.create({
      data: { name: 'od18-it', connectionId: connection.id, databaseName: 'warehouse', model: doctorFixture().model as object },
    });
    semanticModelId = semanticModel.id;
  }, 180_000);

  afterAll(async () => {
    if (neoGraph && ontologyIds.length > 0) {
      await neoGraph.writeTransaction(async (tx) => {
        await tx.run('MATCH (n) WHERE n.ontologyId IN $ontologyIds DETACH DELETE n', { ontologyIds });
      });
    }
    await neoGraph?.onModuleDestroy();
    await prisma?.$disconnect();
    await dropDatabase(DATABASE);
  });

  async function newOntology(model: unknown = doctorFixture().model): Promise<string> {
    const id = randomUUID();
    ontologyIds.push(id);
    await prisma.ontology.create({ data: { id, name: `od18-${id}`, semanticModelId, status: 'ready' } });
    await physical.createGraph(id, model);
    return id;
  }

  /** The check as a run would make it, with the counts of PostgreSQL. */
  async function check(ontologyId: string, model: unknown = doctorFixture().model) {
    const business = {
      Concept: await prisma.ontologyConcept.count({ where: { ontologyId } }),
      ConceptRelationship: await prisma.ontologyConceptRelationship.count({ where: { ontologyId } }),
    };
    const actual = await reader.read(ontologyId);
    return runGraphChecks({
      expected: { physical: expectedPhysicalCounts(model), business },
      actual,
      outOfDate: false,
      projectionStale: false,
    });
  }

  const cypher = (statement: string, ontologyId: string) =>
    neoGraph.writeTransaction(async (tx) => {
      await tx.run(statement, { ontologyId });
    });

  async function counts(ontologyId: string) {
    const result = await reader.read(ontologyId);
    expect(result.reachable).toBe(true);
    return result as Extract<GraphCountResult, { reachable: true }>;
  }

  it('finds nothing in the graph and projection just written', async () => {
    const id = await newOntology();
    for (const concept of CONCEPTS) await writer.createConcept(id, concept, null as unknown as string);

    const read = await counts(id);

    expect(read.physical).toEqual(expectedPhysicalCounts(doctorFixture().model));
    expect(read.business).toEqual({ Concept: 2, ConceptRelationship: 1 });
    expect(await check(id)).toEqual({ findings: [] });
  });

  it('expects what createGraph writes for dangling ends, unresolved metrics and shared names', async () => {
    const id = await newOntology(awkwardModel());

    expect((await counts(id)).physical).toEqual(expectedPhysicalCounts(awkwardModel()));
  });

  it('reports all zeros for an ontology without a graph', async () => {
    const read = await counts(randomUUID());

    expect(Object.values(read.physical).every((n) => n === 0)).toBe(true);
    expect(read.business).toEqual({ Concept: 0, ConceptRelationship: 0 });
  });

  it('reports a deleted node with its label and both counts', async () => {
    const id = await newOntology();
    await cypher(
      "MATCH (f:Field {ontologyId: $ontologyId, datasetName: 'customers', name: 'email'}) DETACH DELETE f",
      id,
    );

    const { findings } = await check(id);

    expect(findings).toHaveLength(1);
    expect(findings[0]).toMatchObject({
      code: 'graph_out_of_sync',
      severity: 'degraded',
      evidence: {
        part: 'physical',
        labels: ['Field', 'HAS_FIELD'],
        Field_expected: 17,
        Field_actual: 16,
        HAS_FIELD_expected: 17,
        HAS_FIELD_actual: 16,
      },
    });
  });

  it('reports a deleted concept node in the business part', async () => {
    const id = await newOntology();
    await writer.createConcept(id, CONCEPTS[0], null as unknown as string);
    await cypher('MATCH (c:Concept {ontologyId: $ontologyId}) DETACH DELETE c', id);

    const { findings } = await check(id);

    expect(findings).toEqual([
      expect.objectContaining({
        evidence: expect.objectContaining({ part: 'business', Concept_expected: 1, Concept_actual: 0 }),
      }),
    ]);
  });

  it.each([
    ['without a business model row', false],
    ['with an emptied business model', true],
  ])('clears leftover concept nodes on rebuild when PostgreSQL has no concepts, %s', async (_label, hadModel) => {
    const id = await newOntology();
    const other = await newOntology();
    for (const concept of CONCEPTS) await writer.createConcept(other, concept, null as unknown as string);
    if (hadModel) {
      for (const concept of CONCEPTS) await writer.createConcept(id, concept, null as unknown as string);
      // Rows removed without their nodes, as when a projection write was lost
      await prisma.ontologyConcept.deleteMany({ where: { ontologyId: id } });
    } else {
      await cypher("CREATE (:Concept {ontologyId: $ontologyId, name: 'Left over'})", id);
      await cypher("CREATE (:ConceptRelationship {ontologyId: $ontologyId, key: 'k', owner: 'Left over'})", id);
    }
    expect((await check(id)).findings.map((f) => f.subject.key)).toEqual(['graph:business']);

    const report = await seed.afterRebuild(id);

    expect(report).toMatchObject({ checked: true, concepts: 0 });
    expect((await counts(id)).business).toEqual({ Concept: 0, ConceptRelationship: 0 });
    expect(await check(id)).toEqual({ findings: [] });
    // Another ontology's projection is not touched
    expect((await counts(other)).business).toEqual({ Concept: 2, ConceptRelationship: 1 });
  });

  it('is inconclusive with graph_unreachable when nothing listens on the port', async () => {
    const down = graphService({ 'neo4j.port': 1 });
    await expect(down.onModuleInit()).rejects.toBeDefined();
    try {
      const actual = await new GraphCountReader(down).read(randomUUID(), { timeoutMs: 3_000 });

      expect(actual).toEqual({ reachable: false, reason: expect.stringMatching(/^(unavailable|timeout)$/) });
      const { findings } = runGraphChecks({
        expected: { physical: null, business: { Concept: 0, ConceptRelationship: 0 } },
        actual,
        outOfDate: false,
        projectionStale: false,
      });
      expect(findings).toEqual([expect.objectContaining({ code: 'graph_unreachable', severity: 'inconclusive' })]);
    } finally {
      await down.onModuleDestroy();
    }
  });

  it('rejects when aborted before the read', async () => {
    await expect(reader.read(randomUUID(), { signal: AbortSignal.abort() })).rejects.toMatchObject({
      name: 'AbortError',
    });
  });

  it('stops waiting for a server that never answers when aborted', async () => {
    const sockets: Socket[] = [];
    const silent: Server = createServer((socket) => sockets.push(socket));
    await new Promise<void>((resolve) => silent.listen(0, '127.0.0.1', resolve));
    const hanging = graphService({ 'neo4j.host': '127.0.0.1', 'neo4j.port': (silent.address() as AddressInfo).port });
    // Only the driver is wanted: its start-up check would wait for the server too
    jest.spyOn(hanging, 'verifyConnectivity').mockResolvedValue(undefined);
    await hanging.onModuleInit();
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 200);
    try {
      const started = Date.now();

      await expect(new GraphCountReader(hanging).read(randomUUID(), { signal: controller.signal })).rejects.toMatchObject({
        name: 'AbortError',
      });
      expect(Date.now() - started).toBeLessThan(5_000);
    } finally {
      clearTimeout(timer);
      sockets.forEach((s) => s.destroy());
      silent.close();
      await hanging.onModuleDestroy();
    }
  });
});
