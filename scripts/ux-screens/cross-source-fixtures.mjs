// Fixtures of an answer over several connections (#649) for web.mjs: customers
// in one warehouse, invoices in another, joined in memory by Knecta; a refusal
// for a relationship nobody confirmed; the suite with two connections. All
// names and figures are invented, except the suite's version and counts, which
// are the pack's own. Shapes follow apps/web/src/types/index.ts and
// apps/web/src/types/benchmarks.ts.
import { packFacts } from './benchmark-fixtures.mjs';

const SOURCES = [
  { key: 'ventas', connectionId: 'w-1', connectionName: 'Ventas Warehouse', dbType: 'snowflake', databaseName: 'ANALYTICS' },
  { key: 'finanzas', connectionId: 'w-4', connectionName: 'Finanzas', dbType: 'sqlserver', databaseName: 'gl' },
];
const QUESTION = 'Which customers owe us the most on invoices past due?';
const LINK = 'invoices_to_customers';
const CUSTOMERS_SQL = 'SELECT c.customer_id AS join_key_1, c.full_name, c.city\nFROM ANALYTICS.SALES.CUSTOMERS c';
const INVOICES_SQL = "SELECT i.customer_id AS join_key_1, SUM(i.open_amount) AS open_amount, COUNT(*) AS invoices\nFROM dbo.invoices i\nWHERE i.due_date < CAST(GETDATE() AS date) AND i.status = 'open'\nGROUP BY i.customer_id";
const JOIN_SQL = 'SELECT s3.full_name, s3.city, s2.open_amount, s2.invoices\nFROM step_2 s2\nJOIN step_3 s3 USING (join_key_1)\nORDER BY s2.open_amount DESC\nLIMIT 5';
const ROWS = [
  ['María López', 'Monterrey', 48210.5, 6],
  ['Javier Castillo', 'Bogotá', 37980, 4],
  ['Lucía Fernández', 'San José', 29415.75, 5],
  ['Diego Ramírez', 'Lima', 21060, 2],
  ['Carmen Ortega', 'Quito', 18342.2, 3],
];
const COMBINE = {
  inputs: [
    { stepId: 2, sourceKey: 'finanzas', datasets: ['invoices'], rowCount: 412 },
    { stepId: 3, sourceKey: 'ventas', datasets: ['customers'], rowCount: 9240 },
  ],
  links: [{ relationship: LINK, from: 'invoices', to: 'customers', fromKeys: 412, toKeys: 9240, matchedKeys: 405, unmatchedRows: 7, toFiltered: false }],
};
const ON = 'invoices.customer_id = customers.customer_id';

