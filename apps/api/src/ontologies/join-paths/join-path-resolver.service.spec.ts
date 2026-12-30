import { Test, TestingModule } from '@nestjs/testing';
import { JoinPathResolverService, TOPOLOGY_CACHE_SIZE } from './join-path-resolver.service';
import { NeoGraphService } from '../../neo-graph/neo-graph.service';
import { NeoVectorService } from '../../neo-graph/neo-vector.service';
import { EmbeddingService } from '../../embedding/embedding.service';
import { NeoOntologyService } from '../neo-ontology.service';
import { PrismaService } from '../../prisma/prisma.service';
import { unchangedGraphs } from './fake-graph-versions.fixture';

const mockRecord = (data: Record<string, any>) => ({ get: (key: string) => data[key] });

type Rel = { name: string; to: string; fromColumns?: any; toColumns?: any; aiContext?: any };

/** Neo4j rows as the topology query returns them: one per dataset with its outgoing relationships. */
const topologyRecords = (rows: Record<string, Rel[]>) =>
  Object.entries(rows).map(([name, rels]) => mockRecord({ name, rels }));

describe('JoinPathResolverService', () => {
  let service: JoinPathResolverService;
  let neoGraph: { readTransaction: jest.Mock };
  let run: jest.Mock;

  const respondWith = (rows: Record<string, Rel[]>) => {
    run.mockResolvedValue({ records: topologyRecords(rows) });
  };

  beforeEach(async () => {
    run = jest.fn();
    neoGraph = { readTransaction: jest.fn(async (work: any) => work({ run })) };
    const module: TestingModule = await Test.createTestingModule({
      providers: [
        JoinPathResolverService,
        { provide: NeoGraphService, useValue: neoGraph },
        { provide: PrismaService, useValue: unchangedGraphs },
      ],
    }).compile();
    service = module.get(JoinPathResolverService);
  });

  describe('getTopology', () => {
    it('loads datasets and edges in one query, parsing columns and aiContext', async () => {
      respondWith({
        orders: [
          {
            name: 'orders_customer',
            to: 'customers',
            fromColumns: '["customer_id"]',
            toColumns: '["id"]',
            aiContext: 'One customer per order',
          },
          { name: 'orders_product', to: 'products', fromColumns: ['product_id'], toColumns: ['id'] },
        ],
        customers: [],
        products: [{ name: 'broken', to: 'customers', fromColumns: 'not json', toColumns: null }],
      });

      const topology = await service.getTopology('ont-1');

      expect(run).toHaveBeenCalledTimes(1);
      const [cypher, params] = run.mock.calls[0];
      expect(cypher).toContain('RELATES_TO');
      expect(cypher).toContain('aiContext');
      expect(params).toEqual({ ontologyId: 'ont-1' });
      expect(topology.datasets).toEqual(['customers', 'orders', 'products']);
      expect(topology.edges).toEqual([
        {
          relationshipName: 'orders_customer',
          fromDataset: 'orders',
          toDataset: 'customers',
          fromColumns: ['customer_id'],
          toColumns: ['id'],
          aiContext: 'One customer per order',
        },
        {
          relationshipName: 'orders_product',
          fromDataset: 'orders',
          toDataset: 'products',
          fromColumns: ['product_id'],
          toColumns: ['id'],
        },
        {
          relationshipName: 'broken',
          fromDataset: 'products',
          toDataset: 'customers',
          fromColumns: [],
          toColumns: [],
        },
      ]);
    });

    it('caches the topology per ontology', async () => {
      respondWith({ a: [], b: [] });
      await service.getTopology('ont-1');
      await service.getTopology('ont-1');
      await service.resolve('ont-1', ['a']);
      expect(run).toHaveBeenCalledTimes(1);

      await service.getTopology('ont-2');
      expect(run).toHaveBeenCalledTimes(2);
    });

    it('shares one load between concurrent callers', async () => {
      respondWith({ a: [] });
      await Promise.all([service.getTopology('ont-1'), service.getTopology('ont-1')]);
      expect(run).toHaveBeenCalledTimes(1);
    });

    it('reloads after invalidate (delete or rebuild)', async () => {
      respondWith({ a: [], b: [] });
      expect((await service.resolve('ont-1', ['a', 'b'])).status).toBe('not_connected');

      // The ontology is rebuilt with a relationship between a and b.
      respondWith({ a: [{ name: 'ab', to: 'b', fromColumns: '[]', toColumns: '[]' }], b: [] });
      expect((await service.resolve('ont-1', ['a', 'b'])).status).toBe('not_connected');

      service.invalidate('ont-1');
      expect((await service.resolve('ont-1', ['a', 'b'])).status).toBe('ok');
      expect(run).toHaveBeenCalledTimes(2);
    });

    it('ignores invalidate for an ontology that is not cached', () => {
      expect(() => service.invalidate('missing')).not.toThrow();
    });

    it(`evicts the least recently used ontology beyond ${TOPOLOGY_CACHE_SIZE}`, async () => {
      respondWith({ a: [] });
      for (let i = 0; i < TOPOLOGY_CACHE_SIZE; i++) await service.getTopology(`ont-${i}`);
      await service.getTopology('ont-0'); // touch: ont-1 is now the oldest
      await service.getTopology('ont-new');
      expect(service.cacheSize).toBe(TOPOLOGY_CACHE_SIZE);

      run.mockClear();
      await service.getTopology('ont-0');
      expect(run).not.toHaveBeenCalled();
      await service.getTopology('ont-1');
      expect(run).toHaveBeenCalledTimes(1);
    });

    it('does not cache an empty topology (graph not built yet)', async () => {
      respondWith({});
      await service.getTopology('ont-1');
      await service.getTopology('ont-1');
      expect(run).toHaveBeenCalledTimes(2);
      expect(service.cacheSize).toBe(0);
    });

    it('does not cache a failed load', async () => {
      run.mockRejectedValueOnce(new Error('neo4j down'));
      await expect(service.getTopology('ont-1')).rejects.toThrow('neo4j down');
      respondWith({ a: [] });
      await expect(service.getTopology('ont-1')).resolves.toEqual({ datasets: ['a'], edges: [] });
    });
  });

  describe('resolve and labelDirections', () => {
    it('resolves through bridge datasets and labels directions', async () => {
      respondWith({
        orders: [{ name: 'orders_customer', to: 'customers', fromColumns: '["customer_id"]', toColumns: '["id"]' }],
        returns: [{ name: 'returns_customer', to: 'customers', fromColumns: '["customer_id"]', toColumns: '["id"]' }],
        customers: [],
      });
      const result = await service.resolve('ont-1', ['orders', 'returns']);
      expect(result.status).toBe('ok');
      expect(result.tree!.bridgeDatasets).toEqual(['customers']);
      expect(service.labelDirections(result.tree!, 'orders').fanOutRisk).toBe(true);
    });

    it('passes options through', async () => {
      respondWith({
        a: [{ name: 'ab', to: 'b' }],
        b: [{ name: 'bc', to: 'c' }],
        c: [],
      });
      expect((await service.resolve('ont-1', ['a', 'c'], { maxDepth: 1 })).status).toBe('not_connected');
    });
  });
});

