/** Unit tests of the treatment of every finding (OD.7, #575). */
import { readFileSync } from 'fs';
import { join } from 'path';
import { buildDependencyIndex, type DependencyInput } from '../dependency-index';
import {
  doctorSubject,
  emptyAffects,
  FINDING_CATALOGUE,
  type DoctorEvidence,
  type DoctorFindingCode,
  type DoctorSubject,
  type RawFinding,
  type Treatment,
} from '../doctor.types';
import type { GrantConnection } from '../grant-statements';
import { buildTreatment, withGrantRole, type TreatmentContext } from '../treatments';
import { computedField, datasetIn, doctorFixture, plainField } from './doctor-fixture';

const contextOf = (vary?: (input: DependencyInput) => void, dbType = 'postgresql'): TreatmentContext => ({
  index: buildDependencyIndex(doctorFixture(vary)),
  connection: { dbType },
});

function finding(code: DoctorFindingCode, subject: DoctorSubject, evidence: DoctorEvidence = {}): RawFinding {
  const { layer, defaultSeverity } = FINDING_CATALOGUE[code];
  return { code, severity: defaultSeverity, layer, subject, concepts: [], affects: emptyAffects(), evidence };
}

const of = (action: Treatment['action'], params: Treatment['params'] = {}, alternatives: Treatment['alternatives'] = []): Treatment => ({
  action,
  params,
  alternatives,
});

const regionColumn = doctorSubject.column('customers', 'region_code', 'warehouse.crm.customers');
/** customers.region_code: 1 relationship, 2 metrics, 1 concept, 2 verified queries. */
const REGION = { dataset: 'customers', field: 'region_code', dependents: '6' };
const ORDERS_SOURCE = 'warehouse.sales.orders';
const relationship = doctorSubject.relationship('orders_to_customers');
const metric = doctorSubject.metric('Revenue by region');
const query = doctorSubject.verifiedQuery('q1');
const QUERY_DATASET = doctorSubject.dataset('orders');

