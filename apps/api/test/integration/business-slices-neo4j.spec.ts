/**
 * Live Neo4j check of the slice endpoints (BO.7). Skipped unless
 * BUSINESS_NEO4J_URL is set (CI has no Neo4j):
 *
 *   docker run -d --name neo4j-bo7 -p 7688:7687 -e NEO4J_AUTH=neo4j/changeme123 neo4j:5
 *   BUSINESS_NEO4J_URL=bolt://localhost:7688 BUSINESS_NEO4J_PASSWORD=changeme123 \
 *     npx jest --config ./test/jest.config.js test/integration/business-slices-neo4j
 *   docker rm -f neo4j-bo7
 *
 * Writes the small and the generated 3,000-concept fixtures with the real
 * BusinessProjectionService (no embedding provider), then checks that
 * BusinessSlicesService reading the real graph answers exactly what it
 * answers from the in-memory fake, and records sizes and timings on the
 * large fixture. Creates the range indexes of the business projection and
 * deletes only the nodes of its two throwaway ontology ids.
 */
import { randomUUID } from 'crypto';
import { NeoGraphService } from '../../src/neo-graph/neo-graph.service';
import { BusinessProjectionService } from '../../src/ontologies/business/business-projection.service';
import { buildBusinessProjection } from '../../src/ontologies/business/business-projection-plan';
import { BusinessSlicesService } from '../../src/ontologies/business/business-slices.service';
import { groupId } from '../../src/ontologies/business/business-slices';
import type { ConceptMapping, OntologyDocument } from '../../src/ontologies/business/business.types';
import { fakeBusinessGraph } from '../helpers/business-graph.fake';
import { SMALL_BUSINESS_MAPPINGS, SMALL_BUSINESS_ONTOLOGY } from '../fixtures/small-business-ontology';
import { buildLargeBusinessOntology } from '../fixtures/large-business-ontology';

const url = process.env.BUSINESS_NEO4J_URL;
const maybe = url ? describe : describe.skip;

const MAX_BYTES = 300 * 1024;
const MAX_MS = 500;