export function crossSourceFixtures({ ago, root, suiteDetail, benchModel, benchOntology }) {
  const query = (id, stepId, over) => ({
    id, stepId, subQuestionId: null, findingId: null, kind: 'answer', origin: 'model', engine: 'warehouse', runnableOnSource: true, truncated: false, executedAt: ago(12), ...over,
  });
  const caveats = [
    'Step 1: the answer joins data of several connections, read at slightly different moments: finanzas (invoices, 412 rows); ventas (customers, 9240 rows).',
    `Step 1: 7 rows read from invoices have no match in customers on the relationship "${LINK}"; figures per customers leave them out or show them without a match.`,
  ];
  const tree = { datasets: ['invoices', 'customers'], bridgeDatasets: [], edges: [{ fromDataset: 'invoices', toDataset: 'customers', fromColumns: ['customer_id'], toColumns: ['customer_id'], relationshipName: LINK }] };
  const grounded = (stepId, over) => ({ stepId, strategy: 'sql', bridgeDatasets: [], status: 'single', tree: null, alternatives: [], droppedDatasets: [], warnings: [], ...over });
  const metadata = {
    plan: {
      complexity: 'analytical', intent: 'Customers by overdue balance',
      steps: [
        { id: 2, description: 'Read from connection finanzas (SQL Server) what step 1 needs of invoices.', strategy: 'sql', datasets: ['invoices'], partOf: 1 },
        { id: 3, description: 'Read from connection ventas (Snowflake) what step 1 needs of customers.', strategy: 'sql', datasets: ['customers'], partOf: 1 },
        { id: 1, description: 'Customers with the largest overdue balance', strategy: 'sql', datasets: ['invoices', 'customers'] },
      ],
    },
    joinPlan: {
      version: 2, notes: '', warnings: [],
      relevantDatasets: [
        { name: 'invoices', description: 'Invoices sent to customers', source: 'gl.dbo.invoices', sourceKey: 'finanzas' },
        { name: 'customers', description: 'People and companies that buy', source: 'ANALYTICS.SALES.CUSTOMERS', sourceKey: 'ventas' },
      ],
      joinPaths: [{ datasets: tree.datasets, edges: tree.edges }],
      steps: [
        grounded(2, { datasets: ['invoices'], sourceKey: 'finanzas', partOf: 1 }),
        grounded(3, { datasets: ['customers'], sourceKey: 'ventas', partOf: 1 }),
        grounded(1, { datasets: tree.datasets, status: 'ok', tree, combine: COMBINE }),
      ],
    },
    stepResults: [
      { stepId: 2, description: 'Read from connection finanzas (SQL Server)', strategy: 'sql', sourceKey: 'finanzas', partOf: 1, sqlResult: { rowCount: 412, columns: ['join_key_1', 'open_amount', 'invoices'], data: '', rows: [[1001, 48210.5, 6]] } },
      { stepId: 3, description: 'Read from connection ventas (Snowflake)', strategy: 'sql', sourceKey: 'ventas', partOf: 1, sqlResult: { rowCount: 9240, columns: ['join_key_1', 'full_name', 'city'], data: '', rows: [[1001, 'María López', 'Monterrey']] } },
      {
        stepId: 1, description: 'Customers with the largest overdue balance', strategy: 'sql', combine: COMBINE,
        sqlResult: { rowCount: 5, columns: ['full_name', 'city', 'open_amount', 'invoices'], data: '', truncated: false, rows: ROWS },
        columns: [
          { name: 'full_name', label: 'Customer', type: 'string' }, { name: 'city', label: 'City', type: 'string' },
          { name: 'open_amount', label: 'Overdue balance', type: 'number' }, { name: 'invoices', label: 'Invoices past due', type: 'number' },
        ],
        chartSpec: {
          type: 'bar', title: 'Overdue balance by customer', xAxisLabel: 'Customer', yAxisLabel: 'Overdue balance', layout: 'horizontal',
          categories: ROWS.map((r) => r[0]), series: [{ label: 'Overdue balance', data: ROWS.map((r) => r[2]) }], alternatives: ['bar', 'pie'],
        },
      },
    ],
    sourcesUsed: [{ sourceKey: 'finanzas', label: 'finanzas (SQL Server)' }, { sourceKey: 'ventas', label: 'ventas (Snowflake)' }],
    crossSource: true,
    executedQueries: [
      query('q-1', 2, { sourceKey: 'finanzas', dialect: 'sqlserver', sql: INVOICES_SQL, rowCount: 412, durationMs: 640 }),
      query('q-2', 3, { sourceKey: 'ventas', dialect: 'snowflake', sql: CUSTOMERS_SQL, rowCount: 9240, durationMs: 1280 }),
      query('q-3', 1, { kind: 'combine', engine: 'duckdb', dialect: 'duckdb', runnableOnSource: false, sql: JOIN_SQL, rowCount: 5, durationMs: 21 }),
    ],
    evidence: {
      concepts: [{ name: 'Customer', definition: 'A person or company that has bought at least once', rulesApplied: [] }], path: [],
      mappings: [], metrics: [{ name: 'overdue_balance', expression: 'SUM(invoices.open_amount)', fingerprint: 'f1', usage: 'verbatim' }],
      datasets: ['invoices', 'customers'], columns: ['invoices.open_amount', 'invoices.due_date', 'customers.full_name', 'customers.city'],
      joins: [{ relationship: LINK, from: 'invoices', to: 'customers', on: ON }],
      filters: [{ column: 'invoices.status', operator: '=', value: "'open'" }], timeWindow: 'Due before today', grain: 'full_name, city',
      queries: [
        { queryId: 'q-1', sql: INVOICES_SQL, engine: 'warehouse', rowCount: 412, truncated: false, executedAt: ago(12), sourceKey: 'finanzas' },
        { queryId: 'q-2', sql: CUSTOMERS_SQL, engine: 'warehouse', rowCount: 9240, truncated: false, executedAt: ago(12), sourceKey: 'ventas' },
        { queryId: 'q-3', sql: JOIN_SQL, engine: 'duckdb', rowCount: 5, truncated: false, executedAt: ago(12) },
      ],
      checks: [{ name: 'join_check (step 1)', outcome: 'ok' }], caveats, source: 'parsed_sql',
    },
    dataLineage: { datasets: ['invoices', 'customers'], joins: [{ from: 'invoices', to: 'customers', on: ON }], grain: 'full_name, city', rowCount: 5 },
    verificationReport: { status: 'passed', passed: true, checks: [{ name: 'join_check', passed: true, message: 'Every join is a declared relationship', outcome: 'ok', source: 'code' }] },
    caveats,
    durationMs: 11_400,
  };
  const detail = `The question needs data of several connections (finanzas, ventas), and the relationship between them is not confirmed: "${LINK}" (invoices to customers). Its check did not pass and nobody accepted it. Check or accept it in the semantic model. No query was run.`;
  const refusal = {
    plan: { ...metadata.plan, steps: [metadata.plan.steps[2]] },
    joinPlan: { ...metadata.joinPlan, joinPaths: [], steps: [grounded(1, { datasets: tree.datasets, status: 'not_connected', disconnected: [['invoices', 'customers']], blocked: [{ ...tree.edges[0], blockedBy: 'not_checked' }] })] },
    cannotAnswer: { reason: 'connection_link_not_checked', detail, sourceKeys: ['finanzas', 'ventas'] },
    caveats: [detail],
    durationMs: 3_900,
  };
  const chat = (id, content, meta) => ({
    id, name: 'Overdue balance by customer', ontologyId: 'o-1',
    ontology: { id: 'o-1', name: 'Sales', status: 'ready', datasetCount: 14, semanticModelId: 'm-1', dataAgentEnabled: true },
    ownerId: 'u-1', createdAt: ago(13), updatedAt: ago(12),
    messages: [
      { id: `${id}-q`, chatId: id, role: 'user', content: QUESTION, status: 'complete', createdAt: ago(13) },
      { id: `${id}-a`, chatId: id, role: 'assistant', content, status: 'complete', createdAt: ago(12), metadata: meta, feedback: null },
    ],
  });
  const chats = {
    'ch-649': chat('ch-649', 'María López owes the most on invoices past due: **$48,210.50** on 6 invoices.\n\nThe five customers below owe $155,008.45 together. Javier Castillo follows with $37,980.00.', metadata),
    'ch-649-no': chat('ch-649-no', `I cannot answer this question.\n\n${detail}`, refusal),
  };
  // The pack's own figures (apps/api/src/benchmarks/packs/knecta-two-sources/pack.ts). Its gold model (osi-model.ts) has 32 fields,
  // so a build counts 7 datasets + 32 fields + 3 metrics + 1 meta node, and 32 HAS_FIELD + 6 RELATES_TO + 3 USES.
  const PACK = packFacts(root, 'knecta-two-sources');
  const suiteModel = {
    ...benchModel, id: 'm-bench-2s', name: 'Knecta two sources', description: 'Knecta two sources: gold semantics of the built-in suite', databaseName: 'knecta_benchmark_two_sources',
    model: { semantic_model: [{ name: 'Knecta two sources', datasets: [], relationships: [], metrics: [] }] },
    tableCount: PACK.counts.datasets, fieldCount: 32, relationshipCount: PACK.counts.relationships, metricCount: PACK.counts.metrics,
  };
  const suiteOntology = { ...benchOntology, id: 'o-bench-2s', name: 'Knecta two sources', semanticModelId: 'm-bench-2s', semanticModel: { name: 'Knecta two sources', status: 'ready' }, nodeCount: 43, relationshipCount: 41 };
  const suite = {
    ...suiteDetail, key: 'knecta-two-sources', version: PACK.version, title: 'Knecta two sources',
    description: 'An invented software reseller whose sales are in one database and whose support tickets are in another, with one hand-written gold model over both.',
    counts: PACK.counts,
    categories: { join_2: 5, fan_out: 5, single_table: 2, cannot_answer: 2, filter_literal: 1, join_3_4: 1, metric: 1, time: 1 },
    sources: [
      { key: 'erp', title: 'ERP', tables: 4, databaseName: 'knecta_benchmark_two_sources' },
      { key: 'support', title: 'Support', tables: 3, databaseName: 'knecta_benchmark_two_sources_support' },
    ],
    // Its own model and ontology, not the fixture suite's.
    ontology: { ...suiteDetail.ontology, id: 'o-bench-2s', name: 'Knecta two sources' },
    // Sample figures: what a value index holds is a build's outcome, not a fact of the pack.
    valueIndex: { ...suiteDetail.valueIndex, fieldsIndexed: 9, fieldsSkipped: 2, valuesStored: 74 },
    layers: {
      ...suiteDetail.layers,
      data: { ...suiteDetail.layers.data, databaseName: 'knecta_benchmark_two_sources' },
      semanticModel: { editable: true, id: 'm-bench-2s' }, ontology: { editable: true, id: 'o-bench-2s' },
      questions: { editable: false, count: PACK.counts.questions },
    },
  };
  const generated = { key: suite.key, status: 'none', semanticModelId: null, ontology: null, run: null, generatedAt: null, errorMessage: null, stale: false, cacheKey: null, currentCacheKey: null, settings: null, usage: null, cost: null, score: null };
  /** What the shots of #649 answer themselves; `undefined` for the rest. `semanticModel`: the page's own model. */
  return (semanticModel) => (method, path) => {
    const p = path.split('?')[0];
    if (method !== 'GET') return undefined;
    const id = /\/data-agent\/chats\/([^/]+)$/.exec(p)?.[1];
    if (id && chats[id]) return chats[id];
    if (/\/semantic-models\/m-1$/.test(p)) return { ...semanticModel, sources: SOURCES };
    if (/\/benchmarks\/suites\/knecta-two-sources$/.test(p)) return suite;
    if (/\/semantic-models\/m-bench-2s$/.test(p)) return suiteModel;
    if (/\/ontologies\/o-bench-2s$/.test(p)) return suiteOntology;
    if (/\/benchmarks\/suites\/knecta-two-sources\/changes$/.test(p)) return { key: 'knecta-two-sources', state: 'factory', ontologyOutOfDate: false, ontologyOutOfDateReason: null, changes: [] };
    if (/\/benchmarks\/suites\/knecta-two-sources\/generated$/.test(p)) return generated;
    return undefined;
  };
}