/** A `Record`, so a new code without a case fails typecheck as well as the test below. */
const CASES: Record<DoctorFindingCode, [RawFinding, Treatment]> = {
  table_removed: [
    finding('table_removed', doctorSubject.table(ORDERS_SOURCE, 'orders'), { datasets: ['orders'] }),
    of('open_concept_mapping', { concept: 'Order' }, [{ action: 'remove_dataset', params: { dataset: 'orders' } }]),
  ],
  column_removed: [
    finding('column_removed', regionColumn, { renameCandidates: ['region_id'] }),
    of('remap_field', { ...REGION, toColumn: 'region_id' }, [{ action: 'remove_field', params: REGION }]),
  ],
  column_type_changed: [
    finding('column_type_changed', doctorSubject.column('orders', 'amount'), { fields: ['amount'] }),
    of('regenerate_datasets', { datasets: ['orders'] }),
  ],
  table_unreadable: [
    finding('table_unreadable', doctorSubject.table(ORDERS_SOURCE, 'orders'), { reason: 'discovery_failed', datasets: ['orders'] }),
    of('rerun_checkup'),
  ],
  catalog_unsupported_engine: [finding('catalog_unsupported_engine', doctorSubject.ontology()), of('none')],
  connection_unavailable: [finding('connection_unavailable', doctorSubject.ontology()), of('test_connection')],
  new_table: [
    finding('new_table', doctorSubject.table('sales.*'), { count: 2, tables: ['sales.returns', 'sales.targets'] }),
    of('add_tables', { tables: ['sales.returns', 'sales.targets'] }),
  ],
  new_column: [
    finding('new_column', doctorSubject.dataset('orders'), { count: 1, columns: ['channel'] }),
    of('regenerate_datasets', { datasets: ['orders'] }),
  ],
  model_schema_invalid: [finding('model_schema_invalid', doctorSubject.ontology()), of('open_model_validation')],
  model_rule_broken: [finding('model_rule_broken', relationship), of('edit_model', { relationship: 'orders_to_customers' })],
  metric_unresolved: [finding('metric_unresolved', metric), of('edit_metric', { metric: 'Revenue by region' })],
  computed_field_unresolved: [
    finding('computed_field_unresolved', doctorSubject.field('orders', 'net')),
    of('edit_field', { dataset: 'orders', field: 'net' }),
  ],
  relationship_check_failed: [
    finding('relationship_check_failed', relationship),
    of('review_relationship', { relationship: 'orders_to_customers' }),
  ],
  metric_check_failed: [finding('metric_check_failed', metric), of('edit_metric', { metric: 'Revenue by region' })],
  relationship_check_inconclusive: [
    finding('relationship_check_inconclusive', relationship),
    of('review_relationship', { relationship: 'orders_to_customers' }),
  ],
  metric_check_inconclusive: [finding('metric_check_inconclusive', metric), of('edit_metric', { metric: 'Revenue by region' })],
  ontology_not_ready: [finding('ontology_not_ready', doctorSubject.ontology()), of('rebuild_ontology')],
  ontology_out_of_date: [finding('ontology_out_of_date', doctorSubject.ontology()), of('rebuild_ontology')],
  concept_mapping_broken: [
    finding('concept_mapping_broken', doctorSubject.concept('Order')),
    of('open_concept_mapping', { concept: 'Order' }),
  ],
  projection_stale: [finding('projection_stale', doctorSubject.ontology()), of('rebuild_ontology')],
  value_index_field_failed: [
    finding('value_index_field_failed', doctorSubject.field('sales_regions', 'region_name')),
    of('refresh_value_index'),
  ],
  graph_out_of_sync: [finding('graph_out_of_sync', doctorSubject.ontology()), of('rebuild_ontology')],
  graph_unreachable: [finding('graph_unreachable', doctorSubject.ontology()), of('rerun_checkup')],
  verified_query_will_fail: [finding('verified_query_will_fail', query), of('edit_verified_query', { queryId: 'q1' })],
  verified_query_disabled: [finding('verified_query_disabled', query), of('revalidate_verified_query', { queryId: 'q1' })],
  relationship_proof_failed: [
    finding('relationship_proof_failed', relationship),
    of('review_relationship', { relationship: 'orders_to_customers' }),
  ],
  relationship_orphan_rows: [
    finding('relationship_orphan_rows', relationship),
    of('review_relationship', { relationship: 'orders_to_customers' }),
  ],
  relationship_proof_inconclusive: [finding('relationship_proof_inconclusive', relationship), of('rerun_checkup')],
  metric_dry_run_failed: [finding('metric_dry_run_failed', metric), of('edit_metric', { metric: 'Revenue by region' })],
  metric_dry_run_inconclusive: [finding('metric_dry_run_inconclusive', metric), of('rerun_checkup')],
  metric_null_for_groups: [finding('metric_null_for_groups', metric, { dimension: 'orders.channel', groups: 4, emptyGroups: 1 }), of('edit_metric', { metric: 'Revenue by region' })],
  verified_query_dry_run_failed: [finding('verified_query_dry_run_failed', query), of('edit_verified_query', { queryId: 'q1' })],
  verified_query_dry_run_inconclusive: [finding('verified_query_dry_run_inconclusive', query), of('rerun_checkup')],
  // Datasets from a query (#675): the dataset by name
  query_table_removed: [finding('query_table_removed', QUERY_DATASET, { tables: ['sales.orders'], count: 1 }), of('edit_query', { dataset: 'orders' })],
  query_dry_run_failed: [finding('query_dry_run_failed', QUERY_DATASET, { reason: 'query_fails' }), of('edit_query', { dataset: 'orders' })],
  query_dry_run_inconclusive: [finding('query_dry_run_inconclusive', QUERY_DATASET, { reason: 'timeout' }), of('rerun_checkup')],
  query_not_read_only: [finding('query_not_read_only', QUERY_DATASET, { reason: 'writes_data' }), of('edit_query', { dataset: 'orders' })],
  query_unreadable: [finding('query_unreadable', QUERY_DATASET, { reason: 'not_parsed' }), of('edit_query', { dataset: 'orders' })],
  query_column_missing: [
    finding('query_column_missing', doctorSubject.column('orders', 'amount'), { fields: ['orders.amount'], renameCandidates: ['total'] }),
    of('remap_field', { dataset: 'orders', field: 'amount', toColumn: 'total' }, [{ action: 'edit_query', params: { dataset: 'orders' } }]),
  ],
  query_column_type_changed: [
    finding('query_column_type_changed', doctorSubject.column('orders', 'amount'), { fields: ['orders.amount'] }),
    of('edit_model', { dataset: 'orders', field: 'amount' }, [{ action: 'edit_query', params: { dataset: 'orders' } }]),
  ],
  query_new_column: [finding('query_new_column', QUERY_DATASET, { count: 1, columns: ['total'] }), of('edit_model', { dataset: 'orders' })],
  query_key_not_unique: [
    finding('query_key_not_unique', QUERY_DATASET, { columns: ['order_id'], reason: 'key_not_unique' }),
    of('choose_key', { dataset: 'orders' }, [{ action: 'edit_query', params: { dataset: 'orders' } }]),
  ],
  query_key_inconclusive: [finding('query_key_inconclusive', QUERY_DATASET, { reason: 'timeout' }), of('rerun_checkup')],
  examination_incomplete: [finding('examination_incomplete', doctorSubject.ontology()), of('rerun_checkup')],
};

