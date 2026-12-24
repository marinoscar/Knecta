/**
 * BO.2: the graph response never carries embedding vectors.
 *
 * Builds the graph of the benchmark fixture ontology (test/benchmark/fixture)
 * through `createGraph` with a recording Neo4j mock, stores a realistic
 * 1536-number embedding on every Dataset, Field and Metric node (as
 * `NeoVectorService` does), then reads it back through `getGraph`.
 */
import { Test, TestingModule } from '@nestjs/testing';
import { NeoOntologyService, type LoadGraphOptions } from './neo-ontology.service';
import { NeoGraphService } from '../neo-graph/neo-graph.service';
import { NeoVectorService } from '../neo-graph/neo-vector.service';
import { EmbeddingService } from '../embedding/embedding.service';
import { countRecords } from '../../test/helpers/neo-graph-load.fake';
import { buildOsiModel } from '../benchmarks/packs/knecta-fixture/osi-model';

const EMBEDDING_DIMENSIONS = 1536;
const MAX_NUMERIC_ARRAY = 64;

const mockRecord = (data: object) => ({ get: (key: string) => (data as Record<string, unknown>)[key] });

/** Deterministic pseudo-random vector shaped like an OpenAI embedding. */
function fakeEmbedding(seed: number): number[] {
  let x = seed + 1;
  return Array.from({ length: EMBEDDING_DIMENSIONS }, () => {
    x = (x * 16807) % 2147483647;
    return (x / 2147483647) * 0.2 - 0.1;
  });
}

/** Length of the longest array of numbers anywhere in `value`. */
function longestNumericArray(value: unknown): number {
  if (Array.isArray(value)) {
    const own = value.length > 0 && value.every((v) => typeof v === 'number') ? value.length : 0;
    return Math.max(own, ...value.map(longestNumericArray));
  }
  if (value && typeof value === 'object') {
    return Math.max(0, ...Object.values(value).map(longestNumericArray));
  }
  return 0;
}

interface StoredNode {
  id: string;
  labels: string[];
  props: Record<string, unknown>;
}
interface StoredEdge {
  id: string;
  sourceId: string;
  targetId: string;
  type: string;
  props: Record<string, unknown>;
}

describe('NeoOntologyService.getGraph payload (fixture ontology)', () => {
  const ontologyId = 'ont-fixture';
  let service: NeoOntologyService;
  let nodes: StoredNode[];
  let edges: StoredEdge[];

  beforeAll(async () => {
    const writes: Array<{ query: string; params: any }> = [];
    const neoGraphService = {
      writeTransaction: jest.fn(async (work: any) =>
        work({
          run: jest.fn(async (query: string, params?: any) => {
            writes.push({ query, params });
            return { records: [] };
          }),
        }),
      ),
      readTransaction: jest.fn(async (work: any) => {
        // The count check at the end of the load
        if (!nodes) return work({ run: async () => ({ records: countRecords(writes) }) });
        const run = jest
          .fn()
          .mockResolvedValueOnce({ records: nodes.map(mockRecord) })
          .mockResolvedValueOnce({ records: edges.map(mockRecord) });
        return work({ run });
      }),
    };

    const module: TestingModule = await Test.createTestingModule({
      providers: [
        NeoOntologyService,
        { provide: NeoGraphService, useValue: neoGraphService },
        // No provider: embedding generation fails, is logged, and createGraph carries on
        { provide: EmbeddingService, useValue: { getProvider: () => { throw new Error('none'); } } },
        { provide: NeoVectorService, useValue: {} },
      ],
    }).compile();
    service = module.get(NeoOntologyService);

    await service.createGraph(ontologyId, buildOsiModel());

    // Rebuild what Neo4j would hold from the parameters createGraph sent
    const find = (fragment: string) => writes.find((w) => w.query.includes(fragment))?.params;
    const datasets: any[] = find('CREATE (ds:Dataset')?.datasets ?? [];
    const fields: any[] = find('CREATE (fld:Field')?.fields ?? [];
    const relationships: any[] = find(':RELATES_TO')?.relationships ?? [];
    const metrics: any[] = find('CREATE (mt:Metric')?.metrics ?? [];

    nodes = [];
    edges = [];
    let seed = 0;
    const idOf = new Map<string, string>();
    const addNode = (key: string, label: string, props: Record<string, unknown>) => {
      const id = `4:node:${nodes.length}`;
      idOf.set(key, id);
      nodes.push({ id, labels: [label], props: { ontologyId, ...props, embedding: fakeEmbedding(seed++) } });
      return id;
    };
    for (const d of datasets) addNode(`D:${d.name}`, 'Dataset', d);
    for (const f of fields) {
      const id = addNode(`F:${f.datasetName}.${f.name}`, 'Field', f);
      edges.push({ id: `5:edge:${edges.length}`, sourceId: idOf.get(`D:${f.datasetName}`)!, targetId: id, type: 'HAS_FIELD', props: {} });
    }
    for (const r of relationships) {
      const { fromDataset, toDataset, ...props } = r;
      edges.push({
        id: `5:edge:${edges.length}`,
        sourceId: idOf.get(`D:${fromDataset}`)!,
        targetId: idOf.get(`D:${toDataset}`)!,
        type: 'RELATES_TO',
        props,
      });
    }
    for (const m of metrics) {
      const { datasets: used, ...props } = m;
      const id = addNode(`M:${m.name}`, 'Metric', props);
      for (const ds of used as string[]) {
        edges.push({ id: `5:edge:${edges.length}`, sourceId: id, targetId: idOf.get(`D:${ds}`)!, type: 'USES', props: {} });
      }
    }
  });

  it('builds a non-trivial fixture graph with an embedding on every node', () => {
    expect(nodes.length).toBeGreaterThan(20);
    expect(edges.length).toBeGreaterThan(20);
    expect(nodes.every((n) => Array.isArray(n.props.embedding))).toBe(true);
  });

  it('returns no embedding and no array of more than 64 numbers', async () => {
    const graph = await service.getGraph(ontologyId);

    expect(graph.nodes).toHaveLength(nodes.length);
    expect(graph.edges).toHaveLength(edges.length);
    for (const n of graph.nodes) expect(n.properties).not.toHaveProperty('embedding');
    for (const e of graph.edges) expect(e.properties).not.toHaveProperty('embedding');
    expect(longestNumericArray(graph)).toBeLessThanOrEqual(MAX_NUMERIC_ARRAY);
  });

  it('shrinks the serialized response by removing the vectors', async () => {
    const graph = await service.getGraph(ontologyId);
    const after = Buffer.byteLength(JSON.stringify(graph));

    // What the response was before BO.2: every stored property, vectors included
    const before = Buffer.byteLength(
      JSON.stringify({
        nodes: graph.nodes.map((n, i) => ({ ...n, properties: nodes[i].props })),
        edges: graph.edges,
      }),
    );

    // eslint-disable-next-line no-console
    console.info(
      `[BO.2] fixture graph response: ${nodes.length} nodes, ${edges.length} edges; ` +
        `before ${before} bytes, after ${after} bytes (${((1 - after / before) * 100).toFixed(1)}% smaller)`,
    );
    expect(after).toBeLessThan(before / 5);
  });
});

