/**
 * Live Neo4j check of ontology-scoped retrieval (DA2.6). Skipped unless
 * GROUNDING_NEO4J_URL is set (CI has no Neo4j):
 *
 *   GROUNDING_NEO4J_URL=bolt://localhost:7687 GROUNDING_NEO4J_USER=neo4j \
 *   GROUNDING_NEO4J_PASSWORD=... npx jest --config ./test/jest.config.js test/integration/grounding-neo4j
 *
 * Creates two throwaway ontologies (`da26-test-<random>-a/-b`) from the
 * benchmark fixture model with a deterministic fake embedding, checks that
 * scoped search never returns the other ontology's nodes and that the context
 * pack is built, then deletes exactly those two ontologies' nodes. The fake
 * embedding has 1536 dimensions, matching the shared `dataset_embedding`
 * index, and range-index creation is skipped, so the database schema is not
 * changed.
 */
import * as crypto from 'crypto';
import { NeoGraphService } from '../../src/neo-graph/neo-graph.service';
import { NeoVectorService } from '../../src/neo-graph/neo-vector.service';
import { NeoOntologyService } from '../../src/ontologies/neo-ontology.service';
import { JoinPathResolverService } from '../../src/ontologies/join-paths/join-path-resolver.service';
import { unchangedGraphs } from '../../src/ontologies/join-paths/fake-graph-versions.fixture';
import { GroundingService } from '../../src/ontologies/grounding/grounding.service';
import { tokenize } from '../../src/ontologies/grounding/lexical';
import { buildOsiModel } from '../../src/benchmarks/packs/knecta-fixture/osi-model';

const url = process.env.GROUNDING_NEO4J_URL;
const maybe = url ? describe : describe.skip;

const DIMS = 1536;
function fakeEmbed(text: string): number[] {
  const v = new Array(DIMS).fill(0);
  for (const t of tokenize(text)) v[crypto.createHash('md5').update(t).digest().readUInt32BE(0) % DIMS] += 1;
  const n = Math.sqrt(v.reduce((s, x) => s + x * x, 0)) || 1;
  return v.map((x) => x / n);
}

maybe('grounding against a live Neo4j', () => {
  const rand = crypto.randomBytes(4).toString('hex');
  const A = `da26-test-${rand}-a`;
  const B = `da26-test-${rand}-b`;
  let graph: NeoGraphService;
  let vector: NeoVectorService;
  let neo: NeoOntologyService;
  let grounding: GroundingService;

  beforeAll(async () => {
    const parsed = new URL(url!);
    const values: Record<string, unknown> = {
      'neo4j.host': parsed.hostname,
      'neo4j.port': Number(parsed.port || 7687),
      'neo4j.user': process.env.GROUNDING_NEO4J_USER ?? 'neo4j',
      'neo4j.password': process.env.GROUNDING_NEO4J_PASSWORD ?? '',
    };
    graph = new NeoGraphService({ get: (k: string) => values[k] } as any);
    await graph.onModuleInit();
    const provider = {
      generateEmbedding: async (t: string) => fakeEmbed(t),
      generateEmbeddings: async (ts: string[]) => ts.map(fakeEmbed),
      getDimensions: () => DIMS,
      getProviderName: () => 'fake',
    };
    const embedding = { getProvider: () => provider } as any;
    vector = new NeoVectorService(graph);
    neo = new NeoOntologyService(graph, embedding, vector);
    (neo as any).indexesEnsured = true; // leave the database schema alone
    grounding = new GroundingService(neo, vector, embedding, new JoinPathResolverService(graph, unchangedGraphs));

    const model = buildOsiModel();
    await neo.createGraph(A, model);
    const modelB = JSON.parse(JSON.stringify(model));
    const def = modelB.semantic_model[0];
    for (const d of def.datasets) d.name = `b_${d.name}`;
    for (const r of def.relationships ?? []) {
      r.from = `b_${r.from}`;
      r.to = `b_${r.to}`;
    }
    await neo.createGraph(B, modelB);
  }, 60000);

  afterAll(async () => {
    if (!graph) return;
    await neo.deleteGraph(A);
    await neo.deleteGraph(B);
    await graph.onModuleDestroy();
  });

  it('wrote embeddings on every Dataset, Field and Metric node', async () => {
    const rows = await graph.readTransaction(async (tx) => {
      const r = await tx.run(
        `MATCH (n) WHERE n.ontologyId = $A AND (n:Dataset OR n:Field OR n:Metric)
         RETURN labels(n)[0] AS label, count(n) AS total, count(n.embedding) AS embedded`,
        { A },
      );
      return r.records.map((x) => [x.get('label'), x.get('total').toNumber(), x.get('embedded').toNumber()]);
    });
    expect(rows.length).toBe(3);
    for (const [, total, embedded] of rows) expect(embedded).toBe(total);
  });

  it.each(['Dataset', 'Field', 'Metric'] as const)('scoped %s search returns only the requested ontology', async (label) => {
    const q = fakeEmbed('revenue by region and month');
    const hitsA = await vector.searchScoped(A, label, q, 200);
    const hitsB = await vector.searchScoped(B, label, q, 200);
    expect(hitsA.length).toBeGreaterThan(0);
    expect(hitsA.length).toBe(hitsB.length);
    if (label !== 'Metric') {
      const owner = (h: { name: string; datasetName: string | null }) => (label === 'Field' ? h.datasetName! : h.name);
      expect(hitsA.filter((h) => owner(h).startsWith('b_'))).toEqual([]);
      expect(hitsB.filter((h) => !owner(h).startsWith('b_'))).toEqual([]);
    }
    expect(hitsA.map((h) => h.score)).toEqual([...hitsA.map((h) => h.score)].sort((x, y) => y - x));
  });

  it('builds a context pack from the requested ontology only', async () => {
    const pack = await grounding.buildContextPack(A, 'What is gross revenue by region?', [], [], {
      databaseType: 'postgresql',
      maxDatasets: 4,
    });
    expect(pack.retrievalMode).toBe('fields');
    expect(pack.datasets.length).toBeGreaterThan(0);
    expect(pack.datasets.some((d) => d.name.startsWith('b_'))).toBe(false);
    expect(pack.metrics.some((m) => m.name === 'gross_revenue' && m.matched)).toBe(true);
    expect(pack.graphVersion).toBe(2);
  });
});
