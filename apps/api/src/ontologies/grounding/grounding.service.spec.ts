import * as yaml from 'js-yaml';
import { GroundingService, connectedGroups, lineageDatasets, valueMatchDatasets } from './grounding.service';
import { recordingEmbeddings } from '../../../test/helpers/recording-embeddings';
import { startAiUsage } from '../../ai-usage/ai-usage-context';
import { JoinPathResolverService } from '../join-paths/join-path-resolver.service';
import { unchangedGraphs } from '../join-paths/fake-graph-versions.fixture';
import type { OntologyTopology } from '../join-paths/join-path-resolver';
import type { GroundingCatalogDataset, OntologyMetric } from '../neo-ontology.service';

const ONTOLOGY = 'onto-1';

const ds = (
  name: string,
  fields: Array<[string, string?, boolean?]>,
  synonyms: string[] = [],
): GroundingCatalogDataset => ({
  name,
  label: name.replace(/_/g, ' '),
  source: `shop.${name}`,
  description: `${name} table`,
  synonyms,
  primaryKey: [fields[0][0]],
  embedded: true,
  fields: fields.map(([f, label, isTime]) => ({ name: f, label: label ?? f.replace(/_/g, ' '), synonyms: [], isTime: !!isTime })),
});

const CATALOG = [
  ds('orders', [['order_id'], ['order_date', 'order date', true], ['customer_id'], ['amount']]),
  ds('customers', [['customer_id'], ['customer_name'], ['region_id']], ['clients']),
  ds('order_items', [['item_id'], ['order_id'], ['product_id'], ['quantity']]),
  ds('products', [['product_id'], ['product_name'], ['list_price']]),
  ds('regions', [['region_id'], ['region_name']]),
  ds('audit_log', [['log_id'], ['note']]),
];

const TOPOLOGY: OntologyTopology = {
  datasets: CATALOG.map((d) => d.name).sort(),
  edges: [
    { relationshipName: 'items_order', fromDataset: 'order_items', toDataset: 'orders', fromColumns: ['order_id'], toColumns: ['order_id'] },
    { relationshipName: 'items_product', fromDataset: 'order_items', toDataset: 'products', fromColumns: ['product_id'], toColumns: ['product_id'] },
    { relationshipName: 'order_customer', fromDataset: 'orders', toDataset: 'customers', fromColumns: ['customer_id'], toColumns: ['customer_id'] },
    { relationshipName: 'customer_region', fromDataset: 'customers', toDataset: 'regions', fromColumns: ['region_id'], toColumns: ['region_id'] },
  ],
};

const METRICS: OntologyMetric[] = [
  {
    name: 'gross_revenue',
    description: 'Revenue before discounts',
    expressions: { ANSI_SQL: 'SUM(order_items.quantity * products.list_price)', SNOWFLAKE: 'SUM(qty*price)' },
    synonyms: ['sales'],
    aiContext: '',
    datasets: ['order_items', 'products'],
    unresolved: false,
  },
  {
    name: 'order_count',
    description: 'Number of orders',
    expressions: { ANSI_SQL: 'COUNT(orders.order_id)' },
    synonyms: [],
    aiContext: '',
    datasets: ['orders'],
    unresolved: false,
  },
];

const MODEL_V2 = { name: 'Shop', description: 'A shop.', aiContext: 'Amounts are in USD.', graphVersion: 2 };

function datasetYaml(name: string): string {
  const d = CATALOG.find((c) => c.name === name)!;
  return yaml.dump({
    name,
    source: d.source,
    primary_key: d.primaryKey,
    fields: d.fields.map((f) => ({ name: f.name, description: `The ${f.label} column of ${name}`, ...(f.isTime ? { dimension: { is_time: true } } : {}) })),
  });
}

/** An ontology with no business layer. */
function emptyBusinessReader(): any {
  return {
    loadCatalog: jest.fn().mockResolvedValue({ concepts: [], relationships: [] }),
    searchVector: jest.fn().mockResolvedValue({ concepts: [], relationships: [] }),
    loadRules: jest.fn().mockResolvedValue(new Map()),
  };
}

type Hits = Partial<Record<'Dataset' | 'Field' | 'Metric', Array<{ name: string; datasetName?: string; score?: number }>>>;