const CODES = Object.keys(FINDING_CATALOGUE) as DoctorFindingCode[];

describe('buildTreatment: every finding code', () => {
  const ctx = contextOf();

  it('has a case for every code of the catalogue', () => {
    expect(Object.keys(CASES).sort()).toEqual([...CODES].sort());
  });

  it.each(CODES)('%s', (code) => {
    const [raw, expected] = CASES[code];
    expect(raw.code).toBe(code);
    expect(buildTreatment(raw, ctx)).toEqual(expected);
  });
});

describe('column_removed', () => {
  const removed = (evidence: DoctorEvidence) => finding('column_removed', regionColumn, evidence);

  it('proposes the single candidate, with removing the field as the alternative', () => {
    expect(buildTreatment(removed({ renameCandidates: ['region_id'] }), contextOf())).toEqual(
      of('remap_field', { ...REGION, toColumn: 'region_id' }, [{ action: 'remove_field', params: REGION }]),
    );
  });

  it('removes by default with several candidates, one remap alternative each in the order given', () => {
    expect(buildTreatment(removed({ renameCandidates: ['region_id', 'area_code'] }), contextOf())).toEqual(
      of('remove_field', REGION, [
        { action: 'remap_field', params: { ...REGION, toColumn: 'region_id' } },
        { action: 'remap_field', params: { ...REGION, toColumn: 'area_code' } },
      ]),
    );
  });

  it.each<DoctorEvidence>([{}, { renameCandidates: [] }])('removes the field with no candidate (%j)', (evidence) => {
    expect(buildTreatment(removed(evidence), contextOf())).toEqual(of('remove_field', REGION));
  });

  it('leaves out dependents when the field has none', () => {
    const ctx = contextOf((i) => void datasetIn(i, 'customers').fields!.push(plainField('segment')));
    // `name` and `segment` feed no relationship, metric or query; `segment` no concept either
    expect(buildTreatment(finding('column_removed', doctorSubject.column('customers', 'segment')), ctx)).toEqual(
      of('remove_field', { dataset: 'customers', field: 'segment' }),
    );
  });

  it('lists every plain field of the column beside the first', () => {
    const ctx = contextOf((i) => void datasetIn(i, 'customers').fields!.push(plainField('area', 'region_code')));
    const result = buildTreatment(removed({}), ctx);
    expect(result.action).toBe('remove_field');
    expect(result.params.fields).toEqual(['area', 'region_code']);
    expect(result.params.field).toBe('area');
  });

  it('counts a computed field as a dependent of the plain field', () => {
    const ctx = contextOf((i) => void datasetIn(i, 'customers').fields!.push(computedField('zone', 'UPPER(customers.region_code)')));
    expect(buildTreatment(removed({}), ctx)).toEqual(of('remove_field', { ...REGION, dependents: '7' }));
  });

  describe('a column only computed fields read', () => {
    const column = finding('column_removed', doctorSubject.column('orders', 'discount'), { renameCandidates: ['rebate'] });

    it('asks for the computed field to be edited, never remapped', () => {
      const ctx = contextOf((i) => void datasetIn(i, 'orders').fields!.push(computedField('net', 'amount - discount')));
      expect(buildTreatment(column, ctx)).toEqual(of('edit_field', { dataset: 'orders', field: 'net' }));
    });

    it('lists several computed fields', () => {
      const ctx = contextOf((i) => {
        datasetIn(i, 'orders').fields!.push(computedField('net', 'amount - discount'), computedField('has_discount', 'discount > 0'));
      });
      expect(buildTreatment(column, ctx)).toEqual(
        of('edit_field', { dataset: 'orders', field: 'has_discount', fields: ['has_discount', 'net'] }),
      );
    });
  });

  it('edits the model when only a key names the column', () => {
    const ctx = contextOf((i) => void (datasetIn(i, 'orders').unique_keys = [['external_ref']]));
    expect(buildTreatment(finding('column_removed', doctorSubject.column('orders', 'external_ref')), ctx)).toEqual(
      of('edit_model', { dataset: 'orders' }),
    );
  });
});

