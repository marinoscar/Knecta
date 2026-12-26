/**
 * OD.12 (#580, epic #565): the export of a diagnosis. Pure: the allow-list,
 * the JSON Schema, the Markdown and the file name.
 */
import Ajv2020 from 'ajv/dist/2020';
import { readFileSync } from 'fs';
import { join } from 'path';
import { DEFAULT_ONTOLOGY_DOCTOR_SETTINGS } from '../../../common/schemas/settings.schema';
import type { RelationshipProofRequest } from '../../../discovery/relationship-proof-sql';
import { DoctorPipeline, type DoctorRunContext } from '../doctor-pipeline.service';
import type { DoctorInputs } from '../doctor-inputs.service';
import { DOCTOR_REPORT_SCHEMA, reportFilename, toReportJson, toReportMarkdown, type DoctorReportRun } from '../doctor-export';
import {
  DOCTOR_LAYERS,
  FINDING_CATALOGUE,
  emptyAffects,
  type DoctorEvidence,
  type DoctorFinding,
  type DoctorFindingCode,
  type TreatmentAction,
  type TreatmentOption,
} from '../doctor.types';
import type { DependencyInput } from '../dependency-index';
import { prepareFindings, type PreparedFinding } from '../prepare-findings';
import { emptyCounts, judgeRun } from '../verdict';
import { doctorFixture, metric } from './doctor-fixture';
import { engineError, fakeClient, proofAnswer } from './fake-examination';
import { catalogReader, dropColumn, warehouseOf, ONE_SOURCE } from './fake-warehouse';

const SCHEMA_FILE = join(__dirname, '../../../../../../docs/specs/schemas/doctor-report-v1.schema.json');
const validate = new Ajv2020({ strict: false, allErrors: true }).compile(JSON.parse(readFileSync(SCHEMA_FILE, 'utf8')));

/** Validation problems of a report as it would be written; [] when it is valid. */
const problems = (report: unknown) => (validate(JSON.parse(JSON.stringify(report))) ? [] : validate.errors);

/** Planted wherever it must not leave. Lower case with underscores, so that it also looks like a code. */
const MARKER = 'zz_marker_must_not_leave';

const CODES = Object.keys(FINDING_CATALOGUE) as DoctorFindingCode[];
const QUERY_ID = '11111111-1111-4111-8111-111111111111';
const AT = '2026-12-20T08:30:05.000Z';
const ONTOLOGY = { id: '99999999-9999-4999-8999-999999999999', name: 'Commercial operations' };

const run = (over: Partial<DoctorReportRun> = {}): DoctorReportRun => ({
  id: '22222222-2222-4222-8222-222222222222',
  tier: 'quick',
  trigger: 'manual',
  verdict: 'needs_treatment',
  counts: { breaking: 1, degraded: 0, inconclusive: 0, info: 0 },
  layers: DOCTOR_LAYERS.map((layer) => ({ layer, status: 'ok' as const, checked: 3, openFindings: emptyCounts() })),
  finishedAt: AT,
  durationMs: 4200,
  affectedConcepts: 1,
  ...over,
});

let serial = 0;
function finding(code: DoctorFindingCode, over: Partial<DoctorFinding> = {}): DoctorFinding {
  serial += 1;
  const n = String(serial).padStart(12, '0');
  return {
    id: `00000000-0000-4000-8000-${n}`,
    fingerprint: `fingerprint-${n}`,
    code,
    // A code this version does not know has no entry
    severity: FINDING_CATALOGUE[code]?.defaultSeverity ?? 'info',
    layer: FINDING_CATALOGUE[code]?.layer ?? 'warehouse',
    subject: { kind: 'column', key: 'customers.region_code', dataset: 'customers', field: 'region_code' },
    concepts: ['Customer'],
    affects: emptyAffects(),
    evidence: {},
    causedBy: null,
    carriedFromRunId: null,
    carriedFromCheckedAt: null,
    treatment: { action: 'none', params: {}, alternatives: [] },
    firstSeenAt: AT,
    acknowledged: null,
    ...over,
  };
}

/** Every evidence key the export knows, with a value of the right shape. */
const EVIDENCE_SAMPLE: DoctorEvidence = {
  reason: 'timeout',
  datasets: ['customers'],
  existenceConfirmed: true,
  fields: ['region_code'],
  storedType: 'numeric(12,2)',
  liveType: 'timestamp(3) without time zone',
  change: 'breaking',
  renameCandidates: ['region_id'],
  partial: true,
  count: 2,
  hiddenColumns: ['email'],
  tables: ['crm.leads'],
  columns: ['segment'],
  truncated: false,
  pointers: ['/semantic_model/0/datasets/1'],
  missing: ['orders.amount'],
  missingDatasets: ['orders'],
  missingFields: ['customers.region_code'],
  part: 'physical',
  expected: 5,
  actual: 4,
  labels: ['Dataset', 'RELATES_TO'],
  Dataset_expected: 5,
  Dataset_actual: 4,
  RELATES_TO_expected: 2,
  RELATES_TO_actual: 1,
  missingTables: ['crm.customers'],
  missingColumns: ['crm.customers.region_code'],
  fromRows: 100,
  fromDistinct: 20,
  matchedDistinct: 18,
  orphanRows: 4,
  orphanPercent: 4.5,
  toKeyRows: 30,
  toKeyDistinct: 30,
  otherColumnMatchPercent: 80,
  comparedAsText: true,
  sourceKey: 'ventas',
  sourceKeys: ['ventas', 'ops'],
  sampledKeys: 5000,
  matchedKeys: 4800,
  matchRate: 0.96,
  zeroPaddingMatchRate: 0.99,
  denseLeftOut: 1,
  engineCode: '42P01',
  portableFormRuns: false,
  notChecked: 7,
};

