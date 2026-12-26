/** The numbered steps of a treatment (OD.9), for every action and every code. */
import { describe, it, expect } from 'vitest';
import type { DoctorAffects, DoctorFinding, DoctorFindingCode, TreatmentAction, TreatmentOption } from '../../../../services/ontologyDoctor';
import { DOCTOR_FINDING_CODES } from '../../../../services/ontologyDoctor';
import { afterOptionsText, treatmentSteps } from '../../../../components/ontologies/doctor/treatmentSteps';
import { treatmentText } from '../../../../components/ontologies/doctor/findingText';
import { finding, noAffects, LAYER_OF } from './fixtures';

const rel = (...keys: string[]): DoctorAffects => ({ ...noAffects(), relationships: keys.map((key) => ({ kind: 'relationship', key, name: key })) });
const queries = (n: number): DoctorAffects => ({ ...noAffects(), verifiedQueries: Array.from({ length: n }, (_, i) => ({ kind: 'verified_query', key: `q-${i}`, name: `q-${i}` })) });

const treat = (action: TreatmentAction, over: Partial<DoctorFinding> = {}, params: TreatmentOption['params'] = {}) =>
  finding({ subject: { kind: 'column', key: 'orders.amt', dataset: 'orders', field: 'amt' }, affects: noAffects(), treatment: { action, params, alternatives: [] }, ...over });

const ids = (f: DoctorFinding) => treatmentSteps(f).map((s) => s.id);

// One row per action.
const STEPS: Record<TreatmentAction, { title: string | null; rest: string[] }> = {
  remap_field: { title: 'Point the field amt at amount', rest: ['rebuild', 'confirm'] },
  remove_field: { title: 'Remove the field amt', rest: ['rebuild', 'confirm'] },
  remove_dataset: { title: 'Remove the dataset orders', rest: ['rebuild', 'confirm'] },
  edit_field: { title: 'Correct the field amt', rest: ['rebuild', 'confirm'] },
  edit_metric: { title: 'Correct the metric net', rest: ['rebuild', 'confirm'] },
  edit_model: { title: 'Correct the semantic model', rest: ['rebuild', 'confirm'] },
  regenerate_datasets: { title: 'Regenerate the dataset orders', rest: ['rebuild', 'confirm'] },
  add_tables: { title: 'Add the new table', rest: ['rebuild', 'confirm'] },
  review_relationship: { title: 'Review the relationship o_to_c', rest: ['confirm'] },
  rebuild_ontology: { title: 'Rebuild the ontology', rest: ['confirm'] },
  open_concept_mapping: { title: 'Map the concept Order to other data', rest: ['confirm'] },
  edit_verified_query: { title: 'Correct the verified query', rest: ['confirm'] },
  revalidate_verified_query: { title: 'Validate the verified query again', rest: ['confirm'] },
  refresh_value_index: { title: 'Refresh the stored values', rest: ['confirm'] },
  grant_read_access: { title: 'Ask for read access', rest: ['confirm'] },
  change_query_input: { title: 'What to do', rest: ['confirm'] },
  test_connection: { title: 'Test the connection', rest: ['confirm'] },
  open_model_validation: { title: 'Validate the semantic model', rest: ['rebuild', 'confirm'] },
  rerun_checkup: { title: 'Run the check-up again', rest: [] },
  none: { title: null, rest: [] },
};

const PARAMS: Partial<Record<TreatmentAction, TreatmentOption['params']>> = {
  remap_field: { field: 'amt', toColumn: 'amount' },
  remove_field: { field: 'amt' },
  edit_field: { field: 'amt' },
  edit_metric: { metric: 'orders::net' },
  add_tables: { tables: ['public.a'] },
  review_relationship: { relationship: 'o_to_c' },
  open_concept_mapping: { concept: 'Order' },
};

