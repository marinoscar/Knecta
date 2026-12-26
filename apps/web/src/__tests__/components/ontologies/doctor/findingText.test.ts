import { describe, it, expect } from 'vitest';
import {
  DOCTOR_FINDING_CODES,
  DOCTOR_SEVERITIES,
  type DoctorFinding,
  type DoctorFindingCode,
  type DoctorSubject,
  type TreatmentAction,
} from '../../../../services/ontologyDoctor';
import {
  affectsText,
  checkedText,
  countsText,
  findingText,
  joinNames,
  layerNoteText,
  runErrorText,
  subjectName,
  treatmentText,
  verdictText,
} from '../../../../components/ontologies/doctor/findingText';
import { finding, noAffects, run } from './fixtures';

const column: DoctorSubject = { kind: 'column', key: 'orders.amount', dataset: 'orders', field: 'amount' };
const table: DoctorSubject = { kind: 'table', key: 'public.orders', source: 'public.orders', dataset: 'orders' };
const relationship: DoctorSubject = { kind: 'relationship', key: 'orders_to_customers' };
const metric: DoctorSubject = { kind: 'metric', key: 'orders::net_revenue' };
const vq: DoctorSubject = { kind: 'verified_query', key: '7b1c0c9e-1111-2222-3333-444455556666' };
const ontology: DoctorSubject = { kind: 'ontology', key: 'ontology' };
const concept: DoctorSubject = { kind: 'concept', key: 'Customer' };
const field: DoctorSubject = { kind: 'field', key: 'orders.total', dataset: 'orders', field: 'total' };

const queryDataset: DoctorSubject = { kind: 'dataset', key: 'orders', dataset: 'orders' };

// A new finding code without a row here fails typecheck, and the first test below at run time.
const EXPECTED: Record<DoctorFindingCode, { subject: DoctorSubject; title: string }> = {
  table_removed: { subject: table, title: 'Table public.orders was removed' },
  column_removed: { subject: column, title: 'Column orders.amount no longer exists' },
  column_type_changed: { subject: column, title: 'Column orders.amount changed its type' },
  table_unreadable: { subject: table, title: 'Table public.orders could not be read' },
  catalog_unsupported_engine: { subject: ontology, title: 'This type of database cannot be examined' },
  connection_unavailable: { subject: ontology, title: 'The warehouse connection could not be opened' },
  new_table: { subject: table, title: '1 new table found' },
  new_column: { subject: { kind: 'dataset', key: 'orders', dataset: 'orders' }, title: '1 new column in orders' },
  model_schema_invalid: { subject: ontology, title: 'The semantic model does not follow its specification' },
  model_rule_broken: { subject: relationship, title: 'Relationship orders_to_customers breaks a rule of the semantic model' },
  metric_unresolved: { subject: metric, title: 'Metric net_revenue uses something the model does not have' },
  computed_field_unresolved: { subject: field, title: 'Calculated field orders.total uses something that does not exist' },
  relationship_check_failed: { subject: relationship, title: 'Relationship orders_to_customers failed its last proof' },
  metric_check_failed: { subject: metric, title: 'Metric net_revenue failed its last check' },
  relationship_check_inconclusive: { subject: relationship, title: 'Relationship orders_to_customers could not be proved' },
  metric_check_inconclusive: { subject: metric, title: 'Metric net_revenue could not be checked' },
  ontology_not_ready: { subject: ontology, title: 'The ontology was not built' },
  ontology_out_of_date: { subject: ontology, title: 'The ontology is older than its semantic model' },
  concept_mapping_broken: { subject: concept, title: 'Concept Customer points to data that is not there' },
  projection_stale: { subject: ontology, title: 'The business graph is behind the business ontology' },
  value_index_field_failed: { subject: field, title: 'The stored values of orders.total are missing' },
  graph_out_of_sync: { subject: ontology, title: 'The graph does not match the ontology' },
  graph_unreachable: { subject: ontology, title: 'The graph could not be read' },
  verified_query_will_fail: { subject: vq, title: 'A verified query will fail' },
  verified_query_disabled: { subject: vq, title: 'A verified query is disabled' },
  relationship_proof_failed: { subject: relationship, title: 'Relationship orders_to_customers no longer proves' },
  relationship_orphan_rows: { subject: relationship, title: 'Relationship orders_to_customers leaves rows out' },
  relationship_proof_inconclusive: { subject: relationship, title: 'Relationship orders_to_customers could not be proved' },
  metric_dry_run_failed: { subject: metric, title: 'Metric net_revenue does not run' },
  metric_dry_run_inconclusive: { subject: metric, title: 'Metric net_revenue could not be tested' },
  metric_null_for_groups: { subject: metric, title: 'Metric net_revenue is empty for some groups' },
  verified_query_dry_run_failed: { subject: vq, title: 'A verified query does not run' },
  verified_query_dry_run_inconclusive: { subject: vq, title: 'A verified query could not be tested' },
  // Datasets from a query (#675)
  query_table_removed: { subject: queryDataset, title: 'The query of dataset orders reads a table that is gone' },
  query_dry_run_failed: { subject: queryDataset, title: 'The query of dataset orders no longer runs' },
  query_dry_run_inconclusive: { subject: queryDataset, title: 'The query of dataset orders could not be checked' },
  query_not_read_only: { subject: queryDataset, title: 'The query of dataset orders is not read-only' },
  query_unreadable: { subject: queryDataset, title: 'The query of dataset orders could not be read' },
  query_column_missing: { subject: column, title: 'The query no longer returns orders.amount' },
  query_column_type_changed: { subject: column, title: 'Query column orders.amount changed its type' },
  query_new_column: { subject: queryDataset, title: 'The query of dataset orders returns 1 column the model does not use' },
  query_key_not_unique: { subject: queryDataset, title: 'The primary key of dataset orders is not unique' },
  query_key_inconclusive: { subject: queryDataset, title: 'The primary key of dataset orders could not be checked' },
  examination_incomplete: { subject: ontology, title: 'The examination did not cover everything' },
};