const PARAMS_SAMPLE: TreatmentOption['params'] = {
  dataset: 'customers',
  datasets: ['customers', 'orders'],
  field: 'region_code',
  fields: ['region_code'],
  dependents: '6',
  toColumn: 'region_id',
  metric: 'Revenue by region',
  relationship: 'customers_to_sales_regions',
  tables: ['crm.leads'],
  concept: 'Customer',
  concepts: ['Customer'],
  queryId: QUERY_ID,
  source: 'warehouse.crm.customers',
  statement: 'GRANT USAGE ON SCHEMA "crm" TO <role>;\nGRANT SELECT ON "crm"."customers" TO <role>;',
  hiddenColumns: ['email'],
};

const ACTIONS: Record<TreatmentAction, true> = {
  remap_field: true,
  remove_field: true,
  remove_dataset: true,
  edit_field: true,
  edit_metric: true,
  edit_model: true,
  edit_query: true,
  choose_key: true,
  regenerate_datasets: true,
  add_tables: true,
  review_relationship: true,
  rebuild_ontology: true,
  open_concept_mapping: true,
  edit_verified_query: true,
  revalidate_verified_query: true,
  refresh_value_index: true,
  grant_read_access: true,
  change_query_input: true,
  test_connection: true,
  open_model_validation: true,
  rerun_checkup: true,
  none: true,
};

const report = (findings: DoctorFinding[], over: Partial<DoctorReportRun> = {}, ontology = ONTOLOGY) =>
  toReportJson(run(over), findings, ontology);
const markdown = (findings: DoctorFinding[], over: Partial<DoctorReportRun> = {}, ontology = ONTOLOGY) =>
  toReportMarkdown(run(over), findings, ontology);

/** Both exports as text. */
const both = (findings: DoctorFinding[], over: Partial<DoctorReportRun> = {}) =>
  `${JSON.stringify(report(findings, over))}\n${markdown(findings, over)}`;