describe('GroundingService', () => {
  let neoOntology: any;
  let neoVector: any;
  let embedding: any;
  let resolver: JoinPathResolverService;
  let settings: any;
  let service: GroundingService;

  function setVectorHits(hits: Hits) {
    neoVector.searchScoped.mockImplementation(async (_id: string, label: 'Dataset' | 'Field' | 'Metric') =>
      (hits[label] ?? []).map((h, i) => ({ name: h.name, datasetName: h.datasetName ?? null, score: h.score ?? 0.9 - i * 0.01 })),
    );
  }

  beforeEach(() => {
    neoOntology = {
      getGroundingCatalog: jest.fn().mockResolvedValue({ datasets: CATALOG, fieldCount: 16, embeddedFieldCount: 16 }),
      getModelContext: jest.fn().mockResolvedValue(MODEL_V2),
      listMetrics: jest.fn().mockResolvedValue(METRICS),
      getDatasetsByNames: jest.fn().mockImplementation(async (_id: string, names: string[]) =>
        names.map((n) => ({ name: n, description: `${n} table`, source: `shop.${n}`, yaml: datasetYaml(n) })),
      ),
    };
    neoVector = { searchScoped: jest.fn() };
    setVectorHits({});
    embedding = { getProvider: jest.fn().mockReturnValue({ generateEmbedding: jest.fn().mockResolvedValue([0.1, 0.2]) }) };
    resolver = new JoinPathResolverService({} as any, unchangedGraphs);
    jest.spyOn(resolver, 'getTopology').mockResolvedValue(TOPOLOGY);
    settings = { getSettings: jest.fn().mockResolvedValue({ dataAgent: { grounding: { maxDatasets: 12, schemaTokenBudget: 30000 } } }) };
    service = new GroundingService(neoOntology, neoVector, embedding, resolver, settings, undefined, undefined, emptyBusinessReader());
  });

  it('the embedding of the question belongs to the answer it is made for (#990)', async () => {
    const { embeddings, rows } = recordingEmbeddings();
    service = new GroundingService(neoOntology, neoVector, embeddings, resolver, settings, undefined, undefined, emptyBusinessReader());
    const ask = () => service.buildContextPack(ONTOLOGY, 'What is the list price of each product?');
    await startAiUsage({ userId: 'user-1', feature: 'data_agent', sourceType: 'data_chat_message', sourceId: 'message-1' }, ask);
    expect(rows).toEqual([
      expect.objectContaining({ kind: 'embedding', userId: 'user-1', feature: 'data_agent', sourceType: 'data_chat_message', sourceId: 'message-1', countsTowardCap: true }),
    ]);
  });

  it('searches Field, Metric and Dataset nodes of the ontology only (graph v2) and fuses with lexical matches', async () => {
    setVectorHits({
      Dataset: [{ name: 'products' }],
      Field: [{ name: 'list_price', datasetName: 'products' }, { name: 'customer_name', datasetName: 'customers' }],
      Metric: [],
    });

    const pack = await service.buildContextPack(ONTOLOGY, 'What is the list price of each product?', [], [], { maxDatasets: 1 });

    expect(neoVector.searchScoped.mock.calls.map((c: any[]) => [c[0], c[1]])).toEqual([
      [ONTOLOGY, 'Dataset'],
      [ONTOLOGY, 'Field'],
      [ONTOLOGY, 'Metric'],
    ]);
    expect(pack.retrievalMode).toBe('fields');
    expect(pack.datasets.map((d) => [d.name, d.role])).toEqual([['products', 'candidate']]);
    expect(pack.datasets[0].matchedFields[0]).toBe('list_price');
    expect(pack.datasets[0].yaml).toContain('list_price');
    expect(pack.joins).toEqual({ status: 'single' });

    const listPrice = pack.retrieval.find((h) => h.node === 'products.list_price')!;
    expect(listPrice).toMatchObject({ type: 'field', source: 'both', dataset: 'products', field: 'list_price' });
    expect(pack.retrieval.find((h) => h.node === 'customers.customer_name')!.source).toBe('vector');
    expect(pack.retrieval.find((h) => h.node === 'products' && h.type === 'dataset')!.source).toBe('both');

    expect(pack.modelContext).toBe('A shop.\n\nAmounts are in USD.');
    expect(pack.model).toEqual(MODEL_V2);
    expect(pack.graphVersion).toBe(2);
    expect(pack.valueMatches).toEqual([]);
    expect(pack.verifiedExamples).toEqual([]);
    expect(pack.timings).toEqual(
      expect.objectContaining({ embeddingMs: expect.any(Number), retrievalMs: expect.any(Number), resolveMs: expect.any(Number) }),
    );
    expect(pack.warnings).toEqual([]);
  });

  it('warns business_terms_unavailable and builds the pack without concepts when no business reader is wired', async () => {
    service = new GroundingService(neoOntology, neoVector, embedding, resolver, settings);

    const pack = await service.buildContextPack(ONTOLOGY, 'revenue by region');

    expect(pack.warnings).toEqual(['business_terms_unavailable']);
    expect(pack).not.toHaveProperty('concepts');
    expect(pack).not.toHaveProperty('conceptRelationships');
    expect(pack.timings).not.toHaveProperty('conceptsMs');
    expect(pack.datasets.length).toBeGreaterThan(0);
  });

  it('adds bridge datasets from the resolver with their YAML, and every declared edge among pack datasets', async () => {
    setVectorHits({ Dataset: [{ name: 'products' }, { name: 'customers' }] });

    const pack = await service.buildContextPack(ONTOLOGY, 'product names bought by clients', [], [], { maxDatasets: 2 });

    expect(pack.datasets.map((d) => [d.name, d.role])).toEqual([
      ['products', 'candidate'],
      ['customers', 'candidate'],
      ['order_items', 'bridge'],
      ['orders', 'bridge'],
    ]);
    const bridge = pack.datasets.find((d) => d.name === 'order_items')!;
    expect(bridge).toMatchObject({ role: 'bridge', reasons: ['bridge'] });
    expect(pack.datasets.find((d) => d.name === 'orders')!.score).toBe(0);
    expect(bridge.yaml).toContain('quantity');
    expect(pack.joins.status).toBe('ok');
    expect(pack.joins.tree!.bridgeDatasets).toEqual(['order_items', 'orders']);
    expect(pack.relationships.map((r) => `${r.fromDataset}->${r.toDataset}`).sort()).toEqual([
      'order_items->orders',
      'order_items->products',
      'orders->customers',
    ]);
    expect(neoOntology.getDatasetsByNames).toHaveBeenCalledWith(ONTOLOGY, ['products', 'customers', 'order_items', 'orders']);
  });

  describe('extendContextPack (#852)', () => {
    const packs = async (question: string, missing: string, options = { maxDatasets: 1 }) => ({
      pack: await service.buildContextPack(ONTOLOGY, question, [], [], options),
      found: await service.buildContextPack(ONTOLOGY, missing, [], [], options),
    });

    it('adds the found dataset with its reason, resolves the joins again and keeps what the pack held', async () => {
      const { pack, found } = await packs('customers by name', 'product list price');
      expect(pack.datasets.map((d) => d.name)).toEqual(['customers']);
      const embeddings = embedding.getProvider.mock.calls.length;

      const larger = await service.extendContextPack(pack, { found, datasets: ['products'], metrics: [] }, { maxDatasets: 1 });

      expect(larger.datasets.map((d) => [d.name, d.role, d.reasons])).toEqual([
        ['customers', 'candidate', pack.datasets[0].reasons],
        ['products', 'candidate', ['coverage_retry']],
        ['order_items', 'bridge', ['bridge']],
        ['orders', 'bridge', ['bridge']],
      ]);
      expect(larger.joins.status).toBe('ok');
      expect(larger.joins.tree!.bridgeDatasets).toEqual(['order_items', 'orders']);
      expect(larger.relationships).toHaveLength(3);
      expect(larger.datasets.find((d) => d.name === 'products')!.yaml).toContain('list_price');
      // The metrics whose datasets are now all in the pack come with them
      expect(larger.metrics.map((m) => m.name).sort()).toEqual(['gross_revenue', 'order_count']);
      expect(larger.decisions?.datasets.map((d) => d.name)).toEqual(larger.datasets.map((d) => d.name));
      expect(larger.retrieval.some((h) => h.dataset === 'products' || h.node === 'products')).toBe(true);
      // No embedding, and the pack given is not changed
      expect(embedding.getProvider.mock.calls.length).toBe(embeddings);
      expect(pack.datasets).toHaveLength(1);
    });

    it('brings the date ranges of the datasets found (#854)', async () => {
      const { pack, found } = await packs('customers by name', 'product list price');
      const range = (dataset: string) => ({ dataset, field: 'created_at', min: '2024-01-01', max: '2024-12-31', refreshedAt: '2025-01-01T00:00:00.000Z' });
      const larger = await service.extendContextPack(
        { ...pack, timeRanges: [range('customers')] },
        { found: { ...found, timeRanges: [range('customers'), range('products')] }, datasets: ['products'], metrics: [] },
        { maxDatasets: 1 },
      );
      expect(larger.timeRanges!.map((r) => r.dataset)).toEqual(['customers', 'products']);
      expect(larger.decisions?.timeRangeCount).toBe(2);
    });

    it('takes a bridge that covers the concept as a candidate, once', async () => {
      setVectorHits({ Dataset: [{ name: 'products' }, { name: 'customers' }] });
      const { pack, found } = await packs('product names bought by clients', 'orders', { maxDatasets: 2 });
      expect(pack.datasets.find((d) => d.name === 'orders')!.role).toBe('bridge');

      const larger = await service.extendContextPack(pack, { found, datasets: ['orders'], metrics: [] }, { maxDatasets: 2 });
      expect(larger.datasets.filter((d) => d.name === 'orders')).toEqual([expect.objectContaining({ role: 'candidate', reasons: ['coverage_retry'] })]);
    });

    it('stays within the schema budget and still shows the matched fields', async () => {
      const extra = Array.from({ length: 40 }, (_, i) => ({ name: `extra_${i}`, description: `Extra column ${i}` }));
      neoOntology.getDatasetsByNames.mockImplementation(async (_id: string, names: string[]) =>
        names.map((n) => {
          const doc: any = yaml.load(datasetYaml(n));
          return { name: n, description: n, source: `shop.${n}`, yaml: yaml.dump({ ...doc, fields: [...doc.fields, ...extra] }) };
        }),
      );
      const { pack, found } = await packs('customers by name', 'product list price');
      const larger = await service.extendContextPack(pack, { found, datasets: ['products'], metrics: [] }, { schemaTokenBudget: 150 });
      expect(larger.trimming).toMatchObject({ applied: true, budgetTokens: 150 });
      expect(larger.warnings).toContain('schemas_trimmed');
      expect(larger.datasets.find((d) => d.name === 'products')!.yaml).toContain('list_price');
    });
  });

  it('adds the datasets a matched metric uses, beyond the cap, and puts the metric with its dialect expression in the pack', async () => {
    setVectorHits({ Dataset: [{ name: 'regions' }] });

    const pack = await service.buildContextPack(ONTOLOGY, 'total sales by region', [], [], {
      maxDatasets: 1,
      databaseType: 'snowflake',
    });

    const names = pack.datasets.map((d) => d.name);
    expect(names.slice(0, 3)).toEqual(['regions', 'order_items', 'products']);
    expect(pack.datasets.find((d) => d.name === 'order_items')!.reasons).toEqual(['metric']);
    // regions joins the metric datasets through customers and orders
    expect(names).toEqual(expect.arrayContaining(['customers', 'orders']));

    const metric = pack.metrics.find((m) => m.name === 'gross_revenue')!;
    expect(metric).toMatchObject({ matched: true, expression: 'SUM(qty*price)', datasets: ['order_items', 'products'] });
    // order_count is not matched but all its datasets are in the pack
    expect(pack.metrics.find((m) => m.name === 'order_count')).toMatchObject({ matched: false, expression: 'COUNT(orders.order_id)' });
    expect(pack.metrics[0].name).toBe('gross_revenue');
  });

  it('puts a stored FILTER metric in the pack in its portable form (#563)', async () => {
    const filtered = "COUNT(orders.order_id) FILTER (WHERE orders.amount > 0)";
    const stored = { ...METRICS[1], expressions: { ANSI_SQL: filtered } };
    neoOntology.listMetrics.mockResolvedValue([stored]);

    const pack = await service.buildContextPack(ONTOLOGY, 'order count', [], []);

    expect(pack.metrics[0].expression).toBe('COUNT(CASE WHEN orders.amount > 0 THEN orders.order_id END)');
    expect(pack.metrics.map((m) => m.expression).join()).not.toMatch(/FILTER/);
    expect(stored.expressions.ANSI_SQL).toBe(filtered);
  });

  it('counts only the top vector metrics as matched when they have no lexical match', async () => {
    setVectorHits({ Dataset: [{ name: 'regions' }], Metric: [{ name: 'order_count' }, { name: 'gross_revenue' }] });
    const pack = await service.buildContextPack(ONTOLOGY, 'regions please', [], [], { maxDatasets: 1 });
    expect(pack.metrics.filter((m) => m.matched).map((m) => m.name).sort()).toEqual(['gross_revenue', 'order_count']);

    neoVector.searchScoped.mockClear();
    setVectorHits({
      Dataset: [{ name: 'regions' }],
      Metric: [{ name: 'order_count' }, { name: 'x1' }, { name: 'gross_revenue' }],
    });
    const pack2 = await service.buildContextPack(ONTOLOGY, 'regions please', [], [], { maxDatasets: 1 });
    // unknown metric names are dropped before ranking, so gross_revenue is second and still matched
    expect(pack2.metrics.filter((m) => m.matched).map((m) => m.name)).toContain('order_count');
  });

  it('keeps a candidate that cannot be joined and reports it in joins', async () => {
    setVectorHits({ Dataset: [{ name: 'customers' }, { name: 'audit_log' }, { name: 'regions' }] });

    const pack = await service.buildContextPack(ONTOLOGY, 'notes about clients', [], [], { maxDatasets: 3 });

    expect(pack.datasets.map((d) => d.name)).toEqual(expect.arrayContaining(['customers', 'audit_log', 'regions']));
    expect(pack.joins.status).toBe('not_connected');
    expect(pack.joins.disconnected).toEqual(expect.arrayContaining([['customers', 'audit_log']]));
    expect(pack.joins.groups!.map((g) => g.datasets)).toEqual([['customers', 'regions'], ['audit_log']]);
    // the best candidate's group still gets its tree
    expect(pack.joins.tree!.edges.map((e) => e.relationshipName)).toEqual(['customer_region']);
  });

  it('includes the datasets named in the previous answer lineage', async () => {
    setVectorHits({ Dataset: [{ name: 'products' }] });
    const conversation = [
      { role: 'user', content: 'Revenue by region?' },
      { role: 'assistant', content: '...', metadata: { dataLineage: { datasets: ['regions', 'not_a_dataset'] } } },
      { role: 'user', content: 'and by product?' },
    ];

    const pack = await service.buildContextPack(ONTOLOGY, 'and by product?', conversation, [], { maxDatasets: 1 });

    expect(pack.datasets.find((d) => d.name === 'regions')).toMatchObject({ role: 'candidate', reasons: ['lineage'] });
    expect(pack.datasets.find((d) => d.name === 'not_a_dataset')).toBeUndefined();
  });

  it('falls back to dataset-level scoped search for a version 1 graph and asks for a rebuild', async () => {
    neoOntology.getModelContext.mockResolvedValue(null);
    neoOntology.getGroundingCatalog.mockResolvedValue({ datasets: CATALOG, fieldCount: 16, embeddedFieldCount: 0 });
    setVectorHits({ Dataset: [{ name: 'orders' }] });
    const warn = jest.spyOn((service as any).logger, 'warn').mockImplementation(() => undefined);

    const pack = await service.buildContextPack(ONTOLOGY, 'orders last month', [], [], { maxDatasets: 1 });

    expect(neoVector.searchScoped).toHaveBeenCalledTimes(1);
    expect(neoVector.searchScoped).toHaveBeenCalledWith(ONTOLOGY, 'Dataset', [0.1, 0.2], expect.any(Number));
    expect(neoOntology.listMetrics).not.toHaveBeenCalled();
    expect(pack.retrievalMode).toBe('datasets');
    expect(pack.warnings).toContain('field_embeddings_missing');
    expect(pack.model).toBeNull();
    expect(pack.modelContext).toBeNull();
    expect(pack.metrics).toEqual([]);
    expect(pack.graphVersion).toBe(1);
    expect(warn.mock.calls.some((c) => String(c[0]).includes('rebuild'))).toBe(true);
    expect(pack.datasets.map((d) => d.name)).toEqual(['orders']);
  });

  it('uses lexical matching alone when the question cannot be embedded', async () => {
    embedding.getProvider.mockImplementation(() => {
      throw new Error('OpenAI API key not configured');
    });
    jest.spyOn((service as any).logger, 'warn').mockImplementation(() => undefined);

    const pack = await service.buildContextPack(ONTOLOGY, 'customer names per region', [], [], { maxDatasets: 2 });

    expect(neoVector.searchScoped).not.toHaveBeenCalled();
    expect(pack.retrievalMode).toBe('lexical');
    expect(pack.warnings).toContain('question_embedding_failed');
    expect(pack.datasets.filter((d) => d.role === 'candidate').map((d) => d.name).sort()).toEqual(['customers', 'regions']);
    expect(pack.retrieval.every((h) => h.source === 'lexical')).toBe(true);
  });

  it('keeps going with lexical matches when the vector search fails', async () => {
    neoVector.searchScoped.mockRejectedValue(new Error('Unknown function vector.similarity.cosine'));
    jest.spyOn((service as any).logger, 'warn').mockImplementation(() => undefined);

    const pack = await service.buildContextPack(ONTOLOGY, 'list price of products', [], [], { maxDatasets: 1 });

    expect(pack.warnings).toContain('vector_search_failed');
    expect(pack.datasets.map((d) => d.name)).toEqual(['products']);
  });

  it('trims schemas over the token budget, lowest score first, and records it', async () => {
    setVectorHits({ Dataset: [{ name: 'products' }, { name: 'customers' }] });

    const pack = await service.buildContextPack(ONTOLOGY, 'list price by client', [], [], {
      maxDatasets: 2,
      schemaTokenBudget: 1000,
    });
    expect(pack.trimming.applied).toBe(false);

    const tight = await service.buildContextPack(ONTOLOGY, 'list price by client', [], [], {
      maxDatasets: 2,
      schemaTokenBudget: 200,
    });
    expect(tight.trimming.applied).toBe(true);
    expect(tight.trimming.estimatedTokensAfter).toBeLessThan(tight.trimming.estimatedTokensBefore);
    expect(tight.warnings).toContain('schemas_trimmed');
    const trimmed = tight.datasets.filter((d) => d.trimmed);
    expect(trimmed.map((d) => d.name).sort()).toEqual([...tight.trimming.trimmedDatasets].sort());
    // a trimmed bridge keeps its join columns
    const orders = tight.datasets.find((d) => d.name === 'orders');
    if (orders?.trimmed) {
      expect(orders.yaml).toContain('customer_id');
      expect(orders.yaml).toContain('order_date'); // time field
      expect(orders.yaml).not.toContain('amount');
    }
  });

  it('reads maxDatasets from dataAgent.grounding settings and falls back to defaults', async () => {
    setVectorHits({ Dataset: CATALOG.map((d) => ({ name: d.name })) });
    settings.getSettings.mockResolvedValue({ dataAgent: { grounding: { maxDatasets: 1 } } });

    const pack = await service.buildContextPack(ONTOLOGY, 'anything', [], []);
    expect(pack.datasets.filter((d) => d.role === 'candidate')).toHaveLength(1);
    expect(pack.trimming.budgetTokens).toBe(30000);

    settings.getSettings.mockRejectedValue(new Error('db down'));
    jest.spyOn((service as any).logger, 'warn').mockImplementation(() => undefined);
    const fallback = await service.buildContextPack(ONTOLOGY, 'anything', [], []);
    expect(fallback.datasets.filter((d) => d.role === 'candidate')).toHaveLength(CATALOG.length);
  });

  it('passes preferences through and reports the ontology size', async () => {
    const prefs = [{ key: 'currency', value: 'EUR', source: 'manual' }];
    const pack = await service.buildContextPack(ONTOLOGY, 'x', [], prefs);
    expect(pack.preferences).toBe(prefs);
    expect(pack.ontologyDatasetCount).toBe(CATALOG.length);
  });

  it('caches the catalog per ontology until invalidated', async () => {
    await service.buildContextPack(ONTOLOGY, 'a');
    await service.buildContextPack(ONTOLOGY, 'b');
    expect(neoOntology.getGroundingCatalog).toHaveBeenCalledTimes(1);
    expect(service.cacheSize).toBe(1);

    service.invalidate(ONTOLOGY);
    expect(service.cacheSize).toBe(0);
    await service.buildContextPack(ONTOLOGY, 'c');
    expect(neoOntology.getGroundingCatalog).toHaveBeenCalledTimes(2);
  });

  it('does not cache an empty catalog', async () => {
    neoOntology.getGroundingCatalog.mockResolvedValue({ datasets: [], fieldCount: 0, embeddedFieldCount: 0 });
    const pack = await service.buildContextPack(ONTOLOGY, 'a');
    expect(pack.ontologyDatasetCount).toBe(0);
    expect(pack.datasets).toEqual([]);
    expect(service.cacheSize).toBe(0);
  });
});