/**
 * Cross-check: for two datasets, the resolver's path length equals the length
 * of the path `NeoOntologyService.findJoinPaths` returns. No Neo4j is available
 * in unit tests, so the Cypher `shortestPath` is answered by an independent
 * reference (Floyd-Warshall over the same fixture) behind the mocked driver.
 */
describe('JoinPathResolverService cross-check with findJoinPaths', () => {
  const datasets = ['sales', 'customers', 'regions', 'products', 'categories', 'stores', 'returns', 'island'];
  const rels: Array<[string, string, string]> = [
    ['sales_customer', 'sales', 'customers'],
    ['customer_region', 'customers', 'regions'],
    ['sales_product', 'sales', 'products'],
    ['product_category', 'products', 'categories'],
    ['sales_store', 'sales', 'stores'],
    ['store_region', 'stores', 'regions'],
    ['returns_product', 'returns', 'products'],
  ];

  /** Reference: all-pairs shortest path lengths, undirected. */
  const referenceDistance = (): Map<string, number> => {
    const d = new Map<string, number>();
    const key = (a: string, b: string) => `${a}|${b}`;
    for (const a of datasets) for (const b of datasets) d.set(key(a, b), a === b ? 0 : Infinity);
    for (const [, a, b] of rels) {
      d.set(key(a, b), 1);
      d.set(key(b, a), 1);
    }
    for (const k of datasets)
      for (const i of datasets)
        for (const j of datasets) {
          const via = d.get(key(i, k))! + d.get(key(k, j))!;
          if (via < d.get(key(i, j))!) d.set(key(i, j), via);
        }
    return d;
  };

  it('agrees on path length for every pair of datasets', async () => {
    const distances = referenceDistance();
    const run = jest.fn(async (cypher: string, params: any) => {
      if (cypher.includes('shortestPath')) {
        const hops = distances.get(`${params.fromDataset}|${params.toDataset}`)!;
        if (!Number.isFinite(hops) || hops > 5) return { records: [] };
        // Only the length matters for the cross-check.
        const pathNames = Array.from({ length: hops + 1 }, (_, i) => `n${i}`);
        const relsOut = Array.from({ length: hops }, (_, i) => ({
          from: `n${i}`,
          to: `n${i + 1}`,
          name: `r${i}`,
          fromColumns: '[]',
          toColumns: '[]',
        }));
        return { records: [mockRecord({ pathNames, rels: relsOut })] };
      }
      const rows: Record<string, Rel[]> = Object.fromEntries(datasets.map((n) => [n, []]));
      for (const [name, from, to] of rels) rows[from].push({ name, to, fromColumns: '[]', toColumns: '[]' });
      return { records: topologyRecords(rows) };
    });
    const neoGraph = { readTransaction: jest.fn(async (work: any) => work({ run })) };

    const module = await Test.createTestingModule({
      providers: [
        JoinPathResolverService,
        NeoOntologyService,
        { provide: NeoGraphService, useValue: neoGraph },
        { provide: PrismaService, useValue: unchangedGraphs },
        { provide: EmbeddingService, useValue: {} },
        { provide: NeoVectorService, useValue: {} },
      ],
    }).compile();
    const resolver = module.get(JoinPathResolverService);
    const neo = module.get(NeoOntologyService);

    for (let i = 0; i < datasets.length; i++) {
      for (let j = i + 1; j < datasets.length; j++) {
        const [a, b] = [datasets[i], datasets[j]];
        const paths = await neo.findJoinPaths('ont-1', a, b);
        const result = await resolver.resolve('ont-1', [a, b]);
        if (paths.length === 0) {
          expect(result.status).toBe('not_connected');
          continue;
        }
        const trees = result.tree ? [result.tree] : result.alternatives!;
        for (const tree of trees) expect(tree.edges).toHaveLength(paths[0].edges.length);
      }
    }
  });
});