describe('doctor report allow-list', () => {
  const planted: DoctorEvidence = {
    [MARKER]: MARKER,
    sql: MARKER,
    question: MARKER,
    expression: MARKER,
    description: MARKER,
    value: MARKER,
    sampleValues: [MARKER],
    message: MARKER,
    // Validator messages
    issues: [`Metric x: unknown column ${MARKER}`],
    messages: [MARKER],
  };

  it.each(CODES)('%s exports no evidence key it does not know', (code) => {
    const out = both([finding(code, { evidence: planted })]);
    expect(out).not.toContain('zz_marker');
    expect(report([finding(code, { evidence: planted })]).findings[0].evidence).toEqual({});
  });

  it.each(CODES)('%s drops a wrongly shaped value of a key it does know', (code) => {
    // Free text in the place of a code, a count, a flag, a type name, a pointer or a label
    const free = `'${MARKER}' is wrong`;
    const evidence: DoctorEvidence = {
      reason: free,
      change: free,
      part: free,
      engineCode: free,
      storedType: `enum('${MARKER}','b')`,
      liveType: `ENUM('a', '${MARKER}')`,
      pointers: [`/semantic_model/0 ${free}`],
      labels: [MARKER],
      count: free,
      notChecked: free,
      orphanRows: free,
      partial: free,
      existenceConfirmed: free,
    };
    expect(both([finding(code, { evidence })])).not.toContain('zz_marker');
  });

  it.each(['metric_unresolved', 'computed_field_unresolved', 'metric_dry_run_inconclusive', 'model_rule_broken'] as const)(
    '%s keeps the code of a reason and drops its detail',
    (code) => {
      const f = finding(code, { evidence: { reason: `parse_error: near "${MARKER}"` } });
      expect(report([f]).findings[0].evidence).toEqual({ reason: 'parse_error' });
      expect(markdown([f])).not.toContain('zz_marker');
    },
  );

  it('keeps every plain type name and drops one that lists its values', () => {
    const typed = (storedType: string) =>
      report([finding('column_type_changed', { evidence: { storedType } })]).findings[0].evidence.storedType;
    for (const type of ['integer', 'numeric(12,2)', 'timestamp(3) without time zone', 'text[]', 'character varying(40)']) {
      expect(typed(type)).toBe(type);
    }
    expect(typed(`enum('${MARKER}')`)).toBeUndefined();
    expect(typed(`struct<${MARKER}: string>`)).toBeUndefined();
  });

  it('exports no unknown treatment parameter, action or alternative', () => {
    const params = { ...PARAMS_SAMPLE, [MARKER]: MARKER, sql: MARKER, grantee: MARKER, userName: MARKER, queryId: `how many ${MARKER}?` };
    const f = finding('table_unreadable', {
      treatment: {
        action: 'grant_read_access',
        params,
        alternatives: [
          { action: MARKER as TreatmentAction, params: {} },
          { action: 'rerun_checkup', params: { [MARKER]: MARKER, dataset: MARKER } },
        ],
      },
    });

    const { treatment } = report([f]).findings[0];

    expect(treatment.params).toEqual({
      source: 'warehouse.crm.customers',
      statement: PARAMS_SAMPLE.statement,
      hiddenColumns: ['email'],
      // #675: the dataset whose query reads the tables, and those tables
      dataset: PARAMS_SAMPLE.dataset,
      tables: PARAMS_SAMPLE.tables,
    });
    expect(treatment.alternatives).toEqual([{ action: 'rerun_checkup', params: {} }]);
    expect(both([f])).not.toContain('zz_marker');
  });

  it('turns an unknown recommended action into none, without its parameters', () => {
    const f = finding('table_removed', {
      treatment: { action: MARKER as TreatmentAction, params: { dataset: MARKER }, alternatives: [] },
    });
    expect(report([f]).findings[0].treatment).toEqual({ action: 'none', params: {}, alternatives: [] });
    expect(markdown([f])).toContain('No treatment is recommended yet.');
  });

  it('exports layer notes that are known codes only', () => {
    const notes = [
      'types_not_compared:3',
      'graph_check_skipped',
      'full_results_stale',
      MARKER,
      `${MARKER}:2`,
      `types_not_compared: ${MARKER}`,
      `Could not read ${MARKER}`,
      'constructor',
    ];
    const layers = [{ layer: 'warehouse' as const, status: 'inconclusive' as const, checked: 1, notes, openFindings: emptyCounts() }];

    expect(report([], { layers }).layers[0].notes).toEqual(['types_not_compared:3', 'graph_check_skipped', 'full_results_stale']);
    expect(both([], { layers })).not.toContain('zz_marker');
  });

  it('exports no field of the run, ontology, layer, finding, subject or reference that the schema does not list', () => {
    const f = finding('verified_query_will_fail', {
      subject: { kind: 'verified_query', key: QUERY_ID, dataset: MARKER, field: MARKER, source: MARKER },
      affects: {
        ...emptyAffects(),
        verifiedQueries: [
          { kind: 'verified_query', key: QUERY_ID, name: MARKER },
          { kind: 'verified_query', key: `which ${MARKER}?`, name: MARKER },
        ],
        concepts: [{ kind: 'concept', key: 'Customer', name: 'Customer', description: MARKER } as never],
      },
      acknowledged: { until: AT, byUserId: MARKER },
      ...({ question: MARKER, sql: MARKER, resolved: { question: MARKER } } as object),
    });
    const extra = { startedBy: { id: MARKER, name: MARKER }, errorCode: MARKER };
    const layers = [{ layer: 'warehouse' as const, status: 'ok' as const, checked: 1, openFindings: emptyCounts(), detail: MARKER }];
    const ontology = { ...ONTOLOGY, description: MARKER, errorMessage: MARKER };

    const out = toReportJson(run({ ...extra, layers } as never), [f], ontology);

    expect(out.findings[0].subject).toEqual({ kind: 'verified_query', key: QUERY_ID });
    expect(out.findings[0].affects.verifiedQueries).toEqual([{ key: QUERY_ID }]);
    expect(out.findings[0].affects.concepts).toEqual([{ key: 'Customer', name: 'Customer' }]);
    expect(out.findings[0].acknowledged).toEqual({ until: AT });
    expect(`${JSON.stringify(out)}${toReportMarkdown(run({ ...extra, layers } as never), [f], ontology)}`).not.toContain('zz_marker');
  });

  it('counts what it leaves out in omittedFindings', () => {
    const omitted = [
      finding(MARKER as never, { severity: 'breaking', evidence: { fields: [MARKER] } }),
      finding('table_removed', { severity: MARKER as never }),
      finding('table_removed', { layer: MARKER as never }),
      finding('table_removed', { subject: { kind: MARKER as never, key: MARKER } }),
      finding('verified_query_disabled', { subject: { kind: 'verified_query', key: `how many ${MARKER}?` } }),
    ];
    const known = finding('table_removed');

    const out = report([...omitted, known]);

    expect(out.omittedFindings).toBe(5);
    expect(out.findings.map((f) => f.id)).toEqual([known.id]);
    expect(problems(out)).toEqual([]);
    const text = markdown([...omitted, known]);
    expect(text).toContain('5 findings left out');
    expect(`${JSON.stringify(out)}${text}`).not.toContain('zz_marker');
  });

  it('has no omittedFindings when nothing is left out, and says so for one', () => {
    expect(report([finding('table_removed')])).not.toHaveProperty('omittedFindings');
    const text = markdown([finding(MARKER as never)]);
    expect(text).toContain('1 finding left out: this version of Knecta does not know its code.');
    expect(text).not.toContain('No findings.');
  });

  it('keeps a finding whose cause was left out in the Markdown list', () => {
    const cause = finding(MARKER as never, { severity: 'breaking' });
    const effect = finding('relationship_check_failed', {
      causedBy: cause.fingerprint,
      subject: { kind: 'relationship', key: 'orders_to_customers' },
    });
    expect(markdown([cause, effect])).toContain('#### Degraded: Relationship orders_to_customers');
  });
});

describe('doctor report role placeholder', () => {
  const statementOf = (statement: string) =>
    report([finding('table_unreadable', { treatment: { action: 'grant_read_access', params: { statement }, alternatives: [] } })])
      .findings[0].treatment.params.statement;

  it.each([
    'GRANT SELECT ON "crm"."customers" TO <role>;',
    'GRANT USAGE ON SCHEMA "crm" TO <role>;\nGRANT SELECT ON "crm"."customers" TO <role>;',
    'GRANT SELECT ("email") ON "crm"."customers" TO <role>;',
    'GRANT SELECT ON TABLE "crm"."customers" TO ROLE <role>;',
    "Give the connection's access key permission to list and read the files of crm.customers in the bucket.",
    "Give the connection's identity permission to list and read the files of crm.customers in the storage container.",
    "Give the connection's user read access to crm.customers.",
  ])('keeps the template %j', (statement) => {
    expect(statementOf(statement)).toBe(statement);
  });

  it.each([
    `GRANT SELECT ON "crm"."customers" TO "${MARKER}";`,
    `GRANT SELECT ON TABLE "crm"."customers" TO ROLE ${MARKER};`,
    `GRANT USAGE ON SCHEMA "crm" TO <role>;\nGRANT SELECT ON "crm"."customers" TO ${MARKER};`,
    `GRANT USAGE ON SCHEMA "crm" TO "${MARKER}"; GRANT SELECT ON "crm"."customers" TO <role>;`,
    `GRANT SELECT ON "crm"."customers" TO <role>; GRANT SELECT ON "crm"."customers" TO "${MARKER}";`,
    `GRANT SELECT ON "crm"."customers" TO "${MARKER}", <role>;`,
    `GRANT SELECT ON "crm"."customers" TO <role>;\n-- ${MARKER}`,
    `ALTER USER x PASSWORD '${MARKER}';`,
    MARKER,
  ])('drops %j', (statement) => {
    expect(statementOf(statement)).toBeUndefined();
  });
});

