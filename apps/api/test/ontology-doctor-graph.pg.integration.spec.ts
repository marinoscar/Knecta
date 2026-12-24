/**
 * OD.18 (#586) on a real PostgreSQL and Neo4j: the counts the graph really
 * holds (GraphCountReader) against the counts PostgreSQL says it should
 * (graph-checks), for the graph that NeoOntologyService and the business
 * projection write; and the check inside the check-ups of the real
 * application.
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
import { bootRealApp, RealApp, seedDatabase, useEnvironment } from './helpers/auth-pg.helper';
import { hashSemanticModel } from '../src/semantic-models/utils/semantic-model-hash';

const DATABASE = `od_586_graph_it_${process.pid}`;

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
      data: { name: 'od18-it', connectionId: connection.id, databaseName: 'warehouse', sources: { create: { key: 'main', connectionId: connection.id, databaseName: 'warehouse', position: 0 } }, model: doctorFixture().model as object },
    });
    semanticModelId = semanticModel.id;
  }, 180_000);

  afterAll(async () => {
    if (neoGraph && ontologyIds.length > 0) {
      await neoGraph.writeTransaction(async (tx) => {
        // By label: only a labelled node is found through its ontologyId index
        for (const label of ['Dataset', 'Field', 'Metric', 'OntologyMeta', 'Concept', 'ConceptRelationship']) {
          await tx.run(`MATCH (n:${label}) WHERE n.ontologyId IN $ontologyIds DETACH DELETE n`, { ontologyIds });
        }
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

  it('clears leftover concept nodes on rebuild when PostgreSQL has no concepts', async () => {
    const id = await newOntology();
    const other = await newOntology();
    for (const concept of CONCEPTS) await writer.createConcept(other, concept, null as unknown as string);
    for (const concept of CONCEPTS) await writer.createConcept(id, concept, null as unknown as string);
    // Rows removed without their nodes, as when a projection write was lost
    await prisma.ontologyConcept.deleteMany({ where: { ontologyId: id } });
    expect((await check(id)).findings.map((f) => f.subject.key)).toEqual(['graph:business']);

    const report = await seed.afterRebuild(id, null as unknown as string);

    expect(report).toMatchObject({ checked: true, concepts: 0 });
    expect((await counts(id)).business).toEqual({ Concept: 0, ConceptRelationship: 0 });
    expect(await check(id)).toEqual({ findings: [] });
    // Another ontology's projection is not touched
    expect((await counts(other)).business).toEqual({ Concept: 2, ConceptRelationship: 1 });
  });

  it('gives an ontology without a business model the one a creation seeds, and clears what was left (#696)', async () => {
    const id = await newOntology();
    await cypher("CREATE (:Concept {ontologyId: $ontologyId, name: 'Left over'})", id);
    await cypher("CREATE (:ConceptRelationship {ontologyId: $ontologyId, key: 'k', owner: 'Left over'})", id);

    const report = await seed.afterRebuild(id, null as unknown as string);

    expect(report).toMatchObject({ checked: true, gaps: [] });
    expect(report.concepts).toBeGreaterThan(0);
    expect((await counts(id)).business.Concept).toBe(report.concepts);
    expect(await check(id)).toEqual({ findings: [] });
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

  describe('in a check-up of the application', () => {
    let real: RealApp;
    let runs: { startRun(id: string, input: object): Promise<{ runId: string }>; waitForIdle(runId: string): Promise<void> };
    /** The graph the application reads; bootRealApp itself has none. */
    let graphOfApp: NeoGraphService;

    beforeAll(async () => {
      seedDatabase(DATABASE);
      useEnvironment(DATABASE, {});
      real = await bootRealApp({ graphCounts: 'neo4j' });
      // Loaded after the environment is set, as bootRealApp does
      /* eslint-disable @typescript-eslint/no-var-requires */
      const { DoctorRunService } = require('../src/ontologies/doctor/doctor-run.service');
      const { NeoGraphService: GraphToken } = require('../src/neo-graph/neo-graph.service');
      /* eslint-enable @typescript-eslint/no-var-requires */
      runs = real.module.get(DoctorRunService);
      graphOfApp = neoGraph;
      real.module.get(GraphToken).getSession = () => graphOfApp.getSession();
    }, 180_000);

    afterAll(async () => {
      await real?.close();
    });

    async function checkUp(ontologyId: string, tier: 'quick' | 'full' = 'quick') {
      const { runId } = await runs.startRun(ontologyId, { tier, trigger: 'manual', userId: null });
      await runs.waitForIdle(runId);
      const run = await prisma.ontologyDoctorRun.findUniqueOrThrow({ where: { id: runId }, include: { findings: true } });
      expect(run).toMatchObject({ status: 'completed', errorCode: null });
      const layers = run.layers as unknown as Array<{ layer: string; status: string; checked: number; notes?: string[] }>;
      return {
        layer: layers.find((l) => l.layer === 'business_ontology')!,
        findings: run.findings.filter((f) => f.layer === 'business_ontology').map((f) => [f.code, (f.subject as { key: string }).key]).sort(),
      };
    }

    async function builtOntology(): Promise<string> {
      const id = await newOntology();
      await prisma.ontology.update({ where: { id }, data: { sourceModelHash: hashSemanticModel(doctorFixture().model) } });
      for (const concept of CONCEPTS) await writer.createConcept(id, concept, null as unknown as string);
      return id;
    }

    it('merges the check into the business ontology layer', async () => {
      const id = await builtOntology();
      expect(await checkUp(id)).toEqual({ layer: expect.objectContaining({ status: 'ok', checked: 2 }), findings: [] });

      await cypher("MATCH (f:Field {ontologyId: $ontologyId, datasetName: 'customers', name: 'email'}) DETACH DELETE f", id);
      await cypher("MATCH (c:Concept {ontologyId: $ontologyId, name: 'Customer'}) DETACH DELETE c", id);
      expect(await checkUp(id)).toEqual({
        layer: expect.objectContaining({ status: 'issues', checked: 2 }),
        findings: [
          ['graph_out_of_sync', 'graph:business'],
          ['graph_out_of_sync', 'graph:physical'],
        ],
      });
    });

    it('skips the business part of a stale projection, and all of an out-of-date graph', async () => {
      const id = await builtOntology();
      await cypher('MATCH (n) WHERE n.ontologyId = $ontologyId DETACH DELETE n', id);

      await prisma.ontologyBusinessModel.update({ where: { ontologyId: id }, data: { projectionStale: true } });
      expect(await checkUp(id)).toEqual({
        layer: expect.objectContaining({ status: 'issues', checked: 1, notes: ['graph_check_skipped'] }),
        findings: [
          ['graph_out_of_sync', 'graph:physical'],
          ['projection_stale', 'ontology'],
        ],
      });

      await prisma.ontologyBusinessModel.update({ where: { ontologyId: id }, data: { projectionStale: false } });
      await prisma.ontology.update({ where: { id }, data: { sourceModelHash: 'sha256:older' } });
      expect(await checkUp(id)).toEqual({
        layer: expect.objectContaining({ status: 'issues', checked: 0, notes: ['graph_check_skipped'] }),
        findings: [['ontology_out_of_date', 'ontology']],
      });
    });

    it('is part of a full examination too, and a later quick check-up looks again', async () => {
      const id = await builtOntology();
      const removed = "MATCH (c:Concept {ontologyId: $ontologyId, name: 'Customer'}) DETACH DELETE c";
      await cypher(removed, id);
      expect(await checkUp(id, 'full')).toEqual({
        layer: expect.objectContaining({ status: 'issues', checked: 2 }),
        findings: [['graph_out_of_sync', 'graph:business']],
      });

      await cypher("CREATE (:Concept {ontologyId: $ontologyId, name: 'Customer'})", id);
      expect(await checkUp(id)).toEqual({ layer: expect.objectContaining({ status: 'ok', checked: 2 }), findings: [] });

      // The note is still there after the warehouse stages
      await prisma.ontologyBusinessModel.update({ where: { ontologyId: id }, data: { projectionStale: true } });
      expect((await checkUp(id, 'full')).layer).toMatchObject({ checked: 1, notes: ['graph_check_skipped'] });
    });

    it('completes with an inconclusive layer when the graph cannot be read', async () => {
      const id = await builtOntology();
      const refused = graphService({ 'neo4j.password': 'not-the-password' });
      jest.spyOn(refused, 'verifyConnectivity').mockResolvedValue(undefined);
      await refused.onModuleInit();
      graphOfApp = refused;
      try {
        expect(await checkUp(id)).toEqual({
          layer: expect.objectContaining({ status: 'inconclusive', checked: 0 }),
          findings: [['graph_unreachable', 'graph']],
        });
      } finally {
        graphOfApp = neoGraph;
        await refused.onModuleDestroy();
      }
    });
  });
});