/** Every code the API can send, as it would look if printed raw. */
const RAW_CODE = new RegExp(`\\b(${DOCTOR_FINDING_CODES.join('|')})\\b`);

/** No raw code, placeholder or hole in a sentence. */
function expectClean(text: string) {
  expect(text).not.toMatch(/undefined|\bnull\b|NaN|\[object|\{|\}/);
  expect(text).not.toMatch(RAW_CODE);
  expect(text).not.toMatch(/ {2}| \.|\.\./);
  expect(text.trim()).toBe(text);
  expect(text.length).toBeGreaterThan(0);
}

describe('findingText', () => {
  it('has an expectation for every finding code the web knows', () => {
    expect([...DOCTOR_FINDING_CODES].sort()).toEqual(Object.keys(EXPECTED).sort());
  });

  describe.each(DOCTOR_FINDING_CODES)('%s', (code) => {
    const { subject, title } = EXPECTED[code];

    it('writes a title and a sentence with no evidence at all', () => {
      const text = findingText(finding({ code, subject, evidence: {} }));
      expect(text.title).toBe(title);
      expect(text.sentence).not.toBe('This version of the page has no description for this finding.');
      expect(text.sentence).toMatch(/\.$/);
      expectClean(text.title);
      expectClean(text.sentence);
    });

    it('stays clean for every severity, with and without a concept', () => {
      for (const severity of DOCTOR_SEVERITIES) {
        for (const concepts of [[], ['Customer']]) {
          const text = findingText(finding({ code, subject, severity, concepts }));
          expectClean(text.title);
          expectClean(text.sentence);
        }
      }
    });

    it('never prints a value from a key it does not read, nor a reason detail', () => {
      const text = findingText(
        finding({ code, subject, evidence: { sample: 'SECRET-VALUE', sql: 'select 1', question: 'who?', reason: 'parse_error: SECRET-DETAIL' } }),
      );
      expect(`${text.title} ${text.sentence}`).not.toMatch(/SECRET|select 1|who\?|parse_error/);
    });
  });

  it('keeps the words of an unknown code readable', () => {
    const text = findingText(finding({ code: 'brand_new_code' as DoctorFindingCode }));
    expect(text.title).toBe('Brand new code');
  });

  it('writes the evidence it has', () => {
    expect(findingText(finding({ code: 'table_removed', concepts: ['Customer'] })).sentence).toContain('The concept Customer has no data behind it');
    expect(findingText(finding({ code: 'table_removed', evidence: { existenceConfirmed: false } })).title).toBe('Table public.orders is not visible');
    expect(findingText(finding({ code: 'column_removed', subject: column, evidence: { renameCandidates: ['total_amount'] } })).sentence).toContain('total_amount: likely a rename');
    expect(findingText(finding({ code: 'column_type_changed', subject: column, evidence: { storedType: 'integer', liveType: 'text' } })).title).toBe(
      'Column orders.amount changed from integer to text',
    );
    expect(
      findingText(finding({ code: 'table_unreadable', evidence: { reason: 'permission_denied', partial: true, count: 5, hiddenColumns: ['a', 'b', 'c', 'd', 'e'] } })).title,
    ).toBe('5 columns of table public.orders could not be read: a, b, c and 2 more');
    expect(findingText(finding({ code: 'new_table', evidence: { count: 2, tables: ['public.a', 'public.b'] } })).title).toBe('2 new tables found: public.a and public.b');
    expect(findingText(finding({ code: 'metric_unresolved', subject: metric, evidence: { count: 1, missing: ['orders.net'] } })).sentence).toContain('names orders.net,');
    expect(findingText(finding({ code: 'concept_mapping_broken', subject: concept, evidence: { missingDatasets: ['clients'], missingFields: ['a', 'b'] } })).sentence).toBe(
      'Its data mapping names the dataset clients and the fields a and b, which the semantic model no longer has.',
    );
    expect(findingText(finding({ code: 'relationship_orphan_rows', subject: relationship, evidence: { percentage: 3.25, orphanRows: 1200 } })).sentence).toMatch(/^3\.3% of the rows \(1,200\) have no match/);
    expect(findingText(finding({ code: 'examination_incomplete', subject: ontology, evidence: { notChecked: 4, reason: 'time_limit' } })).sentence).toBe(
      '4 items were not checked, so they are not reported as healthy. The time limit of the examination was reached.',
    );
    expect(findingText(finding({ code: 'connection_unavailable', subject: ontology, evidence: { reason: 'some_new_reason' } })).sentence).toContain('Reason: some new reason.');
  });

  it('never calls an inconclusive finding healthy', () => {
    // These are raised as `info` when nothing is broken; they are never inconclusive.
    const informational: DoctorFindingCode[] = ['new_table', 'new_column', 'column_type_changed', 'query_new_column', 'query_column_type_changed'];
    for (const code of DOCTOR_FINDING_CODES.filter((c) => !informational.includes(c))) {
      const text = findingText(finding({ code, subject: EXPECTED[code].subject, severity: 'inconclusive' }));
      expect(`${text.title} ${text.sentence}`).not.toMatch(/\b(is|are|looks) healthy|no problems|nothing is broken/i);
    }
  });
});

const ACTIONS: Record<TreatmentAction, RegExp> = {
  remap_field: /point the field amount at its new column\. It is a suggestion/,
  remove_field: /^Remove the field amount from the model/,
  remove_dataset: /^Remove the dataset orders from the model/,
  edit_field: /^Correct the formula of the field amount\./,
  edit_metric: /^Correct the formula of the metric /,
  edit_model: /^Correct the relationship or key/,
  regenerate_datasets: /^Regenerate the dataset orders so/,
  add_tables: /^Add them to the semantic model/,
  review_relationship: /^Review the relationship/,
  rebuild_ontology: /^Rebuild the ontology/,
  open_concept_mapping: /^Map the concept to another dataset/,
  edit_verified_query: /^Change the SQL of the verified query/,
  revalidate_verified_query: /^Validate the verified query again/,
  refresh_value_index: /^Refresh the stored values/,
  grant_read_access: /grant read access, then run the check-up again/,
  change_query_input: /^Run the check-up again\.$/,
  test_connection: /^Test the connection/,
  open_model_validation: /Validate against Ossie/,
  edit_query: /^Edit the query of dataset /,
  choose_key: /^Choose a primary key for dataset /,
  rerun_checkup: /^Run the check-up again/,
  none: /^No treatment is needed/,
};

describe('treatmentText', () => {
  it.each(Object.entries(ACTIONS) as [TreatmentAction, RegExp][])('%s is a clean sentence with no params and no evidence', (action, expected) => {
    const text = treatmentText({ action, params: {} }, finding({ code: 'column_removed', severity: 'info', subject: column }));
    expect(text).toMatch(expected);
    expect(text).not.toMatch(/undefined|null|NaN|_/);
  });

  it('says what to do about a table that kept a check over a dataset query from running, by the reason (#676)', () => {
    const f = finding({ code: 'query_key_inconclusive', severity: 'inconclusive', subject: { kind: 'dataset', key: 'customers_360', dataset: 'customers_360' } });
    const at = { dataset: 'customers_360', table: 'crm.accounts', sourceKey: 'ops' };
    const text = (params: Record<string, string>) => treatmentText({ action: 'change_query_input', params }, f);
    expect(text({ reason: 'input_type_not_supported', ...at, column: 'billing_period' })).toBe(
      'Leave the column billing_period of the table crm.accounts (connection ops) out of the query of dataset customers_360, or create a view in that database that casts it and read the view instead. Another examination gives the same result until then.',
    );
    expect(text({ reason: 'input_too_large', ...at })).toBe(
      'Narrow the table crm.accounts (connection ops) with a view in that database and read the view in the query of dataset customers_360, or ask an administrator to raise the row limit of a query over several connections in Administration. Then run the full examination again.',
    );
    expect(text({ reason: 'permission_denied', ...at })).toBe('Give the login of the connection read access to the table crm.accounts (connection ops), then run the full examination again.');
    expect(text({ reason: 'permission_denied', ...at })).not.toContain('State the connection');
  });

  it('counts dependents and names several', () => {
    const f = finding({ code: 'column_removed', subject: column });
    expect(treatmentText({ action: 'remove_field', params: { fields: ['a', 'b'], dependents: '2' } }, f)).toBe(
      'Remove the fields a and b from the model, or change the column behind them. 2 elements depend on it: change them first.',
    );
  });

  it('asks to replace the role placeholder only when the statement has one', () => {
    const f = finding({ code: 'table_unreadable' });
    expect(treatmentText({ action: 'grant_read_access', params: { statement: 'GRANT SELECT ON t TO <role>;' } }, f)).toContain('Replace <role>');
    expect(treatmentText({ action: 'grant_read_access', params: { statement: 'GRANT SELECT ON t TO knecta;' } }, f)).not.toContain('<role>');
  });

  it('asks for another check of what ended without a result', () => {
    const f = finding({ code: 'relationship_check_inconclusive', severity: 'inconclusive', subject: relationship, evidence: { reason: 'no_rows' } });
    expect(findingText(f).sentence).toBe(
      'Its last check ended without a result, so it is not reported as healthy. No row of the source table has a value in the joined columns.',
    );
    expect(treatmentText({ action: 'review_relationship', params: {} }, f)).toBe('Review the relationship: run its proof again, or keep it if you know the join is right.');
    expect(treatmentText({ action: 'edit_metric', params: {} }, { ...f, code: 'metric_check_inconclusive', subject: metric })).toBe(
      'Open the metric and check it again, or correct its formula.',
    );
  });

  it('does not say that no treatment is needed for a problem', () => {
    expect(treatmentText({ action: 'none', params: {} }, finding({ severity: 'breaking' }))).toBe('No treatment is recommended yet.');
    expect(treatmentText({ action: 'none', params: {} }, finding({ code: 'catalog_unsupported_engine', severity: 'inconclusive' }))).toContain('by hand');
  });
});

describe('other words', () => {
  it('names the subject without showing a verified query id', () => {
    expect(subjectName(vq)).toBe('A verified query');
    expect(subjectName(metric)).toBe('net_revenue');
  });

  it('joins names', () => {
    expect(joinNames([])).toBe('');
    expect(joinNames(['a', 'b', 'c'])).toBe('a, b and c');
    expect(joinNames(['a', 'b', 'c', 'd'])).toBe('a, b, c and 1 more');
    expect(joinNames(['a'], 60)).toBe('a and 59 more');
  });

  it('counts what a finding affects and says when it was not checked', () => {
    const ref = (name: string) => ({ kind: 'metric' as const, key: name, name });
    const affects = { ...noAffects(), metrics: [ref('a'), ref('b')], verifiedQueries: [ref('q')] };
    expect(affectsText({ affects, severity: 'breaking', subject: column })).toBe('2 metrics, 1 verified query');
    expect(affectsText({ affects, severity: 'inconclusive', subject: column })).toBe('2 metrics, 1 verified query (not checked)');
    expect(affectsText({ affects: noAffects(), severity: 'info', subject: column })).toBe('Nothing today');
    expect(affectsText({ affects: noAffects(), severity: 'breaking', subject: ontology })).toBe('The whole ontology');
  });

  it('writes a verdict that never calls an unfinished check healthy', () => {
    const unknown = verdictText(run({ verdict: 'needs_attention', counts: { breaking: 0, degraded: 0, inconclusive: 2, info: 0 }, affectedConcepts: 0 }));
    expect(unknown.title).toBe('2 checks could not finish');
    expect(unknown.sentence).toContain('not reported as healthy');
    const healthy = verdictText(run({ verdict: 'healthy', counts: { breaking: 0, degraded: 0, inconclusive: 0, info: 1 }, affectedConcepts: 0 }));
    expect(healthy.title).toBe('No problems found');
    expect(healthy.sentence).toContain('1 finding for your information.');
  });

  it('does not count unfinished checks it has none of', () => {
    const partial = verdictText(run({ verdict: 'needs_attention', counts: { breaking: 0, degraded: 0, inconclusive: 0, info: 0 } }));
    expect(partial.title).toBe('Some things could not be checked');
    expect(partial.sentence).toContain('not reported as healthy');
  });

  it('writes notes, errors and counts in words', () => {
    const codes = [
      'schemas_not_listed', 'dataset_without_table', 'types_not_compared', 'computed_fields_not_compared', 'ontology_building',
      'build_state_unknown', 'mappings_not_checked', 'graph_check_skipped', 'queries_catalog_unread', 'queries_sql_unread',
      'queries_not_compared', 'full_results_stale', 'stored_checks_not_run', 'some_new_note',
    ];
    for (const code of codes) {
      for (const note of [code, `${code}:1`, `${code}:3`]) {
        expect(layerNoteText(note), note).toMatch(/^[A-Z0-9].*\.$/);
        expect(layerNoteText(note), note).not.toMatch(/_|undefined|null|NaN/);
      }
    }
    expect(layerNoteText('dataset_without_table:1')).toBe('1 dataset was not compared: the source is not a single table.');
    expect(layerNoteText('queries_sql_unread:3')).toBe('3 verified queries were not checked: the SQL could not be read.');
    expect(layerNoteText('stored_checks_not_run:1')).toBe('1 relationship or metric has never been checked. A full examination tests it.');
    expect(layerNoteText('stored_checks_not_run:12')).toBe('12 relationships and metrics have never been checked. A full examination tests them.');
    expect(layerNoteText('some_new_note:2')).toBe('Some new note: 2.');
    expect(layerNoteText('Fields with no stored type: 2')).toBe('Fields with no stored type: 2.');
    for (const code of ['timeout', 'interrupted', 'internal_error', 'model_unreadable']) {
      expect(runErrorText(code)).toMatch(new RegExp(`^The last check-up did not finish: .+ \\(${code}\\)\\.$`));
    }
    expect(runErrorText(null)).toBe('The last check-up did not finish.');
    expect(countsText({ info: 1, breaking: 3 })).toBe('3 breaking, 1 info');
    expect(checkedText('verified_queries', 1)).toBe('1 active query checked.');
  });
});

/** Reason codes the checks of a full examination put in the evidence. */
describe('reason codes of the full examination', () => {
  it.each([
    ['relationship_proof_failed', 'join_empty', 'Joining the two tables returns no rows.'],
    ['relationship_proof_failed', 'target_not_unique', 'The target columns are not unique, so the join can repeat rows.'],
    ['relationship_proof_failed', 'low_containment', 'Fewer than half of the source keys are found in the target.'],
    ['relationship_proof_failed', 'no_better_than_chance', 'It matches no better than an unrelated column of the same type.'],
    ['relationship_proof_inconclusive', 'dense_integer_keys', 'Both sides are small runs of whole numbers, so a match proves nothing.'],
    ['relationship_proof_inconclusive', 'no_decoy_columns', 'The target has no other column to compare the join with, or the join uses several columns.'],
    ['relationship_proof_inconclusive', 'no_rows', 'No row of the source table has a value in the joined columns.'],
    ['relationship_proof_inconclusive', 'column_missing', 'A column it names does not exist.'],
    ['relationship_proof_inconclusive', 'timeout', 'The warehouse did not answer in time.'],
    ['relationship_proof_inconclusive', 'permission_denied', 'Permission was denied for the Knecta warehouse role.'],
    ['relationship_proof_inconclusive', 'unsupported_engine', 'This check does not run on this type of database.'],
    ['relationship_proof_inconclusive', 'query_failed', 'A query on the warehouse failed.'],
    ['relationship_proof_inconclusive', 'connection_failed', 'The connection was refused or its settings are wrong.'],
    ['metric_dry_run_failed', 'column_missing', 'A column it names does not exist.'],
    ['metric_dry_run_failed', 'no_join_path', 'The datasets it uses are not joined by relationships of the model.'],
    ['metric_dry_run_failed', 'dry_run_failed', 'The dry run on the warehouse failed.'],
    ['relationship_check_inconclusive', 'target_not_unique', 'The target columns are not unique, so the join can repeat rows.'],
    ['metric_check_inconclusive', 'dry_run_disabled', 'The dry run is switched off in the settings.'],
    ['metric_check_inconclusive', 'dry_run_unavailable', 'No warehouse connection was available for the dry run.'],
    ['metric_dry_run_inconclusive', 'no_expression', 'It has no formula to run.'],
    ['metric_dry_run_inconclusive', 'parse_error', 'Its expression cannot be read.'],
    ['metric_dry_run_inconclusive', 'dry_run_error', 'The dry run did not finish.'],
    ['metric_dry_run_inconclusive', 'dry_run_not_built', 'No test query could be built for it from the model.'],
    ['metric_dry_run_inconclusive', 'warehouse_unavailable', 'The warehouse answered that it cannot run queries now.'],
    ['verified_query_dry_run_failed', 'query_failed', 'A query on the warehouse failed.'],
    ['verified_query_dry_run_failed', 'read_only_violation', 'Its SQL is not read-only, so it was not run.'],
    ['verified_query_dry_run_inconclusive', 'warehouse_unavailable', 'The warehouse answered that it cannot run queries now.'],
    ['verified_query_dry_run_inconclusive', 'dry_run_skipped', 'The dry run was skipped.'],
    ['examination_incomplete', 'time_limit', 'The time limit of the examination was reached.'],
    ['examination_incomplete', 'over_limit', 'There are more of them than one examination checks.'],
    ['examination_incomplete', 'connection_lost', 'The connection to the warehouse was lost.'],
  ] as const)('%s with %s', (code, reason, words) => {
    const { sentence } = findingText(finding({ code, evidence: { reason } }));
    expect(sentence).toContain(words);
    expect(sentence).not.toContain('Reason:');
    expectClean(sentence);
  });

  it('words a metric that returns nothing as such, not as one that fails', () => {
    expect(findingText(finding({ code: 'metric_dry_run_failed', subject: metric, evidence: { reason: 'returns_null' } }))).toEqual({
      title: 'Metric net_revenue returns nothing',
      sentence: 'It runs on the warehouse and has no result, so answers that use it are empty.',
    });
  });

  it('counts the groups a metric is empty for, and names the field it was tested by (#883)', () => {
    const text = (evidence: DoctorFinding['evidence']) => findingText(finding({ code: 'metric_null_for_groups', severity: 'info', subject: metric, evidence })).sentence;
    const why = 'rows but no value, because no row meets the condition of the numerator. An answer shows nothing there, not 0.';
    expect(text({ dimension: 'orders.region', groups: 12, emptyGroups: 3 })).toBe(`By orders.region, 3 of 12 groups have ${why}`);
    expect(text({ dimension: 'orders.region', groups: 12, emptyGroups: 1, sourceKey: 'sales' })).toBe(`By orders.region, 1 of 12 groups has ${why}`);
    expect(text({ dimension: 'orders.region' })).toBe(`By orders.region, some groups have ${why}`);
    expect(text({})).toBe(`Some groups have ${why}`);
  });

  it('advises COALESCE in the numerator only when 0 is right (#883)', () => {
    const f = finding({ code: 'metric_null_for_groups', severity: 'info', subject: metric });
    expect(treatmentText({ action: 'edit_metric', params: { metric: 'orders::net_revenue' } }, f)).toBe(
      'If 0 is the right answer there, put COALESCE(..., 0) around each conditional sum in the numerator of the metric net_revenue, and keep NULLIF on the denominator only. If no value is right, nothing needs to change.',
    );
  });

  it('says that only the test by group did not finish, when the metric runs over all rows (#883)', () => {
    const text = findingText(finding({ code: 'metric_dry_run_inconclusive', severity: 'inconclusive', subject: metric, evidence: { reason: 'timeout', dimension: 'orders.region' } }));
    expect(text).toEqual({
      title: 'Metric net_revenue could not be tested by group',
      sentence: 'It runs over all rows, and its test by orders.region did not finish, so it is not reported as healthy. The warehouse did not answer in time.',
    });
  });

  it('says what a failed proof does to answers, by severity', () => {
    const sentence = (severity: 'breaking' | 'degraded') => findingText(finding({ code: 'relationship_proof_failed', severity, subject: relationship })).sentence;
    expect(sentence('breaking')).toBe('The proof on the warehouse failed. Answers that join these datasets come back empty.');
    expect(sentence('degraded')).toBe('The proof on the warehouse failed. Answers that join these datasets may be wrong.');
  });
});

describe('a model with several connections (#648)', () => {
  const at = { sourceKey: 'billing', datasets: ['invoices', 'payments'], count: 2 };

  it('names the connection only when the evidence does', () => {
    const cases: [Partial<Parameters<typeof finding>[0]>, string, string][] = [
      [{ code: 'connection_unavailable', subject: ontology }, 'The warehouse connection could not be opened', 'The connection billing could not be opened'],
      [{ code: 'catalog_unsupported_engine', subject: ontology }, 'This type of database cannot be examined', 'The type of database of connection billing cannot be examined'],
      [{ code: 'table_unreadable', subject: table }, 'Table public.orders could not be read', 'Table public.orders (billing) could not be read'],
    ];
    for (const [f, one, several] of cases) {
      expect(findingText(finding(f)).title).toBe(one);
      expect(findingText(finding({ ...f, evidence: at })).title).toBe(several);
    }
    expect(findingText(finding({ code: 'table_removed', subject: table, evidence: at })).title).toContain('public.orders (billing)');
    expect(findingText(finding({ code: 'connection_unavailable', subject: ontology, evidence: at })).sentence).toContain('It holds 2 datasets of the model: invoices and payments.');
  });

  it('names the connection of each table of a query over several connections (#676)', () => {
    const queryDataset: DoctorSubject = { kind: 'dataset', key: 'customers_360', dataset: 'customers_360' };
    const several = { sourceKeys: ['sales', 'ops'], tables: ['public.customers', 'crm.accounts'], tableSources: ['sales', 'ops'], count: 2 };
    expect(findingText(finding({ code: 'query_table_removed', subject: queryDataset, evidence: several })).sentence).toContain(
      'the tables public.customers (connection sales) and crm.accounts (connection ops)',
    );
    // Without `tableSources`, as for a query over one connection: the tables alone
    const one = findingText(finding({ code: 'query_table_removed', subject: queryDataset, evidence: { tables: ['public.customers'], count: 1 } })).sentence;
    expect(one).toContain('the table public.customers');
    expect(one).not.toContain('connection');

    const large = { reason: 'input_too_large', sourceKeys: ['sales', 'ops'], tables: ['crm.accounts'], tableSources: ['ops'], sourceKey: 'ops' };
    const inconclusive = findingText(finding({ code: 'query_dry_run_inconclusive', subject: queryDataset, evidence: large })).sentence;
    expect(inconclusive).toBe(
      'A table it reads has more rows than Knecta reads for a query over several connections. Nothing is run over a part of the rows, so it was not checked. The table is crm.accounts, on connection ops. The dataset and what depends on it are not reported as healthy.',
    );
    expect(findingText(finding({ code: 'query_key_inconclusive', subject: queryDataset, evidence: large })).sentence).toContain('The table is crm.accounts, on connection ops. The key is not reported as unique.');
    for (const [code, subject] of [
      ['metric_dry_run_inconclusive', metric],
      ['verified_query_dry_run_inconclusive', vq],
    ] as const) {
      const sentence = findingText(finding({ code, subject, evidence: large })).sentence;
      expect(sentence).toContain('one of those tables has more rows than Knecta reads for such a query.');
      expect(sentence).toMatch(/ The table is crm\.accounts, on connection ops\.$/);
      expectClean(sentence);
    }
    expect(findingText(finding({ code: 'query_dry_run_inconclusive', subject: queryDataset, evidence: { reason: 'query_dataset_not_supported_yet' } })).sentence).toContain(
      'It reads tables of several connections, and this check could not open them, so it was not checked.',
    );
  });

  it('says which column cannot be carried into the join, and what to do (#676)', () => {
    const subject: DoctorSubject = { kind: 'dataset', key: 'customers_360', dataset: 'customers_360' };
    const evidence = { reason: 'input_type_not_supported', sourceKeys: ['sales', 'ops'], tables: ['crm.accounts'], tableSources: ['ops'], columns: ['billing_period'], sourceKey: 'ops' };
    expect(findingText(finding({ code: 'query_dry_run_inconclusive', subject, evidence })).sentence).toBe(
      'A column of a table it reads has a type or a value that Knecta cannot carry exactly into the join of a query over several connections. Nothing was joined, so it was not checked. Leave the column out of the query, or create a view in that database that casts it. The column is billing_period of table crm.accounts, on connection ops. The dataset and what depends on it are not reported as healthy.',
    );
    const { columns: _, ...noColumn } = evidence;
    expect(findingText(finding({ code: 'query_key_inconclusive', subject, evidence: noColumn })).sentence).toContain(' The table is crm.accounts, on connection ops. The key is not reported as unique.');
    for (const [code, s] of [
      ['metric_dry_run_inconclusive', metric],
      ['verified_query_dry_run_inconclusive', vq],
    ] as const) {
      const f = finding({ code, subject: s, evidence });
      const sentence = findingText(f).sentence;
      expect(sentence).toMatch(/^It has no dry run that could judge it, so it is not reported as healthy\. It reads a dataset whose query reads tables of several connections, and a column of one of those tables has a type or a value/);
      expect(sentence).toContain('Leave the column out of the query of that dataset, or create a view in that database that casts it.');
      expect(sentence).toMatch(/ The column is billing_period of table crm\.accounts, on connection ops\.$/);
      expectClean(sentence);
      // Running it again changes nothing
      expect(treatmentText({ action: 'rerun_checkup', params: {} }, f)).toBe('Another examination gives the same result while the column has this type or value.');
    }
  });

  it('says that a login can no longer read a table of a dataset query: not checked, never broken (#676)', () => {
    const subject: DoctorSubject = { kind: 'dataset', key: 'customers_360', dataset: 'customers_360' };
    const evidence = { reason: 'permission_denied', sourceKeys: ['sales', 'ops'], tables: ['crm.accounts'], tableSources: ['ops'], sourceKey: 'ops' };
    expect(findingText(finding({ code: 'query_key_inconclusive', subject, evidence })).sentence).toBe(
      'The login of a connection can no longer read a table it reads, or cannot tell whether the table exists. Nothing was run, so it was not checked. The table is crm.accounts, on connection ops. The key is not reported as unique.',
    );
    expect(findingText(finding({ code: 'query_dry_run_inconclusive', subject, evidence })).sentence).toContain('or cannot tell whether the table exists. Nothing was run, so it was not checked. The table is crm.accounts, on connection ops.');
    // A table of the model keeps its own sentence
    expect(findingText(finding({ code: 'table_unreadable', subject: table, evidence: { reason: 'permission_denied' } })).sentence).toContain('Permission was denied for the Knecta warehouse role.');
  });

  it('names the connection a removed column was on (#676)', () => {
    expect(findingText(finding({ code: 'column_removed', subject: column })).sentence).toBe('The model uses it and the warehouse no longer has it.');
    expect(findingText(finding({ code: 'column_removed', subject: column, evidence: { sourceKey: 'billing' } }))).toEqual({
      title: 'Column orders.amount (billing) no longer exists',
      sentence: 'The model uses it and the connection billing no longer has it.',
    });
  });

  it('says to state the connection of a dataset', () => {
    const f = finding({ code: 'table_unreadable', evidence: { reason: 'source_unresolved', datasets: ['invoices'] } });
    expect(findingText(f).sentence).toContain('does not say which one it is on');
    expect(treatmentText({ action: 'edit_model', params: { dataset: 'invoices' } }, f)).toMatch(/^State in the semantic model which connection/);
  });

  it('words the proof of a relationship between two connections by its sample of keys', () => {
    const between = { sourceKeys: ['crm', 'billing'], reason: 'join_empty', sampledKeys: 1000, matchedKeys: 0, matchRate: 0, zeroPaddingMatchRate: 0.985 };
    const failed = finding({ code: 'relationship_proof_failed', subject: relationship, evidence: between });
    expect(findingText(failed).sentence).toMatch(/^None of the sampled keys is found on the other side\. Without leading zeros, 98\.5% of them are found\./);
    const dense = { reason: 'dense_integer_keys' };
    const text = (evidence: Record<string, unknown>) =>
      treatmentText({ action: 'rerun_checkup', params: {} }, finding({ code: 'relationship_proof_inconclusive', subject: relationship, evidence }));
    expect(text(dense)).toMatch(/both sides are small runs/);
    expect(text({ ...dense, sourceKeys: ['crm', 'billing'] })).toMatch(/target key is a run of whole numbers/);
  });
});
