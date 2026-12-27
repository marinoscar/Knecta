// Fixtures of "Datasets from a query" (epic #666, issue #677) for web.mjs: a
// model on two connections (Warehouse and Operations) with two datasets whose
// source is a query, one of them over both connections; the answers of the
// query test and the AI draft; its schema changes; the Ontology Doctor's
// findings about them; and a Data Agent answer that reads one.
//
// Shapes follow apps/web/src/services/semanticModelDatasetQueries.ts,
// semanticModelRegeneration.ts, ontologyDoctor.ts and apps/web/src/types/index.ts.
// Every name, person and figure is invented.

export const QD_SOURCES = [
  { key: 'warehouse', connectionId: 'c-1', connectionName: 'Warehouse', dbType: 'postgresql', databaseName: 'retail' },
  { key: 'operations', connectionId: 'c-2', connectionName: 'Operations', dbType: 'sqlserver', databaseName: 'ops' },
];

/** The query of `customers_360`: one connection, PostgreSQL. */
export const QD_SQL = [
  'SELECT c.customer_id,', '       c.full_name,', '       c.email,', '       d.segment,', '       d.loyalty_tier,', '       d.city,', '       d.signed_up_at',
  'FROM public.customers c', 'JOIN public.customer_details d', '  ON d.customer_id = c.customer_id',
].join('\n');
/** The same with a column the table does not have: it fails on line 5. */
export const QD_FAILING_SQL = QD_SQL.replace('d.loyalty_tier', 'd.loyalty_teir');
/** The query of `customer_support`: DuckDB SQL over both connections, each table with its source in front. */
export const QD_CROSS_SQL = [
  'SELECT c.customer_id,', '       c.full_name,', '       c.segment,', '       COUNT(t.ticket_id) AS open_tickets,', '       MAX(t.opened_at) AS last_ticket_at',
  'FROM warehouse.public.customers c', 'LEFT JOIN operations.dbo.support_tickets t', '  ON t.customer_id = c.customer_id', " AND t.status = 'open'",
  'GROUP BY c.customer_id, c.full_name, c.segment',
].join('\n');

const READS = ['customers', 'customer_details'].map((table) => ({ sourceKey: 'warehouse', database: 'retail', schema: 'public', table }));
const CROSS_READS = [
  { sourceKey: 'warehouse', database: 'retail', schema: 'public', table: 'customers' },
  { sourceKey: 'operations', database: 'ops', schema: 'dbo', table: 'support_tickets' },
];
const column = ([name, dataType, fromTable, hidden]) => ({ name, dataType, ...(fromTable ? { fromTable } : {}), ...(hidden ? { hidden: true } : {}) });
const COLUMNS = [
  ['customer_id', 'integer', 'retail.public.customers'], ['full_name', 'text', 'retail.public.customers'], ['email', 'text', 'retail.public.customers', true],
  ['segment', 'text', 'retail.public.customer_details'], ['loyalty_tier', 'text', 'retail.public.customer_details'], ['city', 'text', 'retail.public.customer_details'],
  ['signed_up_at', 'timestamp', 'retail.public.customer_details'],
].map(column);
const CROSS_COLUMNS = [
  ['customer_id', 'INTEGER', 'warehouse.public.customers'], ['full_name', 'VARCHAR', 'warehouse.public.customers'], ['segment', 'VARCHAR', 'warehouse.public.customers'],
  ['open_tickets', 'BIGINT'], ['last_ticket_at', 'TIMESTAMP'],
].map(column);
// Deny patterns hide the email column: the value never leaves the API
const ROWS = [
  [1041, 'Ana Morales', '[hidden]', 'Retail', 'Gold', 'San José', '2024-03-11T09:12:00Z'], [1042, 'Luis Herrera', '[hidden]', 'Wholesale', 'Silver', 'Heredia', '2024-03-14T16:40:00Z'],
  [1043, 'Camila Ortega', '[hidden]', 'Retail', 'Bronze', 'Cartago', '2024-04-02T11:05:00Z'], [1044, 'Andrés Vargas', '[hidden]', 'Retail', 'Gold', 'Alajuela', '2024-04-19T08:31:00Z'],
  [1045, 'Valentina Rojas', '[hidden]', 'Wholesale', 'Gold', 'San José', '2024-05-06T14:22:00Z'],
];
const CROSS_ROWS = [
  [1041, 'Ana Morales', 'Retail', 2, '2025-11-28T10:04:00Z'], [1042, 'Luis Herrera', 'Wholesale', 0, null], [1043, 'Camila Ortega', 'Retail', 1, '2025-12-02T15:47:00Z'],
  [1044, 'Andrés Vargas', 'Retail', 0, null], [1045, 'Valentina Rojas', 'Wholesale', 3, '2025-12-09T08:20:00Z'],
];
const checks = (outcomes) => ['read_only', 'tables_exist', 'runs', 'column_names'].map((name, i) => (typeof outcomes[i] === 'string' ? { name, outcome: outcomes[i] } : { name, ...outcomes[i] }));
const ALL_PASSED = ['passed', 'passed', 'passed', 'passed'];
const NOTHING = { columns: [], reads: [], rows: [], rowCount: null, rowCountReason: null, truncated: false };

