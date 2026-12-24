import { setSourceKey } from '../../semantic-models/sources/dataset-source';
import { datasetIn, doctorFixture, metric, plainField, relationship } from '../doctor/__tests__/doctor-fixture';
import { buildGraphPayload, graphPayloadCounts, graphRows } from './graph-payload.util';

const countsOf = (model: unknown) => graphPayloadCounts(buildGraphPayload(model));

/** The fixture: 5 datasets with 4+4+3+3+3 fields, 4 relationships, 2 metrics over customers+orders and customers. */
const FIXTURE_COUNTS = {
  Dataset: 5,
  Field: 17,
  Metric: 2,
  OntologyMeta: 1,
  HAS_FIELD: 17,
  RELATES_TO: 4,
  USES: 3,
};

describe('graphPayloadCounts', () => {
  it('counts the nodes per label and the relationships per type of a model', () => {
    expect(countsOf(doctorFixture().model)).toEqual(FIXTURE_COUNTS);
  });

  it('does not change the model', () => {
    const model = doctorFixture().model;
    const before = structuredClone(model);

    countsOf(model);

    expect(model).toEqual(before);
  });

  it('counts no relationship whose dataset does not exist', () => {
    const input = doctorFixture((i) => {
      i.model.semantic_model[0].relationships!.push(
        relationship('to_nowhere', 'orders', ['order_id'], 'ghost', ['order_id']),
        relationship('from_nowhere', 'ghost', ['order_id'], 'orders', ['order_id']),
      );
    });

    expect(countsOf(input.model).RELATES_TO).toBe(FIXTURE_COUNTS.RELATES_TO);
  });

  it('counts a metric that resolves to no dataset as a node without USES', () => {
    const input = doctorFixture((i) => {
      i.model.semantic_model[0].metrics!.push(metric('Nothing', 'SUM(ghost.amount)'));
    });

    expect(countsOf(input.model)).toMatchObject({ Metric: 3, USES: FIXTURE_COUNTS.USES });
  });

  it('counts fields and relationships once per dataset when two datasets share a name', () => {
    const input = doctorFixture((i) => {
      const invoices = datasetIn(i, 'invoices');
      i.model.semantic_model[0].datasets.push({ ...invoices, fields: [plainField('note')] });
    });

    // The 3 + 1 fields named after `invoices` each attach to both datasets.
    expect(countsOf(input.model)).toMatchObject({ Dataset: 6, Field: 22, HAS_FIELD: 22, RELATES_TO: 5 });
  });

  it('counts the single metadata node of a model without relationships or metrics', () => {
    const input = doctorFixture((i) => {
      delete i.model.semantic_model[0].relationships;
      delete i.model.semantic_model[0].metrics;
    });

    expect(countsOf(input.model)).toMatchObject({ OntologyMeta: 1, RELATES_TO: 0, Metric: 0, USES: 0 });
  });

  it.each([
    ['no semantic_model', {}],
    ['an empty semantic_model', { semantic_model: [] }],
    ['no datasets', { semantic_model: [{ name: 'm', datasets: [] }] }],
  ])('refuses a model with %s', (_label, model) => {
    expect(() => buildGraphPayload(model)).toThrow();
  });
});