describe('treatmentSteps: per action', () => {
  it.each(Object.entries(STEPS) as [TreatmentAction, (typeof STEPS)[TreatmentAction]][])('%s', (action, expected) => {
    const steps = treatmentSteps(treat(action, {}, PARAMS[action] ?? {}));
    if (expected.title === null) return expect(steps).toEqual([]);
    expect(steps.map((s) => s.id)).toEqual(['treat', ...expected.rest]);
    expect(steps[0].title).toBe(expected.title);
    expect(steps[0].option).toEqual({ action, params: PARAMS[action] ?? {} });
    if (expected.rest.includes('confirm')) expect(steps.at(-1)!.option).toEqual({ action: 'rerun_checkup', params: {} });
    expect(JSON.stringify(steps)).not.toMatch(/undefined|NaN|\[object/);
  });

  it.each(['remap_field', 'regenerate_datasets'] as TreatmentAction[])('%s proves the affected relationships before the rebuild', (action) => {
    const one = treatmentSteps(treat(action, { affects: rel('o_to_c') }));
    expect(one.map((s) => s.id)).toEqual(['treat', 'prove', 'rebuild', 'confirm']);
    expect(one[1]).toMatchObject({ title: 'Prove the relationship again', option: { action: 'review_relationship', params: { relationship: 'o_to_c' } } });
    expect(one[1].body).toContain('o_to_c');
    const two = treatmentSteps(treat(action, { affects: rel('a', 'b') }));
    expect(two[1]).toMatchObject({ title: 'Prove the 2 relationships again', option: { action: 'review_relationship', params: {} } });
  });

  it.each(['remove_field', 'remove_dataset', 'edit_model'] as TreatmentAction[])('%s does not ask for a proof of a relationship it breaks', (action) => {
    expect(ids(treat(action, { affects: rel('o_to_c') }))).toEqual(['treat', 'rebuild', 'confirm']);
  });

  it('warns that the rebuild disables failing verified queries', () => {
    const body = (n: number) => treatmentSteps(treat('remap_field', { affects: queries(n) })).find((s) => s.id === 'rebuild')!.body;
    expect(body(0)).toBe('Brings the graph up to date with the model.');
    expect(body(1)).toContain('disables any that fail, so correct the SQL of the affected one first.');
    expect(body(3)).toContain('the 3 affected ones first.');
  });

  it('says what still depends on a field to remove', () => {
    const body = (params: TreatmentOption['params']) => treatmentSteps(treat('remove_field', {}, params))[0].body;
    expect(body({ field: 'a' })).toBe('Or change the column behind it.');
    expect(body({ fields: ['a', 'b'], dependents: '2' })).toBe('Or change the column behind them. 2 elements depend on it: change them first.');
    expect(body({ dependents: '1' })).toContain('1 element depends on it: change it first.');
  });

  it('asks to replace <role> only when the statement holds it', () => {
    const body = (statement: string) => treatmentSteps(treat('grant_read_access', {}, { statement }))[0].body;
    expect(body('GRANT SELECT ON t TO <role>;')).toContain('Replace <role> with the role Knecta uses.');
    const filled = body('GRANT SELECT ON t TO knecta_reader;');
    expect(filled).not.toContain('<role>');
    expect(filled).not.toContain('knecta_reader');
    expect(filled).toContain('Knecta never runs it.');
  });

  it('says that a removed table stays open while its dataset is in the model, when only the concept is remapped', () => {
    const confirm = (f: DoctorFinding) => treatmentSteps(f).at(-1)!.body;
    const table = { code: 'table_removed' as const, subject: { kind: 'table' as const, key: 'public.orders', dataset: 'orders' } };
    expect(confirm(treat('open_concept_mapping', table))).toContain('It stays open while the dataset orders is in the model');
    expect(confirm(treat('remove_dataset', table))).not.toContain('stays open');
  });
});

describe('treatmentSteps: per code', () => {
  const FULL: DoctorFindingCode[] = [
    'relationship_proof_failed',
    'relationship_orphan_rows',
    'relationship_proof_inconclusive',
    'metric_dry_run_failed',
    'metric_dry_run_inconclusive',
    'metric_null_for_groups',
    'verified_query_dry_run_failed',
    'verified_query_dry_run_inconclusive',
    'query_key_not_unique',
    'query_key_inconclusive',
    'examination_incomplete',
  ];

  it.each(DOCTOR_FINDING_CODES)('%s is confirmed by the kind of check-up that tests it', (code) => {
    const full = FULL.includes(code);
    const steps = treatmentSteps(treat('rebuild_ontology', { code, layer: LAYER_OF[code] }));
    expect(steps.at(-1)!.title).toBe(full ? 'Run a full examination to confirm' : 'Run a check-up to confirm');
    const [again, ...rest] = treatmentSteps(treat('rerun_checkup', { code, layer: LAYER_OF[code] }));
    expect(rest).toEqual([]);
    expect(again.title).toBe(full ? 'Run the full examination again' : 'Run the check-up again');
    if (full) expect(again.body).toBe('Only a full examination tests this again. It runs read-only queries on your warehouse.');
  });
});

describe('treatmentSteps: a stored check without a result', () => {
  const first = (code: DoctorFindingCode, reason: string) => {
    const metric = code === 'metric_check_inconclusive';
    const f = finding({
      code,
      severity: 'inconclusive',
      subject: metric ? { kind: 'metric', key: 'orders::net' } : { kind: 'relationship', key: 'o_to_c' },
      evidence: { reason },
      treatment: { action: metric ? 'edit_metric' : 'review_relationship', params: {}, alternatives: [] },
    });
    expect(ids(f)).toEqual(metric ? ['treat', 'rebuild', 'confirm'] : ['treat', 'confirm']);
    return treatmentSteps(f)[0];
  };

  it('offers another check only when it can end differently', () => {
    expect(first('relationship_check_inconclusive', 'timeout')).toMatchObject({ title: 'Review the relationship o_to_c', body: expect.stringMatching(/^Run its proof again/) });
    for (const reason of ['no_rows', 'target_not_unique', 'no_decoy_columns']) {
      expect(first('relationship_check_inconclusive', reason).body).toMatch(/^Its proof gives the same result until/);
    }
    expect(first('metric_check_inconclusive', 'dry_run_error')).toMatchObject({ title: 'Check the metric net again', body: 'Check it again on its screen, or correct its formula.' });
    expect(first('metric_check_inconclusive', 'dry_run_not_built').body).toMatch(/gives the same result until its formula/);
    expect(first('metric_check_inconclusive', 'dry_run_disabled').body).toMatch(/switches the dry run on\. A full examination tests it either way/);
  });
});

describe('treatmentSteps: a metric that is empty for some groups (#883)', () => {
  const f = finding({
    code: 'metric_null_for_groups',
    severity: 'info',
    subject: { kind: 'metric', key: 'orders::net' },
    evidence: { dimension: 'orders.region', groups: 12, emptyGroups: 3 },
    treatment: { action: 'edit_metric', params: { metric: 'orders::net' }, alternatives: [] },
  });

  it('is a decision, not a fault: a formula to change only when 0 is right', () => {
    const [first, ...rest] = treatmentSteps(f);
    expect(first.title).toBe('Decide what the metric net shows for an empty group');
    expect(first.body).toBe(`${treatmentText(f.treatment, f)} The next steps are only for a changed formula.`);
    expect(first.option).toEqual({ action: 'edit_metric', params: { metric: 'orders::net' } });
    expect(rest.map((s) => s.title)).toEqual(['Rebuild the ontology', 'Run a full examination to confirm']);
  });
});

describe('afterOptionsText', () => {
  const options = (...actions: TreatmentAction[]) =>
    finding({ treatment: { action: 'open_concept_mapping', params: {}, alternatives: actions.map((action) => ({ action, params: {} })) } });

  it('speaks only when another option changes the model', () => {
    expect(afterOptionsText(options('rerun_checkup', 'open_concept_mapping'))).toBeNull();
    expect(afterOptionsText(options())).toBeNull();
    expect(afterOptionsText(options('rerun_checkup', 'remove_dataset'))).toBe('After another option, also rebuild the ontology and run a check-up.');
  });
});

const relationship = { kind: 'relationship' as const, key: 'orders_to_customers' };
const rerun = { action: 'rerun_checkup' as const, params: {}, alternatives: [] };

describe('treatmentSteps after a full examination', () => {
  it('asks for a full examination to confirm', () => {
    const steps = treatmentSteps(
      finding({ code: 'relationship_orphan_rows', subject: relationship, treatment: { action: 'review_relationship', params: {}, alternatives: [] } }),
    );
    expect(steps.at(-1)).toMatchObject({ id: 'confirm', title: 'Run a full examination to confirm', body: expect.stringContaining('read-only queries on your warehouse') });
  });

  it('is one step, the full examination again, for what could not be checked', () => {
    const f = finding({ code: 'examination_incomplete', severity: 'inconclusive', subject: { kind: 'ontology', key: 'examination:semantic_model:over_limit' }, treatment: rerun });
    expect(treatmentSteps(f)).toEqual([expect.objectContaining({ title: 'Run the full examination again', body: expect.stringContaining('Only a full examination') })]);
    expect(treatmentText(rerun, f)).toBe('Run the full examination again.');
  });

  it.each(['no_decoy_columns', 'dense_integer_keys'])('is a check by hand when another examination would end the same way: %s', (reason) => {
    const f = finding({ code: 'relationship_proof_inconclusive', severity: 'inconclusive', subject: relationship, evidence: { reason }, treatment: rerun });
    expect(treatmentSteps(f)).toEqual([expect.objectContaining({ title: 'What to do', body: treatmentText(rerun, f) })]);
    expect(treatmentText(rerun, f)).toMatch(/gives the same result.*Check by hand/);
  });

  it('is still a quick check-up for a finding a quick one tests', () => {
    const f = finding({ code: 'table_unreadable', treatment: rerun });
    expect(treatmentSteps(f)).toEqual([expect.objectContaining({ title: 'Run the check-up again' })]);
    expect(treatmentText(rerun, f)).toBe('Run the check-up again.');
  });
});

describe('a model with several connections (#648)', () => {
  it('names the connection to test, and the dataset whose connection is missing', () => {
    const test = { action: 'test_connection' as const, params: {}, alternatives: [] };
    expect(treatmentSteps(finding({ code: 'connection_unavailable', treatment: test }))[0].title).toBe('Test the connection');
    expect(treatmentSteps(finding({ code: 'connection_unavailable', treatment: test, evidence: { sourceKey: 'billing' } }))[0].title).toBe('Test the connection billing');
    expect(treatmentSteps(finding({ code: 'connection_unavailable', treatment: test, evidence: { sourceKey: 'billing' } }), 'Billing lake')[0].title).toBe('Test the connection Billing lake');
    const [state] = treatmentSteps(
      finding({ code: 'table_unreadable', evidence: { reason: 'source_unresolved' }, treatment: { action: 'edit_model', params: { dataset: 'invoices' }, alternatives: [] } }),
    );
    expect(state.title).toBe('State the connection of the dataset invoices');
    expect(state.body).not.toMatch(/relationship/);
  });

  it('does not send a reader to check a metric over several connections again', () => {
    const [step] = treatmentSteps(
      finding({ code: 'metric_check_inconclusive', evidence: { reason: 'cross_source_metric' }, treatment: { action: 'edit_metric', params: { metric: 'net' }, alternatives: [] } }),
    );
    expect(step.body).toMatch(/gives the same result every time/);
  });
});