/** What `POST dataset-queries/test` answers, one per state of the query step. */
export const QD_TESTS = {
  passed: { status: 'passed', checks: checks(ALL_PASSED), problems: [], columns: COLUMNS, reads: READS, rows: ROWS, rowCount: 18204, rowCountReason: null, truncated: true, durationMs: 840, readOnlyLogin: true, readOnlySession: 'in_place' },
  // An engine with no read-only session, and a login that may write: said as it is
  noSession: { status: 'passed', checks: checks(ALL_PASSED), problems: [], columns: COLUMNS, reads: READS, rows: ROWS, rowCount: 18204, rowCountReason: null, truncated: true, durationMs: 1120, readOnlyLogin: false, readOnlySession: 'not_offered' },
  // The rules passed and the tables exist; the database refused the statement at a column on line 5
  failed: {
    ...NOTHING, status: 'failed', checks: checks(['passed', 'passed', 'failed', 'not_run']), reads: READS,
    problems: [{ code: 'unknown_column', line: 5, column: 8, columnName: 'd.loyalty_teir', suggestion: 'loyalty_tier' }, { code: 'query_failed', line: 5, column: 8, engineCode: '42703' }],
    durationMs: 96, readOnlyLogin: true, readOnlySession: 'in_place',
  },
  cross: {
    status: 'passed', checks: checks(ALL_PASSED), problems: [], columns: CROSS_COLUMNS, reads: CROSS_READS, rows: CROSS_ROWS, rowCount: 9240, rowCountReason: null, truncated: true,
    durationMs: 2060, readOnlyLogin: true, readOnlySession: 'in_place', inputRowCap: 10000, joinMs: 140,
    inputs: [{ sourceKey: 'warehouse', table: 'public.customers', rows: 9240, durationMs: 1280 }, { sourceKey: 'operations', table: 'dbo.support_tickets', rows: 6412, durationMs: 640 }],
  },
  // A table over the row cap: nothing is read in part, and nothing is joined
  tooLarge: {
    ...NOTHING, status: 'inconclusive', checks: checks(['passed', 'passed', { outcome: 'inconclusive', code: 'input_too_large' }, 'not_run']), reads: CROSS_READS,
    problems: [{ code: 'input_too_large', table: 'operations.dbo.support_tickets' }], durationMs: 2260, readOnlyLogin: true, readOnlySession: 'in_place', inputRowCap: 10000,
  },
  // A column of a table has a type that cannot be carried into the join: the table and the column are named, nothing is joined
  typeNotCarried: {
    ...NOTHING, status: 'inconclusive', checks: checks(['passed', 'passed', { outcome: 'inconclusive', code: 'input_type_not_supported' }, 'not_run']), reads: CROSS_READS,
    problems: [{ code: 'input_type_not_supported', table: 'operations.dbo.support_tickets', columnName: 'location' }], durationMs: 1480, readOnlyLogin: true, readOnlySession: 'in_place', inputRowCap: 10000,
  },
};

const DRAFT = { sql: QD_SQL, explanation: 'Each customer with the details kept in customer_details, joined on customer_id. One row per customer.', reads: READS, changed: [], problems: [], traceId: 'tr-q1' };
const CROSS_DRAFT = {
  sql: QD_CROSS_SQL, explanation: 'Each customer of the warehouse with the open support tickets of Operations, joined on customer_id. One row per customer; a customer with no open ticket keeps a zero.',
  reads: CROSS_READS, changed: [], problems: [], traceId: 'tr-q2',
};