describe('doctor report of a dataset query over several connections (#676)', () => {
  const ABOUT = { reason: 'input_type_not_supported', sourceKeys: ['sales', 'ops'], sourceKey: 'ops', tables: ['crm.accounts'], tableSources: ['ops'], columns: ['billing_period'] };
  const subject = { kind: 'dataset' as const, key: 'customers_360', dataset: 'customers_360' };

  it.each([
    'query_dry_run_inconclusive',
    'query_dry_run_failed',
    'query_key_inconclusive',
    'relationship_proof_inconclusive',
    'metric_dry_run_inconclusive',
    'verified_query_dry_run_inconclusive',
  ] as const)('%s keeps the table, its connection and the column a reason is about', (code) => {
    const out = report([finding(code, { subject, evidence: { ...ABOUT, [MARKER]: MARKER } })]);
    expect(out.findings[0].evidence).toEqual(ABOUT);
    expect(problems(out)).toEqual([]);
  });

  it('keeps the table and the connection of each table that is gone', () => {
    const evidence = { sourceKeys: ['sales', 'ops'], tables: ['crm.accounts', 'shop.orders'], tableSources: ['ops', 'sales'], count: 2, existenceConfirmed: true };
    expect(report([finding('query_table_removed', { subject, evidence })]).findings[0].evidence).toEqual(evidence);
  });

  it('exports the treatment of such a table with names and the code of its reason only', () => {
    const params = { reason: 'input_type_not_supported', dataset: 'customers_360', table: 'crm.accounts', sourceKey: 'ops', column: 'billing_period' };
    const f = finding('query_key_inconclusive', {
      subject,
      evidence: ABOUT,
      treatment: { action: 'change_query_input', params: { ...params, [MARKER]: MARKER, sql: MARKER, statement: MARKER }, alternatives: [] },
    });
    const out = report([f]);
    expect(out.findings[0].treatment).toEqual({ action: 'change_query_input', params, alternatives: [] });
    expect(problems(out)).toEqual([]);
    expect(both([f])).not.toContain('zz_marker');
    expect(markdown([f])).toContain(
      '- Recommended treatment: Leave the column billing_period of the table crm.accounts (connection ops) out of the query of dataset customers_360, or create a view in that database that casts it and read the view instead.',
    );
  });

  it('leaves out a reason of the treatment that is no code of the list', () => {
    const treatment = { action: 'change_query_input' as const, params: { reason: `how many ${MARKER}?`, table: 'crm.accounts' }, alternatives: [] };
    const f = finding('query_key_inconclusive', { subject, evidence: { reason: 'input_too_large' }, treatment });
    expect(report([f]).findings[0].treatment.params).toEqual({ table: 'crm.accounts' });
    expect(both([f])).not.toContain('zz_marker');
  });
});

describe('doctor report JSON Schema', () => {
  it('refuses a report that breaks it, so that the checks below mean something', () => {
    const valid = report([finding('table_removed')]);
    expect(problems(valid)).toEqual([]);
    expect(problems({ ...valid, schema: 'other' })).not.toEqual([]);
    expect(problems({ ...valid, verdict: 'fine' })).not.toEqual([]);
    const [first] = valid.findings;
    const named = { ...first, affects: { ...first.affects, verifiedQueries: [{ key: QUERY_ID, name: 'x' }] } };
    expect(problems({ ...valid, findings: [named] })).not.toEqual([]);
    const { treatment: _treatment, ...without } = first;
    expect(problems({ ...valid, findings: [without] })).not.toEqual([]);
  });

  it.each(CODES)('accepts a finding of code %s with all the evidence it may hold', (code) => {
    const full = finding(code, {
      evidence: EVIDENCE_SAMPLE,
      causedBy: 'fingerprint-of-the-cause',
      carriedFromRunId: QUERY_ID,
      carriedFromCheckedAt: AT,
      acknowledged: { until: AT, byUserId: QUERY_ID },
      affects: {
        fields: [{ kind: 'field', key: 'customers.region_code', name: 'region_code' }],
        relationships: [{ kind: 'relationship', key: 'r', name: 'r' }],
        metrics: [{ kind: 'metric', key: 'm', name: 'm' }],
        concepts: [{ kind: 'concept', key: 'Customer', name: 'Customer' }],
        verifiedQueries: [{ kind: 'verified_query', key: QUERY_ID, name: QUERY_ID }],
        valueIndexFields: [{ kind: 'field', key: 'sales_regions.region_name', name: 'region_name' }],
      },
    });
    const out = report([full]);
    expect(out.findings.map((f) => f.code)).toEqual([code]);
    expect(problems(out)).toEqual([]);
    expect(out.schema).toBe(DOCTOR_REPORT_SCHEMA);
  });

  it('exports each evidence key of the sample under at least one code', () => {
    const seen = new Set(CODES.flatMap((code) => Object.keys(report([finding(code, { evidence: EVIDENCE_SAMPLE })]).findings[0].evidence)));
    expect([...seen].sort()).toEqual(Object.keys(EVIDENCE_SAMPLE).sort());
  });

  it.each(Object.keys(ACTIONS) as TreatmentAction[])('accepts the treatment %s, as recommendation and alternative', (action) => {
    const option = { action, params: PARAMS_SAMPLE };
    const out = report([finding('column_removed', { treatment: { ...option, alternatives: [option] } })]);
    expect(out.findings[0].treatment.action).toBe(action);
    expect(out.findings[0].treatment.alternatives).toHaveLength(1);
    expect(problems(out)).toEqual([]);
  });

  it('accepts an empty report and a run without a duration', () => {
    const out = report([], { verdict: 'healthy', counts: emptyCounts(), durationMs: null, layers: [] });
    expect(problems(out)).toEqual([]);
    expect(markdown([], { verdict: 'healthy', counts: emptyCounts(), durationMs: null })).toContain('No findings.');
  });

  it('lists the worst finding first and the whole ontology last within a severity', () => {
    const info = finding('new_table', { concepts: [] });
    const whole = finding('table_removed', { concepts: [] });
    const order = finding('table_removed', { concepts: ['Order'] });
    const customer = finding('table_removed', { concepts: ['Customer'] });
    expect(report([info, whole, order, customer]).findings.map((f) => f.id)).toEqual([customer.id, order.id, whole.id, info.id]);
  });
});

