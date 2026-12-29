import { GroundingService } from './grounding.service';
import { JoinPathResolverService } from '../join-paths/join-path-resolver.service';
import { unchangedGraphs } from '../join-paths/fake-graph-versions.fixture';
import type { OntologyTopology } from '../join-paths/join-path-resolver';
import type { GroundingCatalogDataset } from '../neo-ontology.service';
import { VerifiedQueriesService } from '../verified-queries/verified-queries.service';

/** Verified query retrieval in the context pack (DA2.15). */

const ONTOLOGY = 'onto-1';

const ds = (name: string, fields: string[]): GroundingCatalogDataset => ({
  name,
  label: name,
  source: `shop.public.${name}`,
  description: `${name} table`,
  synonyms: [],
  primaryKey: [fields[0]],
  embedded: true,
  fields: fields.map((f) => ({ name: f, label: f, synonyms: [], isTime: false })),
});

const CATALOG = [
  ds('orders', ['order_id', 'customer_id', 'amount']),
  ds('customers', ['customer_id', 'customer_name', 'region_id']),
  ds('regions', ['region_id', 'region_name']),
  ds('audit_log', ['log_id', 'note']),
];

const TOPOLOGY: OntologyTopology = {
  datasets: CATALOG.map((d) => d.name).sort(),
  edges: [
    { relationshipName: 'order_customer', fromDataset: 'orders', toDataset: 'customers', fromColumns: ['customer_id'], toColumns: ['customer_id'] },
    { relationshipName: 'customer_region', fromDataset: 'customers', toDataset: 'regions', fromColumns: ['region_id'], toColumns: ['region_id'] },
  ],
};

/** Unit vectors at a given cosine similarity to the question vector [1, 0]. */
const at = (cos: number) => [cos, Math.sqrt(1 - cos * cos)];

