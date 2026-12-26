/** OD.12 (#580, epic #565): the server copy of the sentences of the diagnosis page. */
import { readFileSync } from 'fs';
import { basename, dirname, join } from 'path';
import * as ts from 'typescript';
import {
  DOCTOR_LAYERS,
  FINDING_CATALOGUE,
  doctorSubject,
  emptyAffects,
  type DoctorEvidence,
  type DoctorFindingCode,
  type DoctorSubject,
  type TreatmentAction,
  type TreatmentOption,
} from '../doctor.types';
import * as server from '../finding-text';
import { DOCTOR_SEVERITIES, emptyCounts } from '../verdict';

const { FINDING_TEXT, findingText, parseLayerNote, treatmentText } = server;
type FindingTextInput = server.FindingTextInput;

const CODES = Object.keys(FINDING_CATALOGUE).sort() as DoctorFindingCode[];

const SERVER_FILE = join(__dirname, '../finding-text.ts');
const WEB_FILE = join(__dirname, '../../../../../web/src/components/ontologies/doctor/findingText.ts');

const bare = (code: DoctorFindingCode): FindingTextInput => ({
  code,
  severity: FINDING_CATALOGUE[code].defaultSeverity,
  subject: { kind: 'ontology', key: 'ontology' },
  evidence: {},
  concepts: [],
  affects: emptyAffects(),
});