describe('GroundingService with the value index (DA2.14)', () => {
  let neoOntology: any;
  let valueIndex: any;
  let valueIndexRead: any;
  let service: GroundingService;

  beforeEach(() => {
    neoOntology = {
      getGroundingCatalog: jest.fn().mockResolvedValue({ datasets: CATALOG, fieldCount: 16, embeddedFieldCount: 16 }),
      getModelContext: jest.fn().mockResolvedValue(MODEL_V2),
      listMetrics: jest.fn().mockResolvedValue(METRICS),
      getDatasetsByNames: jest.fn().mockImplementation(async (_id: string, names: string[]) =>
        names.map((n) => ({ name: n, description: `${n} table`, source: `shop.${n}`, yaml: datasetYaml(n) })),
      ),
    };
    const neoVector = {
      searchScoped: jest.fn().mockImplementation(async (_id: string, label: string) =>
        label === 'Dataset' ? [{ name: 'orders', datasetName: null, score: 0.9 }] : [],
      ),
    };
    const embedding = { getProvider: () => ({ generateEmbedding: jest.fn().mockResolvedValue([0.1]) }) };
    const resolver = new JoinPathResolverService({} as any, unchangedGraphs);
    jest.spyOn(resolver, 'getTopology').mockResolvedValue(TOPOLOGY);
    const settings = { getSettings: jest.fn().mockResolvedValue({ dataAgent: {} }) };
    valueIndex = {
      getSettings: jest.fn().mockResolvedValue({ enabled: true }),
      matchQuestion: jest.fn().mockResolvedValue([]),
      fieldValueLists: jest.fn().mockResolvedValue([]),
    };
    valueIndexRead = { timeRanges: jest.fn().mockResolvedValue([]) };
    service = new GroundingService(neoOntology, neoVector as any, embedding as any, resolver, settings as any, valueIndex, undefined, emptyBusinessReader(), valueIndexRead);
  });

  describe('time ranges (#854)', () => {
    const RANGE = { dataset: 'orders', field: 'order_date', min: '2024-01-07', max: '2026-05-31', refreshedAt: '2026-12-01T10:00:00.000Z' };
    const buildPack = () => service.buildContextPack(ONTOLOGY, 'orders by status', [], [], { maxDatasets: 1 });

    it('loadConceptTimeRanges reads the ranges of the time fields of the datasets the concepts map to (#962)', async () => {
      valueIndexRead.timeRanges.mockResolvedValue([RANGE]);
      const mapped = jest.spyOn(service, 'loadConceptMappingFields').mockResolvedValue(new Map([['Order', [{ dataset: 'orders' } as never]]]));

      expect(await service.loadConceptTimeRanges(ONTOLOGY, ['Order'])).toEqual([RANGE]);
      expect(valueIndexRead.timeRanges).toHaveBeenCalledWith(ONTOLOGY, [{ dataset: 'orders', field: 'order_date' }], true);

      valueIndexRead.timeRanges.mockClear();
      mapped.mockResolvedValue(new Map());
      expect(await service.loadConceptTimeRanges(ONTOLOGY, ['Order'])).toEqual([]);
      expect(await service.loadConceptTimeRanges(ONTOLOGY, [])).toEqual([]);
      mapped.mockResolvedValue(new Map([['Order', [{ dataset: 'orders' } as never]]]));
      valueIndex.getSettings.mockResolvedValue({ enabled: false });
      expect(await service.loadConceptTimeRanges(ONTOLOGY, ['Order'])).toEqual([]);
      expect(valueIndexRead.timeRanges).not.toHaveBeenCalled();
    });

    it('the pack carries the range of the time fields of its datasets, the decisions their count, the log no date', async () => {
      valueIndexRead.timeRanges.mockResolvedValue([RANGE]);
      const logged: string[] = [];
      for (const level of ['log', 'warn'] as const) {
        jest.spyOn((service as any).logger, level).mockImplementation((...args: unknown[]) => logged.push(args.map(String).join(' ')));
      }
      const pack = await buildPack();
      // Only time fields, and only of the datasets in the pack
      expect(valueIndexRead.timeRanges).toHaveBeenCalledWith(ONTOLOGY, [{ dataset: 'orders', field: 'order_date' }], true);
      expect(pack.timeRanges).toEqual([RANGE]);
      expect(pack.decisions!.timeRangeCount).toBe(1);
      expect(JSON.stringify(pack.decisions)).not.toMatch(/2024-01-07|2026-05-31/);
      expect(logged.length).toBeGreaterThan(0);
      expect(logged.join('\n')).not.toMatch(/2024-01-07|2026-05-31/);
    });

    it('none stored: no ranges, counted as 0', async () => {
      const pack = await buildPack();
      expect(pack.timeRanges).toBeUndefined();
      expect(pack.decisions!.timeRangeCount).toBe(0);
    });

    it('none when the index is off, and none is looked up', async () => {
      valueIndex.getSettings.mockResolvedValue({ enabled: false });
      const pack = await buildPack();
      expect(valueIndexRead.timeRanges).not.toHaveBeenCalled();
      expect(pack.timeRanges).toBeUndefined();
      expect(pack.decisions).not.toHaveProperty('timeRangeCount');
    });

    it('a failed read is a warning: the pack is built without ranges', async () => {
      valueIndexRead.timeRanges.mockRejectedValue(new Error('db down'));
      const pack = await buildPack();
      expect(pack.datasets.map((d) => d.name)).toEqual(['orders']);
      expect(pack.warnings).toEqual(['time_ranges_failed']);
      expect(pack.timeRanges).toBeUndefined();
    });
  });

  it('lists every value of small fields of pack datasets with the pack', async () => {
    valueIndex.fieldValueLists.mockResolvedValue([{ dataset: 'orders', field: 'status', values: ['open', 'shipped'], distinctCount: 2 }]);
    const pack = await service.buildContextPack(ONTOLOGY, 'orders by status', [], [], { maxDatasets: 1 });
    expect(pack.datasets.map((d) => d.name)).toEqual(['orders']);
    expect(valueIndex.fieldValueLists).toHaveBeenCalledWith(ONTOLOGY, ['orders'], undefined, true);
    expect(pack.fieldValues).toEqual([{ dataset: 'orders', field: 'status', values: ['open', 'shipped'], distinctCount: 2 }]);
    expect(pack.timings.valuesMs).toEqual(expect.any(Number));
  });

  it('adds the dataset of an exact value match to the candidates and keeps the match', async () => {
    valueIndex.matchQuestion.mockResolvedValue([
      { phrase: 'california', dataset: 'regions', field: 'region_name', value: 'California', matchType: 'exact' },
      { phrase: 'gadget', dataset: 'products', field: 'product_name', value: 'Gadget Pro', matchType: 'prefix' },
      { phrase: 'x', dataset: 'not_in_ontology', field: 'f', value: 'X', matchType: 'exact' },
    ]);
    const pack = await service.buildContextPack(ONTOLOGY, 'orders in California', [], [], { maxDatasets: 1 });

    const regions = pack.datasets.find((d) => d.name === 'regions')!;
    expect(regions).toMatchObject({ role: 'candidate', reasons: ['value'] });
    // orders joins regions through customers (bridge)
    expect(pack.datasets.find((d) => d.name === 'customers')!.role).toBe('bridge');
    // A prefix match does not add its dataset; matches outside the pack are dropped
    expect(pack.datasets.find((d) => d.name === 'products')).toBeUndefined();
    expect(pack.valueMatches).toEqual([
      { phrase: 'california', dataset: 'regions', field: 'region_name', value: 'California', matchType: 'exact' },
    ]);
    expect(valueIndex.fieldValueLists).toHaveBeenCalledWith(ONTOLOGY, expect.arrayContaining(['orders', 'regions', 'customers']), undefined, true);
  });

  it('does not match or look up values when the setting is off', async () => {
    valueIndex.getSettings.mockResolvedValue({ enabled: false });
    const pack = await service.buildContextPack(ONTOLOGY, 'orders in California', [], [], { maxDatasets: 1 });
    expect(valueIndex.matchQuestion).not.toHaveBeenCalled();
    expect(valueIndex.fieldValueLists).not.toHaveBeenCalled();
    expect(pack.valueMatches).toEqual([]);
    expect(pack.fieldValues).toBeUndefined();
    expect(pack.timings.valuesMs).toBeUndefined();
  });

  it('keeps building the pack when value matching fails', async () => {
    valueIndex.matchQuestion.mockRejectedValue(new Error('db down'));
    valueIndex.fieldValueLists.mockRejectedValue(new Error('db down'));
    const pack = await service.buildContextPack(ONTOLOGY, 'orders in California', [], [], { maxDatasets: 1 });
    expect(pack.datasets.map((d) => d.name)).toEqual(['orders']);
    expect(pack.warnings).toEqual(['value_match_failed']);
    expect(pack.valueMatches).toEqual([]);
  });
});