export function queryDatasetFixtures({ ago, baseModel, smField, smExt, smRow, datasetRows, fieldRows, check }) {
  // ---------------------------------------------------------------- the model
  const queryDataset = (name, label, description, sql, keys, primaryKey, fields) => ({
    name, source: sql, primary_key: primaryKey, description,
    custom_extensions: smExt({ label, domain: 'Person', source_kind: 'query', source_keys: keys }), fields, metrics: [],
  });
  const CUSTOMERS_360 = queryDataset('customers_360', 'Customers 360', 'One row per customer, with the segment, loyalty tier and city kept in customer_details.', QD_SQL, ['warehouse'], ['customer_id'], [
    smField('customer_id', 'Customer id', 'integer', 'Identifier of the customer.', { pk: true }), smField('full_name', 'Full name', 'text', 'Name of the customer.'),
    smField('email', 'Email', 'text', 'Email address. Hidden in test results.'), smField('segment', 'Segment', 'text', 'Retail or wholesale.'),
    smField('loyalty_tier', 'Loyalty tier', 'text', 'Bronze, Silver or Gold.'), smField('city', 'City', 'text', 'City of the customer.'),
    smField('signed_up_at', 'Signed up at', 'timestamp', 'When the customer signed up.', { time: true }),
  ]);
  const CUSTOMER_SUPPORT = queryDataset('customer_support', 'Customer support', 'One row per customer of the warehouse, with the open support tickets kept in Operations.', QD_CROSS_SQL, ['warehouse', 'operations'], ['customer_id'], [
    smField('customer_id', 'Customer id', 'integer', 'Identifier of the customer.', { pk: true }), smField('full_name', 'Full name', 'varchar', 'Name of the customer.'),
    smField('segment', 'Segment', 'varchar', 'Retail or wholesale.'), smField('open_tickets', 'Open tickets', 'bigint', 'Support tickets that are still open.'),
    smField('last_ticket_at', 'Last ticket at', 'timestamp', 'When the newest open ticket was opened.', { time: true }),
  ]);
  const TICKETS = {
    name: 'support_tickets', source: 'ops.dbo.support_tickets', primary_key: ['ticket_id'], description: 'One row per support ticket.',
    custom_extensions: smExt({ label: 'Support tickets', domain: 'Sales', source_key: 'operations' }), fields: [], metrics: [],
  };
  /** The page's model on two connections; `stored` adds the two query datasets and the table of Operations. */
  const model = (stored) => {
    const m = { ...structuredClone(baseModel()), databaseName: 'retail', sources: QD_SOURCES };
    if (stored) m.model.semantic_model[0].datasets.push(TICKETS, CUSTOMERS_360, CUSTOMER_SUPPORT);
    return m;
  };

  const passedCheck = (fields, keys) => ({ fields, computedFields: 0, resultColumns: fields, primaryKey: keys, readOnlySession: 'in_place' });
  const QUERY_ROWS = [
    { ...smRow('ds-q1', 'dataset', 'customers_360', 'customers_360', 'customers_360', { status: 'accepted', counts: { total: 7, needs_review: 1, accepted: 6, rejected: 0 }, evidence: passedCheck(7, ['customer_id']) }), origin: 'user', checkStatus: 'passed' },
    { ...smRow('ds-q2', 'dataset', 'customer_support', 'customer_support', 'customer_support', { counts: { total: 5, needs_review: 5, accepted: 0, rejected: 0 }, evidence: passedCheck(5, ['customer_id']) }), origin: 'user', checkStatus: 'passed' },
    smRow('ds-q3', 'dataset', 'support_tickets', 'support_tickets', 'support_tickets', { status: 'accepted', counts: { total: 6, needs_review: 0, accepted: 6, rejected: 0 } }),
  ];
  const typeOf = (f) => JSON.parse(f.custom_extensions[0].data).knecta.data_type;
  const QUERY_FIELD_ROWS = [CUSTOMERS_360, CUSTOMER_SUPPORT].flatMap((d, n) => d.fields.map((f, i) => ({
    ...smRow(`fq-${n}-${i}`, 'field', `${d.name}.${f.name}`, f.name, d.name, {
      status: n === 0 && f.name !== 'email' ? 'accepted' : 'needs_review', summary: { dataType: typeOf(f), description: f.description, ...(f.dimension ? { isTime: true } : {}) },
    }),
    origin: 'user',
  })));
  const fragmentOf = (row) => {
    const dataset = [CUSTOMERS_360, CUSTOMER_SUPPORT].find((d) => d.name === row.dataset);
    return row.kind === 'dataset' ? dataset ?? null : dataset?.fields.find((f) => f.name === row.name) ?? null;
  };
  const elements = (q) => {
    const fields = q.get('kind') === 'field';
    let rows = fields ? [...QUERY_FIELD_ROWS, ...fieldRows] : [QUERY_ROWS[0], QUERY_ROWS[1], ...datasetRows, QUERY_ROWS[2]];
    const dataset = q.get('dataset');
    if (dataset) rows = rows.filter((r) => r.key === dataset || r.key.startsWith(`${dataset}.`));
    const term = (q.get('q') ?? '').toLowerCase();
    if (term) rows = rows.filter((r) => r.key.toLowerCase().includes(term));
    const pageSize = Number(q.get('pageSize') ?? 50);
    return { items: rows.slice(0, pageSize), total: rows.length, page: 1, pageSize, totalPages: Math.max(1, Math.ceil(rows.length / pageSize)), modelVersion: 7 };
  };

  // ---------------------------------------------------------------- schema changes
  const ACROSS = { sourceKind: 'query', sourceKeys: ['warehouse', 'operations'] };
  const ON_WAREHOUSE = { sourceKind: 'query', sourceKey: 'warehouse' };
  const DRIFT = {
    semanticModelId: 'm-1', modelVersion: 7, checkedAt: ago(1), status: 'partial',
    schemas: [{ sourceKey: 'warehouse', schema: 'public', status: 'checked' }, { sourceKey: 'operations', schema: 'dbo', status: 'checked' }],
    sources: [{ key: 'warehouse', status: 'checked' }, { key: 'operations', status: 'checked' }],
    newTables: [{ sourceKey: 'warehouse', table: 'public.gift_cards', type: 'TABLE', previouslyFailed: false }],
    removedTables: [],
    newColumns: [
      { ...ON_WAREHOUSE, dataset: 'customers_360', table: '', column: 'preferred_language', dataType: 'text' },
      { ...ACROSS, sourceKey: 'operations', dataset: 'customer_support', table: '', column: 'oldest_ticket_at', dataType: 'TIMESTAMP' },
    ],
    removedColumns: [{ ...ON_WAREHOUSE, dataset: 'customers_360', table: '', field: 'customers_360.city', column: 'city' }],
    changedTypes: [{ ...ACROSS, dataset: 'customer_support', table: '', field: 'customer_support.open_tickets', column: 'open_tickets', modelType: 'bigint', liveType: 'HUGEINT' }],
    inconclusiveTables: [
      { ...ON_WAREHOUSE, dataset: 'store_sales', table: '', reasonCode: 'query_table_missing' },
      { ...ACROSS, sourceKey: 'operations', dataset: 'tickets_by_store', table: 'dbo.ticket_archive', reasonCode: 'input_too_large' },
    ],
    uncheckedFields: 0,
    counts: { newTables: 1, removedTables: 0, newColumns: 2, removedColumns: 1, changedTypes: 1 },
  };

  // ---------------------------------------------------------------- the semantic model pages
  const semantic = (stored, { test, draft = DRAFT } = {}) => (method, path) => {
    const [p, search = ''] = path.split('?');
    if (/\/dataset-queries\/test$/.test(p)) return test;
    if (/\/dataset-queries\/draft$/.test(p)) return draft;
    if (/\/elements\/check$/.test(p)) return check({ status: 'passed', reasonCode: null, evidence: passedCheck(draft === CROSS_DRAFT ? 5 : 7, ['customer_id']) });
    if (method !== 'GET') return undefined;
    if (/\/semantic-models\/m-1$/.test(p)) return model(stored);
    if (!stored) return undefined;
    if (/\/drift$/.test(p)) return DRIFT;
    const q = new URLSearchParams(search);
    if (/\/semantic-models\/m-1\/elements$/.test(p) && ['dataset', 'field'].includes(q.get('kind'))) return elements(q);
    const one = /\/elements\/([^/]+)(\/columns)?$/.exec(p);
    const row = one && [...QUERY_ROWS, ...QUERY_FIELD_ROWS].find((r) => r.id === one[1]);
    if (!row) return undefined;
    if (one[2]) return { modelVersion: 7, dataset: row.key, sourceKind: 'query', columns: (row.key === 'customers_360' ? COLUMNS : CROSS_COLUMNS).map(({ name, dataType }) => ({ name, dataType })), cached: true };
    return { ...row, fragment: fragmentOf(row), regeneratedProposal: null, modelVersion: 7 };
  };

  // ---------------------------------------------------------------- the Ontology Doctor
  const SEVERITIES = ['breaking', 'degraded', 'inconclusive', 'info'];
  const refs = (kind, keys) => keys.map((key) => ({ kind, key, name: key.split(/::|\./).pop() }));
  const affects = (a = {}) => ({
    fields: refs('field', a.fields ?? []), relationships: refs('relationship', a.relationships ?? []), metrics: refs('metric', a.metrics ?? []),
    concepts: refs('concept', a.concepts ?? []), verifiedQueries: refs('verified_query', a.verifiedQueries ?? []), valueIndexFields: refs('field', a.valueIndexFields ?? []),
  });
  const option = (action, params = {}) => ({ action, params });
  const finding = (id, f) => ({
    id, fingerprint: `fp-${id}`, concepts: [], evidence: {}, causedBy: null, carriedFromRunId: null, carriedFromCheckedAt: null,
    firstSeenAt: ago(180), acknowledged: null, isNew: true, foldedCount: 0, ...f, affects: affects(f.affects),
    subject: { kind: 'dataset', key: f.dataset, dataset: f.dataset },
    treatment: { ...option(f.treatment[0], { ...f.treatmentParams, dataset: f.dataset }), alternatives: f.treatment.slice(1).map((a) => option(a, { dataset: f.dataset })) },
  });
  const QUESTIONS = { 'vq-1': 'Customers with the most open tickets', 'vq-2': 'Customers by loyalty tier' };
  const DOMAINS = { Customer: 'Sales', Store: 'Sales' };
  const findings = [
    // The query reads a table of Operations that is gone: the connection is part of what is said
    finding('q-1', {
      code: 'query_table_removed', severity: 'breaking', layer: 'warehouse', dataset: 'customer_support', concepts: ['Customer'],
      evidence: { tables: ['dbo.support_tickets'], count: 1, existenceConfirmed: true, tableSources: ['operations'], sourceKey: 'operations' },
      affects: { fields: CUSTOMER_SUPPORT.fields.map((f) => `customer_support.${f.name}`), metrics: ['Open tickets per customer'], concepts: ['Customer'], verifiedQueries: ['vq-1'] },
      treatment: ['edit_query'],
    }),
    finding('q-2', {
      code: 'query_dry_run_failed', severity: 'breaking', layer: 'warehouse', dataset: 'customers_360', concepts: ['Customer'],
      evidence: { reason: 'query_column_missing', engineCode: '42703', tables: ['public.customers', 'public.customer_details'] },
      affects: { fields: CUSTOMERS_360.fields.map((f) => `customers_360.${f.name}`), relationships: ['orders_to_customers_360'], metrics: ['Gold customers'], concepts: ['Customer'], verifiedQueries: ['vq-2'] },
      treatment: ['edit_query'],
    }),
    finding('q-3', {
      code: 'query_key_not_unique', severity: 'degraded', layer: 'semantic_model', dataset: 'store_sales', concepts: ['Store'],
      evidence: { columns: ['store_id', 'sales_day'], reason: 'key_not_unique', hasNulls: true },
      affects: { relationships: ['store_sales_to_stores'], metrics: ['Sales per store'] },
      treatment: ['choose_key', 'edit_query'],
    }),
  ];
  // The query could not be checked: a column of a table of Operations has a type that cannot be carried into the join.
  // Its treatment (`change_query_input`) names the column, the table and the connection.
  const INPUT_FINDING = finding('q-4', {
    code: 'query_dry_run_inconclusive', severity: 'inconclusive', layer: 'warehouse', dataset: 'customer_support', concepts: ['Customer'],
    evidence: { reason: 'input_type_not_supported', tables: ['dbo.support_tickets'], tableSources: ['operations'], columns: ['location'], sourceKey: 'operations' },
    affects: { fields: CUSTOMER_SUPPORT.fields.map((f) => `customer_support.${f.name}`), metrics: ['Open tickets per customer'], concepts: ['Customer'], verifiedQueries: ['vq-1'] },
    treatment: ['change_query_input'], treatmentParams: { reason: 'input_type_not_supported', table: 'dbo.support_tickets', sourceKey: 'operations', column: 'location' },
  });
  const countsOf = (list) => Object.fromEntries(SEVERITIES.map((s) => [s, list.filter((f) => f.severity === s).length]));
  const doctorOf = (findings) => {
  const run = {
    id: 'dr-q', tier: 'full', trigger: 'manual', status: 'completed', verdict: 'needs_treatment', counts: countsOf(findings),
    layers: [['warehouse', 19], ['semantic_model', 236], ['business_ontology', 38], ['verified_queries', 24]].map(([layer, checked]) => {
      const open = findings.filter((f) => f.layer === layer);
      return { layer, checked, status: open.length > 0 ? 'issues' : 'ok', openFindings: countsOf(open) };
    }),
    errorCode: null, startedBy: { id: 'u-1', name: 'Ana Morales' }, createdAt: ago(187), startedAt: ago(187), finishedAt: ago(180), durationMs: 398_000, affectedConcepts: 2,
  };
  const schedule = { quickEnabled: true, fullEnabled: true, onChangeEnabled: true, emailEnabled: false, emailAvailable: false, quickTime: '06:00', quickTimeZone: 'UTC', fullWeekday: 0, fullTime: '02:00', fullTimeZone: 'UTC', nextQuickAt: ago(-60 * 9), nextFullAt: ago(-60 * 24 * 3) };
  const doctor = (method, path) => {
    const p = path.split('?')[0];
    if (method === 'GET' && /\/semantic-models\/m-1$/.test(p)) return model(true);
    const m = /\/ontologies\/[^/]+\/doctor(\/[^?]*)?(?:\?(.*))?$/.exec(path);
    if (method !== 'GET' || !m) return undefined;
    if (!m[1]) return { enabled: true, latest: run, previousFailure: null, live: null, nextRunAt: ago(-60 * 9) };
    if (m[1] === '/schedule') return schedule;
    if (m[1] === '/runs') return { items: [run], total: 1, page: 1, pageSize: 50 };
    if (m[1] === `/runs/${run.id}`) return { ...run, progress: null };
    const one = /\/findings\/([^/]+)$/.exec(m[1]);
    if (one) {
      const f = findings.find((x) => x.id === one[1]);
      return f && {
        ...f, folded: [], domain: DOMAINS[f.concepts[0]] ?? null,
        resolved: {
          verifiedQueries: f.affects.verifiedQueries.map((r) => ({ id: r.key, question: QUESTIONS[r.key] })),
          concepts: [...new Set([...f.concepts, ...f.affects.concepts.map((r) => r.key)])].map((name) => ({ name, domain: DOMAINS[name] ?? null })),
        },
      };
    }
    if (!/\/findings$/.test(m[1])) return undefined;
    const severity = new URLSearchParams(m[2] ?? '').getAll('severity');
    const items = findings.filter((f) => severity.length === 0 || severity.includes(f.severity));
    const concepts = [...new Set(items.map((f) => f.concepts[0] ?? null))];
    return { items, total: items.length, page: 1, pageSize: 50, counts: countsOf(findings), groups: concepts.map((c) => ({ concept: c, domain: DOMAINS[c] ?? null, count: items.filter((f) => (f.concepts[0] ?? null) === c).length })) };
  };
  return doctor;
  };

  // ---------------------------------------------------------------- the Data Agent
  const QUESTION = 'How many customers are in each loyalty tier?';
  // The statement as the agent wrote it: the dataset by name. Knecta puts the dataset's query in front when it runs.
  const ANSWER_SQL = 'SELECT c.loyalty_tier, COUNT(*) AS customers\nFROM customers_360 c\nGROUP BY c.loyalty_tier\nORDER BY customers DESC';
  const TIERS = [['Bronze', 9812], ['Silver', 5630], ['Gold', 2762]];
  const relevant = [{ name: 'customers_360', description: 'One row per customer, with segment, loyalty tier and city', source: '', sourceKind: 'query', sourceTables: ['public.customers', 'public.customer_details'] }];
  const plan = { complexity: 'simple', intent: 'Customers per loyalty tier', steps: [{ id: 1, description: 'Count the customers of each loyalty tier', strategy: 'sql', datasets: ['customers_360'] }] };
  const groundedStep = (over) => ({ stepId: 1, strategy: 'sql', datasets: ['customers_360'], bridgeDatasets: [], status: 'single', tree: null, alternatives: [], droppedDatasets: [], warnings: [], ...over });
  const answered = {
    plan,
    joinPlan: { version: 2, notes: '', warnings: [], relevantDatasets: relevant, joinPaths: [], steps: [groundedStep()] },
    stepResults: [{
      stepId: 1, description: plan.steps[0].description, strategy: 'sql',
      sqlResult: { rowCount: 3, columns: ['loyalty_tier', 'customers'], data: '', truncated: false, rows: TIERS },
      columns: [{ name: 'loyalty_tier', label: 'Loyalty tier', type: 'string' }, { name: 'customers', label: 'Customers', type: 'number' }],
      chartSpec: { type: 'bar', title: 'Customers by loyalty tier', xAxisLabel: 'Loyalty tier', yAxisLabel: 'Customers', layout: 'vertical', categories: TIERS.map((r) => r[0]), series: [{ label: 'Customers', data: TIERS.map((r) => r[1]) }], alternatives: ['bar', 'pie'] },
    }],
    executedQueries: [{
      id: 'q-1', stepId: 1, subQuestionId: null, findingId: null, kind: 'answer', origin: 'model', engine: 'warehouse', dialect: 'postgresql', runnableOnSource: true, truncated: false,
      executedAt: ago(12), sql: ANSWER_SQL, queryDatasets: ['customers_360'], rowCount: 3, durationMs: 310,
    }],
    evidence: {
      concepts: [{ name: 'Customer', definition: 'A person or company that has bought at least once', rulesApplied: [] }], path: [], mappings: [], metrics: [],
      datasets: ['customers_360'], columns: ['customers_360.loyalty_tier'], joins: [], filters: [], timeWindow: null, grain: 'loyalty_tier',
      queries: [{ queryId: 'q-1', sql: ANSWER_SQL, engine: 'warehouse', rowCount: 3, truncated: false, executedAt: ago(12) }],
      checks: [{ name: 'join_check (step 1)', outcome: 'ok' }], caveats: [], source: 'parsed_sql',
    },
    dataLineage: { datasets: ['customers_360'], joins: [], grain: 'loyalty_tier', rowCount: 3 },
    verificationReport: { status: 'passed', passed: true, checks: [{ name: 'join_check', passed: true, message: 'Every join is a declared relationship', outcome: 'ok', source: 'code' }] },
    caveats: [],
    durationMs: 6_200,
  };
  const detail = 'The question needs the dataset customers_360, which is built from a query, and that query no longer passes the read-only rules or cannot run as written. No query was run.';
  const refused = {
    plan,
    joinPlan: { version: 2, notes: '', warnings: [], relevantDatasets: relevant, joinPaths: [], steps: [groundedStep()] },
    cannotAnswer: { reason: 'dataset_query_refused', detail, missingDatasets: ['customers_360'] },
    caveats: [detail],
    durationMs: 2_100,
  };
  const chat = (id, content, metadata) => ({
    id, name: 'Customers by loyalty tier', ontologyId: 'o-1',
    ontology: { id: 'o-1', name: 'Sales', status: 'ready', datasetCount: 14, semanticModelId: 'm-1', dataAgentEnabled: true },
    ownerId: 'u-1', createdAt: ago(13), updatedAt: ago(12),
    messages: [
      { id: `${id}-q`, chatId: id, role: 'user', content: QUESTION, status: 'complete', createdAt: ago(13) },
      { id: `${id}-a`, chatId: id, role: 'assistant', content, status: 'complete', createdAt: ago(12), metadata, feedback: null },
    ],
  });
  const chats = {
    'ch-677': chat('ch-677', 'Most customers are in the **Bronze** tier: 9,812 of 18,204.\n\nSilver has 5,630 customers and Gold 2,762.', answered),
    'ch-677-no': chat('ch-677-no', `I cannot answer this question.\n\n${detail}`, refused),
  };
  const agent = (method, path) => {
    const id = /\/data-agent\/chats\/([^/?]+)$/.exec(path.split('?')[0])?.[1];
    return method === 'GET' && id ? chats[id] : undefined;
  };

  return {
    /** One connection is asked nothing here: the model on two, a query over both of them. */
    cross: (test = QD_TESTS.cross) => semantic(false, { test, draft: CROSS_DRAFT }),
    /** The stored model: two query datasets, their rows, columns and schema changes. */
    stored: semantic(true, { test: QD_TESTS.passed }),
    doctor: doctorOf(findings),
    /** The same check-up when the query of `customer_support` could not be checked for a column's type. */
    doctorInput: doctorOf([findings[1], findings[2], INPUT_FINDING]),
    agent,
  };
}
