/**
 * #674 — a query dataset in the graph (docs/research/datasets-from-a-query.md,
 * section 14.2): a Dataset node with its fields, its kind and the tables it
 * reads, and never its query, whatever the age of the graph.
 */
import * as yaml from 'js-yaml';
import { buildGraphPayload, datasetNodeSource, datasetNodeYaml } from './graph-payload.util';
import { exportGraphToTurtle } from './rdf-exporter.util';
import { NeoOntologyService } from '../neo-ontology.service';
import { setDatasetQuery } from '../../semantic-models/sources/dataset-source';

const QUERY = 'SELECT c.id, c.name FROM sales.customers_raw c JOIN sales.orders_raw o ON o.customer_id = c.id WHERE o.total > 100';
const SOURCES = [{ key: 'main', connectionId: 'c1', databaseName: 'shop', dbType: 'postgresql' }];
const MODEL = {
  semantic_model: [
    {
      name: 'shop',
      datasets: [
        { name: 'big_customers', source: QUERY, primary_key: ['id'], description: 'Big ones', fields: [{ name: 'id', expression: { dialects: [{ dialect: 'ANSI_SQL', expression: 'id' }] } }, { name: 'name', expression: { dialects: [{ dialect: 'ANSI_SQL', expression: 'name' }] } }] },
        { name: 'orders', source: 'shop.public.orders', fields: [{ name: 'customer_id', expression: { dialects: [{ dialect: 'ANSI_SQL', expression: 'customer_id' }] } }] },
      ],
      relationships: [{ name: 'orders_customer', from: 'orders', to: 'big_customers', from_columns: ['customer_id'], to_columns: ['id'] }],
    },
  ],
};

describe('graph payload of a query dataset', () => {
  const payload = buildGraphPayload(MODEL, SOURCES);
  const big = payload.datasetNodes.find((d) => d.name === 'big_customers')!;
  const orders = payload.datasetNodes.find((d) => d.name === 'orders')!;

  it('is a Dataset node with its fields and its relationships, like any dataset', () => {
    expect(payload.fieldNodes.filter((f) => f.datasetName === 'big_customers').map((f) => f.name)).toEqual(['id', 'name']);
    expect(payload.relationshipEdges).toHaveLength(1);
    expect(big.primaryKey).toEqual(['id']);
  });

  it('holds the kind and the tables read, and the query in no property', () => {
    expect(big.source).toBe('');
    expect(big.sourceKind).toBe('query');
    expect(big.sourceTables).toEqual(['shop.sales.customers_raw', 'shop.sales.orders_raw']);
    expect(yaml.load(big.yaml)).not.toHaveProperty('source');
    expect(JSON.stringify(payload)).not.toContain('o.total > 100');
    expect(JSON.stringify(payload)).not.toContain('SELECT c.id');
  });

  it('leaves a table dataset as it was', () => {
    expect(orders).toMatchObject({ source: 'shop.public.orders', sourceKind: null, sourceTables: null });
    expect(yaml.load(orders.yaml)).toMatchObject({ source: 'shop.public.orders' });
  });

  it('never fails on a query it cannot read: the dataset is still a node, with no table', () => {
    const broken = JSON.parse(JSON.stringify(MODEL));
    broken.semantic_model[0].datasets[0].source = 'SELECT ((( FROM';
    const node = buildGraphPayload(broken, SOURCES).datasetNodes.find((d) => d.name === 'big_customers')!;
    expect(node).toMatchObject({ source: '', sourceKind: 'query', sourceTables: [] });
  });
});

describe('graph payload of a dataset whose query reads several sources (#676)', () => {
  const TWO = [...SOURCES, { key: 'crm', connectionId: 'c2', databaseName: 'crm', dbType: 'snowflake' }];
  const model = JSON.parse(JSON.stringify(MODEL));
  setDatasetQuery(model.semantic_model[0].datasets[0], 'SELECT c.id, c.name FROM main.sales.customers_raw c JOIN crm.public.accounts a ON a.id = c.id', ['main', 'crm']);
  const payload = buildGraphPayload(model, TWO);
  const big = payload.datasetNodes.find((d) => d.name === 'big_customers')!;

  it('names every source in `sourceKeys`, is on none of them, and holds the tables with their source', () => {
    expect(big).toMatchObject({ source: '', sourceKind: 'query', sourceKey: null, sourceKeys: ['main', 'crm'] });
    expect(big.sourceTables).toHaveLength(2);
    expect(JSON.stringify(payload)).not.toContain('JOIN crm');
  });

  it('a dataset of one source, table or query, has no `sourceKeys`', () => {
    expect(payload.datasetNodes.find((d) => d.name === 'orders')!.sourceKeys).toBeNull();
    const one = buildGraphPayload(MODEL, SOURCES);
    expect(one.datasetNodes.map((d) => d.sourceKeys)).toEqual([null, null]);
  });

  it('a relationship with it is between sources: no warehouse may be asked to join it', () => {
    // `orders` names its database, which is that of `main`
    expect(payload.relationshipEdges).toEqual([expect.objectContaining({ name: 'orders_customer', crossSource: true })]);
    // With one source there is nothing to cross
    expect(buildGraphPayload(MODEL, SOURCES).relationshipEdges[0].crossSource).toBe(false);
  });

  it('adds no node and no edge: the counts the Ontology Doctor compares are those of the model', () => {
    const before = buildGraphPayload(MODEL, SOURCES);
    expect([payload.datasetNodes.length, payload.fieldNodes.length, payload.relationshipEdges.length]).toEqual([before.datasetNodes.length, before.fieldNodes.length, before.relationshipEdges.length]);
  });
});

