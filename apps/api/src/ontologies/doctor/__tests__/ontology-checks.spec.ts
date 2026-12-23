import { hashSemanticModel } from '../../../semantic-models/utils/semantic-model-hash';
import type { ConceptMapping } from '../../business/business.types';
import { OntologyCheckInput, runOntologyChecks } from '../checks/ontology-checks';
import { buildDependencyIndex } from '../dependency-index';
import { FINDING_CATALOGUE } from '../doctor.types';
import { doctorFixture } from './doctor-fixture';

const mapping = (concept: string, ...expressions: string[]): ConceptMapping => ({
  concept,
  object_mappings: expressions.map((expression) => ({ expression })),
});

/** A healthy, built ontology over the fixture; `vary` changes the input. */
function input(vary: (i: OntologyCheckInput) => void = () => {}): OntologyCheckInput {
  const fixture = doctorFixture();
  const result: OntologyCheckInput = {
    ontology: { status: 'ready', sourceModelHash: hashSemanticModel(fixture.model) },
    model: fixture.model,
    conceptMappings: [
      mapping('Customer', 'customers.customer_id', 'customers.region_code'),
      mapping('Order', 'orders.order_id', 'orders.amount'),
    ],
    projectionStale: false,
    valueIndexStats: [{ dataset: 'sales_regions', field: 'region_name', indexed: true, reasonSkipped: null }],
    index: buildDependencyIndex(fixture),
  };
  vary(result);
  return result;
}

const codes = (i: OntologyCheckInput) => runOntologyChecks(i).findings.map((f) => f.code);