describe('GroundingService decisions (DIAG2.1, #543)', () => {
  /** One concept per dataset, plus `extra` concepts that map to nothing; every one has a definition and a rule. */
  const layer = (extra = 0) => ({
    concepts: [
      ...CATALOG.map((d, i) => ({ name: `Thing${i}`, mapsTo: [d.name], status: 'mapped' })),
      ...Array.from({ length: extra }, (_, i) => ({ name: `Extra${i}`, mapsTo: [], status: 'none' })),
    ].map((c) => ({ ...c, type: 'entity', displayName: c.name, description: 'SECRET_DEFINITION', synonyms: ['thing'] })),
    relationships: [],
  });

  function build(opts: { business?: any; valueMatches?: any[]; hits?: string[] } = {}) {
    const neoOntology: any = {
      getGroundingCatalog: jest.fn().mockResolvedValue({ datasets: CATALOG, fieldCount: 16, embeddedFieldCount: 16 }),
      getModelContext: jest.fn().mockResolvedValue(MODEL_V2),
      listMetrics: jest.fn().mockResolvedValue(METRICS),
      getDatasetsByNames: jest.fn(async (_id: string, names: string[]) =>
        names.map((n) => ({ name: n, description: `${n} table`, source: `shop.${n}`, yaml: datasetYaml(n) })),
      ),
    };
    const neoVector: any = {
      searchScoped: jest.fn(async (_id: string, label: string) =>
        label === 'Dataset' ? (opts.hits ?? ['orders', 'customers', 'products']).map((name) => ({ name, datasetName: null, score: 0.9 })) : [],
      ),
    };
    const generateEmbedding = jest.fn().mockResolvedValue([0.1]);
    const resolver = new JoinPathResolverService({} as any, unchangedGraphs);
    jest.spyOn(resolver, 'getTopology').mockResolvedValue(TOPOLOGY);
    const valueIndex: any = {
      getSettings: jest.fn().mockResolvedValue({ enabled: true }),
      matchQuestion: jest.fn().mockResolvedValue(opts.valueMatches ?? []),
      fieldValueLists: jest.fn().mockResolvedValue([]),
    };
    const reader = emptyBusinessReader();
    if (opts.business) {
      reader.loadCatalog.mockResolvedValue(opts.business);
      reader.loadRules.mockResolvedValue(new Map(opts.business.concepts.map((c: any) => [c.name, ['SECRET_RULE']])));
    }
    return new GroundingService(
      neoOntology,
      neoVector,
      { getProvider: () => ({ generateEmbedding }) } as any,
      resolver,
      { getSettings: jest.fn().mockResolvedValue({ dataAgent: {} }) } as any,
      valueIndex,
      undefined,
      reader,
    );
  }

  it('explains each dataset and lists the ones over the dataset cap; an ontology with no business layer has no concepts', async () => {
    const pack = await build().buildContextPack(ONTOLOGY, 'zzz', [], [], { maxDatasets: 2 });
    const d = pack.decisions!;
    expect(d.datasets).toEqual(
      pack.datasets.map(({ name, role, score, reasons, matchedFields }) => ({ name, role, score, reasons, matchedFields })),
    );
    expect(d.datasets.map((x) => [x.name, x.reasons])).toEqual([
      ['orders', ['retrieved']],
      ['customers', ['retrieved']],
    ]);
    expect(d.omittedDatasets).toEqual([{ name: 'products', score: expect.any(Number), rank: 3, reason: 'over_dataset_cap' }]);
    expect(d.concepts).toEqual([]);
    expect(d.matchedConceptCount).toBe(0);
    expect(d.caps).toEqual({ maxDatasets: 2, maxConcepts: 8, maxConceptDatasets: 4 });
    expect(d.trimming).toEqual(pack.trimming);
  });

  it('records a matched metric', async () => {
    const pack = await build().buildContextPack(ONTOLOGY, 'total sales', [], [], { maxDatasets: 1 });
    expect(pack.decisions!.metrics).toEqual([{ name: 'gross_revenue', score: expect.any(Number), source: 'lexical' }]);
    expect(pack.decisions!.datasets.find((x) => x.name === 'order_items')!.reasons).toEqual(['metric']);
  });

  it('records the concepts the pack limit cut and the datasets over the concept cap, never a definition or a rule', async () => {
    const pack = await build({ business: layer(6), hits: [] }).buildContextPack(ONTOLOGY, 'thing', [], [], { maxDatasets: 0 });
    const d = pack.decisions!;
    expect(d.matchedConceptCount).toBe(12);
    expect(d.concepts).toHaveLength(12);
    expect(d.concepts.filter((c) => c.inPack).map((c) => c.name)).toEqual(pack.concepts!.map((c) => c.name));
    expect(d.concepts.filter((c) => !c.inPack)).toHaveLength(12 - 8);
    expect(d.datasets.filter((x) => x.reasons.some((r) => r.startsWith('concept:')))).toHaveLength(4);
    expect(d.omittedDatasets.length).toBeGreaterThan(0);
    expect(new Set(d.omittedDatasets.map((x) => x.reason))).toEqual(new Set(['over_concept_cap']));
    expect(JSON.stringify(pack.concepts)).toContain('SECRET_RULE');
    expect(JSON.stringify(d)).not.toMatch(/SECRET/);
  });

  it('a dataset added for a value match records only the reason, never the value or the phrase', async () => {
    const pack = await build({
      hits: ['orders'],
      valueMatches: [{ phrase: 'californy', dataset: 'regions', field: 'region_name', value: 'California', matchType: 'exact' }],
    }).buildContextPack(ONTOLOGY, 'zzz in californy', [], [], { maxDatasets: 1 });
    expect(pack.decisions!.datasets.find((x) => x.name === 'regions')!.reasons).toEqual(['value']);
    expect(JSON.stringify(pack.valueMatches)).toContain('California');
    expect(JSON.stringify(pack.decisions)).not.toMatch(/californ/i);
  });
});