describe('reading a Dataset node', () => {
  it('a node written by #674 gives its kind and tables', () => {
    expect(datasetNodeSource({ source: '', sourceKind: 'query', sourceTables: ['sales.customers_raw'] })).toEqual({
      source: '',
      sourceKind: 'query',
      sourceTables: ['sales.customers_raw'],
    });
  });

  it('a node of an older graph, whose source is the query, gives no query', () => {
    expect(datasetNodeSource({ source: QUERY })).toEqual({ source: '', sourceKind: 'query', sourceTables: [] });
    const text = datasetNodeYaml({ source: QUERY, yaml: yaml.dump({ name: 'big_customers', source: QUERY, fields: [{ name: 'id' }] }) });
    expect(text).not.toContain('customers_raw');
    expect(yaml.load(text)).toEqual({ name: 'big_customers', fields: [{ name: 'id' }] });
    expect(datasetNodeYaml({ source: QUERY, yaml: ': not yaml: [' })).toBe('');
  });

  it('a table dataset comes back with its source and nothing else', () => {
    expect(datasetNodeSource({ source: 'shop.public.orders' })).toEqual({ source: 'shop.public.orders' });
    const text = yaml.dump({ name: 'orders', source: 'shop.public.orders' });
    expect(datasetNodeYaml({ source: 'shop.public.orders', yaml: text })).toBe(text);
  });
});

describe('graph readers and the RDF export', () => {
  const record = (values: Record<string, unknown>) => ({ get: (k: string) => values[k], has: (k: string) => k in values });
  const service = (records: unknown[]) =>
    new NeoOntologyService({ readTransaction: async (work: any) => work({ run: async () => ({ records }) }) } as any, {} as any, {} as any);

  it('getDatasetsByNames and listDatasets never return the query of an older graph', async () => {
    const old = record({ name: 'big_customers', label: '', description: 'Big ones', source: QUERY, yaml: yaml.dump({ name: 'big_customers', source: QUERY }) });
    const current = record({ name: 'big_customers', label: '', description: 'Big ones', source: '', sourceKind: 'query', sourceTables: ['shop.sales.customers_raw'], yaml: 'name: big_customers\n' });
    for (const r of [old, current]) {
      const out = [await service([r]).getDatasetsByNames('o', ['big_customers']), await service([r]).listDatasets('o')];
      expect(JSON.stringify(out)).not.toContain('SELECT');
      expect(out[0][0]).toMatchObject({ source: '', sourceKind: 'query' });
      expect(out[1][0]).toMatchObject({ source: '', sourceKind: 'query' });
    }
    expect((await service([current]).getDatasetsByNames('o', ['big_customers']))[0].sourceTables).toEqual(['shop.sales.customers_raw']);
  });

  it('the RDF export says that it is a query and which tables it reads, and never prints the query as a source', () => {
    const turtle = exportGraphToTurtle(
      { id: 'o', name: 'Shop', description: null, nodeCount: 1, relationshipCount: 0, createdAt: new Date('2026-01-01') },
      {
        nodes: [
          { id: '1', label: 'Dataset', name: 'big_customers', properties: { name: 'big_customers', source: '', sourceKind: 'query', sourceTables: ['shop.sales.customers_raw'] } },
          { id: '2', label: 'Dataset', name: 'orders', properties: { name: 'orders', source: 'shop.public.orders' } },
        ],
        edges: [],
      },
    );
    expect(turtle).toContain('"query"');
    expect(turtle).toContain('shop.sales.customers_raw');
    expect(turtle).toContain('shop.public.orders');
    expect(turtle).not.toContain('SELECT');
    expect(turtle.match(/:source /g) ?? []).toHaveLength(1);
  });
});