maybe('business slices against a live Neo4j', () => {
  const SMALL = randomUUID();
  const LARGE = randomUUID();
  const large = buildLargeBusinessOntology();
  const layers = new Map<string, { document: OntologyDocument; mappings: ConceptMapping[] }>([
    [SMALL, { document: SMALL_BUSINESS_ONTOLOGY, mappings: SMALL_BUSINESS_MAPPINGS }],
    [LARGE, { document: large.document, mappings: large.mappings }],
  ]);
  let graph: NeoGraphService;
  let projection: BusinessProjectionService;
  let real: BusinessSlicesService;
  let fake: BusinessSlicesService;
  const report: string[] = [];

  const prisma = {
    ontology: { findUnique: async ({ where }: any) => (layers.has(where.id) ? { id: where.id } : null) },
    ontologyBusinessModel: { findUnique: async () => ({ version: 1, projectionStale: false }) },
    $executeRaw: async () => 0,
  };

  beforeAll(async () => {
    const parsed = new URL(url!);
    const values: Record<string, unknown> = {
      'neo4j.host': parsed.hostname,
      'neo4j.port': Number(parsed.port || 7687),
      'neo4j.user': process.env.BUSINESS_NEO4J_USER ?? 'neo4j',
      'neo4j.password': process.env.BUSINESS_NEO4J_PASSWORD ?? '',
    };
    graph = new NeoGraphService({ get: (k: string) => values[k] } as any);
    await graph.onModuleInit();
    const embeddingService = { getProvider: () => { throw new Error('no provider'); } };
    projection = new BusinessProjectionService(prisma as any, graph, {} as any, embeddingService as any);

    const fakeGraph = fakeBusinessGraph();
    for (const [id, layer] of layers) {
      const plan = buildBusinessProjection({ ...layer, semanticModel: null });
      fakeGraph.projections.set(id, plan);
      // The physical Dataset nodes MAPS_TO points at.
      const datasets = [...new Set(plan.mapsTo.map((m) => m.dataset))];
      await graph.writeTransaction((tx) => tx.run('UNWIND $names AS name CREATE (:Dataset {ontologyId: $id, name: name})', { id, names: datasets }));
      // Test seam: the projection reads this layer instead of Postgres.
      (projection as any).reader = {
        loadLayer: async () => ({
          ontology: { id, name: layer.document.name, description: null, semanticModelName: null, semanticModel: null },
          model: null,
          document: layer.document,
          concepts: [],
          mappings: layer.mappings,
        }),
      };
      const started = Date.now();
      await projection.refresh(id);
      report.push(`projected ${layer.document.concepts.length} concepts into Neo4j in ${Date.now() - started} ms`);
    }
    const stub = { retryIfStale: async () => false, generation: () => 0, isRefreshing: () => false };
    real = new BusinessSlicesService(prisma as any, graph, projection);
    fake = new BusinessSlicesService(prisma as any, { readTransaction: fakeGraph.readTransaction } as any, stub as any);
  }, 300000);

  afterAll(async () => {
    if (graph) {
      await graph.writeTransaction((tx) =>
        tx.run('MATCH (n) WHERE n.ontologyId IN $ids AND (n:Concept OR n:ConceptRelationship OR n:Dataset) DETACH DELETE n', {
          ids: [SMALL, LARGE],
        }),
      );
      await graph.onModuleDestroy();
    }
    // eslint-disable-next-line no-console
    console.log(`Business slices on a live Neo4j\n${report.join('\n')}`);
  }, 120000);

  it('answers the same slices as the in-memory fake (small fixture)', async () => {
    expect(await real.summary(SMALL)).toEqual(await fake.summary(SMALL));
    expect(await real.overview(SMALL)).toEqual(await fake.overview(SMALL));
    for (const q of [{}, { q: 'well' }, { connected: false }, { kindOf: 'Asset', sort: 'degree' as const }, { status: ['mapped' as const] }]) {
      expect(await real.list(SMALL, q)).toEqual(await fake.list(SMALL, q));
    }
    for (const [name, q] of [
      ['Well', {}],
      ['Supply', { depth: 2 }],
      ['Site', {}],
      ['Site', { expand: [groupId('Site', 'located_at', 1)], limit: 7 }],
      ['Lonely', { depth: 3 }],
    ] as const) {
      expect(await real.neighbourhood(SMALL, name, q)).toEqual(await fake.neighbourhood(SMALL, name, q));
    }
    expect(await real.hierarchy(SMALL)).toEqual(await fake.hierarchy(SMALL));
    expect(await real.hierarchy(SMALL, 'Tracked')).toEqual(await fake.hierarchy(SMALL, 'Tracked'));
    const well = (await real.neighbourhood(SMALL, 'Well', {})).concepts[0];
    expect(well.sources).toEqual(['well_master']);
    expect(JSON.stringify(await real.neighbourhood(SMALL, 'Well', {}))).not.toMatch(/embedding/);
  });

  it('answers the same slices as the fake on the generated ontology, within 300 KB and 500 ms', async () => {
    async function measure<T>(label: string, call: () => Promise<T>): Promise<T> {
      const started = process.hrtime.bigint();
      const result = await call();
      const ms = Number(process.hrtime.bigint() - started) / 1e6;
      const bytes = Buffer.byteLength(JSON.stringify(result));
      report.push(`${label.padEnd(58)} ${(bytes / 1024).toFixed(1).padStart(7)} KB ${ms.toFixed(1).padStart(8)} ms`);
      expect(bytes).toBeLessThan(MAX_BYTES);
      expect(ms).toBeLessThan(MAX_MS);
      return result;
    }
    const hubGroup = groupId(large.names.hub, 'located_at', 1);
    const s = await measure('summary (cold: reads and indexes the projection)', () => real.summary(LARGE));
    expect(s).toEqual(await fake.summary(LARGE));
    await measure('summary (cached)', () => real.summary(LARGE));
    expect(await measure('overview', () => real.overview(LARGE))).toEqual(await fake.overview(LARGE));
    const page = { pageSize: 100, sort: 'degree' as const };
    expect(await measure('concepts pageSize 100, sort degree', () => real.list(LARGE, page))).toEqual(await fake.list(LARGE, page));
    expect(await measure('concepts q=production', () => real.list(LARGE, { q: 'production', pageSize: 100 }))).toEqual(
      await fake.list(LARGE, { q: 'production', pageSize: 100 }),
    );
    for (const [label, name, q] of [
      ['neighbourhood of the hub, depth 1', large.names.hub, {}],
      ['neighbourhood of the hub expanded, depth 3, limit 150', large.names.hub, { depth: 3, limit: 150, expand: [hubGroup] }],
      ['neighbourhood depth 3, limit 150', large.names.ternaryOwner, { depth: 3, limit: 150 }],
    ] as const) {
      expect(await measure(label, () => real.neighbourhood(LARGE, name, q))).toEqual(await fake.neighbourhood(LARGE, name, q));
    }
    expect(await measure('hierarchy roots', () => real.hierarchy(LARGE))).toEqual(await fake.hierarchy(LARGE));

    // Cold again: a new service has no cache, so every call reads Neo4j.
    const cold = new BusinessSlicesService(prisma as any, graph, projection);
    await measure('neighbourhood, cold (reads the projection)', () => cold.neighbourhood(LARGE, large.names.hub, {}));
  }, 120000);
});
