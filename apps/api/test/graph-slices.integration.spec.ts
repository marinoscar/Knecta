import { Logger } from '@nestjs/common';
import { readFileSync } from 'fs';
import { join } from 'path';
import neo4j from 'neo4j-driver';
import request from 'supertest';
import { TestContext, createTestApp, closeTestApp } from './helpers/test-app.helper';
import { resetPrismaMock } from './mocks/prisma.mock';
import { setupBaseMocks } from './fixtures/mock-setup.helper';
import { authHeader, createMockViewerUser } from './helpers/auth-mock.helper';
import { NeoGraphService } from '../src/neo-graph/neo-graph.service';
import {
  GRAPH_DATASET_LIMITS,
  GRAPH_OVERVIEW_LIMITS,
  GRAPH_SLICE_CYPHER,
} from '../src/ontologies/graph-slices.service';

/**
 * Small reads of the physical graph (OB.8, #698) over HTTP. Neo4j is a fake
 * that answers each statement of GRAPH_SLICE_CYPHER with prepared rows; the
 * statements themselves are checked as text.
 */
describe('Graph slice endpoints (Integration)', () => {
  let context: TestContext;
  const ontologyId = '55555555-5555-4555-8555-555555555555';
  const base = `/api/ontologies/${ontologyId}/graph`;
  const server = () => context.app.getHttpServer();
  const paths = ['overview', 'datasets/orders', 'search?q=ord'];

  type Statement = keyof typeof GRAPH_SLICE_CYPHER;
  type Row = Record<string, unknown>;
  let rows: Partial<Record<Statement, Row[]>>;
  let runs: Array<{ statement: Statement; params: Record<string, any> }>;

  const run = async (cypher: string, params: Record<string, any>) => {
    const statement = (Object.keys(GRAPH_SLICE_CYPHER) as Statement[]).find((k) => GRAPH_SLICE_CYPHER[k] === cypher);
    if (!statement) throw new Error('unknown statement');
    runs.push({ statement, params });
    const all = rows[statement] ?? [];
    const limit = params.limit ? params.limit.toNumber() : all.length;
    return { records: all.slice(0, limit).map((row) => ({ get: (key: string) => row[key] })) };
  };

  const id = (n: number) => `4:db:${n}`;
  const int = (n: number) => neo4j.int(n);
  const datasetRow = (n: number, name: string, fieldCount = 0) => ({ id: id(n), name, label: name.toUpperCase(), fieldCount: int(fieldCount) });
  const props = (name: string, extra: Row = {}) => ({
    ontologyId,
    name,
    label: name,
    description: `about ${name}`,
    yaml: `name: ${name}`,
    // The service asks Cypher for `embedding: null`; a vector here proves the deny-list too.
    embedding: [0.1, 0.2],
    ...extra,
  });

  beforeAll(async () => {
    context = await createTestApp({ useMockDatabase: true, routerOptions: { maxParamLength: 1024 } });
  });

  afterAll(async () => {
    await closeTestApp(context);
  });

  beforeEach(() => {
    resetPrismaMock();
    setupBaseMocks();
    rows = {
      datasets: [datasetRow(9, 'customers', 3), datasetRow(10, 'orders', 2)],
      relationships: [{ name: 'orders_customers', from: id(10), to: id(9) }],
      metrics: [{ name: 'revenue', label: 'Revenue', datasets: [id(10), id(9)] }],
      dataset: [{ id: id(10), props: props('orders') }],
    };
    runs = [];
    (context.module.get(NeoGraphService).readTransaction as jest.Mock)
      .mockReset()
      .mockImplementation(async (work: (tx: unknown) => unknown) => work({ run }));
    context.prismaMock.ontology.findUnique.mockImplementation(async ({ where }: any) =>
      where.id === ontologyId ? { id: ontologyId, status: 'ready' } : null,
    );
  });

  const viewerGet = async () => {
    const viewer = await createMockViewerUser(context);
    return (path: string, status = 200) =>
      request(server()).get(`${base}/${path}`).set(authHeader(viewer.accessToken)).expect(status);
  };

  describe('access', () => {
    it('answers 401 without a token and reads nothing', async () => {
      for (const p of paths) await request(server()).get(`${base}/${p}`).expect(401);
      expect(runs).toEqual([]);
    });

    it('answers 403 without ontologies:read and reads nothing', async () => {
      const viewer = await createMockViewerUser(context);
      const user: any = await context.prismaMock.user.findUnique({ where: { id: viewer.id } });
      for (const { role } of user.userRoles) {
        role.rolePermissions = role.rolePermissions.filter((rp: any) => rp.permission.name !== 'ontologies:read');
      }
      for (const p of paths) await request(server()).get(`${base}/${p}`).set(authHeader(viewer.accessToken)).expect(403);
      expect(runs).toEqual([]);
    });

    it('answers 404 for an unknown ontology, 400 for one not ready or a bad id', async () => {
      const viewer = await createMockViewerUser(context);
      const get = (url: string, status: number) =>
        request(server()).get(url).set(authHeader(viewer.accessToken)).expect(status);
      const other = '/api/ontologies/66666666-6666-4666-8666-666666666666/graph';
      for (const p of paths) await get(`${other}/${p}`, 404);
      await get('/api/ontologies/not-a-uuid/graph/overview', 400);
      context.prismaMock.ontology.findUnique.mockResolvedValue({ id: ontologyId, status: 'creating' });
      for (const p of paths) await get(`${base}/${p}`, 400);
      expect(runs).toEqual([]);
    });
  });

  describe('GET /graph/overview', () => {
    it('maps edges and metrics to dataset indices, with no YAML, description or embedding', async () => {
      const get = await viewerGet();
      const response = await get('overview');

      expect(response.body.data).toEqual({
        ontologyId,
        datasets: [
          { name: 'customers', label: 'CUSTOMERS', fieldCount: 3 },
          { name: 'orders', label: 'ORDERS', fieldCount: 2 },
        ],
        relationships: [{ name: 'orders_customers', from: 1, to: 0 }],
        // Creation order (9 before 10), not the order of the row or of the text.
        metrics: [{ name: 'revenue', label: 'Revenue', datasets: [0, 1] }],
        totals: { datasets: 2, fields: 5, relationships: 1, metrics: 1 },
        truncated: false,
      });
      expect(JSON.stringify(response.body.data)).not.toMatch(/yaml|description|embedding/i);
      expect(runs.map((r) => r.statement)).toEqual(['datasets', 'relationships', 'metrics']);
    });

    it('gives the source of a dataset and marks a relationship between two sources, only where known and true (#648)', async () => {
      rows.datasets = [
        { ...datasetRow(9, 'customers'), sourceKey: 'ops' },
        { ...datasetRow(10, 'orders'), sourceKey: 'shop' },
        { ...datasetRow(11, 'unknown'), sourceKey: null },
        { ...datasetRow(12, 'blank'), sourceKey: '' },
      ];
      rows.relationships = [
        { name: 'crossing', from: id(10), to: id(9), crossSource: true },
        { name: 'within', from: id(10), to: id(10), crossSource: false },
        { name: 'untold', from: id(10), to: id(11), crossSource: null },
      ];
      const get = await viewerGet();
      const { data } = (await get('overview')).body;

      expect(data.datasets.map((d: any) => d.sourceKey)).toEqual(['ops', 'shop', undefined, undefined]);
      expect(data.datasets.map((d: any) => 'sourceKey' in d)).toEqual([true, true, false, false]);
      expect(data.relationships).toEqual([
        { name: 'crossing', from: 1, to: 0, crossSource: true },
        { name: 'within', from: 1, to: 1 },
        { name: 'untold', from: 1, to: 2 },
      ]);
    });

    it('leaves out an edge and a metric dataset whose end is not in the answer', async () => {
      rows.relationships = [{ name: 'lost', from: id(10), to: id(99) }];
      rows.metrics = [{ name: 'm', label: 'M', datasets: [id(99), id(10)] }];
      const get = await viewerGet();
      const { data } = (await get('overview')).body;
      expect(data.relationships).toEqual([]);
      expect(data.metrics[0].datasets).toEqual([1]);
    });

    it('says it is truncated and gives the real counts as totals', async () => {
      const max = GRAPH_OVERVIEW_LIMITS.datasets;
      rows.datasets = Array.from({ length: max + 1 }, (_, i) => datasetRow(i + 1, `t${i}`, 1));
      rows.relationships = [];
      rows.metrics = [];
      rows.totals = [{ datasets: int(7000), fields: int(90000), relationships: int(12), metrics: int(3) }];
      const get = await viewerGet();
      const { data } = (await get('overview')).body;
      expect(data.truncated).toBe(true);
      expect(data.datasets).toHaveLength(max);
      expect(data.totals).toEqual({ datasets: 7000, fields: 90000, relationships: 12, metrics: 3 });
    });
  });

  describe('GET /graph/datasets/:name', () => {
    beforeEach(() => {
      rows.datasetFields = [
        { id: id(12), props: props('total') },
        { id: id(11), props: props('id') },
      ];
      rows.datasetRelationships = [
        { id: 'r1', source: id(10), target: id(9), props: { name: 'orders_customers' }, otherId: id(9), otherProps: props('customers') },
        { id: 'r2', source: id(9), target: id(10), props: { name: 'last_order' }, otherId: id(9), otherProps: props('customers') },
        { id: 'r3', source: id(10), target: id(10), props: { name: 'parent_order' }, otherId: id(10), otherProps: props('orders') },
      ];
      rows.datasetMetrics = [{ id: 'u1', props: {}, metricId: id(20), metricProps: props('revenue') }];
    });

    it('returns the dataset with fields, relationships both ways and metrics, without embeddings', async () => {
      const get = await viewerGet();
      const { data } = (await get('datasets/orders')).body;

      expect(data.dataset).toMatchObject({ id: id(10), label: 'Dataset', name: 'orders', properties: { yaml: 'name: orders' } });
      expect(data.fields.map((f: any) => f.name)).toEqual(['id', 'total']);
      expect(data.fields[0].properties.yaml).toBe('name: id');
      expect(data.relationships.map((e: any) => [e.id, e.source, e.target, e.type])).toEqual([
        ['r1', id(10), id(9), 'RELATES_TO'],
        ['r2', id(9), id(10), 'RELATES_TO'],
        ['r3', id(10), id(10), 'RELATES_TO'],
      ]);
      expect(data.metrics).toEqual([expect.objectContaining({ id: id(20), label: 'Metric', name: 'revenue' })]);
      expect(data.metricEdges).toEqual([{ id: 'u1', source: id(20), target: id(10), type: 'USES', properties: {} }]);
      expect(data.truncated).toBe(false);
      expect(JSON.stringify(data)).not.toContain('embedding');
    });

    it('returns each related dataset once, without its yaml, and never the dataset itself', async () => {
      const get = await viewerGet();
      const { data } = (await get('datasets/orders')).body;
      expect(data.related).toEqual([
        {
          id: id(9),
          label: 'Dataset',
          name: 'customers',
          properties: { ontologyId, name: 'customers', label: 'customers', description: 'about customers' },
        },
      ]);
    });

    it('says it is truncated when a list passes its limit', async () => {
      rows.datasetFields = Array.from({ length: GRAPH_DATASET_LIMITS.fields + 1 }, (_, i) => ({ id: id(100 + i), props: { name: `f${i}` } }));
      const get = await viewerGet();
      const { data } = (await get('datasets/orders')).body;
      expect(data.truncated).toBe(true);
      expect(data.fields).toHaveLength(GRAPH_DATASET_LIMITS.fields);
    });

    it('answers 404 DATASET_NOT_FOUND for an unknown dataset', async () => {
      rows.dataset = [];
      const get = await viewerGet();
      const response = await get('datasets/nope', 404);
      expect(response.body.code).toBe('DATASET_NOT_FOUND');
      expect(runs.map((r) => r.statement)).toEqual(['dataset']);
    });

    it('decodes the name in the path, also one over 100 characters', async () => {
      const get = await viewerGet();
      for (const name of ['sales/order lines?', 'x'.repeat(300)]) {
        runs = [];
        await get(`datasets/${encodeURIComponent(name)}`);
        expect(runs[0].params).toMatchObject({ ontologyId, name });
      }
      // The test app copies this option of the real server.
      expect(readFileSync(join(__dirname, '../src/main.ts'), 'utf8')).toContain('maxParamLength: 1024');
    });
  });

  describe('a graph built before #674, whose Dataset nodes hold the query', () => {
    const MARKER = 'zz_marker_7f3';
    const QUERY = `SELECT c.id -- ${MARKER}\nFROM sales.customers_raw c WHERE c.note <> '${MARKER}'`;
    // As the query was written then: the text as `source` and inside the YAML.
    const legacy = (name: string) =>
      props(name, { source: QUERY, yaml: `name: ${name}\nsource: ${JSON.stringify(QUERY)}\nfields:\n  - name: id\n` });

    it('GET /graph/datasets/:name gives no query, of the dataset itself', async () => {
      rows.dataset = [{ id: id(10), props: legacy('orders') }];
      const get = await viewerGet();
      const { data } = (await get('datasets/orders')).body;
      expect(JSON.stringify(data)).not.toContain(MARKER);
      expect(data.dataset.properties).toMatchObject({ source: '', sourceKind: 'query', sourceTables: [] });
      expect(data.dataset.properties.yaml).toContain('name: id');
    });

    it('GET /graph/datasets/:name gives no query, of a related dataset', async () => {
      rows.datasetRelationships = [
        { id: 'r1', source: id(10), target: id(9), props: { name: 'orders_customers' }, otherId: id(9), otherProps: legacy('customers') },
      ];
      const get = await viewerGet();
      const { data } = (await get('datasets/orders')).body;
      expect(JSON.stringify(data)).not.toContain(MARKER);
      expect(data.related[0].properties).toMatchObject({ source: '', sourceKind: 'query' });
      expect(data.related[0].properties).not.toHaveProperty('yaml');
    });

    it('the overview and the search read neither the source nor the YAML of a node', () => {
      const { datasets, relationships, searchDatasets, searchMetrics, searchFields } = GRAPH_SLICE_CYPHER;
      for (const cypher of [datasets, relationships, searchDatasets, searchMetrics, searchFields]) {
        expect(cypher).not.toMatch(/\.source\b|\.yaml\b|properties\(|\{\.\*/);
      }
    });
  });

  describe('GET /graph/search', () => {
    const hit = (name: string, extra: Row = {}) => ({ name, label: name, dataset: null, datasets: null, ...extra });

    beforeEach(() => {
      rows.searchDatasets = [hit('order', { dataset: 'order' }), hit('orders', { dataset: 'orders' })];
      rows.searchMetrics = [hit('order_count', { datasets: [{ id: id(10), name: 'orders' }, { id: id(9), name: 'customers' }] })];
      rows.searchFields = [hit('order_id', { dataset: 'orders' })];
    });

    it('lists datasets, then metrics, then fields, keeping the order within a type', async () => {
      const get = await viewerGet();
      const { data } = (await get('search?q=%20%20ORDER%20%20')).body;
      expect(data).toEqual({
        items: [
          { type: 'dataset', name: 'order', label: 'order', dataset: 'order' },
          { type: 'dataset', name: 'orders', label: 'orders', dataset: 'orders' },
          { type: 'metric', name: 'order_count', label: 'order_count', dataset: null, datasets: ['customers', 'orders'] },
          { type: 'field', name: 'order_id', label: 'order_id', dataset: 'orders' },
        ],
        truncated: false,
      });
      // Trimmed and lower-cased; the default limit of 20, one row over.
      expect(runs[0].params).toMatchObject({ ontologyId, q: 'order' });
      expect(runs[0].params.limit.toNumber()).toBe(21);
    });

    it('ranks exact matches, then prefixes, before the other matches', () => {
      for (const statement of [GRAPH_SLICE_CYPHER.searchDatasets, GRAPH_SLICE_CYPHER.searchMetrics, GRAPH_SLICE_CYPHER.searchFields]) {
        expect(statement).toMatch(/name = \$q OR label = \$q THEN 0\s+WHEN name STARTS WITH \$q OR label STARTS WITH \$q THEN 1\s+ELSE 2 END AS rank\s+ORDER BY rank, n\.name/);
      }
    });

    it.each([
      [1, 1, true],
      [2, 2, true],
      [3, 3, true],
      [4, 4, false],
      [50, 4, false],
    ])('limit %i returns %i items, truncated %s', async (limit, count, truncated) => {
      const get = await viewerGet();
      const { data } = (await get(`search?q=order&limit=${limit}`)).body;
      expect(data.items).toHaveLength(count);
      expect(data.truncated).toBe(truncated);
    });

    it('accepts q of 200 characters', async () => {
      const get = await viewerGet();
      await get(`search?q=${'a'.repeat(200)}`);
    });

    it.each([
      ['no q', 'search'],
      ['an empty q', 'search?q='],
      ['a blank q', 'search?q=%20%20%20'],
      ['q over 200 characters', `search?q=${'a'.repeat(201)}`],
      ['a repeated q', 'search?q=a&q=b'],
      ['limit 0', 'search?q=a&limit=0'],
      ['limit 51', 'search?q=a&limit=51'],
      ['a fractional limit', 'search?q=a&limit=1.5'],
      ['a limit that is not a number', 'search?q=a&limit=ten'],
    ])('answers 400 for %s', async (_case, path) => {
      const get = await viewerGet();
      await get(path, 400);
      expect(runs).toEqual([]);
    });

    it('never logs the search text', async () => {
      const spies = (['log', 'warn', 'error', 'debug', 'verbose'] as const).map((level) =>
        jest.spyOn(Logger.prototype, level).mockImplementation(() => undefined),
      );
      try {
        const viewer = await createMockViewerUser(context);
        const other = '/api/ontologies/66666666-6666-4666-8666-666666666666/graph';
        // 200 passes the logging interceptor, 404 the exception filter.
        await request(server()).get(`${base}/search?q=zzsecretzz`).set(authHeader(viewer.accessToken)).expect(200);
        await request(server()).get(`${other}/search?q=zzsecretzz`).set(authHeader(viewer.accessToken)).expect(404);
        const logged = JSON.stringify(spies.flatMap((s) => s.mock.calls));
        expect(logged).toContain('/graph/search?q=[redacted]');
        expect(logged).not.toContain('zzsecretzz');
      } finally {
        spies.forEach((s) => s.mockRestore());
      }
    });
  });

  describe('Cypher', () => {
    const statements = Object.entries(GRAPH_SLICE_CYPHER);

    it.each(statements)('%s filters every labelled node by ontologyId', (_name, cypher) => {
      const nodes = [...cypher.matchAll(/\((\w*):(\w+)\s*(\{[^}]*\})?/g)];
      expect(nodes.length).toBeGreaterThan(0);
      for (const [, variable, , map] of nodes) {
        const inMap = map?.includes('ontologyId: $ontologyId') ?? false;
        const inWhere = variable !== '' && cypher.includes(`${variable}.ontologyId = $ontologyId`);
        expect(inMap || inWhere).toBe(true);
      }
    });

    it.each(statements)('%s has a LIMIT and writes nothing', (_name, cypher) => {
      expect(cypher).toMatch(/\bLIMIT (\$limit|1)\b/);
      expect(cypher).not.toMatch(/\b(CREATE|MERGE|SET|DELETE|DETACH|REMOVE|DROP|FOREACH|LOAD)\b/i);
      // Subqueries only: no procedure call.
      expect(cypher).not.toMatch(/\bCALL\s+[a-z]/i);
    });

    it('is run only from those statements, each with the ontology of the request', async () => {
      rows.totals = [{ datasets: int(1), fields: int(1), relationships: int(1), metrics: int(1) }];
      const get = await viewerGet();
      for (const p of paths) await get(p);
      expect(runs.length).toBeGreaterThan(3);
      for (const r of runs) expect(r.params.ontologyId).toBe(ontologyId);
    });
  });
});