describe('server finding text', () => {
  it('has a sentence for exactly the finding codes', () => {
    expect(Object.keys(FINDING_TEXT).sort()).toEqual(CODES);
  });

  it.each(CODES)('says something about %s without any evidence', (code) => {
    const { title, sentence } = findingText(bare(code));
    for (const text of [title, sentence]) {
      expect(text.trim()).not.toBe('');
      expect(text).not.toMatch(/undefined|null|NaN|\[object/);
    }
  });

  // As the web says it (`needsFullExamination`): a quick check-up only repeats the last result
  it.each(['metric_dry_run_inconclusive', 'relationship_proof_inconclusive', 'verified_query_dry_run_inconclusive', 'examination_incomplete'] as const)(
    'asks for a full examination again for %s',
    (code) => {
      expect(treatmentText({ action: 'rerun_checkup', params: {} }, bare(code))).toBe('Run the full examination again.');
    },
  );

  const REPEATS = Object.entries(server.SAME_RESULT).flatMap(([code, texts]) => Object.keys(texts!).map((reason) => [code as DoctorFindingCode, reason] as const));

  it.each(REPEATS)('%s with %s: says what to do instead of another examination, and not that it did not finish', (code, reason) => {
    const f = { ...bare(code), evidence: { reason } };
    expect(treatmentText({ action: 'rerun_checkup', params: {} }, f)).toMatch(/^Another examination .+\.$/);
    expect(findingText(f).sentence).not.toContain('did not finish');
  });

  it.each(['timeout', 'permission_denied', 'query_failed', 'connection_failed', 'duckdb_failed', 'constructor'])('a proof that ended with %s did not finish, and can be run again', (reason) => {
    const f = { ...bare('relationship_proof_inconclusive'), evidence: { reason } };
    expect(findingText(f).sentence).toMatch(/^The proof did not finish, so/);
    expect(treatmentText({ action: 'rerun_checkup', params: {} }, f)).toBe('Run the full examination again.');
  });

  it('a proof that ran to its end could not decide', () => {
    for (const reason of ['no_decoy_columns', 'dense_integer_keys', 'no_rows', 'sample_too_small', 'unsupported_type']) {
      expect(findingText({ ...bare('relationship_proof_inconclusive'), evidence: { reason } }).sentence).toMatch(/^The proof could not decide, so/);
    }
  });

  it('says that a stored check ended without a result, and what to do (#627)', () => {
    const proof = { ...bare('relationship_check_inconclusive'), subject: doctorSubject.relationship('orders_to_customers'), evidence: { reason: 'no_rows' } };
    expect(findingText(proof)).toEqual({
      title: 'Relationship orders_to_customers could not be proved',
      sentence: 'Its last check ended without a result, so it is not reported as healthy. No row of the source table has a value in the joined columns.',
    });
    expect(treatmentText({ action: 'review_relationship', params: {} }, proof)).toBe(
      'Review the relationship: run its proof again, or keep it if you know the join is right.',
    );
    const metric = { ...bare('metric_check_inconclusive'), subject: doctorSubject.metric('orders::Revenue') };
    expect(findingText(metric).title).toBe('Metric Revenue could not be checked');
    expect(treatmentText({ action: 'edit_metric', params: {} }, metric)).toBe('Open the metric and check it again, or correct its formula.');
  });

  it('says how many elements were never checked (#627)', () => {
    expect(server.layerNoteText('stored_checks_not_run:12')).toBe('12 relationships and metrics have never been checked. A full examination tests them.');
    expect(server.layerNoteText('stored_checks_not_run:1')).toBe('1 relationship or metric has never been checked. A full examination tests it.');
  });

  it('says which column cannot be carried into the join of a query over several connections, and what to do (#676)', () => {
    const dataset = doctorSubject.dataset('customers_360');
    const evidence = { reason: 'input_type_not_supported', sourceKeys: ['sales', 'ops'], tables: ['crm.accounts'], tableSources: ['ops'], columns: ['billing_period'], sourceKey: 'ops' };
    expect(findingText({ ...bare('query_key_inconclusive'), subject: dataset, evidence }).sentence).toBe(
      'A column of a table it reads has a type or a value that Knecta cannot carry exactly into the join of a query over several connections. Nothing was joined, so it was not checked. Leave the column out of the query, or create a view in that database that casts it. The column is billing_period of table crm.accounts, on connection ops. The key is not reported as unique.',
    );
    // Without the column the table is still named
    const { columns: _, ...noColumn } = evidence;
    expect(findingText({ ...bare('query_dry_run_inconclusive'), subject: dataset, evidence: noColumn }).sentence).toContain(' The table is crm.accounts, on connection ops. The dataset and what depends on it are not reported as healthy.');
    // Running it again changes nothing
    for (const code of ['query_key_inconclusive', 'query_dry_run_inconclusive', 'metric_dry_run_inconclusive', 'verified_query_dry_run_inconclusive'] as const) {
      expect(treatmentText({ action: 'rerun_checkup', params: {} }, { ...bare(code), evidence })).toBe('Another examination gives the same result while the column has this type or value.');
    }
    const metric = findingText({ ...bare('metric_dry_run_inconclusive'), evidence }).sentence;
    expect(metric).toContain('It has no dry run that could judge it');
    expect(metric).toContain('a column of one of those tables has a type or a value that Knecta cannot carry exactly into the join. Nothing was joined, so it was not checked.');
    expect(metric).toMatch(/ The column is billing_period of table crm\.accounts, on connection ops\.$/);
  });

  it('says what to do about the table that kept a check over a dataset query from running, by the reason (#676)', () => {
    const quick = { ...bare('query_dry_run_inconclusive'), subject: doctorSubject.dataset('customers_360') };
    const full = { ...bare('query_key_inconclusive'), subject: doctorSubject.dataset('customers_360') };
    const at = { dataset: 'customers_360', table: 'crm.accounts', sourceKey: 'ops' };
    const text = (params: TreatmentOption['params'], f: FindingTextInput = quick) => treatmentText({ action: 'change_query_input', params }, f);

    expect(text({ reason: 'input_type_not_supported', ...at, column: 'billing_period' })).toBe(
      'Leave the column billing_period of the table crm.accounts (connection ops) out of the query of dataset customers_360, or create a view in that database that casts it and read the view instead. Another examination gives the same result until then.',
    );
    expect(text({ reason: 'input_type_not_supported', ...at })).toBe(
      'Leave the column of the table crm.accounts (connection ops) that cannot be carried over out of the query of dataset customers_360, or create a view in that database that casts it and read the view instead. Another examination gives the same result until then.',
    );
    expect(text({ reason: 'input_too_large', ...at })).toBe(
      'Narrow the table crm.accounts (connection ops) with a view in that database and read the view in the query of dataset customers_360, or ask an administrator to raise the row limit of a query over several connections in Administration. Then run the check-up again.',
    );
    expect(text({ reason: 'permission_denied', ...at })).toBe('Give the login of the connection read access to the table crm.accounts (connection ops), then run the check-up again.');
    // What only the full examination tests is confirmed by one
    expect(text({ reason: 'input_too_large', ...at }, full)).toMatch(/ Then run the full examination again\.$/);
    expect(text({ reason: 'permission_denied', dataset: 'customers_360' }, full)).toBe(
      'Give the login of the connection read access to the tables the query of dataset customers_360 reads, then run the full examination again.',
    );
    expect(treatmentText({ action: 'grant_read_access', params: {} }, full)).toBe('Ask the warehouse administrator to grant read access, then run the full examination again.');
    expect(treatmentText({ action: 'grant_read_access', params: {} }, quick)).toBe('Ask the warehouse administrator to grant read access, then run the check-up again.');
    // Without a dataset or a table it is still a sentence, and never the one about stating a connection
    for (const reason of ['input_type_not_supported', 'input_too_large', 'permission_denied', 'something_else']) {
      for (const f of [quick, full, bare('metric_dry_run_inconclusive')]) {
        expect(text({ reason }, f)).toMatch(/^[A-Z][^]+\.$/);
        expect(text({ reason }, f)).not.toMatch(/undefined|null|State the connection/);
      }
    }
    expect(text({}, full)).toBe('Run the full examination again.');
  });

  it('says that a login can no longer read a table of a dataset query: not checked, never broken (#676)', () => {
    const evidence = { reason: 'permission_denied', sourceKeys: ['sales', 'ops'], tables: ['crm.accounts'], tableSources: ['ops'], sourceKey: 'ops' };
    for (const code of ['query_key_inconclusive', 'query_dry_run_inconclusive'] as const) {
      const { sentence } = findingText({ ...bare(code), subject: doctorSubject.dataset('customers_360'), evidence });
      expect(sentence).toMatch(/^The login of a connection can no longer read a table it reads, or cannot tell whether the table exists\. Nothing was run, so it was not checked\. The table is crm\.accounts, on connection ops\./);
    }
    // Elsewhere the reason keeps its sentence
    expect(findingText({ ...bare('table_unreadable'), evidence: { reason: 'permission_denied' } }).sentence).toContain('Permission was denied for the Knecta warehouse role.');
  });

  it('names the connection a removed column was on (#676)', () => {
    const f = { ...bare('column_removed'), subject: doctorSubject.column('orders', 'amount') };
    expect(findingText(f)).toEqual({ title: 'Column orders.amount no longer exists', sentence: 'The model uses it and the warehouse no longer has it.' });
    expect(findingText({ ...f, evidence: { sourceKey: 'billing', renameCandidates: ['total'] } })).toEqual({
      title: 'Column orders.amount (billing) no longer exists',
      sentence: 'The model uses it and the connection billing no longer has it. The same table has a column of a matching type that the model does not use, total: likely a rename.',
    });
  });

  it('says which field a metric is empty by, and what to do, or nothing if no value is right (#883)', () => {
    const f = { ...bare('metric_null_for_groups'), subject: doctorSubject.metric('orders::Return rate') };
    expect(findingText({ ...f, evidence: { dimension: 'orders.channel', groups: 3, emptyGroups: 1 } })).toEqual({
      title: 'Metric Return rate is empty for some groups',
      sentence: 'By orders.channel, 1 of 3 groups has rows but no value, because no row meets the condition of the numerator. An answer shows nothing there, not 0.',
    });
    expect(findingText({ ...f, evidence: { dimension: 'orders.channel', groups: 1200, emptyGroups: 2 } }).sentence).toMatch(/^By orders\.channel, 2 of 1,200 groups have rows but no value,/);
    expect(findingText(f).sentence).toMatch(/^Some groups have rows but no value,/);
    expect(treatmentText({ action: 'edit_metric', params: { metric: 'orders::Return rate' } }, f)).toBe(
      'If 0 is the right answer there, put COALESCE(..., 0) around each conditional sum in the numerator of the metric Return rate, and keep NULLIF on the denominator only. If no value is right, nothing needs to change.',
    );
    expect(FINDING_CATALOGUE.metric_null_for_groups).toEqual({ layer: 'semantic_model', defaultSeverity: 'info', tier: 'full' });
  });

  it('says whether the dry run or only the test by group of a metric gave no result (#883)', () => {
    const f = { ...bare('metric_dry_run_inconclusive'), subject: doctorSubject.metric('orders::Return rate') };
    expect(findingText({ ...f, evidence: { reason: 'timeout' } })).toMatchObject({
      title: 'Metric Return rate could not be tested',
      sentence: expect.stringMatching(/^Its dry run did not finish, so it is not reported as healthy\./),
    });
    expect(findingText({ ...f, evidence: { reason: 'timeout', dimension: 'stores.country' } })).toEqual({
      title: 'Metric Return rate could not be tested by group',
      sentence: expect.stringMatching(/^It runs over all rows, and its test by stores\.country did not finish, so it is not reported as healthy\. .+/),
    });
  });

  it('reads no layer note from the prototype', () => {
    expect(parseLayerNote('constructor')).toBeNull();
    expect(parseLayerNote('toString:1')).toBeNull();
  });
});

/** The web module, with what it imports from its own folder and the Doctor service. The API client is left out. */
function loadWeb(file: string): Record<string, unknown> {
  const options = { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 };
  const code = ts.transpileModule(readFileSync(file, 'utf8'), { compilerOptions: options }).outputText;
  const exports: Record<string, unknown> = {};
  const load = (name: string) => (basename(name) === 'api' ? {} : loadWeb(join(dirname(file), `${name}.ts`)));
  new Function('exports', 'require', code)(exports, load);
  return exports;
}

/** The keys of `const <name> = { … };` in a source file. */
function keysOf(file: string, name: string): string[] {
  const source = readFileSync(file, 'utf8');
  const start = source.search(new RegExp(`const ${name}\\b`));
  expect(start).toBeGreaterThan(-1);
  const body = source.slice(start, source.indexOf('\n};', start));
  return [...body.matchAll(/^ {2}([a-z][a-z0-9_]*):/gm)].map((m) => m[1]).sort();
}

describe('the web says the same', () => {
  const web = loadWeb(WEB_FILE) as unknown as typeof server;
  // With the reasons of the findings about a dataset from a query (#675)
  const QUERY_REASON_CODES = keysOf(SERVER_FILE, 'QUERY_REASONS');
  const REASON_CODES = [...new Set([...keysOf(SERVER_FILE, 'REASONS'), ...QUERY_REASON_CODES])].sort();
  const NOTE_CODES = keysOf(SERVER_FILE, 'NOTES');

  const SUBJECTS: DoctorSubject[] = [
    { kind: 'ontology', key: 'ontology' },
    { kind: 'table', key: 'crm.customers', source: 'warehouse.crm.customers' },
    { kind: 'field', key: 'customers.region_code', dataset: 'customers', field: 'region_code' },
    doctorSubject.relationship('orders_to_customers'),
    doctorSubject.metric('orders::Revenue'),
    doctorSubject.verifiedQuery('11111111-1111-4111-8111-111111111111'),
    doctorSubject.dataset('top_customers'),
    doctorSubject.column('top_customers', 'total'),
  ];
  const LISTS = ['queryDatasets', 'rules', 'tables', 'columns', 'datasets', 'fields', 'missing', 'missingDatasets', 'missingFields', 'missingTables', 'missingColumns', 'renameCandidates', 'hiddenColumns'];
  const evidenceWith = (names: string[], n: number): DoctorEvidence => ({
    ...Object.fromEntries(LISTS.map((key) => [key, names])),
    count: n,
    notChecked: n,
    orphanRows: n,
    orphanPercent: n / 7,
    storedType: 'integer',
    liveType: 'text',
  });
  const EVIDENCE: DoctorEvidence[] = [
    {},
    evidenceWith(['one'], 1),
    evidenceWith(['one', 'two'], 2),
    { ...evidenceWith(['one', 'two', 'three', 'four'], 1234), partial: true, existenceConfirmed: false },
    { orphanRows: 1 },
    ...REASON_CODES.map((reason) => ({ reason })),
    // Between two sources
    ...REASON_CODES.map((reason) => ({ reason, sourceKeys: ['ventas', 'ops'] })),
    { sourceKeys: ['ventas', 'ops'], sampledKeys: 5000, matchedKeys: 4800, matchRate: 0.96, sourceKey: 'ops' },
    { reason: 'join_empty', sourceKeys: ['ventas', 'ops'], sampledKeys: 1000, matchedKeys: 0, matchRate: 0, zeroPaddingMatchRate: 0.985 },
    { reason: 'low_containment', sourceKeys: ['ventas', 'ops'], sampledKeys: 1000, matchedKeys: 300, matchRate: 0.3, zeroPaddingMatchRate: 0.3 },
    // On one of several connections
    { ...evidenceWith(['one', 'two'], 2), sourceKey: 'ops' },
    { sourceKey: 'ops', datasets: ['ops_customers', 'staff'], count: 2, reason: 'unreachable' },
    { sourceKey: 'ops', datasets: ['one', 'two', 'three', 'four'], count: 12 },
    { sourceKey: 'ops', partial: true, hiddenColumns: ['one'], count: 1, reason: 'permission_denied' },
    { sourceKey: 'ops', existenceConfirmed: false },
    // #676: a table of a query over several connections, with the connection it is on
    { tables: ['shop.orders', 'crm.customers'], tableSources: ['shop', 'crm'], count: 2, sourceKeys: ['shop', 'crm'] },
    { reason: 'input_too_large', tables: ['shop.big'], tableSources: ['shop'], sourceKey: 'shop', sourceKeys: ['shop', 'crm'] },
    // #676: a column that cannot be carried into the join, and a table the login may no longer read
    { reason: 'input_type_not_supported', tables: ['shop.big'], tableSources: ['shop'], columns: ['period'], sourceKey: 'shop', sourceKeys: ['shop', 'crm'] },
    { reason: 'input_type_not_supported', tables: ['shop.big'], tableSources: ['shop'], sourceKey: 'shop', sourceKeys: ['shop', 'crm'] },
    { reason: 'permission_denied', tables: ['shop.big'], tableSources: ['shop'], sourceKey: 'shop', sourceKeys: ['shop', 'crm'] },
    { sourceKey: 'ops', renameCandidates: ['one'], fields: ['one'] },
    { reason: 'parse_error: near something' },
    { reason: 'a_code_without_a_sentence' },
    { reason: 'timeout', partial: true, count: 2 },
    // #883: by group
    { dimension: 'orders.channel', groups: 3, emptyGroups: 1 },
    { dimension: 'orders.channel', groups: 1200, emptyGroups: 2 },
    { dimension: 'orders.channel' },
    { groups: 1, emptyGroups: 1 },
    { reason: 'timeout', dimension: 'stores.country' },
    { reason: 'query_failed', dimension: 'stores.country', tables: ['shop.big'], tableSources: ['shop'] },
  ];
  const REF = { key: 'customers.region_code', name: 'region_code' };
  const AFFECTED = [emptyAffects(), { ...emptyAffects(), fields: [REF], metrics: [REF, REF], verifiedQueries: [REF] }];

  /** Every combination that can change a sentence of the code. */
  const inputsOf = (code: DoctorFindingCode): FindingTextInput[] =>
    DOCTOR_SEVERITIES.flatMap((severity) =>
      SUBJECTS.flatMap((subject) =>
        EVIDENCE.map((evidence, i) => ({ code, severity, subject, evidence, concepts: i % 2 ? ['Customer'] : [], affects: AFFECTED[i % 2] })),
      ),
    );

  it('has the same reasons that another examination would only repeat', () => {
    const { SAME_RESULT, SAME_RESULT_BETWEEN } = loadWeb(join(dirname(WEB_FILE), 'doctorFeatures.ts'));
    expect(SAME_RESULT).toEqual(server.SAME_RESULT);
    expect(SAME_RESULT_BETWEEN).toEqual(server.SAME_RESULT_BETWEEN);
    // Each is a reason the parity cases below cover
    for (const texts of Object.values(server.SAME_RESULT)) expect(REASON_CODES).toEqual(expect.arrayContaining(Object.keys(texts!)));
  });

  it('has the same codes, reasons, notes and actions', () => {
    expect(keysOf(WEB_FILE, 'TEXT')).toEqual(CODES);
    expect(REASON_CODES.length).toBeGreaterThan(30);
    expect(keysOf(WEB_FILE, 'REASONS')).toEqual(keysOf(SERVER_FILE, 'REASONS'));
    expect(QUERY_REASON_CODES).toEqual(expect.arrayContaining(['query_not_read_only', 'write_refused', 'query_dataset_not_supported_yet']));
    expect(keysOf(WEB_FILE, 'QUERY_REASONS')).toEqual(QUERY_REASON_CODES);
    expect(NOTE_CODES).toContain('full_results_stale');
    expect(keysOf(WEB_FILE, 'NOTES')).toEqual(NOTE_CODES);
    expect(keysOf(WEB_FILE, 'TREATMENT')).toEqual(keysOf(SERVER_FILE, 'TREATMENT'));
  });

  it.each(CODES)('the title, the sentence and what is affected of %s', (code) => {
    const all = inputsOf(code);
    expect(all.map((f) => web.findingText(f))).toEqual(all.map((f) => server.findingText(f)));
    expect(all.map((f) => web.affectsText(f))).toEqual(all.map((f) => server.affectsText(f)));
  });

  it.each(keysOf(SERVER_FILE, 'TREATMENT') as TreatmentAction[])('the treatment %s for every code', (action) => {
    const PARAMS: TreatmentOption['params'][] = [
      {},
      { dataset: 'customers', field: 'region_code', toColumn: 'region_id', metric: 'orders::Revenue', concept: 'Customer', dependents: '1', tables: ['crm.leads'], statement: 'GRANT SELECT ON "a" TO <role>;' },
      { datasets: ['customers', 'orders'], fields: ['name', 'email'], concepts: ['Customer', 'Order'], dependents: '6', tables: ['crm.leads', 'crm.visits'], statement: 'Ask for access' },
      // #676: the table of a dataset query that kept a check from running
      { reason: 'input_type_not_supported', dataset: 'customers_360', table: 'crm.accounts', sourceKey: 'ops', column: 'billing_period' },
      { reason: 'input_type_not_supported', table: 'crm.accounts' },
      { reason: 'input_too_large', dataset: 'customers_360', table: 'crm.accounts', sourceKey: 'ops' },
      { reason: 'input_too_large' },
      { reason: 'permission_denied', dataset: 'customers_360' },
      { reason: 'permission_denied', table: 'crm.accounts', sourceKey: 'ops' },
      { reason: 'a_reason_without_a_sentence' },
    ];
    for (const code of CODES) {
      // Only this treatment reads the reason
      const some = inputsOf(code).filter((f) => action === 'rerun_checkup' || !('reason' in f.evidence));
      const texts = ({ treatmentText: text }: typeof server) => some.flatMap((f) => PARAMS.map((params) => text({ action, params }, f)));
      expect({ code, texts: texts(web) }).toEqual({ code, texts: texts(server) });
    }
  });

  it('the verdict, the counts and the layers', () => {
    const numbers = [0, 1, 1200];
    for (const verdict of ['needs_treatment', 'needs_attention', 'healthy'] as const) {
      for (const breaking of numbers) for (const degraded of numbers) for (const inconclusive of numbers) for (const info of numbers) {
        const run = { verdict, counts: { breaking, degraded, inconclusive, info }, affectedConcepts: info, layers: [] };
        expect(web.verdictText(run)).toEqual(server.verdictText(run));
        expect(web.countsText(run.counts)).toBe(server.countsText(run.counts));
      }
    }
    for (const layer of DOCTOR_LAYERS) {
      expect(web.LAYER_LABEL[layer]).toBe(server.LAYER_LABEL[layer]);
      for (const n of numbers) expect(web.checkedText(layer, n)).toBe(server.checkedText(layer, n));
    }
  });

  it('of acknowledged problems', () => {
    const layers = [{ layer: 'warehouse' as const, status: 'issues' as const, checked: 1, openFindings: emptyCounts() }];
    for (const verdict of ['healthy', 'needs_attention'] as const) {
      const run = { verdict, counts: emptyCounts(), affectedConcepts: 0, layers };
      expect(web.verdictText(run)).toEqual(server.verdictText(run));
    }
    expect(server.verdictText({ verdict: 'healthy', counts: emptyCounts(), affectedConcepts: 0, layers }).title).toBe('No open problems');
  });

  it.each(NOTE_CODES)('the note %s', (code) => {
    for (const note of [code, `${code}:1`, `${code}:1200`]) expect(web.layerNoteText(note)).toBe(server.layerNoteText(note));
  });
});