describe('table_removed', () => {
  const removed = (dataset: string, datasets = [dataset]) =>
    finding('table_removed', doctorSubject.table(`warehouse.sales.${dataset}`, dataset), { datasets });

  it('opens the mapping of the concept, with removing the dataset as the alternative', () => {
    expect(buildTreatment(removed('customers'), contextOf())).toEqual(
      of('open_concept_mapping', { concept: 'Customer' }, [{ action: 'remove_dataset', params: { dataset: 'customers' } }]),
    );
  });

  it('removes a dataset no concept maps to', () => {
    expect(buildTreatment(removed('invoices'), contextOf())).toEqual(of('remove_dataset', { dataset: 'invoices' }));
  });

  it('names every dataset and concept of a table several datasets read', () => {
    expect(buildTreatment(removed('orders', ['customers', 'orders']), contextOf())).toEqual(
      of('open_concept_mapping', { concept: 'Customer', concepts: ['Customer', 'Order'] }, [
        { action: 'remove_dataset', params: { dataset: 'customers', datasets: ['customers', 'orders'] } },
      ]),
    );
  });

  it('falls back to the subject dataset when the evidence lists none', () => {
    const raw = finding('table_removed', doctorSubject.table('warehouse.finance.invoices', 'invoices'));
    expect(buildTreatment(raw, contextOf())).toEqual(of('remove_dataset', { dataset: 'invoices' }));
  });
});

describe('table_unreadable with permission_denied', () => {
  const subject = doctorSubject.table(ORDERS_SOURCE, 'orders');

  it('gives the grant with the placeholder role', () => {
    expect(buildTreatment(finding('table_unreadable', subject, { reason: 'permission_denied' }), contextOf())).toEqual(
      of('grant_read_access', {
        source: ORDERS_SOURCE,
        statement: 'GRANT USAGE ON SCHEMA "sales" TO <role>;\nGRANT SELECT ON "sales"."orders" TO <role>;',
      }),
    );
  });

  it('gives a Snowflake grant for a Snowflake connection', () => {
    const raw = finding('table_unreadable', subject, { reason: 'permission_denied' });
    expect(buildTreatment(raw, contextOf(undefined, 'snowflake')).params.statement).toBe(
      'GRANT SELECT ON TABLE "warehouse"."sales"."orders" TO ROLE <role>;',
    );
  });

  it.each(['columns', 'hiddenColumns'])('grants the hidden columns listed in `%s` of a partial finding', (key) => {
    const raw = finding('table_unreadable', subject, { reason: 'permission_denied', partial: true, [key]: ['amount', 'order_date'] });
    expect(buildTreatment(raw, contextOf()).params).toEqual({
      source: ORDERS_SOURCE,
      statement: 'GRANT SELECT ("amount", "order_date") ON "sales"."orders" TO <role>;',
      hiddenColumns: ['amount', 'order_date'],
    });
  });

  it('does not read `columns` as hidden unless the finding is partial', () => {
    const raw = finding('table_unreadable', subject, { reason: 'permission_denied', columns: ['amount'] });
    expect(buildTreatment(raw, contextOf()).params.hiddenColumns).toBeUndefined();
  });
});