describe('NeoOntologyService.createGraph and the sources of a model (#648)', () => {
  /** The rows of datasets and relationships sent to Neo4j, which stores no null property. */
  async function written(sources: LoadGraphOptions['sources']) {
    const writes: Array<{ query: string; params: any }> = [];
    const run = jest.fn(async (query: string, params?: any) => {
      writes.push({ query, params });
      return { records: [] };
    });
    const module = await Test.createTestingModule({
      providers: [
        NeoOntologyService,
        {
          provide: NeoGraphService,
          useValue: {
            writeTransaction: jest.fn(async (work: any) => work({ run })),
            // The count check at the end of the load
            readTransaction: jest.fn(async (work: any) => work({ run: async () => ({ records: countRecords(writes) }) })),
          },
        },
        { provide: EmbeddingService, useValue: { getProvider: () => { throw new Error('none'); } } },
        { provide: NeoVectorService, useValue: {} },
      ],
    }).compile();
    const model = {
      semantic_model: [
        {
          name: 'm',
          datasets: [
            { name: 'a', source: 'shop.public.a', fields: [] },
            { name: 'b', source: 'ops.public.b', fields: [] },
          ],
          relationships: [{ name: 'a_to_b', from: 'a', from_columns: ['id'], to: 'b', to_columns: ['id'] }],
        },
      ],
    };
    await module.get(NeoOntologyService).createGraph('o', model, { sources });
    const find = (fragment: string) => writes.find((w) => w.query.includes(fragment))!;
    return { datasets: find('CREATE (ds:Dataset'), relationships: find(':RELATES_TO') };
  }
  const source = (key: string) => ({ key, connectionId: key, databaseName: key });

  it('writes the source of each dataset and whether a relationship connects two', async () => {
    const { datasets, relationships } = await written([source('shop'), source('ops')]);
    expect(datasets.query).toContain('sourceKey: d.sourceKey');
    expect(datasets.params.datasets.map((d: any) => d.sourceKey)).toEqual(['shop', 'ops']);
    expect(relationships.query).toContain('crossSource: r.crossSource');
    expect(relationships.params.relationships.map((r: any) => r.crossSource)).toEqual([true]);
  });

  it('writes null, so no property, when the sources are not known', async () => {
    const { datasets, relationships } = await written([]);
    expect(datasets.params.datasets.map((d: any) => d.sourceKey)).toEqual([null, null]);
    expect(relationships.params.relationships.map((r: any) => r.crossSource)).toEqual([null]);
  });
});
