import { FINDING_CATALOGUE } from '../doctor.types';
import { GRAPH_CHECK_SKIPPED, GraphCheckInput, expectedPhysicalCounts, runGraphChecks } from '../checks/graph-checks';
import type { GraphCountResult } from '../graph-count-reader.service';
import { setDatasetQuery } from '../../../semantic-models/sources/dataset-source';
import { buildGraphPayload, graphPayloadCounts } from '../../utils/graph-payload.util';
import { dataset, doctorFixture, plainField } from './doctor-fixture';
import { ONE_SOURCE } from './fake-warehouse';

const PHYSICAL = expectedPhysicalCounts(doctorFixture().model)!;
const BUSINESS = { Concept: 3, ConceptRelationship: 2 };
/** Every physical node and relationship of the fixture: 25 nodes and 24 relationships. */
const PHYSICAL_TOTAL = 49;

type Counts = Record<string, number>;

function reachable(physical: Counts = {}, business: Counts = {}): GraphCountResult {
  return {
    reachable: true,
    physical: { ...PHYSICAL, ...physical },
    business: { ...BUSINESS, ...business },
  };
}

function input(over: Partial<GraphCheckInput> = {}): GraphCheckInput {
  return {
    expected: { physical: PHYSICAL, business: BUSINESS },
    actual: reachable(),
    outOfDate: false,
    projectionStale: false,
    ...over,
  };
}

describe('expectedPhysicalCounts', () => {
  it('is what the payload of the stored model holds', () => {
    expect(PHYSICAL).toMatchObject({ Dataset: 5, Field: 17, Metric: 2, OntologyMeta: 1 });
  });

  it.each([
    ['null', null],
    ['an empty object', {}],
    ['a model without datasets', { semantic_model: [{ name: 'm', datasets: [] }] }],
  ])('is null for %s', (_label, model) => {
    expect(expectedPhysicalCounts(model)).toBeNull();
  });
});