describe('a table that kept a check over a dataset query from running (#676)', () => {
  const dataset = doctorSubject.dataset('customers_360');
  const ABOUT = { sourceKeys: ['sales', 'ops'], tables: ['crm.accounts'], tableSources: ['ops'], sourceKey: 'ops' };
  const ctx: TreatmentContext = { ...contextOf(), dbTypes: new Map([['sales', 'postgresql'], ['ops', 'snowflake']]) };
  const QUERY_CODES = ['query_dry_run_inconclusive', 'query_key_inconclusive'] as const;
  const OTHER_CODES = [
    ['relationship_proof_inconclusive', relationship],
    ['metric_dry_run_inconclusive', metric],
    ['verified_query_dry_run_inconclusive', query],
  ] as const;

  it.each(QUERY_CODES)('%s: a column that cannot be carried over is left out or cast, by name', (code) => {
    const raw = finding(code, dataset, { reason: 'input_type_not_supported', ...ABOUT, columns: ['billing_period'] });
    expect(buildTreatment(raw, ctx)).toEqual(
      of('change_query_input', { reason: 'input_type_not_supported', dataset: 'customers_360', table: 'crm.accounts', sourceKey: 'ops', column: 'billing_period' }),
    );
    // Without the column the table is still named
    expect(buildTreatment(finding(code, dataset, { reason: 'input_type_not_supported', ...ABOUT }), ctx).params).toEqual({
      reason: 'input_type_not_supported',
      dataset: 'customers_360',
      table: 'crm.accounts',
      sourceKey: 'ops',
    });
  });

  it.each(QUERY_CODES)('%s: a table over the row limit is narrowed, and its columns are not named', (code) => {
    const raw = finding(code, dataset, { reason: 'input_too_large', ...ABOUT, columns: ['billing_period'] });
    expect(buildTreatment(raw, ctx)).toEqual(of('change_query_input', { reason: 'input_too_large', dataset: 'customers_360', table: 'crm.accounts', sourceKey: 'ops' }));
  });

  it.each(QUERY_CODES)('%s: a table the login may not read gets the grant of its own engine', (code) => {
    const out = buildTreatment(finding(code, dataset, { reason: 'permission_denied', ...ABOUT }), ctx);
    expect(out).toMatchObject({ action: 'grant_read_access', params: { dataset: 'customers_360', tables: ['crm.accounts'] }, alternatives: [] });
    expect(out.params.statement).toContain('TO ROLE <role>;');
  });

  it.each(QUERY_CODES)('%s: a denied permission that names no table still says what to give, never "run it again"', (code) => {
    expect(buildTreatment(finding(code, dataset, { reason: 'permission_denied' }), ctx)).toEqual(
      of('change_query_input', { reason: 'permission_denied', dataset: 'customers_360' }),
    );
  });

  it.each(OTHER_CODES)('%s: the same treatments when the evidence names the table', (code, subject) => {
    const typed = buildTreatment(finding(code, subject, { reason: 'input_type_not_supported', ...ABOUT, columns: ['billing_period'] }), ctx);
    expect(typed).toEqual(of('change_query_input', { reason: 'input_type_not_supported', table: 'crm.accounts', sourceKey: 'ops', column: 'billing_period' }));
    const large = buildTreatment(finding(code, subject, { reason: 'input_too_large', ...ABOUT, datasets: ['customers_360'] }), ctx);
    expect(large).toEqual(of('change_query_input', { reason: 'input_too_large', dataset: 'customers_360', table: 'crm.accounts', sourceKey: 'ops' }));
    expect(buildTreatment(finding(code, subject, { reason: 'permission_denied', ...ABOUT }), ctx).action).toBe('grant_read_access');
  });

  it.each(OTHER_CODES)('%s: any other reason, and a denied permission that names no table, is examined again', (code, subject) => {
    for (const reason of ['timeout', 'permission_denied', 'query_failed', 'connection_failed']) {
      expect(buildTreatment(finding(code, subject, { reason }), ctx)).toEqual(of('rerun_checkup'));
    }
  });

  it('keeps the other treatments of a query that was not run', () => {
    expect(buildTreatment(finding('query_dry_run_inconclusive', dataset, { reason: 'connection_unavailable', ...ABOUT }), ctx)).toEqual(of('test_connection'));
    expect(buildTreatment(finding('query_dry_run_inconclusive', dataset, { reason: 'source_unresolved' }), ctx)).toEqual(of('edit_query', { dataset: 'customers_360' }));
    for (const code of QUERY_CODES) expect(buildTreatment(finding(code, dataset, { reason: 'timeout', ...ABOUT }), ctx)).toEqual(of('rerun_checkup'));
  });
});

