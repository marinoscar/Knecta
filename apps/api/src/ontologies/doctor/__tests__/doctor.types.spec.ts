import {
  DOCTOR_LAYERS,
  doctorSubject,
  emptyAffects,
  FINDING_CATALOGUE,
  type FindingCatalogueEntry,
} from '../doctor.types';

/** Design record, section 6.3, plus the two codes of a run that could not finish. */
const EXPECTED: Record<string, [FindingCatalogueEntry['layer'], FindingCatalogueEntry['defaultSeverity'], FindingCatalogueEntry['tier']]> = {
  table_removed: ['warehouse', 'breaking', 'quick'],
  column_removed: ['warehouse', 'breaking', 'quick'],
  column_type_changed: ['warehouse', 'breaking', 'quick'],
  table_unreadable: ['warehouse', 'inconclusive', 'quick'],
  catalog_unsupported_engine: ['warehouse', 'inconclusive', 'quick'],
  connection_unavailable: ['warehouse', 'inconclusive', 'quick'],
  new_table: ['warehouse', 'info', 'quick'],
  new_column: ['warehouse', 'info', 'quick'],
  model_schema_invalid: ['semantic_model', 'degraded', 'quick'],
  model_rule_broken: ['semantic_model', 'breaking', 'quick'],
  metric_unresolved: ['semantic_model', 'breaking', 'quick'],
  computed_field_unresolved: ['semantic_model', 'breaking', 'quick'],
  relationship_check_failed: ['semantic_model', 'degraded', 'quick'],
  metric_check_failed: ['semantic_model', 'degraded', 'quick'],
  relationship_check_inconclusive: ['semantic_model', 'inconclusive', 'quick'],
  metric_check_inconclusive: ['semantic_model', 'inconclusive', 'quick'],
  ontology_not_ready: ['business_ontology', 'breaking', 'quick'],
  ontology_out_of_date: ['business_ontology', 'degraded', 'quick'],
  concept_mapping_broken: ['business_ontology', 'breaking', 'quick'],
  projection_stale: ['business_ontology', 'degraded', 'quick'],
  value_index_field_failed: ['business_ontology', 'info', 'quick'],
  graph_out_of_sync: ['business_ontology', 'degraded', 'quick'],
  graph_unreachable: ['business_ontology', 'inconclusive', 'quick'],
  verified_query_will_fail: ['verified_queries', 'breaking', 'quick'],
  verified_query_disabled: ['verified_queries', 'info', 'quick'],
  relationship_proof_failed: ['semantic_model', 'degraded', 'full'],
  relationship_orphan_rows: ['semantic_model', 'degraded', 'full'],
  relationship_proof_inconclusive: ['semantic_model', 'inconclusive', 'full'],
  metric_dry_run_failed: ['semantic_model', 'breaking', 'full'],
  metric_dry_run_inconclusive: ['semantic_model', 'inconclusive', 'full'],
  metric_null_for_groups: ['semantic_model', 'info', 'full'],
  verified_query_dry_run_failed: ['verified_queries', 'breaking', 'full'],
  verified_query_dry_run_inconclusive: ['verified_queries', 'inconclusive', 'full'],
  // Datasets from a query (#675)
  query_table_removed: ['warehouse', 'breaking', 'quick'],
  query_dry_run_failed: ['warehouse', 'breaking', 'quick'],
  query_dry_run_inconclusive: ['warehouse', 'inconclusive', 'quick'],
  query_not_read_only: ['semantic_model', 'breaking', 'quick'],
  query_unreadable: ['semantic_model', 'inconclusive', 'quick'],
  query_column_missing: ['semantic_model', 'breaking', 'quick'],
  query_column_type_changed: ['semantic_model', 'degraded', 'quick'],
  query_new_column: ['semantic_model', 'info', 'quick'],
  query_key_not_unique: ['semantic_model', 'degraded', 'full'],
  query_key_inconclusive: ['semantic_model', 'inconclusive', 'full'],
  examination_incomplete: ['semantic_model', 'inconclusive', 'full'],
};

describe('FINDING_CATALOGUE', () => {
  it('holds exactly the expected codes', () => {
    expect(Object.keys(FINDING_CATALOGUE).sort()).toEqual(Object.keys(EXPECTED).sort());
  });

  it.each(Object.entries(EXPECTED))('lists %s with its layer, severity and tier', (code, [layer, defaultSeverity, tier]) => {
    expect(FINDING_CATALOGUE[code as keyof typeof FINDING_CATALOGUE]).toEqual({ layer, defaultSeverity, tier });
    expect(DOCTOR_LAYERS).toContain(layer);
  });

  it('examines the layers in their order', () => {
    expect(DOCTOR_LAYERS).toEqual(['warehouse', 'semantic_model', 'business_ontology', 'verified_queries']);
  });
});

describe('doctorSubject', () => {
  it('builds the stable key of every kind', () => {
    expect(doctorSubject.table('db.crm.customers', 'customers')).toEqual({
      kind: 'table',
      key: 'db.crm.customers',
      source: 'db.crm.customers',
      dataset: 'customers',
    });
    expect(doctorSubject.column('customers', 'region_code')).toEqual({
      kind: 'column',
      key: 'customers.region_code',
      dataset: 'customers',
      field: 'region_code',
    });
    expect(doctorSubject.dataset('customers').key).toBe('customers');
    expect(doctorSubject.field('customers', 'name').key).toBe('customers.name');
    expect(doctorSubject.relationship('r').key).toBe('r');
    expect(doctorSubject.metric('orders::Average').key).toBe('orders::Average');
    expect(doctorSubject.concept('Customer').key).toBe('Customer');
    expect(doctorSubject.verifiedQuery('id-1')).toEqual({ kind: 'verified_query', key: 'id-1' });
    expect(doctorSubject.ontology()).toEqual({ kind: 'ontology', key: 'ontology' });
  });

  it('gives a fresh empty impact each time', () => {
    const first = emptyAffects();
    first.fields.push({ kind: 'field', key: 'a.b', name: 'b' });

    expect(emptyAffects().fields).toEqual([]);
  });
});