describe('doctor report Markdown', () => {
  const root = () =>
    finding('column_removed', {
      subject: { kind: 'column', key: 'customers.region_code', dataset: 'customers', field: 'region_code' },
      evidence: { fields: ['region_code'], renameCandidates: ['region_id'] },
      affects: {
        ...emptyAffects(),
        metrics: [{ kind: 'metric', key: 'Revenue by region', name: 'Revenue by region' }],
        verifiedQueries: [{ kind: 'verified_query', key: QUERY_ID, name: QUERY_ID }],
      },
      treatment: {
        action: 'remap_field',
        params: { dataset: 'customers', field: 'region_code', toColumn: 'region_id', dependents: '2' },
        alternatives: [{ action: 'remove_field', params: { dataset: 'customers', field: 'region_code' } }],
      },
    });

  it('matches the snapshot of the mock scenario', () => {
    serial = 100;
    const cause = root();
    const folded = finding('verified_query_will_fail', {
      subject: { kind: 'verified_query', key: QUERY_ID },
      causedBy: cause.fingerprint,
      evidence: { missingColumns: ['crm.customers.region_code'] },
    });
    const grant = finding('table_unreadable', {
      subject: { kind: 'table', key: 'warehouse.finance.invoices', source: 'warehouse.finance.invoices' },
      concepts: [],
      evidence: { reason: 'permission_denied' },
      treatment: {
        action: 'grant_read_access',
        params: { statement: 'GRANT SELECT ON "finance"."invoices" TO <role>;' },
        alternatives: [],
      },
    });
    const layers = DOCTOR_LAYERS.map((layer) => ({
      layer,
      status: layer === 'warehouse' ? ('issues' as const) : ('ok' as const),
      checked: 5,
      openFindings: layer === 'warehouse' ? { ...emptyCounts(), breaking: 1, inconclusive: 1 } : emptyCounts(),
    }));

    expect(markdown([folded, cause, grant], { layers, counts: { breaking: 1, degraded: 0, inconclusive: 1, info: 0 } })).toMatchSnapshot();
  });

  it('lists a folded finding under its cause and not on its own', () => {
    const cause = root();
    const folded = finding('verified_query_will_fail', { subject: { kind: 'verified_query', key: QUERY_ID }, causedBy: cause.fingerprint });
    const text = markdown([cause, folded]);
    expect(text).toContain(`- Explains 1 other finding:\n  - A verified query will fail (\`${QUERY_ID}\`)`);
    expect(text.match(/^#### /gm)).toHaveLength(1);
  });

  it('never shows a name as markup', () => {
    const hostile = 'x`y|z*w <img src=a> [l](http://h) ~~s~~ & a_ _b \\ \n# Injected\r\n| a | b |';
    const f = finding('concept_mapping_broken', {
      subject: { kind: 'concept', key: hostile },
      concepts: [hostile, hostile],
      affects: { ...emptyAffects(), metrics: [{ kind: 'metric', key: hostile, name: hostile }] },
      evidence: { missingDatasets: [hostile] },
      treatment: { action: 'open_concept_mapping', params: { concept: hostile }, alternatives: [] },
    });

    const text = markdown([f], {}, { id: ONTOLOGY.id, name: hostile });

    expect(text).not.toMatch(/(?<!\\)</);
    expect(text).not.toMatch(/(?<!\\)\[l\]/);
    expect(text).not.toMatch(/^\s*# Injected/m);
    expect(text).not.toMatch(/(?<!\\)`y/);
    expect(text).not.toMatch(/x\\`y(?<!\\)\|/);
    for (const special of ['\\`', '\\|', '\\*', '\\<img', '\\[l\\]', '\\~', '\\&', 'a\\_ \\_b', '\\\\']) expect(text).toContain(special);
    // The table of layers keeps its five lines of three columns
    const rows = text.split('\n').filter((l) => l.startsWith('|'));
    expect(rows).toHaveLength(2 + DOCTOR_LAYERS.length);
    for (const row of rows) expect(row.split(/(?<!\\)\|/)).toHaveLength(5);
    expect(text.split('\n').filter((l) => /^#{1,6} /.test(l))).toHaveLength(5);
  });

  it('keeps a grant statement inside its code block', () => {
    const statement = 'GRANT SELECT ON "crm"."a```b````c" TO <role>;';
    const text = markdown([
      finding('table_unreadable', { treatment: { action: 'grant_read_access', params: { statement }, alternatives: [] } }),
    ]);
    expect(text).toContain(`  \`\`\`\`\`text\n  ${statement}\n  \`\`\`\`\``);
    expect(text).toContain('Replace \\<role\\> in the statement');
  });

  it('shows a layer the run says nothing about as not examined', () => {
    const text = markdown([], { layers: [] });
    expect(text.match(/\| Not examined \|/g)).toHaveLength(DOCTOR_LAYERS.length);
  });

  it('dates what a full examination found and what was acknowledged', () => {
    const f = finding('relationship_orphan_rows', {
      carriedFromRunId: QUERY_ID,
      carriedFromCheckedAt: '2026-12-01T00:00:00.000Z',
      acknowledged: { until: '2027-01-15T00:00:00.000Z', byUserId: QUERY_ID },
    });
    const text = markdown([f]);
    expect(text).toContain('Found by the full examination on 2026-12-01.');
    expect(text).toContain('- Acknowledged until 2027-01-15');
    expect(text).not.toContain(QUERY_ID);
  });
});

describe('doctor report with acknowledged findings (OD.11)', () => {
  const PERSON = '33333333-3333-4333-8333-333333333333';
  const acknowledged = { until: '2027-01-15T00:00:00.000Z', byUserId: PERSON };
  /** The run as it is read with the acknowledgements in force. */
  const judged = (findings: DoctorFinding[], notes: string[] = []) => {
    const layers = DOCTOR_LAYERS.map((layer) => ({
      layer,
      status: findings.some((f) => f.layer === layer && f.severity !== 'info') ? ('issues' as const) : ('ok' as const),
      checked: 3,
      ...(layer === 'warehouse' ? { notes } : {}),
    }));
    return judgeRun(layers, findings, (fingerprint) => findings.some((f) => f.fingerprint === fingerprint && f.acknowledged));
  };
  const sectionOf = (text: string, heading: string) => text.split(`\n## ${heading}\n`)[1]?.split('\n## ')[0];

  it('says that no problem is open, not that none was found', () => {
    const findings = [finding('column_removed', { acknowledged })];
    const text = markdown(findings, judged(findings));

    expect(text).toContain('**Healthy: No open problems**');
    expect(text).toContain('Acknowledged findings are still there.');
    expect(text).not.toContain('No problems found');
    expect(text).toContain('- Findings: none open\n- Acknowledged: 1 finding, not in the counts above');
    expect(sectionOf(text, 'Findings')).toContain('No open findings.');
    expect(sectionOf(text, 'Acknowledged findings')).toContain('- Acknowledged until 2027-01-15');
    expect(text).toContain('| Affected | Explained by another layer, or acknowledged.');
  });

  it('says so too when an open finding for information is left in the same layer', () => {
    const findings = [finding('column_removed', { acknowledged }), finding('new_table', { concepts: [] })];
    const text = markdown(findings, judged(findings));

    expect(text).toContain('**Healthy: No open problems**');
    expect(text).toContain('- Findings: 1 info');
    expect(sectionOf(text, 'Findings')).not.toContain('Breaking');
  });

  it('does not call an ontology healthy that could not be examined in full', () => {
    const findings = [finding('column_removed', { acknowledged })];
    const text = markdown(findings, judged(findings, ['schemas_not_listed:1']));

    expect(text).toContain('**Needs attention: Some things could not be checked**');
    expect(text).toContain('No open problem was found in what was examined; the acknowledged ones are still there.');
  });

  it('keeps an open finding apart from an acknowledged one, with what each explains', () => {
    const cause = finding('table_removed', { acknowledged });
    const folded = finding('verified_query_will_fail', { subject: { kind: 'verified_query', key: QUERY_ID }, causedBy: cause.fingerprint });
    const findings = [cause, folded, finding('metric_check_failed', { subject: { kind: 'metric', key: 'Revenue' } })];
    const text = markdown(findings, judged(findings));

    expect(text).toContain('- Findings: 1 degraded\n- Acknowledged: 1 finding, not in the counts above');
    expect(sectionOf(text, 'Findings')).toContain('Degraded:');
    expect(sectionOf(text, 'Findings')).not.toContain('Breaking:');
    expect(sectionOf(text, 'Acknowledged findings')).toContain('- Explains 1 other finding:');
  });

  it('writes the end time and never the person', () => {
    const findings = [finding('column_removed', { acknowledged })];
    const out = report(findings, judged(findings));

    expect(problems(out)).toEqual([]);
    expect(out).toMatchObject({ verdict: 'healthy', counts: emptyCounts() });
    expect(out.findings[0].acknowledged).toEqual({ until: acknowledged.until });
    expect(`${JSON.stringify(out)}${markdown(findings, judged(findings))}`).not.toContain(PERSON);
  });
});

describe('doctor report file name', () => {
  it.each([
    ['Commercial operations', 'ontology-doctor-commercial-operations-2026-12-20.json'],
    ['  Operación Ñandú / 2026!! ', 'ontology-doctor-operacion-nandu-2026-2026-12-20.json'],
    ['"; rm -rf\r\nX-Evil: 1', 'ontology-doctor-rm-rf-x-evil-1-2026-12-20.json'],
    ['../../etc/passwd', 'ontology-doctor-etc-passwd-2026-12-20.json'],
    ['日本語', 'ontology-doctor-2026-12-20.json'],
    ['', 'ontology-doctor-2026-12-20.json'],
    [`${'a'.repeat(59)} tail`, `ontology-doctor-${'a'.repeat(59)}-2026-12-20.json`],
  ])('of %j', (name, expected) => {
    expect(reportFilename(name, AT, 'json')).toBe(expected);
  });

  it('takes the extension of the format and the UTC day the run finished', () => {
    expect(reportFilename('Retail', '2026-12-31T23:59:59.999Z', 'md')).toBe('ontology-doctor-retail-2026-12-31.md');
  });
});

describe('a diagnosis of the fixture, exported (OD.12 redaction)', () => {
  const SECRET = 'zzsecret';
  const FULL_AT = new Date('2026-12-19T02:00:00.000Z');
  const FULL_RUN_ID = '33333333-3333-4333-8333-333333333333';
  // The fixture has no dataset from a query: their codes are exported in `query-dataset-export.spec.ts` (#675)
  const FULL_CODES = CODES.filter((code) => FINDING_CATALOGUE[code].tier === 'full' && !code.startsWith('query_'));

  /** The fixture with a planted text in everything a check-up reads and must not repeat. */
  function plantedFixture(vary: (input: DependencyInput) => void): DependencyInput {
    const input = doctorFixture(vary);
    const document = input.model.semantic_model[0] as unknown as Record<string, unknown>;
    document.description = `${SECRET}-model-description`;
    for (const dataset of input.model.semantic_model[0].datasets) {
      Object.assign(dataset, { description: `${SECRET}-dataset-description`, ai_context: `${SECRET}-context` });
    }
    return input;
  }

  const inputsOf = (input: DependencyInput, over: Partial<DoctorInputs> = {}): DoctorInputs => ({
    ontology: { id: ONTOLOGY.id, status: 'ready', sourceModelHash: 'older' },
    semanticModel: { id: 'model-1', modelVersion: 1, model: input.model, sources: ONE_SOURCE },
    dialect: 'postgresql',
    conceptMappings: [],
    dependencyConcepts: input.conceptMappings,
    projectionStale: true,
    valueIndexStats: [],
    verifiedQueries: input.verifiedQueries.map((q) => ({ ...q, hasValidationError: false, updatedAt: new Date('2026-12-01T00:00:00.000Z') })),
    elements: [],
    ...over,
  });

  /** Runs the stages of a tier over stubbed reads and prepares the result as the run service stores it. */
  async function check(pipeline: DoctorPipeline, over: Pick<DoctorReportRun, 'id' | 'tier'>, full: Partial<DoctorRunContext['settings']['full']> = {}) {
    const ctx = pipeline.createContext({
      run: { ...over, ontologyId: ONTOLOGY.id, trigger: 'manual' },
      settings: { ...DEFAULT_ONTOLOGY_DOCTOR_SETTINGS, full: { ...DEFAULT_ONTOLOGY_DOCTOR_SETTINGS.full, ...full } },
      signal: new AbortController().signal,
      startedAt: new Date(),
      progress: async () => undefined,
    });
    for (const stage of pipeline.stagesOf(over.tier)) await stage.run(ctx);
    ctx.gate?.close();
    await pipeline.takeOverFullResults(ctx);
    const prepared = prepareFindings({
      findings: ctx.findings,
      firstSeen: new Map(),
      now: new Date(AT),
      treatment: { index: ctx.source!.index, connection: { dbType: 'postgresql' } },
    });
    const findings = prepared.map(
      (f, n): DoctorFinding => ({
        ...f,
        id: `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`,
        firstSeenAt: f.firstSeenAt.toISOString(),
        carriedFromRunId: f.carriedFromRunId ?? null,
        carriedFromCheckedAt: f.carriedFromCheckedAt?.toISOString() ?? null,
        acknowledged: null,
      }),
    );
    const examined = run({ ...over, ...judgeRun([...ctx.layers.values()], prepared) });
    return { run: examined, findings, prepared, modelHash: ctx.source!.modelHash };
  }

  /** Valid, with nothing planted, and with everything the checks raised. Returns both exports. */
  function expectComplete({ run: examined, findings }: { run: DoctorReportRun; findings: DoctorFinding[] }) {
    const out = toReportJson(examined, findings, ONTOLOGY);
    const text = toReportMarkdown(examined, findings, ONTOLOGY);
    expect(problems(out)).toEqual([]);
    expect(`${JSON.stringify(out)}${text}`).not.toContain(SECRET);
    expect(out.findings).toHaveLength(findings.length);
    expect(out).not.toHaveProperty('omittedFindings');
    for (const { id, code, evidence, treatment, carriedFromRunId, carriedFromCheckedAt } of findings) {
      expect(out.findings.find((e) => e.id === id)).toMatchObject({ code, treatment, carriedFromRunId, carriedFromCheckedAt });
      expect({ code, evidence: out.findings.find((e) => e.id === id)!.evidence }).toEqual({ code, evidence });
    }
    expect(out.layers.map((l) => l.notes)).toEqual(examined.layers.map((l) => l.notes ?? []));
    return { out, text };
  }

  it('is valid, complete and holds none of the planted texts', async () => {
    const input = plantedFixture((i) => {
      i.verifiedQueries = [
        { id: QUERY_ID, status: 'active', sql: `SELECT region_code, '${SECRET}-literal' FROM crm.customers WHERE name = '${SECRET}-value'` },
      ];
    });
    const { reader } = catalogReader(warehouseOf(input, (w) => dropColumn(w, 'crm.customers', 'region_code')));
    const inputs = { load: async () => inputsOf(input), loadLastFullRun: async () => null };

    const { out } = expectComplete(await check(new DoctorPipeline(inputs as never, reader, {} as never, {} as never, {} as never), { id: run().id, tier: 'quick' }));

    expect(out.findings.map((f) => f.code)).toEqual(expect.arrayContaining(['column_removed', 'verified_query_will_fail']));
    expect(out.findings.find((f) => f.code === 'column_removed')!.treatment.action).not.toBe('none');
  });

  describe('a full examination, and the quick check-up after it', () => {
    const SLOW_QUERY = '44444444-4444-4444-8444-444444444444';
    const PROOFS: Record<string, Parameters<typeof proofAnswer>[1]> = {
      crm: { hit: false, matchedDistinct: 0, orphanRows: 1000 },
      sales_regions: { orphanRows: 45 },
    };

    /** A full examination that raises each of its codes, and the pipeline of a quick one that finds it. */
    async function examineBoth(modelChanged = false) {
      const input = plantedFixture((i) => {
        i.model.semantic_model[0].metrics!.push(metric('Empty total', 'SUM(invoices.total)'), metric('Slow total', 'MAX(orders.amount)'), metric('Share of one customer', 'SUM(CASE WHEN orders.customer_id = 1 THEN orders.amount END) / NULLIF(SUM(orders.amount), 0)'), metric('One too many', 'MIN(orders.amount)'));
        i.verifiedQueries = [
          { id: QUERY_ID, status: 'active', sql: `SELECT name FROM crm.customers WHERE customer_id = '${SECRET}-literal'` },
          { id: SLOW_QUERY, status: 'active', sql: `SELECT carrier FROM ops.shipments_legacy WHERE carrier = '${SECRET}-value'` },
        ];
      });
      const slow = () => engineError(`canceling statement near ${SECRET}`, '57014');
      const answer = (sql: string) => {
        if (/shipments_legacy|MAX\(/i.test(sql)) throw slow();
        const refused = /-literal|COUNT\(DISTINCT/i.test(sql);
        return { data: refused ? { ok: false, error: `invalid input syntax: "${SECRET}"`, code: '22P02' } : { ok: true } };
      };
      const discovery = fakeClient({
        runRelationshipProof: async (_c: string, _d: string, request: RelationshipProofRequest) => {
          const text = JSON.stringify(request);
          if (text.includes('shipments_legacy')) throw slow();
          const target = /sales_regions/.test(text) ? 'sales_regions' : /customers/.test(text) ? 'crm' : '';
          return { data: proofAnswer(request, PROOFS[target], target === 'sales_regions' ? 'region_code' : target ? 'customer_id' : 'order_id') };
        },
        validateQuery: async (_c: string, sql: string) => answer(sql),
        executeQuery: async (_c: string, sql: string) => {
          const { data } = answer(sql);
          if (!data.ok) throw engineError(data.error!, data.code);
          // The test by group (#883): 3 groups, 1 empty, 2 that tell something
          if (/metric_groups/.test(sql)) return { data: { columns: ['n1', 'n2', 'n3'], rows: [[3, 1, 2]], rowCount: 1, truncated: false } };
          return { data: { columns: ['v'], rows: [[/total/i.test(sql) ? null : 1]], rowCount: 1, truncated: false } };
        },
      });
      const { reader } = catalogReader(warehouseOf(input));
      const inputs = { load: async () => inputsOf(input, { valueIndexStats: [{ dataset: 'customers', field: 'name', indexed: true, reasonSkipped: null, distinctCount: 3 }] }), loadLastFullRun: async (): Promise<unknown> => null };
      const pipeline = new DoctorPipeline(inputs as never, reader, discovery as never, {} as never, {} as never);

      const full = await check(pipeline, { id: FULL_RUN_ID, tier: 'full' }, { maxMetrics: 5 });
      const modelHash = modelChanged ? 'another' : full.modelHash;
      const stored = full.prepared.map((f: PreparedFinding) => ({ ...f }));
      inputs.loadLastFullRun = async () => ({ run: { id: FULL_RUN_ID, modelHash, startedAt: FULL_AT, finishedAt: FULL_AT }, findings: stored });
      return { full, quick: await check(pipeline, { id: run().id, tier: 'quick' }) };
    }

    const fullOnly = (findings: readonly { code: DoctorFindingCode }[]) => findings.map((f) => f.code).filter((c) => FULL_CODES.includes(c));

    it('exports each code of the full tier with its evidence and treatment', async () => {
      const { full } = await examineBoth();

      const { out, text } = expectComplete(full);

      expect([...new Set(fullOnly(out.findings))].sort()).toEqual([...FULL_CODES].sort());
      expect(out.run.tier).toBe('full');
      const evidenceOf = (code: DoctorFindingCode, key?: string) => out.findings.find((f) => f.code === code && (!key || f.subject.key === key))!.evidence;
      expect(evidenceOf('relationship_proof_failed')).toMatchObject({ reason: 'join_empty', orphanRows: 1000 });
      expect(evidenceOf('relationship_orphan_rows')).toMatchObject({ orphanRows: 45, orphanPercent: 4.5 });
      expect(evidenceOf('metric_dry_run_failed', 'Customers per region')).toMatchObject({ reason: 'dry_run_failed', engineCode: '22P02' });
      expect(evidenceOf('metric_dry_run_failed', 'Empty total')).toEqual({ reason: 'returns_null' });
      expect(evidenceOf('metric_null_for_groups', 'Share of one customer')).toEqual({ dimension: 'customers.name', groups: 3, emptyGroups: 1 });
      expect(evidenceOf('verified_query_dry_run_inconclusive')).toEqual({ reason: 'timeout', engineCode: '57014' });
      expect(evidenceOf('examination_incomplete')).toEqual({ notChecked: 1, reason: 'over_limit' });
      expect(text).toContain('Metric Empty total returns nothing');
      expect(text).toContain('Run the full examination again.');
      expect(text).not.toContain('Found by the full examination on');
    });

    it('exports what a quick check-up carried with the run and the day it was found', async () => {
      const { full, quick } = await examineBoth();

      const { out, text } = expectComplete(quick);

      const carried = out.findings.filter((f) => f.carriedFromRunId);
      expect(fullOnly(carried).sort()).toEqual(fullOnly(full.findings).sort());
      expect(fullOnly(out.findings)).toHaveLength(carried.length);
      for (const f of carried) expect(f).toMatchObject({ carriedFromRunId: FULL_RUN_ID, carriedFromCheckedAt: FULL_AT.toISOString() });
      expect(text.split('Found by the full examination on 2026-12-19.')).toHaveLength(carried.length + 1);
    });

    it('says that the full results are older than the model, and exports none of them', async () => {
      const { quick } = await examineBoth(true);

      const { out, text } = expectComplete(quick);

      expect(fullOnly(out.findings)).toEqual([]);
      expect(out.layers.find((l) => l.layer === 'semantic_model')!.notes).toContain('full_results_stale:5');
      expect(text).toContain('The results of the full examination are older than the model. Run a full examination.');
    });
  });
});
