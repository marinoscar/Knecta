/**
 * Scale check of the slice endpoints (epic #202, 4.9; BO.7) on the generated
 * ontology of test/fixtures/large-business-ontology.ts: 3,000 concepts and
 * 3,000 relationships. Every response stays under 300 KB; the timings are
 * printed. Neo4j is the in-memory fake (test/helpers/business-graph.fake.ts),
 * so a timing here is the service and slicing cost without the database
 * round trip; test/integration/business-slices-neo4j.spec.ts measures the
 * same calls against a real Neo4j.
 */
import { buildBusinessProjection } from '../src/ontologies/business/business-projection-plan';
import { BusinessSlicesService } from '../src/ontologies/business/business-slices.service';
import { groupId } from '../src/ontologies/business/business-slices';
import { fakeBusinessGraph } from './helpers/business-graph.fake';
import { LARGE_FIXTURE, buildLargeBusinessOntology } from './fixtures/large-business-ontology';

const ONTOLOGY = '33333333-3333-4333-8333-333333333333';
const MAX_BYTES = 300 * 1024;
const MAX_MS = 500;

describe('Business slices on the generated 3,000-concept ontology (BO.7)', () => {
  const large = buildLargeBusinessOntology();
  let service: BusinessSlicesService;
  const report: string[] = [];

  beforeAll(() => {
    const started = Date.now();
    const projection = buildBusinessProjection({ document: large.document, mappings: large.mappings, semanticModel: null });
    report.push(`projection plan: ${projection.concepts.length} concepts, ${projection.relationships.length} relationships in ${Date.now() - started} ms`);
    const graph = fakeBusinessGraph({ [ONTOLOGY]: projection });
    const prisma = {
      ontology: { findUnique: async () => ({ id: ONTOLOGY }) },
      ontologyBusinessModel: { findUnique: async () => ({ version: 1, projectionStale: false }) },
    };
    const projectionService = { retryIfStale: async () => false, generation: () => 0, isRefreshing: () => false };
    service = new BusinessSlicesService(prisma as any, { readTransaction: graph.readTransaction } as any, projectionService as any);
  });

  afterAll(() => {
    // Recorded sizes and timings (the verification evidence of BO.7).
    // eslint-disable-next-line no-console
    console.log(`Business slices on the generated ontology\n${report.join('\n')}`);
  });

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

  it('has the generated shape', async () => {
    const s = await measure('summary (cold: reads and indexes the projection)', () => service.summary(ONTOLOGY));
    expect(s.concepts + s.valueTypes).toBe(LARGE_FIXTURE.concepts);
    expect(s.valueTypes).toBe(LARGE_FIXTURE.valueTypes);
    expect(s.links + s.attributes).toBe(LARGE_FIXTURE.links + LARGE_FIXTURE.attributes);
    expect(s.domains).toHaveLength(LARGE_FIXTURE.domains);
    expect(s.notConnected).toBe(LARGE_FIXTURE.unconnected);
    const list = await service.list(ONTOLOGY, { connected: false, pageSize: 100 });
    expect(list.items.map((r) => r.name).sort()).toEqual([...large.names.unconnected].sort());
    expect((await service.list(ONTOLOGY, { kindOf: large.names.root })).total).toBe(39);
    const deep = (await service.list(ONTOLOGY, { q: large.names.deepest })).items[0];
    expect(deep.kindOf.length).toBeGreaterThanOrEqual(3);
  });

  it('summary and overview', async () => {
    await measure('summary (cached)', () => service.summary(ONTOLOGY));
    const o = await measure('overview', () => service.overview(ONTOLOGY));
    expect(o.names).toHaveLength(LARGE_FIXTURE.entities);
    await measure('overview (cached)', () => service.overview(ONTOLOGY));
  });

  it('list', async () => {
    const page = await measure('concepts page 1, pageSize 100, sort degree', () => service.list(ONTOLOGY, { pageSize: 100, sort: 'degree' }));
    expect(page.items).toHaveLength(100);
    expect(page.items[0].name).toBe(large.names.hub);
    await measure('concepts q=production, pageSize 100', () => service.list(ONTOLOGY, { q: 'production', pageSize: 100 }));
    await measure('concepts domain + status + calculated filters', () =>
      service.list(ONTOLOGY, { domain: 'Finance', status: ['none', 'partial'], calculated: false, pageSize: 100 }),
    );
  });

  it('neighbourhood', async () => {
    const hub = await measure('neighbourhood of the hub (fan-out 150), depth 1', () => service.neighbourhood(ONTOLOGY, large.names.hub, {}));
    expect(hub.groups.some((g) => g.relationshipKey === '*.located_at')).toBe(true);
    const open = await measure('neighbourhood of the hub, group expanded, limit 150', () =>
      service.neighbourhood(ONTOLOGY, large.names.hub, { limit: 150, expand: [groupId(large.names.hub, 'located_at', 1)] }),
    );
    expect(open.concepts).toHaveLength(150);
    expect(open.truncated).toBe(true);
    for (const depth of [1, 2, 3]) {
      const n = await measure(`neighbourhood depth ${depth}, limit 150`, () =>
        service.neighbourhood(ONTOLOGY, large.names.ternaryOwner, { depth, limit: 150 }),
      );
      expect(n.concepts.length).toBeLessThanOrEqual(150);
    }
    const cut = await service.neighbourhood(ONTOLOGY, large.names.ternaryOwner, { depth: 3, limit: 20 });
    expect(cut.concepts).toHaveLength(20);
    expect(cut.truncated).toBe(true);
    expect(cut.total).toBeGreaterThan(20);
    const heaviest = await measure('neighbourhood of the hub, expanded, depth 3, limit 150', () =>
      service.neighbourhood(ONTOLOGY, large.names.hub, { depth: 3, limit: 150, expand: [groupId(large.names.hub, 'located_at', 1)] }),
    );
    expect(heaviest.concepts).toHaveLength(150);
  });

  it('hierarchy', async () => {
    const roots = await measure('hierarchy roots', () => service.hierarchy(ONTOLOGY));
    expect(roots.total).toBe(roots.rows.length);
    const two = await service.list(ONTOLOGY, { q: large.names.twoParents });
    const [p1, p2] = two.items[0].kindOf;
    expect((await service.hierarchy(ONTOLOGY, p1)).rows.map((r) => r.name)).toContain(large.names.twoParents);
    expect((await service.hierarchy(ONTOLOGY, p2)).rows.map((r) => r.name)).toContain(large.names.twoParents);
    await measure('hierarchy children of a root', () => service.hierarchy(ONTOLOGY, large.names.root));
  });
});