describe('buildGraphPayload and the sources of a model (#648)', () => {
  const source = (key: string, databaseName: string) => ({ key, connectionId: `connection-${key}`, databaseName, dbType: 'postgresql' });
  const MAIN = source('main', 'warehouse');
  const OPS = source('ops', 'ops');

  /** `orders` and `invoices` as they are; `customers` moved to `ops`. */
  function twoSources(over: { stated?: boolean } = {}) {
    const input = doctorFixture((i) => {
      for (const d of i.model.semantic_model[0].datasets) {
        const key = d.name === 'customers' ? 'ops' : 'main';
        if (d.name === 'customers') d.source = 'ops.crm.customers';
        if (over.stated !== false) setSourceKey(d, key);
      }
    });
    return input.model;
  }

  const keysOf = (payload: ReturnType<typeof buildGraphPayload>) => Object.fromEntries(payload.datasetNodes.map((d) => [d.name, d.sourceKey]));
  const crossOf = (payload: ReturnType<typeof buildGraphPayload>) => Object.fromEntries(payload.relationshipEdges.map((r) => [r.name, r.crossSource]));
  /** Everything a payload holds but the two properties of the sources. */
  const withoutSources = (payload: ReturnType<typeof buildGraphPayload>) => ({
    ...payload,
    datasetNodes: payload.datasetNodes.map(({ sourceKey: _k, ...rest }) => rest),
    relationshipEdges: payload.relationshipEdges.map(({ crossSource: _c, ...rest }) => rest),
  });

  it('with one source adds its key and no connection between sources, and changes nothing else', () => {
    const model = doctorFixture().model;
    const payload = buildGraphPayload(model, [MAIN]);

    expect(new Set(payload.datasetNodes.map((d) => d.sourceKey))).toEqual(new Set(['main']));
    expect(new Set(payload.relationshipEdges.map((r) => r.crossSource))).toEqual(new Set([false]));
    expect(withoutSources(payload)).toEqual(withoutSources(buildGraphPayload(model)));
    expect(graphPayloadCounts(payload)).toEqual(FIXTURE_COUNTS);
  });

  it('with several sources says where each dataset is and which relationships connect two', () => {
    const payload = buildGraphPayload(twoSources(), [MAIN, OPS]);

    expect(keysOf(payload)).toMatchObject({ customers: 'ops', orders: 'main', invoices: 'main' });
    expect(crossOf(payload)).toEqual({
      customers_to_sales_regions: true,
      orders_to_customers: true,
      shipments_to_orders: false,
      invoices_to_orders: false,
    });
    expect(graphPayloadCounts(payload)).toEqual(FIXTURE_COUNTS);
  });

  it('tells a source by the database of a dataset that states no key', () => {
    expect(keysOf(buildGraphPayload(twoSources({ stated: false }), [MAIN, OPS]))).toMatchObject({ customers: 'ops', orders: 'main' });
  });

  it('leaves both properties empty, so that none is written, when a source cannot be told', () => {
    const model = twoSources({ stated: false });
    model.semantic_model[0].datasets.find((d) => d.name === 'customers')!.source = 'elsewhere.crm.customers';
    const payload = buildGraphPayload(model, [MAIN, OPS]);

    expect(keysOf(payload).customers).toBeNull();
    expect(crossOf(payload)).toMatchObject({ orders_to_customers: null, invoices_to_orders: false });
  });

  it('without sources has those the document states, and none when it states none', () => {
    expect(keysOf(buildGraphPayload(twoSources()))).toMatchObject({ customers: 'ops', orders: 'main' });
    expect(new Set(Object.values(keysOf(buildGraphPayload(doctorFixture().model))))).toEqual(new Set([null]));
  });

  it('gives the same sources from the generators of graphRows, on every pass', () => {
    const rows = graphRows(twoSources(), [MAIN, OPS]);
    const expected = buildGraphPayload(twoSources(), [MAIN, OPS]);

    expect([...rows.datasets()]).toEqual(expected.datasetNodes);
    expect([...rows.relationships()]).toEqual(expected.relationshipEdges);
    // A second pass starts again
    expect([...rows.datasets()]).toEqual(expected.datasetNodes);
    expect([...rows.relationships()]).toEqual(expected.relationshipEdges);
  });

  it('takes a relationship end from the first of the datasets that share a name', () => {
    const model = twoSources();
    const datasets = model.semantic_model[0].datasets;
    const copy = structuredClone(datasets.find((d) => d.name === 'customers')!);
    setSourceKey(copy, 'main');
    datasets.push(copy);

    const payload = buildGraphPayload(model, [MAIN, OPS]);

    // Each row keeps its own source, and the first one, in `ops`, is the end of the edge
    expect(payload.datasetNodes.filter((d) => d.name === 'customers').map((d) => d.sourceKey)).toEqual(['ops', 'main']);
    expect(crossOf(payload).orders_to_customers).toBe(true);
  });

  it('says nothing about a relationship to a dataset that does not exist', () => {
    const model = twoSources();
    model.semantic_model[0].relationships!.push(
      relationship('to_nowhere', 'orders', ['order_id'], 'ghost', ['order_id']),
      relationship('from_nowhere', 'ghost', ['order_id'], 'orders', ['order_id']),
    );

    expect(crossOf(buildGraphPayload(model, [MAIN, OPS]))).toMatchObject({ to_nowhere: null, from_nowhere: null });
    expect(crossOf(buildGraphPayload(model, [MAIN]))).toMatchObject({ to_nowhere: null, from_nowhere: null });
  });

  it('keeps the source of a dataset as the model writes it', () => {
    const payload = buildGraphPayload(twoSources(), [MAIN, OPS]);
    expect(payload.datasetNodes.find((d) => d.name === 'customers')!.source).toBe('ops.crm.customers');
  });
});