describe('runGraphChecks', () => {
  it('has nothing to say about a graph in sync', () => {
    expect(runGraphChecks(input())).toEqual({ findings: [] });
  });

  it('reports a missing node with its label and both counts', () => {
    const result = runGraphChecks(input({ actual: reachable({ Field: 16 }) }));

    expect(result.note).toBeUndefined();
    expect(result.findings).toEqual([
      expect.objectContaining({
        code: 'graph_out_of_sync',
        severity: 'degraded',
        layer: 'business_ontology',
        concepts: [],
        subject: { kind: 'ontology', key: 'graph:physical' },
        evidence: {
          part: 'physical',
          expected: PHYSICAL_TOTAL,
          actual: PHYSICAL_TOTAL - 1,
          labels: ['Field'],
          Field_expected: 17,
          Field_actual: 16,
        },
      }),
    ]);
  });

  it('reports a missing relationship by its type', () => {
    const result = runGraphChecks(input({ actual: reachable({ RELATES_TO: 3 }) }));

    expect(result.findings).toHaveLength(1);
    expect(result.findings[0].evidence).toMatchObject({
      labels: ['RELATES_TO'],
      RELATES_TO_expected: 4,
      RELATES_TO_actual: 3,
    });
  });

  it('reports an extra node', () => {
    const result = runGraphChecks(input({ actual: reachable({ Dataset: 6 }) }));

    expect(result.findings[0].evidence).toMatchObject({ labels: ['Dataset'], Dataset_expected: 5, Dataset_actual: 6 });
  });

  it('puts every differing label of a part in one finding, with the totals', () => {
    const result = runGraphChecks(input({ actual: reachable({ Field: 16, HAS_FIELD: 16 }) }));

    expect(result.findings).toHaveLength(1);
    expect(result.findings[0].evidence).toMatchObject({
      labels: ['Field', 'HAS_FIELD'],
      expected: PHYSICAL_TOTAL,
      actual: PHYSICAL_TOTAL - 2,
    });
  });

  it('counts a label the reader did not return as 0', () => {
    const actual = reachable() as Extract<GraphCountResult, { reachable: true }>;
    delete actual.physical.Metric;

    expect(runGraphChecks(input({ actual })).findings[0].evidence).toMatchObject({ Metric_expected: 2, Metric_actual: 0 });
  });

  it('reports the physical and the business part apart', () => {
    const result = runGraphChecks(input({ actual: reachable({ Field: 16 }, { Concept: 2 }) }));

    expect(result.findings.map((f) => f.subject.key)).toEqual(['graph:physical', 'graph:business']);
    expect(result.findings[1].evidence).toMatchObject({ part: 'business', expected: 5, actual: 4, labels: ['Concept'] });
  });

  it('reports a missing concept relationship node', () => {
    const result = runGraphChecks(input({ actual: reachable({}, { ConceptRelationship: 1 }) }));

    expect(result.findings[0].evidence).toMatchObject({
      part: 'business',
      labels: ['ConceptRelationship'],
      ConceptRelationship_expected: 2,
      ConceptRelationship_actual: 1,
    });
  });

  describe('an ontology without concepts', () => {
    const expected = { physical: PHYSICAL, business: { Concept: 0, ConceptRelationship: 0 } };

    it('is in sync with no concept nodes', () => {
      expect(runGraphChecks(input({ expected, actual: reachable({}, { Concept: 0, ConceptRelationship: 0 }) })).findings).toEqual([]);
    });

    it('is out of sync with concept nodes left behind', () => {
      const result = runGraphChecks(input({ expected, actual: reachable({}, { Concept: 2, ConceptRelationship: 0 }) }));

      expect(result.findings[0].evidence).toMatchObject({ part: 'business', Concept_expected: 0, Concept_actual: 2 });
    });
  });

  it.each([
    ['unread', null],
    ['unreachable', { reachable: false, reason: 'unavailable' } as GraphCountResult],
    ['differing', reachable({ Field: 0 }, { Concept: 0 })],
  ])('skips an out-of-date ontology with a note, whatever the graph is (%s)', (_label, actual) => {
    expect(runGraphChecks(input({ actual, outOfDate: true }))).toEqual({ findings: [], note: GRAPH_CHECK_SKIPPED });
  });

  it('skips only the business part of a stale projection', () => {
    const result = runGraphChecks(
      input({ actual: reachable({ Field: 16 }, { Concept: 0 }), projectionStale: true }),
    );

    expect(result.note).toBe(GRAPH_CHECK_SKIPPED);
    expect(result.findings.map((f) => f.subject.key)).toEqual(['graph:physical']);
  });

  it.each(['timeout', 'unavailable', 'access_denied', 'query_failed'] as const)(
    'is inconclusive when the graph cannot be read (%s)',
    (reason) => {
      const result = runGraphChecks(input({ actual: { reachable: false, reason } }));

      expect(result.findings).toEqual([
        expect.objectContaining({ code: 'graph_unreachable', severity: 'inconclusive', evidence: { reason } }),
      ]);
    },
  );

  it('is inconclusive, never in sync, when the graph was not read', () => {
    expect(runGraphChecks(input({ actual: null })).findings[0]).toMatchObject({
      code: 'graph_unreachable',
      severity: 'inconclusive',
      evidence: { reason: 'not_read' },
    });
  });

  it('is inconclusive about the physical part of an unreadable model, and still compares the concepts', () => {
    const result = runGraphChecks(
      input({ expected: { physical: null, business: BUSINESS }, actual: reachable({}, { Concept: 2 }) }),
    );

    expect(result.findings).toEqual([
      expect.objectContaining({
        severity: 'inconclusive',
        evidence: { part: 'physical', reason: 'model_unreadable' },
      }),
      expect.objectContaining({ severity: 'degraded' }),
    ]);
  });

  it('raises codes that are in the catalogue with their default severity', () => {
    const findings = [
      ...runGraphChecks(input({ actual: reachable({ Field: 0 }) })).findings,
      ...runGraphChecks(input({ actual: null })).findings,
    ];

    for (const f of findings) {
      expect(FINDING_CATALOGUE[f.code]).toMatchObject({ layer: f.layer, defaultSeverity: f.severity, tier: 'quick' });
    }
  });
});

describe('a dataset from a query in the graph (#675)', () => {
  it('counts as the graph writer counts it: the source kind of a dataset changes no count, so nothing is reported twice', () => {
    const { model } = doctorFixture((i) => {
      const view: any = dataset('top_customers', 'placeholder', [plainField('customer_id', 'customer_id', 'integer'), plainField('total', 'total', 'numeric')], { primary_key: ['customer_id'] });
      setDatasetQuery(view, 'SELECT customer_id, SUM(amount) AS total FROM sales.orders GROUP BY customer_id', ['main']);
      i.model.semantic_model[0].datasets.push(view);
    });
    // The writer builds the payload with the sources of the model (`sourceKind`, `sourceTables` on the node); the check counts labels only
    const written = buildGraphPayload(model, ONE_SOURCE);
    expect(written.datasetNodes.find((d) => d.name === 'top_customers')).toMatchObject({ sourceKind: 'query' });
    const expected = expectedPhysicalCounts(model)!;
    expect(expected).toEqual(graphPayloadCounts(written));
    expect(expected.Dataset).toBe(PHYSICAL.Dataset + 1);
    expect(runGraphChecks(input({ expected: { physical: expected, business: BUSINESS }, actual: { reachable: true, physical: graphPayloadCounts(written), business: BUSINESS } }))).toEqual({ findings: [] });
  });
});
