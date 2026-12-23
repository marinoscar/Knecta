import { datasetIn, doctorFixture, metric, plainField, relationship } from '../doctor/__tests__/doctor-fixture';
import { buildGraphPayload, graphPayloadCounts } from './graph-payload.util';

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