describe('JoinPathResolverService: held-back relationships (#1345)', () => {
  const rel = (name: string, to: string, heldBack?: true) => ({ name, to, fromColumns: ['id'], toColumns: ['id'], heldBack });
  const records = topologyRecords({ orders: [rel('orders_customer', 'customers', true)], customers: [] });
  let run: jest.Mock;
  let findMany: jest.Mock;
  let graphVersion: number;
  const serviceWith = (prisma: object) =>
    new JoinPathResolverService(
      { readTransaction: async (work: any) => work({ run }) } as never,
      { ontology: { findUnique: async () => ({ graphVersion }) }, ...prisma } as never,
    );

  beforeEach(() => {
    graphVersion = 0;
    run = jest.fn(async () => ({ records }));
    findMany = jest.fn(async () => []);
  });

  it('never returns a held-back relationship, so no path goes through it', async () => {
    const service = serviceWith({ semanticModelElement: { findMany } });
    const topology = await service.getTopology('ont-1');
    expect(topology.edges).toEqual([]);
    expect(topology).not.toHaveProperty('heldBack');
    expect((await service.resolve('ont-1', ['orders', 'customers'])).status).toBe('not_connected');
  });

  it('returns it as soon as a person accepted it or its check passed, without reading the graph again', async () => {
    const service = serviceWith({ semanticModelElement: { findMany } });
    expect((await service.getTopology('ont-1')).edges).toEqual([]);
    findMany.mockResolvedValue([{ key: 'orders_customer' }]);
    expect((await service.getTopology('ont-1')).edges.map((e) => e.relationshipName)).toEqual(['orders_customer']);
    expect(run).toHaveBeenCalledTimes(1);
    expect(findMany.mock.calls.at(-1)![0].where).toEqual({
      kind: 'relationship',
      key: { in: ['orders_customer'] },
      inModel: true,
      semanticModel: { ontologies: { some: { id: 'ont-1' } } },
      OR: [{ checkStatus: 'passed', reviewStatus: { not: 'rejected' } }, { reviewStatus: 'accepted', decidedAt: { not: null } }],
    });
  });

  it('reads the review state on every use of one graph version, and the mark again at the next one', async () => {
    const service = serviceWith({ semanticModelElement: { findMany } });
    await service.getTopology('ont-1');
    await service.resolve('ont-1', ['orders', 'customers'], { graphVersion: 0 });
    expect(run).toHaveBeenCalledTimes(1);
    expect(findMany).toHaveBeenCalledTimes(2);

    // A rebuild on another server wrote the edge without the mark
    graphVersion = 1;
    run.mockResolvedValue({ records: topologyRecords({ orders: [rel('orders_customer', 'customers')], customers: [] }) });
    expect((await service.getTopology('ont-1')).edges.map((e) => e.relationshipName)).toEqual(['orders_customer']);
    expect(run).toHaveBeenCalledTimes(2);
    expect(findMany).toHaveBeenCalledTimes(2);
  });

  it('never joins on it when the review state cannot be read', async () => {
    findMany.mockRejectedValue(new Error('down'));
    await expect(serviceWith({ semanticModelElement: { findMany } }).getTopology('ont-1')).rejects.toThrow('down');
  });
});