describe('GroundingService verified examples (DA2.15)', () => {
  let prisma: any;
  let verified: VerifiedQueriesService;
  let service: GroundingService;
  let settings: any;

  const rows = [
    { id: 'vq-high', question: 'Revenue by region', sql: 'SELECT r.region_name, SUM(o.amount) FROM public.orders o JOIN public.customers c ON o.customer_id = c.customer_id JOIN public.regions r ON c.region_id = r.region_id GROUP BY 1', notes: 'Use net amount', embedding: at(0.95) },
    { id: 'vq-mid', question: 'Orders per customer', sql: 'SELECT customer_id, COUNT(*) FROM public.orders GROUP BY 1', notes: null, embedding: at(0.8) },
    { id: 'vq-edge', question: 'Total revenue', sql: 'SELECT SUM(amount) FROM public.orders', notes: null, embedding: at(0.75) },
    { id: 'vq-low', question: 'Audit notes', sql: 'SELECT note FROM public.audit_log', notes: null, embedding: at(0.6) },
    { id: 'vq-other-model', question: 'Other', sql: 'SELECT 1', notes: null, embedding: [1, 0, 0] },
  ];

  beforeEach(() => {
    prisma = {
      dataAgentVerifiedQuery: { findMany: jest.fn().mockResolvedValue(rows) },
      ontology: {
        findUnique: jest.fn().mockResolvedValue({
          id: ONTOLOGY,
          semanticModel: {
            model: { semantic_model: [{ datasets: CATALOG.map((d) => ({ name: d.name, source: d.source, fields: [] })) }] },
            sources: [{ key: 'main', connectionId: 'conn-1', databaseName: 'shop', connection: { name: 'Shop', dbType: 'postgresql' } }],
          },
        }),
      },
    };
    verified = new VerifiedQueriesService(prisma, {} as any, {} as any);
    const neoOntology: any = {
      getGroundingCatalog: jest.fn().mockResolvedValue({ datasets: CATALOG, fieldCount: 11, embeddedFieldCount: 11 }),
      getModelContext: jest.fn().mockResolvedValue({ name: 'Shop', description: '', aiContext: '', graphVersion: 2 }),
      listMetrics: jest.fn().mockResolvedValue([]),
      getDatasetsByNames: jest.fn().mockImplementation(async (_id: string, names: string[]) =>
        names.map((n) => ({ name: n, description: '', source: `shop.public.${n}`, yaml: `name: ${n}` })),
      ),
    };
    const neoVector: any = { searchScoped: jest.fn().mockResolvedValue([]) };
    const embedding: any = { getProvider: () => ({ generateEmbedding: jest.fn().mockResolvedValue([1, 0]) }) };
    const resolver = new JoinPathResolverService({} as any, unchangedGraphs);
    jest.spyOn(resolver, 'getTopology').mockResolvedValue(TOPOLOGY);
    settings = { getSettings: jest.fn().mockResolvedValue({}) };
    service = new GroundingService(neoOntology, neoVector, embedding, resolver, settings, undefined, verified);
  });

  it('an example that reads a table which is no dataset never reaches the pack; the pack says so (#736)', async () => {
    prisma.dataAgentVerifiedQuery.findMany.mockResolvedValue([...rows, { id: 'vq-decoy', question: 'Salaries', sql: 'SELECT s.pay FROM hr.salaries s', notes: null, embedding: at(0.99) }]);
    const pack = await service.buildContextPack(ONTOLOGY, 'Revenue by region');
    expect(pack.verifiedExamples!.map((e) => e.id)).toEqual(['vq-high', 'vq-mid', 'vq-edge']);
    expect(pack.warnings).toContain('verified_examples_not_datasets');
    expect(JSON.stringify(pack)).not.toContain('salaries');
  });

  it('returns the top 3 active examples at or above the default threshold 0.75, best first, with scores', async () => {
    const pack = await service.buildContextPack(ONTOLOGY, 'What is revenue per region?');

    expect(prisma.dataAgentVerifiedQuery.findMany).toHaveBeenCalledWith(
      expect.objectContaining({ where: { ontologyId: ONTOLOGY, status: 'active' } }),
    );
    expect(pack.verifiedExamples.map((e) => [e.id, e.score])).toEqual([
      ['vq-high', 0.95],
      ['vq-mid', 0.8],
      ['vq-edge', 0.75],
    ]);
    expect(pack.verifiedExamples[0]).toMatchObject({ question: 'Revenue by region', notes: 'Use net amount' });
    expect(pack.verifiedExamples[0].datasets).toEqual(['orders', 'customers', 'regions']);
  });

  it('leaves the held-out ids out of this call only (BM.20); the next call is unchanged', async () => {
    const held = await service.buildContextPack(ONTOLOGY, 'What is revenue per region?', [], [], {
      excludeVerifiedQueryIds: ['vq-high'],
    });
    expect(prisma.dataAgentVerifiedQuery.findMany).toHaveBeenLastCalledWith(
      expect.objectContaining({ where: { ontologyId: ONTOLOGY, status: 'active', id: { notIn: ['vq-high'] } } }),
    );
    // Filtered in process too, so a held-out row never slips through
    expect(held.verifiedExamples.map((e) => e.id)).toEqual(['vq-mid', 'vq-edge']);

    const normal = await service.buildContextPack(ONTOLOGY, 'What is revenue per region?');
    expect(prisma.dataAgentVerifiedQuery.findMany).toHaveBeenLastCalledWith(
      expect.objectContaining({ where: { ontologyId: ONTOLOGY, status: 'active' } }),
    );
    expect(normal.verifiedExamples.map((e) => e.id)).toEqual(['vq-high', 'vq-mid', 'vq-edge']);
  });

  it('returns none below the threshold', async () => {
    settings.getSettings.mockResolvedValue({ dataAgent: { verifiedQueries: { threshold: 0.97 } } });
    const pack = await service.buildContextPack(ONTOLOGY, 'Anything');
    expect(pack.verifiedExamples).toEqual([]);
  });

  it('honours the maxExamples setting and 0 turns retrieval off', async () => {
    const one = await service.buildContextPack(ONTOLOGY, 'q', [], [], { maxVerifiedExamples: 1 });
    expect(one.verifiedExamples.map((e) => e.id)).toEqual(['vq-high']);

    prisma.dataAgentVerifiedQuery.findMany.mockClear();
    const off = await service.buildContextPack(ONTOLOGY, 'q', [], [], { maxVerifiedExamples: 0 });
    expect(off.verifiedExamples).toEqual([]);
    expect(prisma.dataAgentVerifiedQuery.findMany).not.toHaveBeenCalled();
  });

  it('adds the datasets an example references to the candidate set', async () => {
    const pack = await service.buildContextPack(ONTOLOGY, 'zzz', [], [], { maxVerifiedExamples: 1 });
    const regions = pack.datasets.find((d) => d.name === 'regions');
    expect(regions).toBeDefined();
    expect(regions!.role).toBe('candidate');
    expect(regions!.reasons).toContain('verified');
  });

  it('a retrieval failure is a warning and the pack is built without examples', async () => {
    prisma.dataAgentVerifiedQuery.findMany.mockRejectedValue(new Error('db down'));
    const pack = await service.buildContextPack(ONTOLOGY, 'q');
    expect(pack.verifiedExamples).toEqual([]);
    expect(pack.warnings).toContain('verified_queries_failed');
  });
});