describe('the connection user', () => {
  const connection: GrantConnection = { dbType: 'postgresql', userName: 'mariana_lopez', role: 'ANALISTA_GOMEZ' };
  // A caller that passes the whole connection row, which the type allows
  const ctx: TreatmentContext = { index: buildDependencyIndex(doctorFixture()), connection };
  const denied = finding('table_unreadable', doctorSubject.table(ORDERS_SOURCE, 'orders'), { reason: 'permission_denied' });

  it('never appears in what buildTreatment returns', () => {
    for (const dbType of ['postgresql', 'snowflake']) {
      const context = { ...ctx, connection: { ...connection, dbType } };
      const all = [...CODES.map((c) => CASES[c][0]), denied].map((f) => buildTreatment(f, context));
      expect(JSON.stringify(all)).not.toMatch(/mariana_lopez|ANALISTA_GOMEZ/);
    }
  });

  it('is put in by withGrantRole, without changing the treatment given', () => {
    const stored = buildTreatment(denied, ctx);
    const before = structuredClone(stored);
    const shown = withGrantRole(stored, connection);
    expect(shown.params.statement).toBe(
      'GRANT USAGE ON SCHEMA "sales" TO "mariana_lopez";\nGRANT SELECT ON "sales"."orders" TO "mariana_lopez";',
    );
    expect(shown.alternatives).toEqual([]);
    expect(stored).toEqual(before);
  });

  it('keeps the hidden columns of the statement', () => {
    const raw = finding('table_unreadable', denied.subject, { reason: 'permission_denied', partial: true, columns: ['amount'] });
    expect(withGrantRole(buildTreatment(raw, ctx), connection).params.statement).toBe(
      'GRANT SELECT ("amount") ON "sales"."orders" TO "mariana_lopez";',
    );
  });

  it('keeps the placeholder when the connection stores no name', () => {
    const stored = buildTreatment(denied, ctx);
    expect(withGrantRole(stored, { ...connection, userName: null })).toEqual(stored);
  });

  it('returns any other treatment as it is', () => {
    const other = buildTreatment(CASES.column_removed[0], ctx);
    expect(withGrantRole(other, connection)).toBe(other);
  });
});

describe('purity', () => {
  const freeze = <T>(value: T): T => {
    if (value && typeof value === 'object') Object.values(value).forEach(freeze);
    return Object.freeze(value);
  };

  it.each(CODES)('%s: the same input gives the same output and stays as it was', (code) => {
    const ctx = contextOf();
    const raw = freeze(structuredClone(CASES[code][0]));
    const first = buildTreatment(raw, ctx);
    expect(buildTreatment(raw, ctx)).toEqual(first);
    expect(raw).toEqual(CASES[code][0]);
  });

  it('copies evidence lists into the parameters', () => {
    const raw = finding('new_table', doctorSubject.table('sales.*'), { tables: ['sales.returns'] });
    (buildTreatment(raw, contextOf()).params.tables as string[]).push('sales.other');
    expect(raw.evidence.tables).toEqual(['sales.returns']);
  });

  it.each(['treatments.ts', 'grant-statements.ts'])('%s imports no service, database or network module', (file) => {
    const source = readFileSync(join(__dirname, '..', file), 'utf8');
    const imports = [...source.matchAll(/^import (?!type)[\s\S]*?from '([^']+)';/gm)].map((m) => m[1]);
    expect(imports.filter((i) => !['./doctor.types', './grant-statements', '../../discovery/table-profile-sql', '../../semantic-models/sources/dataset-source'].includes(i))).toEqual([]);
  });
});