describe('runOntologyChecks', () => {
  it('a healthy ontology has no finding, is ok and counts its mappings', () => {
    expect(runOntologyChecks(input())).toEqual({
      findings: [],
      layer: { layer: 'business_ontology', status: 'ok', checked: 2 },
    });
  });

  describe('ontology_not_ready', () => {
    it('is raised for a failed build, as a breaking finding about the whole ontology', () => {
      const result = runOntologyChecks(input((i) => (i.ontology.status = 'failed')));
      expect(result.findings).toEqual([
        expect.objectContaining({
          code: 'ontology_not_ready',
          severity: 'breaking',
          layer: 'business_ontology',
          subject: { kind: 'ontology', key: 'ontology' },
          concepts: [],
          evidence: {},
        }),
      ]);
      expect(result.layer.status).toBe('issues');
    });

    it('a failed build without a recorded hash adds no build_state_unknown note', () => {
      const result = runOntologyChecks(input((i) => (i.ontology = { status: 'failed', sourceModelHash: null })));
      expect(result.findings.map((f) => f.code)).toEqual(['ontology_not_ready']);
      expect(result.layer.notes).toBeUndefined();
    });
  });

  describe('ontology_out_of_date', () => {
    it('is raised when the model changed after the build', () => {
      const result = runOntologyChecks(input((i) => (i.ontology.sourceModelHash = 'another-hash')));
      expect(result.findings).toEqual([
        expect.objectContaining({ code: 'ontology_out_of_date', severity: 'degraded', subject: { kind: 'ontology', key: 'ontology' } }),
      ]);
    });

    it('is not raised while the ontology is being built: the layer is inconclusive', () => {
      const result = runOntologyChecks(input((i) => (i.ontology = { status: 'creating', sourceModelHash: 'another-hash' })));
      expect(result.findings).toEqual([]);
      expect(result.layer).toMatchObject({ status: 'inconclusive', notes: ['ontology_building'] });
    });

    it('cannot be told without a recorded hash: inconclusive, never healthy', () => {
      const result = runOntologyChecks(input((i) => (i.ontology.sourceModelHash = null)));
      expect(result.findings).toEqual([]);
      expect(result.layer).toMatchObject({ status: 'inconclusive', notes: ['build_state_unknown'] });
    });
  });

  describe('concept_mapping_broken', () => {
    it('names the concept and the dataset the model lacks', () => {
      const result = runOntologyChecks(input((i) => (i.conceptMappings = [mapping('Ghost', 'ghosts.id', 'ghosts.name')])));
      expect(result.findings).toEqual([
        expect.objectContaining({
          code: 'concept_mapping_broken',
          severity: 'breaking',
          subject: { kind: 'concept', key: 'Ghost' },
          concepts: ['Ghost'],
          evidence: { missingDatasets: ['ghosts'], missingFields: [] },
        }),
      ]);
    });

    it('names the missing fields, sorted, one finding per concept', () => {
      const result = runOntologyChecks(
        input((i) => {
          i.conceptMappings = [
            mapping('Order', 'orders.zeta', 'orders.alpha', 'orders.amount', 'nowhere.x'),
            mapping('Customer', 'customers.customer_id'),
          ];
        }),
      );
      expect(result.findings).toHaveLength(1);
      expect(result.findings[0].evidence).toEqual({ missingDatasets: ['nowhere'], missingFields: ['orders.alpha', 'orders.zeta'] });
      expect(result.layer.checked).toBe(2);
    });

    it('looks at link mappings too', () => {
      const result = runOntologyChecks(
        input((i) => {
          i.conceptMappings = [{ concept: 'Order', link_mappings: [{ object_mapping: { expression: 'orders.gone' } }] }];
        }),
      );
      expect(result.findings[0].evidence).toMatchObject({ missingFields: ['orders.gone'] });
    });

    it('compares names without letter case', () => {
      expect(codes(input((i) => (i.conceptMappings = [mapping('Customer', 'Customers.Customer_ID')])))).toEqual([]);
    });

    it('never holds the mapping expression', () => {
      const result = runOntologyChecks(
        input((i) => (i.conceptMappings = [mapping('Ghost', "CASE WHEN ghosts.id = 'SECRET_LITERAL' THEN ghosts.id END")])),
      );
      expect(result.findings).toHaveLength(1);
      expect(JSON.stringify(result)).not.toMatch(/SECRET_LITERAL|CASE WHEN/);
    });

    it.each([
      ['null', null],
      ['a text', 'not a model'],
      ['an object without datasets or semantic_model', { version: '0.1.1' }],
    ])('is not judged when the model is %s: mappings_not_checked, inconclusive', (_name, model) => {
      const result = runOntologyChecks(
        input((i) => {
          i.model = model;
          i.ontology.sourceModelHash = hashSemanticModel(model);
        }),
      );
      expect(result.findings).toEqual([]);
      expect(result.layer).toMatchObject({ status: 'inconclusive', checked: 0, notes: ['mappings_not_checked:2'] });
    });

    it('an unreadable model without mappings needs no note', () => {
      const result = runOntologyChecks(
        input((i) => {
          i.model = null;
          i.ontology.sourceModelHash = hashSemanticModel(null);
          i.conceptMappings = [];
        }),
      );
      expect(result.layer).toEqual({ layer: 'business_ontology', status: 'ok', checked: 0 });
    });
  });

  describe('projection_stale', () => {
    it('is raised from the stale flag', () => {
      const result = runOntologyChecks(input((i) => (i.projectionStale = true)));
      expect(result.findings).toEqual([
        expect.objectContaining({ code: 'projection_stale', severity: 'degraded', subject: { kind: 'ontology', key: 'ontology' } }),
      ]);
    });
  });

  describe('value_index_field_failed', () => {
    it.each(['stats_failed', 'values_failed'])('is an info finding with the field name for %s', (reason) => {
      const result = runOntologyChecks(
        input((i) => (i.valueIndexStats = [{ dataset: 'customers', field: 'region_code', indexed: false, reasonSkipped: reason }])),
      );
      expect(result.findings).toEqual([
        expect.objectContaining({
          code: 'value_index_field_failed',
          severity: 'info',
          subject: { kind: 'field', key: 'customers.region_code', dataset: 'customers', field: 'region_code' },
          concepts: ['Customer'],
          evidence: { reason },
        }),
      ]);
      // info alone leaves the layer ok
      expect(result.layer.status).toBe('ok');
    });

    it.each(['not_text', 'key', 'sensitive', 'deny_pattern', null])('is not raised for a field skipped as %p', (reason) => {
      const i = input((x) => (x.valueIndexStats = [{ dataset: 'customers', field: 'name', indexed: false, reasonSkipped: reason }]));
      expect(codes(i)).toEqual([]);
    });
  });

  it('raises every code at once, each with its catalogue severity, in a stable order', () => {
    const all = input((i) => {
      i.ontology = { status: 'failed', sourceModelHash: 'old' };
      i.projectionStale = true;
      i.conceptMappings = [mapping('Ghost', 'ghosts.id')];
      i.valueIndexStats = [{ dataset: 'customers', field: 'name', indexed: false, reasonSkipped: 'stats_failed' }];
    });
    const { findings } = runOntologyChecks(all);
    expect(findings.map((f) => f.code)).toEqual([
      'concept_mapping_broken',
      'ontology_not_ready',
      'ontology_out_of_date',
      'projection_stale',
      'value_index_field_failed',
    ]);
    for (const f of findings) expect(f.severity).toBe(FINDING_CATALOGUE[f.code].defaultSeverity);
  });

  it('does not change the model or the mappings', () => {
    const i = input((x) => (x.conceptMappings = [mapping('Ghost', 'ghosts.id')]));
    const before = JSON.stringify([i.model, i.conceptMappings]);
    runOntologyChecks(i);
    expect(JSON.stringify([i.model, i.conceptMappings])).toBe(before);
  });
});