describe('valueMatchDatasets', () => {
  it('takes datasets of exact matches only, best first, at most three', () => {
    const m = (dataset: string, matchType: 'exact' | 'prefix' | 'trigram') => ({ phrase: 'p', dataset, field: 'f', value: 'v', matchType });
    expect(valueMatchDatasets([m('a', 'exact'), m('b', 'prefix'), m('a', 'exact'), m('c', 'exact'), m('d', 'exact'), m('e', 'exact')])).toEqual([
      'a',
      'c',
      'd',
    ]);
  });
});

describe('connectedGroups', () => {
  it('groups candidates that are not reported as disconnected, keeping order', () => {
    expect(connectedGroups(['a', 'b', 'c', 'd'], [['a', 'c'], ['b', 'c'], ['c', 'd']])).toEqual([['a', 'b', 'd'], ['c']]);
    expect(connectedGroups(['a', 'b'], [])).toEqual([['a', 'b']]);
  });
});

describe('lineageDatasets', () => {
  it('reads the last assistant answer with a lineage', () => {
    expect(
      lineageDatasets([
        { role: 'assistant', metadata: { dataLineage: { datasets: ['old'] } } },
        { role: 'assistant', metadata: { dataLineage: { datasets: ['new', 3] } } },
        { role: 'user', content: 'next' },
      ]),
    ).toEqual(['new']);
    expect(lineageDatasets([{ role: 'assistant', metadata: { error: 'x' } }])).toEqual([]);
    expect(lineageDatasets([])).toEqual([]);
  });

  it('prefers the turn summary datasets of the last data answer (DA2.16)', () => {
    expect(
      lineageDatasets([
        {
          role: 'assistant',
          metadata: { turnSummary: { datasets: ['orders', 'customers'] }, dataLineage: { datasets: ['orders'] } },
        },
      ]),
    ).toEqual(['orders', 'customers']);
    expect(
      lineageDatasets([{ role: 'assistant', metadata: { turnSummary: { datasets: [] }, dataLineage: { datasets: ['x'] } } }]),
    ).toEqual(['x']);
  });
});
