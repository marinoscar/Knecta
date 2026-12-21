#!/usr/bin/env node
// Screenshots of the Knecta web UI for docs/UX-DESIGN-SYSTEM.md.
//
// Serves the production build (`vite preview`), answers every `/api` call
// from the fixtures below (no API, database or sign-in needed), and
// photographs each page in a real (headful) Chromium window, at desktop and
// phone width, in light and dark mode. On a machine without a desktop, run it
// under a virtual display:
//
//   npm -w apps/web run build
//   xvfb-run -a node scripts/ux-screens/web.mjs            # every shot
//   xvfb-run -a node scripts/ux-screens/web.mjs home agent # only these
//   UX_SCREENS_AXE=/path/to/axe-core/axe.min.js xvfb-run -a node scripts/ux-screens/web.mjs benchmarks-list
//     # also audits each shot: axe violations and horizontal overflow
//
// Output: docs/ux/screenshots/web-*.png
import { execSync, spawn } from 'node:child_process';
import { createServer } from 'node:http';
import { mkdirSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';
import { scaleRespond } from './scaleFixture.mjs';

const require = createRequire(import.meta.url);
const { chromium } = require('playwright');
import { benchmarkFixtures } from './benchmark-fixtures.mjs';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
const webDir = join(root, 'apps/web');
const outDir = join(root, 'docs/ux/screenshots');
mkdirSync(outDir, { recursive: true });
// Another checkout may already be previewing on the default port: set UX_SCREENS_PORT.
const PORT = Number(process.env.UX_SCREENS_PORT ?? 4319);
// Optional: path to axe-core's axe.min.js; each shot is then audited before it is taken.
const AXE = process.env.UX_SCREENS_AXE ?? null;
const BASE = `http://localhost:${PORT}`;

// ---------------------------------------------------------------------------
// Fixtures: a believable workspace. Shapes follow apps/web/src/types.
// ---------------------------------------------------------------------------
const now = Date.now();
const ago = (minutes) => new Date(now - minutes * 60_000).toISOString();
const page = (items) => ({ items, total: items.length, page: 1, pageSize: 20, totalPages: 1 });

const ADMIN_PERMISSIONS = [
  'user_settings:read', 'user_settings:write', 'system_settings:read', 'system_settings:write', 'users:read', 'users:write', 'rbac:manage',
  'allowlist:read', 'allowlist:write', 'connections:read', 'connections:write', 'connections:delete', 'connections:test',
  'semantic_models:read', 'semantic_models:write', 'semantic_models:delete', 'semantic_models:generate', 'ontologies:read', 'ontologies:write',
  'ontologies:delete', 'data_agent:read', 'data_agent:write', 'data_agent:delete', 'data_imports:read', 'data_imports:write', 'data_imports:delete',
  'llm_providers:read', 'llm_providers:write', 'llm_providers:delete', 'storage:read', 'storage:write',
  'oauth_clients:read', 'oauth_clients:write', 'benchmarks:read', 'benchmarks:run',
];
const me = {
  id: 'u-1', email: 'maria.lopez@example.com', displayName: 'Maria Lopez', profileImageUrl: null,
  roles: [{ name: 'admin' }], permissions: ADMIN_PERMISSIONS, isActive: true, createdAt: ago(60 * 24 * 90),
};
const connections = [
  { id: 'c-1', name: 'Production warehouse', description: 'Snowflake analytics warehouse', dbType: 'snowflake', host: 'acme.snowflakecomputing.com', port: 443, databaseName: 'ANALYTICS', username: 'knecta_reader', hasCredential: true, useSsl: true, options: null, lastTestedAt: ago(42), lastTestResult: true, lastTestMessage: 'Connected', createdAt: ago(60 * 24 * 40), updatedAt: ago(42) },
  { id: 'c-2', name: 'Operations Postgres', description: 'Field operations and assets', dbType: 'postgresql', host: 'ops-db.internal', port: 5432, databaseName: 'operations', username: 'readonly', hasCredential: true, useSsl: true, options: null, lastTestedAt: ago(60 * 5), lastTestResult: true, lastTestMessage: 'Connected', createdAt: ago(60 * 24 * 30), updatedAt: ago(60 * 5) },
  { id: 'c-3', name: 'Finance SQL Server', description: 'General ledger', dbType: 'sqlserver', host: 'fin-sql.internal', port: 1433, databaseName: 'gl', username: 'svc_knecta', hasCredential: true, useSsl: false, options: null, lastTestedAt: ago(60 * 26), lastTestResult: false, lastTestMessage: 'Login timeout', createdAt: ago(60 * 24 * 12), updatedAt: ago(60 * 26) },
];
const model = (id, name, status, conn, tables, fields, rels, metrics, minutes) => ({
  id, name, description: `${name} across ${tables} tables`, connectionId: conn.id, databaseName: conn.databaseName, status,
  model: { semantic_model: [{ name, datasets: [], relationships: [], metrics: [] }] }, modelVersion: 2, tableCount: tables, fieldCount: fields,
  relationshipCount: rels, metricCount: metrics, createdByUserId: 'u-1', createdAt: ago(minutes + 600), updatedAt: ago(minutes),
  connection: { name: conn.name, dbType: conn.dbType },
});
const models = [
  model('m-1', 'Sales and customers', 'ready', connections[0], 18, 214, 22, 31, 90),
  model('m-2', 'Asset maintenance', 'ready', connections[1], 12, 140, 15, 12, 60 * 7),
  model('m-3', 'General ledger', 'generating', connections[2], 0, 0, 0, 0, 4),
  model('m-4', 'Inventory snapshot', 'failed', connections[1], 0, 0, 0, 0, 60 * 30),
];
const ontologies = [
  { id: 'o-1', name: 'Sales knowledge graph', description: 'Customers, orders, products and territories', semanticModelId: 'm-1', semanticModel: { name: 'Sales and customers', status: 'ready' }, status: 'ready', nodeCount: 232, relationshipCount: 268, errorMessage: null, createdByUserId: 'u-1', createdAt: ago(80), updatedAt: ago(80) },
  { id: 'o-2', name: 'Asset maintenance graph', description: 'Wells, equipment, work orders and crews', semanticModelId: 'm-2', semanticModel: { name: 'Asset maintenance', status: 'ready' }, status: 'ready', nodeCount: 152, relationshipCount: 171, errorMessage: null, createdByUserId: 'u-1', createdAt: ago(60 * 6), updatedAt: ago(60 * 6) },
  { id: 'o-3', name: 'Ledger graph', description: 'Accounts and journal entries', semanticModelId: 'm-3', semanticModel: { name: 'General ledger', status: 'generating' }, status: 'creating', nodeCount: 0, relationshipCount: 0, errorMessage: null, createdByUserId: 'u-1', createdAt: ago(3), updatedAt: ago(3) },
];
const DATASETS = ['customers', 'orders', 'order_items', 'products', 'territories', 'sales_reps', 'returns'];
const DATASET_LABELS = { customers: 'Customers', orders: 'Sales orders', order_items: 'Order line items', products: 'Product catalogue', territories: 'Sales territories', sales_reps: 'Sales representatives', returns: 'Product returns' };
// Joins as the API returns them: a relationship name and JSON-encoded column lists.
const JOINS = [
  ['d1', 'd0', 'orders_to_customers', ['customer_id'], ['customer_id']],
  ['d2', 'd1', 'order_items_to_orders', ['order_id'], ['order_id']],
  ['d2', 'd3', 'order_items_to_products', ['product_id'], ['product_id']],
  ['d0', 'd4', 'customers_to_territories', ['territory_id'], ['territory_id']],
  ['d5', 'd4', 'sales_reps_to_territories', ['territory_id'], ['territory_id']],
  ['d6', 'd1', 'returns_to_orders', ['order_id'], ['order_id']],
  ['d1', 'd5', 'orders_to_sales_reps', ['rep_id'], ['rep_id']],
];
// Metrics and the datasets each one uses.
const METRICS = [
  ['m0', 'total_revenue', 'Total revenue', ['d2', 'd1']],
  ['m1', 'average_order_value', 'Average order value', ['d1']],
  ['m2', 'return_rate', 'Return rate', ['d6', 'd1']],
];
const graph = {
  nodes: [
    ...DATASETS.map((name, i) => ({ id: `d${i}`, label: 'Dataset', name, properties: { label: DATASET_LABELS[name], source: `ANALYTICS.PUBLIC.${name.toUpperCase()}`, description: `${name} table`, primaryKey: JSON.stringify([`${name.replace(/s$/, '')}_id`]) } })),
    ...['customer_id', 'order_id', 'product_id', 'amount', 'region', 'order_date', 'rep_id', 'sku', 'segment', 'status'].map((name, i) => ({ id: `f${i}`, label: 'Field', name, properties: { name, datasetName: DATASETS[i % DATASETS.length], expression: name, dataType: 'varchar', isTime: name === 'order_date' } })),
    ...METRICS.map(([id, name, label]) => ({ id, label: 'Metric', name, properties: { label, expressions: JSON.stringify({ ANSI_SQL: 'SUM(order_items.amount)' }) } })),
  ],
  edges: [
    ...JOINS.map(([source, target, name, fromColumns, toColumns], i) => ({ id: `r${i}`, source, target, type: 'RELATES_TO', properties: { name, fromColumns: JSON.stringify(fromColumns), toColumns: JSON.stringify(toColumns), relationship: 'many_to_one' } })),
    ...Array.from({ length: 10 }, (_, i) => ({ id: `h${i}`, source: `d${i % DATASETS.length}`, target: `f${i}`, type: 'HAS_FIELD', properties: {} })),
    ...METRICS.flatMap(([id, , , uses]) => uses.map((target) => ({ id: `u-${id}-${target}`, source: id, target, type: 'USES', properties: {} }))),
  ],
};
const imports = [
  { id: 'i-1', name: 'Q3 production volumes', sourceFileName: 'q3-production.xlsx', sourceFileType: 'xlsx', sourceFileSizeBytes: 2_480_000, sourceStoragePath: 'x', status: 'completed', config: null, parseResult: null, outputTables: [{ tableName: 'q3_production', schemaName: 'imports', rowCount: 48_210, columnCount: 14, sizeBytes: 6_100_000 }], totalRowCount: 48_210, totalSizeBytes: 6_100_000, errorMessage: null, connectionId: 'c-2', connection: { id: 'c-2', name: 'Operations Postgres', dbType: 'postgresql' }, createdByUserId: 'u-1', createdAt: ago(60 * 20), updatedAt: ago(60 * 19) },
  { id: 'i-2', name: 'Supplier price list', sourceFileName: 'suppliers.csv', sourceFileType: 'csv', sourceFileSizeBytes: 310_000, sourceStoragePath: 'x', status: 'importing', config: null, parseResult: null, outputTables: null, totalRowCount: null, totalSizeBytes: null, errorMessage: null, connectionId: 'c-2', connection: { id: 'c-2', name: 'Operations Postgres', dbType: 'postgresql' }, createdByUserId: 'u-1', createdAt: ago(6), updatedAt: ago(1) },
  { id: 'i-3', name: 'Crew roster', sourceFileName: 'crews.csv', sourceFileType: 'csv', sourceFileSizeBytes: 54_000, sourceStoragePath: 'x', status: 'pending', config: null, parseResult: null, outputTables: null, totalRowCount: null, totalSizeBytes: null, errorMessage: null, connectionId: null, connection: null, createdByUserId: 'u-1', createdAt: ago(2), updatedAt: ago(2) },
];
const chats = [
  { id: 'ch-1', name: 'Top customers by revenue', ontologyId: 'o-1', ontology: { id: 'o-1', name: 'Sales knowledge graph', status: 'ready', datasetCount: 7, semanticModelId: 'm-1' }, ownerId: 'u-1', createdAt: ago(30), updatedAt: ago(25) },
  { id: 'ch-2', name: 'Overdue work orders by field', ontologyId: 'o-2', ontology: { id: 'o-2', name: 'Asset maintenance graph', status: 'ready', datasetCount: 12, semanticModelId: 'm-2' }, ownerId: 'u-1', createdAt: ago(60 * 3), updatedAt: ago(60 * 3) },
  { id: 'ch-3', name: 'Returns trend this quarter', ontologyId: 'o-1', ontology: { id: 'o-1', name: 'Sales knowledge graph', status: 'ready', datasetCount: 7, semanticModelId: 'm-1' }, ownerId: 'u-1', createdAt: ago(60 * 26), updatedAt: ago(60 * 26) },
];
const chatDetail = {
  ...chats[0],
  messages: [
    { id: 'msg-1', chatId: 'ch-1', role: 'user', content: 'Who were our top 5 customers by revenue last quarter, and how did they change from the quarter before?', status: 'complete', createdAt: ago(30) },
    {
      id: 'msg-2', chatId: 'ch-1', role: 'assistant', status: 'complete', createdAt: ago(29),
      content: 'Your top five customers brought in **$4.82M** last quarter, 31% of revenue.\n\n| Customer | Q3 revenue | Change vs Q2 |\n|---|---:|---:|\n| Northwind Energy | $1.42M | +12% |\n| Contoso Drilling | $1.10M | +4% |\n| Fabrikam Midstream | $0.91M | −6% |\n| Tailspin Logistics | $0.74M | +21% |\n| Adatum Services | $0.65M | +2% |\n\nTailspin grew fastest, driven by two new contracts in the Permian territory. Fabrikam is the only one that shrank.',
      metadata: {
        datasetsUsed: ['customers', 'orders', 'territories'], durationMs: 8400, tokensUsed: { prompt: 5120, completion: 640, total: 5760 },
        // DA4.22: next questions built in code from the answer's receipt.
        followUps: [
          { text: 'Top 5 customers by revenue by sales territory', kind: 'drill' },
          { text: 'Same question for the quarter before', kind: 'compare' },
          { text: 'Northwind Energy revenue last quarter', kind: 'detail' },
        ],
      },
    },
  ],
};
// DA2.15: an answer built from a verified query, and the ontology's verified queries.
const revenueSql = "SELECT t.region, SUM(o.net_amount) AS revenue\nFROM sales.orders o\nJOIN sales.territories t ON t.id = o.territory_id\nWHERE o.order_date >= DATE '2026-07-01' AND o.order_date < DATE '2026-10-01'\nGROUP BY t.region\nORDER BY revenue DESC";
const verifiedChatDetail = {
  ...chats[2],
  messages: [
    { id: 'msg-3', chatId: 'ch-3', role: 'user', content: 'What was net revenue by region last quarter?', status: 'complete', createdAt: ago(60 * 26) },
    {
      id: 'msg-4', chatId: 'ch-3', role: 'assistant', status: 'complete', createdAt: ago(60 * 26 - 1),
      content: 'Net revenue last quarter was **$15.6M**.\n\n| Region | Net revenue |\n|---|---:|\n| Permian | $6.10M |\n| Gulf Coast | $4.72M |\n| Rockies | $2.95M |\n| Mid-Continent | $1.83M |\n\nThe Permian region alone brought in 39%.',
      metadata: {
        datasetsUsed: ['orders', 'territories'], durationMs: 5200, tokensUsed: { prompt: 3900, completion: 410, total: 4310 },
        toolCalls: [{ phase: 'executor', name: 'query_database', args: { sql: revenueSql }, result: '4 rows' }],
        verifiedQueryUsed: { id: 'vq-1', question: 'Net revenue by region for a quarter' },
      },
    },
  ],
};
// DA4.20 (#353): the Insights panel's SQL queries, read from metadata.executedQueries.
// ch-6 is a Standard answer (repaired query plus a supporting reconcile query); ch-7 a
// research message grouped by finding, with a DuckDB combine step. Not in the chat list.
const xq = (o) => ({ stepId: 1, subQuestionId: null, findingId: null, kind: 'answer', origin: 'model', engine: 'warehouse', dialect: 'postgresql', runnableOnSource: true, truncated: false, executedAt: ago(5), ...o });
const insightsOverdueSql = "SELECT a.region,\n  COUNT(*) AS overdue_orders,\n  AVG(CURRENT_DATE - w.due_date) AS avg_days\nFROM maintenance.work_orders w\nJOIN maintenance.assets a ON a.id = w.asset_id\nWHERE w.status <> 'completed'\n  AND w.due_date >= DATE '2026-12-01'\n  AND w.due_date < CURRENT_DATE\nGROUP BY a.region\nORDER BY overdue_orders DESC";
const insightsChatDetail = {
  id: 'ch-6', name: 'Overdue work orders by region', ontologyId: 'o-2', ontology: chats[1].ontology, ownerId: 'u-1', createdAt: ago(12), updatedAt: ago(5),
  messages: [
    { id: 'msg-41', chatId: 'ch-6', role: 'user', content: 'Which regions have the most overdue work orders this month?', status: 'complete', createdAt: ago(6) },
    {
      id: 'msg-42', chatId: 'ch-6', role: 'assistant', status: 'complete', createdAt: ago(5),
      content: 'Permian has the most overdue work orders this month: **128** of 381.\n\n| Region | Overdue orders | Avg days overdue |\n|---|---:|---:|\n| Permian | 128 | 9.4 |\n| Eagle Ford | 97 | 7.1 |\n| Bakken | 64 | 12.8 |\n| Marcellus | 41 | 5.2 |\n| Haynesville | 33 | 6.0 |\n| Gulf Coast | 18 | 3.7 |',
      metadata: {
        datasetsUsed: ['work_orders', 'assets'], durationMs: 6900, tokensUsed: { prompt: 3650, completion: 560, total: 4210 },
        plan: { complexity: 'analytical', intent: 'Overdue work orders by region', steps: [{ id: 1, description: 'Overdue work orders by region', strategy: 'sql' }] },
        executedQueries: [
          xq({ id: 'step-1', origin: 'repaired', sql: insightsOverdueSql, rowCount: 6, durationMs: 412 }),
          xq({ id: 'step-1-reconcile', kind: 'reconcile', origin: 'code', sql: "SELECT COUNT(*) AS overdue_orders\nFROM maintenance.work_orders w\nWHERE w.status <> 'completed'\n  AND w.due_date >= DATE '2026-12-01'\n  AND w.due_date < CURRENT_DATE", rowCount: 1, durationMs: 96 }),
        ],
        // DA4.23 (#357): the panel's Data used, Checks and limitations and Requirements and grounding groups
        routing: { fastPath: true, route: 'simple', tier: 'simple', escalated: false, repairs: 1, violations: ['The first draft compared due_date with a text value.'] },
        joinPlan: {
          version: 2, notes: '',
          relevantDatasets: [
            { name: 'work_orders', description: 'Maintenance work orders', source: 'maintenance.work_orders' },
            { name: 'assets', description: 'Field assets', source: 'maintenance.assets' },
          ],
          joinPaths: [{ datasets: ['work_orders', 'assets'], edges: [{ fromDataset: 'work_orders', toDataset: 'assets', fromColumns: ['asset_id'], toColumns: ['id'], relationshipName: 'work order belongs to asset' }] }],
        },
        dataLineage: { datasets: ['work_orders', 'assets'], joins: [{ from: 'work_orders', to: 'assets', on: 'asset_id = id' }], grain: 'one row per region', rowCount: 6 },
        verificationReport: { status: 'passed', passed: true, checks: [{ name: 'Row count', passed: true, message: '6 rows, as expected for 6 regions' }, { name: 'Total matches', passed: true, message: 'The regions add up to 381, the reconcile total' }] },
        caveats: ['December is not complete. Figures cover 1 to 21 December.'],
      },
    },
  ],
};
const researchChatDetail = {
  id: 'ch-7', name: 'Why did maintenance cost rise in Q3?', ontologyId: 'o-2', ontology: chats[1].ontology, ownerId: 'u-1', createdAt: ago(40), updatedAt: ago(36),
  messages: [
    { id: 'msg-51', chatId: 'ch-7', role: 'user', content: 'Why did maintenance cost rise in Q3?', status: 'complete', createdAt: ago(40) },
    {
      id: 'msg-52', chatId: 'ch-7', role: 'assistant', status: 'complete', createdAt: ago(36),
      content: 'Maintenance cost rose **18%** in Q3. Permian drove **61%** of the rise, from more emergency work orders on compressors, not from a higher cost per order.',
      metadata: {
        mode: 'deep_research', datasetsUsed: ['work_orders', 'assets'], durationMs: 220000, tokensUsed: { prompt: 41200, completion: 6900, total: 48100 },
        research: {
          brief: { subQuestions: [
            { id: 'sq1', text: 'How much did maintenance cost rise from Q2 to Q3?' },
            { id: 'sq2', text: 'Which regions account for the rise?' },
            { id: 'sq3', text: 'Is the rise in volume or in cost per order?' },
          ] },
          report: { findings: [{ id: 'f1', subQuestionId: 'sq1' }, { id: 'f2', subQuestionId: 'sq2' }, { id: 'f3', subQuestionId: 'sq3' }] },
        },
        executedQueries: [
          xq({ id: 'sq1-step-1', subQuestionId: 'sq1', findingId: 'f1', sql: "SELECT date_trunc('quarter', w.completed_at) AS quarter,\n  SUM(w.labour_cost + w.parts_cost) AS maintenance_cost\nFROM maintenance.work_orders w\nWHERE w.completed_at >= DATE '2026-04-01'\n  AND w.completed_at < DATE '2026-10-01'\nGROUP BY 1\nORDER BY 1", rowCount: 2, durationMs: 380 }),
          xq({ id: 'sq1-corroborate', subQuestionId: 'sq1', findingId: 'f1', kind: 'corroboration', origin: 'code', sql: "SELECT SUM(l.amount) AS maintenance_cost\nFROM maintenance.work_order_lines l\nWHERE l.posted_at >= DATE '2026-07-01'\n  AND l.posted_at < DATE '2026-10-01'", rowCount: 1, durationMs: 210 }),
          xq({ id: 'sq2-step-1', subQuestionId: 'sq2', findingId: 'f2', sql: "SELECT a.region,\n  SUM(w.labour_cost + w.parts_cost) FILTER (WHERE w.completed_at >= DATE '2026-07-01') AS q3_cost,\n  SUM(w.labour_cost + w.parts_cost) FILTER (WHERE w.completed_at < DATE '2026-07-01') AS q2_cost\nFROM maintenance.work_orders w\nJOIN maintenance.assets a ON a.id = w.asset_id\nWHERE w.completed_at >= DATE '2026-04-01'\n  AND w.completed_at < DATE '2026-10-01'\nGROUP BY a.region", rowCount: 4, durationMs: 520 }),
          xq({ id: 'sq2-probe', subQuestionId: 'sq2', findingId: 'f2', kind: 'probe', origin: 'code', sql: "SELECT 1 FROM maintenance.assets WHERE region = 'Permian' LIMIT 1", rowCount: 1, durationMs: 35 }),
          xq({ id: 'sq3-step-1', subQuestionId: 'sq3', findingId: 'f3', sql: "SELECT a.region, COUNT(*) AS orders,\n  AVG(w.labour_cost + w.parts_cost) AS cost_per_order\nFROM maintenance.work_orders w\nJOIN maintenance.assets a ON a.id = w.asset_id\nWHERE w.completed_at >= DATE '2026-07-01'\n  AND w.completed_at < DATE '2026-10-01'\nGROUP BY a.region", rowCount: 4, durationMs: 460 }),
          xq({ id: 'sq3-combine', subQuestionId: 'sq3', findingId: 'f3', stepId: 2, kind: 'combine', engine: 'duckdb', dialect: 'duckdb', runnableOnSource: false, origin: 'model', sql: 'SELECT f2.region, f2.q3_cost - f2.q2_cost AS rise, f3.orders, f3.cost_per_order\nFROM finding_f2 f2\nJOIN finding_f3 f3 ON f3.region = f2.region\nORDER BY rise DESC', rowCount: 4, durationMs: 12 }),
        ],
      },
    },
  ],
};
// DA4.16 (#349): Deep research in the chat. ch-8 is an empty chat where a research
// question is asked and streams (the `research` stream below); ch-9 a finished
// research report with its findings, evidence and queries (content invented).
const RESEARCH_QUESTION = 'Why did maintenance cost rise in Q3, and where should we act first?';
const researchBrief = {
  interpretation: 'Explain the Q3 rise in maintenance cost and rank where to act first',
  concepts: [
    { name: 'maintenance_cost', displayName: 'Maintenance cost', role: 'measure', status: 'full', definition: 'Approved labour and parts cost of a work order', source: 'business_model' },
    { name: 'work_order', displayName: 'Work order', role: 'entity', status: 'full', definition: null, source: 'business_model' },
    { name: 'asset', displayName: 'Asset', role: 'entity', status: 'full', definition: null, source: 'business_model' },
    { name: 'contract_rate', displayName: 'Contract rate', role: 'attribute', status: 'none', definition: null, source: 'business_model' },
  ],
  population: null,
  timeScope: 'Q3 2026 against Q2 2026',
  subQuestions: [
    { id: 'sq1', text: 'How much did maintenance cost rise from Q2 to Q3?', purpose: 'Size of the rise', dependsOn: [], concepts: ['maintenance_cost'] },
    { id: 'sq2', text: 'Which regions account for the rise?', purpose: 'Where', dependsOn: ['sq1'], concepts: ['maintenance_cost', 'asset'] },
    { id: 'sq3', text: 'Is the rise in more orders or a higher cost per order?', purpose: 'Volume or price', dependsOn: ['sq2'], concepts: ['work_order'] },
    { id: 'sq4', text: 'Which contractors charged more per order?', purpose: 'Who', dependsOn: [], concepts: ['contract_rate'] },
  ],
  noData: ['Contract rate'],
  assumptions: ['Cost means approved work order cost: labour and parts'],
  dropped: { concepts: 0, subQuestions: 0 },
  toolCalls: 6,
};
const researchEvidence = (over) => ({
  concepts: [{ name: 'Maintenance cost', definition: 'Approved labour and parts cost of a work order.', rulesApplied: ['Approved work orders only'] }],
  path: ['Work order is performed on Asset', 'Asset is located in Region'],
  mappings: [{ concept: 'Maintenance cost', dataset: 'work_orders', fields: ['labour_cost', 'parts_cost'] }],
  metrics: [], datasets: ['work_orders', 'assets'], columns: ['work_orders.labour_cost', 'work_orders.parts_cost', 'assets.region'],
  joins: [{ relationship: 'work order is performed on asset', from: 'work_orders', to: 'assets', on: 'work_orders.asset_id = assets.id' }],
  filters: [{ column: 'work_orders.status', operator: '=', value: 'approved' }],
  timeWindow: 'Q2 and Q3 2026', grain: 'region', queries: [], checks: [{ name: 'total_check', outcome: 'ok', detail: 'The regions add up to the total rise' }, { name: 'declared_joins', outcome: 'ok' }],
  caveats: [], source: 'parsed_sql', ...over,
});
const researchFindings = [
  { id: 'f1', subQuestionId: 'sq1', statement: 'Maintenance cost rose 18% from Q2 to Q3, from $5.1M to $6.0M.', status: 'confirmed', primary: true, columns: ['quarter', 'maintenance_cost'], rowCount: 2, truncated: false,
    evidence: researchEvidence({ grain: 'quarter', joins: [], path: [] }) },
  { id: 'f2', subQuestionId: 'sq2', statement: 'Permian accounts for 61% of the rise ($0.56M of $0.92M).', status: 'confirmed', primary: false, columns: ['region', 'rise'], rowCount: 4, truncated: false,
    chart: { type: 'bar', title: 'Rise in maintenance cost by region, Q2 to Q3', xAxisLabel: 'Region', yAxisLabel: 'Rise ($M)', categories: ['Permian', 'Eagle Ford', 'Bakken', 'Other'], series: [{ label: 'Rise ($M)', data: [0.56, 0.18, 0.12, 0.06] }], layout: 'horizontal', alternatives: ['bar', 'pie'] },
    evidence: researchEvidence() },
  { id: 'f3', subQuestionId: 'sq3', statement: 'In Permian, emergency work orders on compressors rose by 42; the cost per order barely moved.', status: 'inconclusive', reason: 'The order counts come from one route only; the second route could not run on the same period', primary: false, columns: ['region', 'orders', 'cost_per_order'], rowCount: 4, truncated: false,
    evidence: researchEvidence({ checks: [{ name: 'second_route', outcome: 'inconclusive', detail: 'The second route could not run on the same period' }] }) },
];
const researchReportText = [
  'Maintenance cost rose 18% in Q3. Permian drove 61% of the rise, from more emergency work orders on compressors rather than a higher cost per order. Act first on Permian compressor maintenance.',
  '', '## What we found', '', '[f1] Rose 18%.', '', '## What we could not answer', '', '- Which contractors charged more per order?', '', '## Assumptions', '', '- Cost means approved work order cost: labour and parts',
].join('\n');
const researchMetadata = {
  mode: 'deep_research', datasetsUsed: ['work_orders', 'assets'], durationMs: 158000, tokensUsed: { prompt: 52400, completion: 8100, total: 60500 },
  caveats: ['Contract rates have no data mapped yet, so price changes by contractor were not analysed.'],
  research: {
    brief: researchBrief, located: [], reflections: [], scopeOutcome: 'brief',
    limits: { maxSubQuestions: 8, maxQueries: 20, maxLlmCalls: 40, maxConceptToolCalls: 15, maxDurationSeconds: 300, budgetUsd: 2, intermediateRowCap: 10000 },
    report: {
      answer: researchReportText, findings: researchFindings,
      unanswered: [{ what: 'Which contractors charged more per order?', reason: 'The concept "Contract rate" has no data mapped yet' }],
      assumptions: ['Cost means approved work order cost: labour and parts'],
      stoppedBy: null, writer: 'model', slots: { placed: 9, unknown: 0 }, outsideContext: null,
      totals: { subQuestions: 3, plannedSubQuestions: 4, queries: 7, llmCalls: 22, durationMs: 158000, costUsd: 0.72, costKnown: true },
    },
  },
  evidence: researchFindings[0].evidence,
  executedQueries: researchChatDetail.messages[1].metadata.executedQueries.map((q) => ({ ...q, id: q.id.replace('sq', 'q-sq') })),
};
const researchRunChatDetail = {
  id: 'ch-8', name: 'Maintenance cost in Q3', ontologyId: 'o-2', ontology: chats[1].ontology, ownerId: 'u-1', createdAt: ago(2), updatedAt: ago(2), messages: [],
};
const researchReportChatDetail = {
  id: 'ch-9', name: 'Why did maintenance cost rise in Q3?', ontologyId: 'o-2', ontology: chats[1].ontology, ownerId: 'u-1', createdAt: ago(20), updatedAt: ago(17),
  messages: [
    { id: 'msg-61', chatId: 'ch-9', role: 'user', content: RESEARCH_QUESTION, status: 'complete', createdAt: ago(20) },
    { id: 'msg-62', chatId: 'ch-9', role: 'assistant', status: 'complete', createdAt: ago(17), content: researchReportText, metadata: researchMetadata, feedback: null },
  ],
};
// DA4.18: answer feedback. ch-2 is an answer the owner can rate; the Review tab lists
// what people said about answers over the asset maintenance ontology (content invented).
const overdueSql = "SELECT a.region, COUNT(*) AS overdue_orders\nFROM work_orders w\nJOIN assets a ON a.id = w.asset_id\nWHERE w.status <> 'completed' AND w.due_date < CURRENT_DATE\nGROUP BY a.region\nORDER BY overdue_orders DESC";
const feedbackChatDetail = {
  ...chats[1],
  messages: [
    { id: 'msg-5', chatId: 'ch-2', role: 'user', content: 'Which regions have the most overdue work orders this month?', status: 'complete', createdAt: ago(60 * 3) },
    {
      id: 'msg-6', chatId: 'ch-2', role: 'assistant', status: 'complete', createdAt: ago(60 * 3 - 1),
      content: 'Permian has the most overdue work orders this month: **128** of 381.\n\n| Region | Overdue orders |\n|---|---:|\n| Permian | 128 |\n| Eagle Ford | 97 |\n| Bakken | 64 |\n| Marcellus | 41 |\n| Haynesville | 33 |\n| Gulf Coast | 18 |\n\nEagle Ford follows with 97. Bakken has fewer, but the longest delays.',
      metadata: {
        datasetsUsed: ['work_orders', 'assets'], durationMs: 6900, tokensUsed: { prompt: 3800, completion: 410, total: 4210 },
        toolCalls: [{ phase: 'executor', name: 'query_database', args: { sql: overdueSql }, result: '6 rows' }],
      },
      feedback: null,
    },
  ],
};
const answerFeedback = [
  { id: 'fb-1', messageId: 'msg-6', chatId: 'ch-2', ontologyId: 'o-2', question: 'Which regions have the most overdue work orders this month?', sql: overdueSql, evidenceSummary: { datasets: ['Work orders', 'Assets'], concepts: [], metrics: [], queryCount: 1, rowCount: 6, timeWindow: '1 to 21 December 2026', grain: null, verification: 'passed', findings: [] }, outcome: 'answer', user: { id: 'u-6', displayName: 'Lucía Fernández' }, resolvedBy: null, messageCreatedAt: ago(60 * 3), rating: 'down', reason: 'wrong_number', comment: 'Permian should exclude the 7 orders on hold for permits.', reviewRequested: true, reviewStatus: 'open', resolvedAt: null, createdAt: ago(60 * 2), updatedAt: ago(60 * 2) },
  { id: 'fb-2', messageId: 'msg-7', chatId: 'ch-9', ontologyId: 'o-2', question: 'Average time to close a work order per crew last quarter', sql: "SELECT c.name, AVG(w.closed_at - w.opened_at) AS avg_close\nFROM work_orders w\nJOIN crews c ON c.id = w.crew_id\nGROUP BY c.name", evidenceSummary: { datasets: ['Work orders', 'Crews'], concepts: [], metrics: [], queryCount: 1, rowCount: 14, timeWindow: null, grain: null, verification: 'passed', findings: [] }, outcome: 'answer', user: { id: 'u-7', displayName: 'Javier Castillo' }, resolvedBy: null, messageCreatedAt: ago(60 * 10), rating: 'down', reason: 'misunderstood', comment: 'I meant business days, not calendar days.', reviewRequested: true, reviewStatus: 'open', resolvedAt: null, createdAt: ago(60 * 9), updatedAt: ago(60 * 9) },
  { id: 'fb-3', messageId: 'msg-8', chatId: 'ch-10', ontologyId: 'o-2', question: 'Wells with more than three failures this year', sql: null, evidenceSummary: null, outcome: 'cannot_answer', user: { id: 'u-6', displayName: 'Lucía Fernández' }, resolvedBy: null, messageCreatedAt: ago(60 * 27), rating: 'down', reason: 'incomplete', comment: null, reviewRequested: true, reviewStatus: 'open', resolvedAt: null, createdAt: ago(60 * 26), updatedAt: ago(60 * 26) },
];
// DA4.5 (#338): an answer with limitations and its evidence receipt (built in code by the API).
const evidenceOverdueSql = "SELECT a.region, COUNT(*) AS overdue_orders\nFROM maintenance.work_orders w\nJOIN maintenance.assets a ON a.id = w.asset_id\nWHERE w.status <> 'completed'\n  AND w.due_date < CURRENT_DATE\n  AND w.due_date >= DATE '2026-12-01'\nGROUP BY a.region\nORDER BY overdue_orders DESC";
const evidenceChatDetail = {
  id: 'ch-4', name: 'Overdue work orders by region', ontologyId: 'o-2', ontology: { id: 'o-2', name: 'Asset maintenance graph', status: 'ready', datasetCount: 12, semanticModelId: 'm-2' }, ownerId: 'u-1', createdAt: ago(40), updatedAt: ago(39),
  messages: [
    { id: 'msg-5', chatId: 'ch-4', role: 'user', content: 'Which regions have the most overdue work orders this month?', status: 'complete', createdAt: ago(40) },
    {
      id: 'msg-6', chatId: 'ch-4', role: 'assistant', status: 'complete', createdAt: ago(39),
      content: 'Permian has the most overdue work orders this month: **128** of 381.\n\n| Region | Overdue orders |\n|---|---:|\n| Permian | 128 |\n| Eagle Ford | 97 |\n| Bakken | 64 |\n| Marcellus | 41 |\n| Haynesville | 33 |\n| Gulf Coast | 18 |\n\nEagle Ford follows with 97.',
      metadata: {
        datasetsUsed: ['work_orders', 'assets'], durationMs: 6900, tokensUsed: { prompt: 3600, completion: 610, total: 4210 },
        toolCalls: [{ phase: 'executor', name: 'query_database', args: { sql: evidenceOverdueSql }, result: '6 rows' }],
        verificationReport: { status: 'passed', passed: true, checks: [{ name: 'row_count', passed: true, message: '6 rows' }] },
        dataLineage: { datasets: ['work_orders', 'assets'], joins: [{ from: 'work_orders', to: 'assets', on: 'work_orders.asset_id = assets.id' }], grain: 'region', rowCount: 6, timeWindow: '1 to 21 December 2026' },
        caveats: ['December is not complete. Figures cover 21 days.'],
        evidence: {
          concepts: [{ name: 'Work order', definition: 'A request to inspect or repair an asset.', rulesApplied: [] }],
          path: ['A work order belongs to an asset.'],
          mappings: [{ concept: 'Work order', dataset: 'work_orders', fields: ['status', 'due_date', 'asset_id'] }],
          metrics: [{ name: 'overdue_work_orders', expression: "COUNT(*) FILTER (WHERE status <> 'completed' AND due_date < CURRENT_DATE)", fingerprint: 'f1', usage: 'verbatim' }],
          datasets: ['work_orders', 'assets'],
          columns: ['work_orders.status', 'work_orders.due_date', 'work_orders.asset_id', 'assets.id', 'assets.region'],
          joins: [{ relationship: 'work_order_asset', from: 'work_orders', to: 'assets', on: 'work_orders.asset_id = assets.id' }],
          filters: [
            { column: 'work_orders.status', operator: '<>', value: "'completed'", resolvedFrom: 'value_index' },
            { column: 'work_orders.due_date', operator: '>=', value: "DATE '2026-12-01'" },
          ],
          timeWindow: '1 to 21 December 2026', grain: 'region',
          queries: [{ queryId: 'step-1', sql: evidenceOverdueSql, engine: 'warehouse', rowCount: 6, truncated: false, executedAt: ago(39) }],
          verifiedQuery: { id: 'vq-9', question: 'Overdue work orders by region for a month', verifiedBy: 'Javier Castillo', verifiedAt: ago(60 * 24 * 12) },
          checks: [
            { name: 'row_count', outcome: 'ok', detail: '6 rows' },
            { name: 'join_check (step 1)', outcome: 'ok', detail: 'Every join of the statement is a declared relationship of the step.' },
            { name: 'metric_conformance', outcome: 'ok', detail: 'overdue_work_orders applied as defined.' },
          ],
          caveats: ['December is not complete. Figures cover 21 days.'], source: 'parsed_sql',
        },
      },
    },
  ],
};
// DA4.21 (#355): the same answer as a card. Result rows and labelled columns
// are stored per step, the chart says which types it can switch to.
const overdueRows = [
  ['Permian', 128, 9.4], ['Eagle Ford', 97, 7.1], ['Bakken', 64, 12.8],
  ['Marcellus', 41, 5.2], ['Haynesville', 33, 6.0], ['Gulf Coast', 18, 3.7],
];
const overdueCardSql = "SELECT a.region, COUNT(*) AS overdue_orders,\n  ROUND(AVG(CURRENT_DATE - w.due_date), 1) AS avg_days_overdue\nFROM maintenance.work_orders w\nJOIN maintenance.assets a ON a.id = w.asset_id\nWHERE w.status <> 'completed'\n  AND w.due_date < CURRENT_DATE\n  AND w.due_date >= DATE '2026-12-01'\nGROUP BY a.region\nORDER BY overdue_orders DESC";
const answerCardChatDetail = {
  ...evidenceChatDetail, id: 'ch-5',
  messages: [
    { ...evidenceChatDetail.messages[0], id: 'msg-7', chatId: 'ch-5' },
    {
      ...evidenceChatDetail.messages[1], id: 'msg-8', chatId: 'ch-5',
      content: 'Permian has the most overdue work orders this month: **128** of 381.\n\nEagle Ford follows with 97. Bakken has fewer, but the longest delays (12.8 days on average).\n\n| Region | Overdue orders | Avg days overdue |\n|---|---:|---:|\n' + overdueRows.map((r) => `| ${r.join(' | ')} |`).join('\n'),
      metadata: {
        ...evidenceChatDetail.messages[1].metadata,
        toolCalls: [{ phase: 'executor', name: 'query_database', args: { sql: overdueCardSql }, result: '6 rows' }],
        verifiedQueryUsed: { id: 'vq-9', question: 'Overdue work orders by region for a month' },
        evidence: {
          ...evidenceChatDetail.messages[1].metadata.evidence,
          queries: [{ queryId: 'step-1', sql: overdueCardSql, engine: 'warehouse', rowCount: 6, truncated: false, executedAt: ago(39) }],
        },
        stepResults: [{
          stepId: 1, description: 'Overdue work orders by region', strategy: 'sql',
          sqlResult: { rowCount: 6, columns: ['region', 'overdue_orders', 'avg_days_overdue'], data: '', truncated: false, rows: overdueRows },
          columns: [
            { name: 'region', label: 'Region', type: 'string' },
            { name: 'overdue_orders', label: 'overdue_orders', type: 'number' },
            { name: 'avg_days_overdue', label: 'avg_days_overdue', type: 'number' },
          ],
          chartSpec: {
            type: 'bar', title: 'Overdue work orders by region', xAxisLabel: 'Region', yAxisLabel: 'Overdue orders', layout: 'horizontal',
            categories: overdueRows.map((r) => r[0]), series: [{ label: 'Overdue orders', data: overdueRows.map((r) => r[1]) }],
            alternatives: ['bar', 'line', 'pie'],
          },
        }],
      },
    },
  ],
};
const verifiedQueries = [
  { id: 'vq-1', ontologyId: 'o-1', question: 'Net revenue by region for a quarter', sql: revenueSql, notes: 'Net = after discounts and returns. Quarters are calendar quarters.', status: 'active', sourceMessageId: 'msg-x', lastValidatedAt: ago(80), lastValidationError: null, createdByUserId: 'u-1', createdByUser: { id: 'u-1', email: me.email, displayName: me.displayName }, createdAt: ago(60 * 24 * 6), updatedAt: ago(80) },
  { id: 'vq-2', ontologyId: 'o-1', question: 'Average order value per customer segment', sql: 'SELECT c.segment, AVG(o.net_amount) AS aov\nFROM sales.orders o\nJOIN sales.customers c ON c.id = o.customer_id\nGROUP BY c.segment', notes: null, status: 'active', sourceMessageId: null, lastValidatedAt: ago(80), lastValidationError: null, createdByUserId: 'u-1', createdByUser: { id: 'u-1', email: me.email, displayName: me.displayName }, createdAt: ago(60 * 24 * 4), updatedAt: ago(80) },
  { id: 'vq-3', ontologyId: 'o-1', question: 'Open returns by product line', sql: 'SELECT p.line, COUNT(*) AS open_returns\nFROM sales.returns r\nJOIN sales.products p ON p.id = r.product_id\nWHERE r.status = \'open\'\nGROUP BY p.line', notes: null, status: 'disabled', sourceMessageId: null, lastValidatedAt: ago(80), lastValidationError: 'relation "sales.returns" does not exist', createdByUserId: 'u-1', createdByUser: { id: 'u-1', email: me.email, displayName: me.displayName }, createdAt: ago(60 * 24 * 9), updatedAt: ago(80) },
];
// DA4.22: starter questions per ontology (verified query questions first, then templates).
const STARTER_QUESTIONS = {
  'o-1': [
    { text: 'Net revenue by region for a quarter', source: 'verified_query' },
    { text: 'Average order value per customer segment', source: 'verified_query' },
    { text: 'Total revenue by sales territory', source: 'template' },
    { text: 'Return rate by product line', source: 'template' },
  ],
  'o-2': [
    { text: 'Overdue work orders by region', source: 'template' },
    { text: 'Mean time to repair by equipment type', source: 'template' },
    { text: 'Work order count by crew', source: 'template' },
  ],
};
const llmProviders = [
  { id: 'p-1', type: 'anthropic', name: 'Anthropic', enabled: true, isDefault: true, model: 'claude-sonnet', lastTestedAt: ago(60), lastTestResult: true, lastTestMessage: 'OK' },
  { id: 'p-2', type: 'openai', name: 'OpenAI', enabled: true, isDefault: false, model: 'gpt-4o', lastTestedAt: ago(60 * 24), lastTestResult: true, lastTestMessage: 'OK' },
  { id: 'p-3', type: 'azure', name: 'Azure OpenAI', enabled: false, isDefault: false, model: 'gpt-4o', lastTestedAt: null, lastTestResult: null, lastTestMessage: null },
];
const users = [
  { id: 'u-1', email: 'maria.lopez@example.com', displayName: 'Maria Lopez', providerDisplayName: 'Maria Lopez', profileImageUrl: null, isActive: true, roles: ['admin'], createdAt: ago(60 * 24 * 90), updatedAt: ago(60) },
  { id: 'u-2', email: 'james.chen@example.com', displayName: 'James Chen', providerDisplayName: 'James Chen', profileImageUrl: null, isActive: true, roles: ['contributor'], createdAt: ago(60 * 24 * 60), updatedAt: ago(60 * 24) },
  { id: 'u-3', email: 'priya.natarajan@example.com', displayName: 'Priya Natarajan', providerDisplayName: 'Priya Natarajan', profileImageUrl: null, isActive: true, roles: ['contributor'], createdAt: ago(60 * 24 * 20), updatedAt: ago(60 * 24 * 2) },
  { id: 'u-4', email: 'sam.okafor@example.com', displayName: 'Sam Okafor', providerDisplayName: 'Sam Okafor', profileImageUrl: null, isActive: false, roles: ['viewer'], createdAt: ago(60 * 24 * 10), updatedAt: ago(60 * 24 * 5) },
];
const allowlist = [
  { id: 'a-1', email: 'maria.lopez@example.com', addedBy: null, addedAt: ago(60 * 24 * 90), claimedBy: { id: 'u-1', email: 'maria.lopez@example.com' }, claimedAt: ago(60 * 24 * 90), notes: 'Initial admin' },
  { id: 'a-2', email: 'james.chen@example.com', addedBy: { id: 'u-1', email: 'maria.lopez@example.com' }, addedAt: ago(60 * 24 * 61), claimedBy: { id: 'u-2', email: 'james.chen@example.com' }, claimedAt: ago(60 * 24 * 60), notes: 'Data engineering' },
  { id: 'a-3', email: 'lena.fischer@example.com', addedBy: { id: 'u-1', email: 'maria.lopez@example.com' }, addedAt: ago(60 * 5), claimedBy: null, claimedAt: null, notes: 'Finance analyst' },
];
const userSettings = { theme: 'light', profile: { displayName: 'Maria Lopez', useProviderImage: true, customImageUrl: null }, defaultProvider: 'p-1', updatedAt: ago(60), version: 3 };
const systemSettings = {
  ui: { allowUserThemeOverride: true }, features: { dataImports: true, webSearch: false, sharing: true },
  agents: {},
  mcp: { enabled: true, allowDynamicRegistration: true, acceptClientMetadataDocuments: true, redirectHostAllowlist: ['chatgpt.com', 'claude.ai'], sessionIdleMinutes: 30, askQuestionTimeoutSeconds: 120 },
  updatedAt: ago(60 * 24), updatedBy: { id: 'u-1', email: 'maria.lopez@example.com' }, version: 7,
};
// MCP for hosted AI clients (epic #92): shapes follow apps/web/src/types/oauth.ts.
const MCP_URL = 'https://knecta.example.com/api/data-agent/mcp';
const SCOPES = [
  { scope: 'ontologies:read', label: 'See your ontologies and their datasets' },
  { scope: 'data_agent:read', label: 'Read your Data Agent chats' },
  { scope: 'data_agent:write', label: 'Ask the Data Agent questions (creates chats)' },
];
const mcpInfo = { enabled: true, mcpUrl: MCP_URL, scopes: SCOPES, allowDynamicRegistration: true, acceptClientMetadataDocuments: true };
const consentRequest = {
  id: 'req-demo', expiresAt: new Date(now + 9 * 60_000).toISOString(),
  client: { name: 'Claude', clientId: 'https://claude.ai/oauth/mcp-oauth-client-metadata', source: 'metadata_document', redirectHost: 'claude.ai' },
  account: { email: me.email, displayName: me.displayName },
  scopes: SCOPES.map((s, i) => ({ ...s, previouslyGranted: i === 0 })),
  coveredByExistingGrant: false,
};
const grants = [
  { id: 'g-1', client: { name: 'ChatGPT', clientId: 'https://chatgpt.com/oauth/client.json', redirectHost: 'chatgpt.com', source: 'metadata_document' }, scopes: ['ontologies:read', 'data_agent:read', 'data_agent:write'], createdAt: ago(60 * 24 * 12), lastUsedAt: ago(35) },
  { id: 'g-2', client: { name: 'Claude', clientId: 'https://claude.ai/oauth/mcp-oauth-client-metadata', redirectHost: 'claude.ai', source: 'metadata_document' }, scopes: ['ontologies:read', 'data_agent:write'], createdAt: ago(60 * 24 * 3), lastUsedAt: ago(60 * 5) },
  { id: 'g-3', client: { name: 'Copilot Studio (Finance)', clientId: 'kn_7Hc2pQx9LmVt4RbN8sKdWy3Z', redirectHost: 'global.consent.azure-apim.net', source: 'admin' }, scopes: ['ontologies:read'], createdAt: ago(60 * 24 * 30), lastUsedAt: null },
];
const oauthClients = [
  { id: 'oc-1', clientId: 'kn_7Hc2pQx9LmVt4RbN8sKdWy3Z', name: 'Copilot Studio (Finance)', type: 'confidential', source: 'admin', redirectUris: ['https://global.consent.azure-apim.net/redirect/cr6b1-5fknecta-5f00'], createdAt: ago(60 * 24 * 30), lastUsedAt: ago(60 * 24 * 2), disabledAt: null, activeGrantCount: 4 },
  { id: 'oc-2', clientId: 'https://chatgpt.com/oauth/client.json', name: 'ChatGPT', type: 'public', source: 'metadata_document', redirectUris: ['https://chatgpt.com/connector_platform_oauth_redirect'], createdAt: ago(60 * 24 * 12), lastUsedAt: ago(35), disabledAt: null, activeGrantCount: 6 },
  { id: 'oc-3', clientId: 'kn_Qm4Xr8Tz2Wb6Ny1Pc5Kv9Hs3', name: 'Claude', type: 'public', source: 'dynamic', redirectUris: ['https://claude.ai/api/mcp/auth_callback'], createdAt: ago(60 * 24 * 3), lastUsedAt: ago(60 * 5), disabledAt: null, activeGrantCount: 2 },
  { id: 'oc-4', clientId: 'kn_Lk3Vb7Np1Rx5Tw9Mq2Hd6Gf8', name: 'Old test client', type: 'confidential', source: 'admin', redirectUris: ['https://example.net/callback'], createdAt: ago(60 * 24 * 80), lastUsedAt: ago(60 * 24 * 60), disabledAt: ago(60 * 24 * 40), activeGrantCount: 0 },
];

// The About page compares the API's commit with the bundle's; the fixture
// reports the same commit the local build bakes in, so the shot shows a match.
const HEAD_SHA = (() => { try { return execSync('git rev-parse HEAD', { encoding: 'utf8' }).trim(); } catch { return null; } })();
const ABOUT = {
  api: { commit: HEAD_SHA, commitShort: HEAD_SHA && HEAD_SHA.slice(0, 7), ref: 'main', builtAt: ago(42), startedAt: ago(40), uptimeSeconds: 40 * 60, nodeVersion: 'v20.19.0', environment: 'production' },
  database: { status: 'up', latestMigration: '20260310000000_mcp_hosted_clients', appliedMigrations: 31 },
  repository: { url: 'https://github.com/marinoscar/Knecta', commitUrl: HEAD_SHA && `https://github.com/marinoscar/Knecta/commit/${HEAD_SHA}` },
};

// A Data Agent answer caught while it is being written (DA2.10): the early
// result table is up and the first sentences of the narrative have streamed in.
// The events are sent with the pauses after them (`wait`, ms), from a small
// streaming server (#357), so the progress feed times its steps as it would
// live. The `live` stream stays open after its last event; the `done` stream
// ends the answer, so the feed folds to one line.
const STREAMING_QUESTION = 'Which regions had the most overdue work orders this month?';
const STREAM_HEAD = [
  // startedAt is set when the stream is sent, so the panel's live duration starts at zero
  { wait: 0, e: { type: 'message_start' } },
  { wait: 0, e: { type: 'phase_start', phase: 'router', description: 'Reading the question' } },
  { wait: 900, e: { type: 'phase_complete', phase: 'router' } },
  { wait: 0, e: { type: 'phase_start', phase: 'planner', description: 'Planning the analysis' } },
  { wait: 1400, e: { type: 'phase_complete', phase: 'planner' } },
  { wait: 0, e: { type: 'phase_start', phase: 'grounding', description: 'Finding datasets and joins' } },
  { wait: 600, e: { type: 'phase_complete', phase: 'grounding' } },
  { wait: 0, e: { type: 'phase_start', phase: 'sql_builder', description: 'Writing SQL' } },
  { wait: 1800, e: { type: 'phase_complete', phase: 'sql_builder' } },
  { wait: 0, e: { type: 'phase_start', phase: 'executor', description: 'Executing queries and analysis' } },
  // DA4.20: the tool_end of query_database carries queryId; the panel's SQL list fills from it.
  { wait: 0, e: { type: 'tool_start', phase: 'executor', stepId: 1, name: 'query_database', args: { sql: overdueSql } } },
  { wait: 500, e: { type: 'tool_end', phase: 'executor', stepId: 1, name: 'query_database', queryId: 'step-1', result: '6 rows returned', warehouse: { validateMs: 40, connectMs: 0, executeMs: 412, rows: 6, truncated: false, reused: true, validateSkipped: false, repaired: false } } },
  {
    wait: 0,
    e: {
      type: 'step_result', stepId: 1, columns: ['region', 'overdue_orders', 'avg_days_overdue'], rowCount: 6, truncated: false,
      rows: [['Permian', 128, 9.4], ['Eagle Ford', 97, 7.1], ['Bakken', 64, 12.8], ['Marcellus', 41, 5.2], ['Haynesville', 33, 6.0], ['Gulf Coast', 18, 3.7]],
    },
  },
  { wait: 0, e: { type: 'phase_complete', phase: 'executor' } },
  { wait: 0, e: { type: 'phase_start', phase: 'verifier', description: 'Checking the result' } },
  { wait: 400, e: { type: 'phase_complete', phase: 'verifier' } },
  { wait: 0, e: { type: 'phase_start', phase: 'explainer', description: 'Synthesizing answer' } },
  ...['The **Permian** region has the most overdue work orders this month: ', '128, about a third of the total. ', 'Eagle Ford follows with 97, ', 'while Bakken has fewer orders but the longest delays'].map((content) => ({ wait: 150, e: { type: 'message_chunk', content } })),
];
const ANSWERED_TEXT = [
  'The **Permian** region has the most overdue work orders this month: 128, about a third of the total. Eagle Ford follows with 97, while Bakken has fewer orders but the longest delays (12.8 days on average).',
  '',
  '| Region | Overdue orders | Avg days overdue |',
  '|---|---:|---:|',
  '| Permian | 128 | 9.4 |',
  '| Eagle Ford | 97 | 7.1 |',
  '| Bakken | 64 | 12.8 |',
  '| Marcellus | 41 | 5.2 |',
  '| Haynesville | 33 | 6.0 |',
  '| Gulf Coast | 18 | 3.7 |',
].join('\n');
// DA4.16: a Deep research run caught while it investigates: the brief is up, two
// sub-questions are done, the third runs and the fourth waits. Stays open.
const rb = (sq, used) => ({ subQuestions: sq, maxSubQuestions: 8, queries: used, maxQueries: 20, llmCalls: sq * 5 + 3, maxLlmCalls: 40, elapsedSeconds: 0, costUsd: null, costKnown: false });
const RESEARCH_STREAM = [
  { wait: 0, e: { type: 'message_start' } },
  { wait: 0, e: { type: 'discovery_start' } },
  { wait: 300, e: { type: 'discovery_complete' } },
  { wait: 0, e: { type: 'phase_start', phase: 'research_scope' } },
  { wait: 1500, e: { type: 'phase_complete', phase: 'research_scope' } },
  { wait: 0, e: { type: 'research_brief', brief: researchBrief } },
  { wait: 0, e: { type: 'sub_question_start', subQuestionId: 'sq1', text: researchBrief.subQuestions[0].text, purpose: 'Size of the rise', dependsOn: [], index: 1, total: 4 } },
  { wait: 900, e: { type: 'tool_end', subQuestionId: 'sq1', stepId: 1, name: 'query_database', queryId: 'q1', result: '2 rows returned' } },
  { wait: 300, e: { type: 'sub_question_complete', subQuestionId: 'sq1', findingId: 'f1', status: 'confirmed', durationMs: 21000, queries: 1, budget: rb(1, 1) } },
  { wait: 0, e: { type: 'sub_question_start', subQuestionId: 'sq2', text: researchBrief.subQuestions[1].text, purpose: 'Where', dependsOn: ['sq1'], index: 2, total: 4 } },
  { wait: 700, e: { type: 'tool_end', subQuestionId: 'sq2', stepId: 1, name: 'query_database', queryId: 'q2', result: '4 rows returned' } },
  { wait: 300, e: { type: 'tool_end', subQuestionId: 'sq2', stepId: 2, name: 'query_database', queryId: 'q3', result: '1 row returned' } },
  { wait: 300, e: { type: 'sub_question_complete', subQuestionId: 'sq2', findingId: 'f2', status: 'confirmed', durationMs: 34000, queries: 2, budget: rb(2, 3) } },
  { wait: 0, e: { type: 'sub_question_start', subQuestionId: 'sq3', text: researchBrief.subQuestions[2].text, purpose: 'Volume or price', dependsOn: ['sq2'], index: 3, total: 4 } },
  { wait: 0, e: { type: 'phase_start', subQuestionId: 'sq3', phase: 'sql_builder' } },
];

const STREAMS = {
  live: STREAM_HEAD,
  research: RESEARCH_STREAM,
  done: [
    ...STREAM_HEAD,
    { wait: 1200, e: { type: 'text', content: ANSWERED_TEXT } },
    { wait: 0, e: { type: 'phase_complete', phase: 'explainer' } },
    { wait: 0, e: { type: 'message_complete', content: ANSWERED_TEXT, status: 'complete', metadata: { ...insightsChatDetail.messages[1].metadata, durationMs: 7350 } } },
  ],
};

// Serves STREAMS with real pauses; the browser's stream request is sent here.
const streamServer = createServer(async (req, res) => {
  const name = (req.url ?? '').split('/').pop();
  const stream = STREAMS[name] ?? STREAMS.live;
  res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache', Connection: 'keep-alive', 'Access-Control-Allow-Origin': '*' });
  for (const { wait, e } of stream) {
    if (wait) await new Promise((r) => setTimeout(r, wait));
    if (res.destroyed) return;
    const event = e.type === 'message_start' ? { ...e, startedAt: Date.now() } : e;
    res.write(`data: ${JSON.stringify(event)}\n\n`);
  }
  if (name === 'done') res.end();
  // `live` stays open: the page shows a running step until the shot is taken
});
const STREAM_PORT = PORT + 1;

// Sends the question from the composer and waits for the early table.
const askStreamingQuestion = async (p) => {
  const input = p.getByPlaceholder('Ask a question about your data...');
  await input.fill(STREAMING_QUESTION);
  await input.press('Enter');
  await p.getByTestId('step-result-preview').waitFor({ timeout: 20_000 });
  await p.waitForTimeout(1600);
  // The feed is the subject: bring it to the top of the thread (a phone would show only the table)
  await p.getByTestId('agent-progress-feed').evaluate((el) => el.scrollIntoView({ block: 'start' }));
  await p.waitForTimeout(400);
};

// Asks the question and waits for the answer to end: the feed folds to one line.
const askAndWaitForAnswer = async (p) => {
  const input = p.getByPlaceholder('Ask a question about your data...');
  await input.fill(STREAMING_QUESTION);
  await input.press('Enter');
  await p.getByRole('button', { name: /^Answered in/ }).waitFor({ timeout: 20_000 });
  await p.waitForTimeout(600);
};

// DA4.16: the mode control set to Deep research, with its hint, under a Standard answer.
const chooseDeepResearch = async (p) => {
  await p.getByRole('button', { name: 'Deep research' }).click();
  await p.getByTestId('deep-research-hint').waitFor();
  await p.getByPlaceholder('Ask a question to investigate...').fill(RESEARCH_QUESTION);
  await p.getByTestId('investigate-further').scrollIntoViewIfNeeded();
  await p.waitForTimeout(400);
};
// DA4.16: a Deep research question sent and caught while it investigates.
const askResearchQuestion = async (p) => {
  await p.getByRole('button', { name: 'Deep research' }).click();
  const input = p.getByPlaceholder('Ask a question to investigate...');
  await input.fill(RESEARCH_QUESTION);
  await input.press('Enter');
  await p.locator('[data-testid="research-finding-row"][data-state="running"]').waitFor({ timeout: 20_000 });
  await p.waitForTimeout(1500);
  // The findings and "Answer now" are the subject: bring the foot of the run into view
  await p.getByTestId('research-findings-card').evaluate((el) => el.scrollIntoView({ block: 'end' }));
  await p.waitForTimeout(400);
};
// DA4.16: a finding's "View queries" opens the Insights panel at its group.
const viewFindingQueries = async (p) => {
  const finding = p.getByTestId('report-finding').nth(1);
  await finding.getByText(/^Permian accounts for/).click();
  await finding.getByTestId('report-finding-queries').click();
  await p.locator('[data-insights-finding="f2"] [data-testid="sql-query-entry"]').first().waitFor({ timeout: 10_000 });
  await p.waitForTimeout(800);
  await finding.scrollIntoViewIfNeeded();
  await p.waitForTimeout(400);
};

// Opens the Insights panel (a drawer on a phone) from the chat header.
const openInsights = async (p) => {
  await p.getByRole('button', { name: 'Show insights' }).click();
  await p.getByTestId('sql-queries-section').waitFor();
  await p.waitForTimeout(500);
};

// Benchmarks (epic #237): sample figures, computed from seeded sample trials.
const BENCH = benchmarkFixtures({ root, ago, now });
const BENCH_TRIAL = `/admin/settings/benchmarks/${BENCH.ids.release}/trials/${BENCH.ids.trial}`;
// BO.9: the business layer of o-1 (shapes of services/businessOntology.ts).
const concept = (name, displayName, summary, status, sources, extra = {}) => ({
  name, displayName, domain: 'Sales', kindOf: [], summary, linkCount: 1, attributeCount: 4, status, calculated: false, sources, ...extra,
});
const BUSINESS_CONCEPTS = [
  concept('Territory', 'Territory', 'A sales region with its own targets', 'mapped', ['territories']),
  concept('Customer', 'Customer', 'A person or company that buys our products, identified by its account number, which may hold several billing addresses.', 'conflicting', ['customers', 'crm_accounts'], {
    flags: [{ key: 'Customer.is_active', name: 'is_active', verbalizes: ['{Customer} is active'] }, { key: 'Customer.is_key', name: 'is_key', verbalizes: ['{Customer} is a key account'] }],
  }),
  concept('SalesRep', 'Sales Rep', 'Owns the customer deal', 'mapped', ['sales_reps']),
  concept('Order', 'Order', 'A confirmed purchase', 'mapped', ['orders', 'order_items'], { linkCount: 4 }),
  concept('Product', 'Product', 'Something we sell', 'partial', ['products']),
  concept('Return', 'Return', 'Goods sent back by a customer', 'mapped', ['returns']),
  concept('Supplier', 'Supplier', 'Provides our products', 'none', []),
];
const link = (key, sentence, from, to, status, multiplicity = 'ManyToOne') => ({
  key, kind: 'link', verbalizes: [sentence], multiplicity, calculated: false, status,
  roles: [{ concept: from, roleName: null, position: 0 }, { concept: to, roleName: null, position: 1 }],
});
const BUSINESS_HOOD = {
  center: 'Order',
  truncated: false,
  concepts: BUSINESS_CONCEPTS,
  relationships: [
    link('Customer.belongs_to', '{Customer} belongs to {Territory}', 'Customer', 'Territory', 'mapped'),
    link('SalesRep.covers', '{SalesRep} covers {Territory}', 'SalesRep', 'Territory', 'mapped'),
    link('Customer.places', '{Customer} places {Order}', 'Customer', 'Order', 'mapped', null),
    link('SalesRep.closes', '{SalesRep} closes {Order}', 'SalesRep', 'Order', 'mapped', null),
    link('Order.contains', '{Order} contains {Product}', 'Order', 'Product', 'partial', null),
    link('Order.can_end_in', '{Order} can end in {Return}', 'Order', 'Return', 'mapped', null),
    link('Supplier.supplies', '{Supplier} supplies {Product}', 'Supplier', 'Product', 'none', null),
  ],
  groups: [],
};
// BO.15: Browse of o-1 (the phone's Graph tab opens on it) and its summary.
const listRow = (c) => ({ type: 'entity', degree: c.linkCount, statusReason: null, ...c });
const BUSINESS_SUMMARY = {
  concepts: 9, valueTypes: 5, attributes: 31, links: 7,
  domains: [
    { name: 'Sales', concepts: 8, attention: { none: 1, partial: 1, conflicting: 1 } },
    { name: 'Stores', concepts: 1, attention: { none: 1, partial: 0, conflicting: 0 } },
  ],
  domainLinks: [],
  status: { mapped: 5, partial: 1, conflicting: 1, none: 2 },
  notConnected: 2, calculated: 0,
};
const BUSINESS_MODEL = {
  ontologyId: 'o-1', exists: true, name: 'Sales', description: null, specVersion: '0.3.0.dev0', version: 4,
  counts: { concepts: 12, entityTypes: 7, valueTypes: 5, relationships: 18, mappings: 6 }, updatedAt: ago(80),
};
const UNCONNECTED = [
  concept('WeatherReading', 'Weather Reading', 'A measurement of wind and temperature at a store', 'none', [], { linkCount: 0, domain: 'Stores' }),
  concept('TaxJurisdiction', 'Tax Jurisdiction', 'An authority that taxes sales in an area', 'mapped', ['tax_rates'], { linkCount: 0 }),
];

/** Open "How this was answered" and bring the limitations note to the top of the chat (DA4.5 shot). */
async function openEvidenceReceipt(p) {
  await p.getByRole('button', { name: /how this was answered/i }).click();
  await p.waitForTimeout(600);
  await p.getByTestId('answer-limitations').evaluate((el) => el.scrollIntoView({ block: 'start' }));
  await p.waitForTimeout(400);
}

/** Bring a part of the answer card to the top of the thread (DA4.21 shots). */
async function scrollAnswerTo(p, testId) {
  await p.getByTestId(testId).first().evaluate((el) => el.scrollIntoView({ block: 'start' }));
  await p.waitForTimeout(600);
}

// BO.11: the problem the YAML editor shows in the edit shot.
const YAML_PROBLEM = {
  severity: 'error', code: 'unknown_reference', document: 'ontology', suggestion: 'Territory',
  message: 'Teritory is not a concept in this ontology. Did you mean Territory?',
  path: '/concepts/3/relationships/1/roles/0/concept', concept: 'Customer', conceptPath: '/relationships/1/roles/0/concept',
};

/** Misspell the role of Customer.belongs_to in the YAML editor (BO.11 edit shot). */
async function editYamlWithProblem(p, vp) {
  // A phone has no editor (BO.15): the shot shows the read-only YAML with "Edit on a larger screen".
  if (vp === 'phone') return;
  await p.getByRole('button', { name: 'Edit YAML' }).first().click();
  await p.waitForTimeout(500);
  const line = p.locator('.cm-line', { hasText: 'concept: Territory' }).first();
  await line.click();
  await p.keyboard.press('End');
  for (let i = 0; i < 'rritory'.length; i += 1) await p.keyboard.press('Backspace');
  await p.keyboard.insertText('ritory');
  await p.waitForTimeout(1200);
}

// BO.10: concept details (GET /business/concepts/:name and its mapping).
const crel = (owner, name, kind, concepts, sentence, extra = {}) => ({
  key: `${owner}.${name}`, name, kind, concepts, verbalizes: [sentence], multiplicity: 'ManyToOne', calculated: false, status: 'mapped', statusReason: null, ...extra,
});
const WEATHER_DESCRIPTION = [
  'A measurement of wind speed, wave height, air temperature or visibility at a site, taken by a station on the site or bought from a weather provider. Readings arrive every ten minutes from offshore platforms and every hour from onshore sites.',
  'Readings are used to decide whether a crane lift, a helicopter flight or a boat transfer may go ahead. Each of those activities has its own limits, written in the site safety case, and a reading above a limit stops the activity until two consecutive readings are back below it.',
  'Readings from a provider are forecasts until the hour has passed, after which the provider replaces them with observed values. Both versions are kept. A reading with no site, or with a site that has since been decommissioned, is still valid history and is never deleted.',
  'Stores use the same readings to plan deliveries: a delivery van does not leave when the wind at the store is above the limit agreed with the carrier, and the store manager is told why.',
].join('\n\n');
const CONCEPT_DETAILS = {
  Customer: {
    name: 'Customer', type: 'EntityType', version: 7, origin: 'user', reviewStatus: 'reviewed', displayName: 'Customer', domain: 'Sales',
    synonyms: ['client', 'account', 'buyer'], calculated: false,
    document: {
      name: 'Customer', type: 'EntityType', extends: ['Party'], identify_by: ['account_number'], iri: 'schema:Customer',
      description: 'A person or company that has bought from us at least once. Prospects and test accounts are not customers. A customer keeps one account number for life, even when it moves to another territory or changes its legal name, and it may hold several billing addresses.',
      requires: ['Customer.first_order_date <= today()', 'Customer.account_number != null', 'not Customer.is_test'],
      annotations: { 'knecta:domain': 'Sales', 'knecta:synonyms': ['client', 'account', 'buyer'] },
      relationships: [
        { name: 'account_number', roles: [{ concept: 'AccountNumber' }], multiplicity: 'OneToOne', verbalizes: ['{Customer} is identified by {AccountNumber}'] },
        { name: 'belongs_to', roles: [{ concept: 'Territory' }], multiplicity: 'ManyToOne', verbalizes: ['{Customer} belongs to {Territory}', '{Territory} has {Customer}'] },
        { name: 'places', roles: [{ concept: 'Order' }], verbalizes: ['{Customer} places {Order}'] },
        { name: 'is_active', verbalizes: ['{Customer} is active'] },
      ],
    },
    attributes: [
      crel('Customer', 'account_number', 'attribute', ['AccountNumber'], '{Customer} is identified by {AccountNumber}', { multiplicity: 'OneToOne' }),
      crel('Customer', 'name', 'attribute', ['CustomerName'], '{Customer} is called {CustomerName}'),
      crel('Customer', 'segment', 'attribute', ['Segment'], '{Customer} is in {Segment}'),
      crel('Customer', 'first_order_date', 'attribute', ['FirstOrderDate'], '{Customer} first ordered on {FirstOrderDate}', { status: 'partial', statusReason: 'unknown_field' }),
      crel('Customer', 'credit_limit', 'attribute', ['CreditLimit'], '{Customer} may owe up to {CreditLimit}'),
    ],
    flags: [
      crel('Customer', 'is_active', 'flag', [], '{Customer} is active', { multiplicity: null }),
      crel('Customer', 'is_key', 'flag', [], '{Customer} is a key account', { multiplicity: null, status: 'none', statusReason: 'no_link_mapping' }),
    ],
    links: [
      crel('Customer', 'belongs_to', 'link', ['Territory'], '{Customer} belongs to {Territory}'),
      crel('Customer', 'places', 'link', ['Order'], '{Customer} places {Order}', { multiplicity: null, status: 'conflicting', statusReason: 'several_sources' }),
    ],
    rules: ['Customer.first_order_date <= today()', 'Customer.account_number != null', 'not Customer.is_test'],
    kindOf: ['Party'], subtypes: [], referencedBy: ['Order', 'SalesRep'],
    inherited: [{ ...crel('Party', 'located_in', 'link', ['Country'], '{Party} is located in {Country}'), owner: 'Party' }],
    hasMapping: true, updatedAt: ago(80), status: 'conflicting', statusReason: 'several_sources', statusReasons: ['several_sources'],
    sources: [{ dataset: 'customers', via: ['object'], known: true }, { dataset: 'crm_accounts', via: ['object'], known: true }],
  },
  WeatherReading: {
    name: 'WeatherReading', type: 'EntityType', version: 2, origin: 'seeded', reviewStatus: 'draft', displayName: 'Weather Reading', domain: 'Stores',
    synonyms: ['met reading', 'metocean'], calculated: false,
    document: { name: 'WeatherReading', type: 'EntityType', extends: ['Measurement'], identify_by: ['station', 'reading_time'], description: WEATHER_DESCRIPTION },
    attributes: [
      crel('WeatherReading', 'station', 'attribute', ['Station'], '{WeatherReading} is taken at {Station}'),
      crel('WeatherReading', 'reading_time', 'attribute', ['ReadingTime'], '{WeatherReading} is taken at {ReadingTime}'),
      crel('WeatherReading', 'wind_speed', 'attribute', ['WindSpeed'], '{WeatherReading} has {WindSpeed}', { status: 'none', statusReason: 'no_link_mapping' }),
    ],
    flags: [crel('WeatherReading', 'is_forecast', 'flag', [], '{WeatherReading} is a forecast', { multiplicity: null })],
    links: [], rules: [], kindOf: ['Measurement'], subtypes: [], referencedBy: [], inherited: [],
    hasMapping: true, updatedAt: ago(80), status: 'partial', statusReason: 'unmapped_members', statusReasons: ['unmapped_members'], sources: [],
  },
};
const VALUE_TYPES = {
  AccountNumber: ['Account number', 'String'], CustomerName: ['Customer name', 'String'], Segment: ['Segment', 'String'],
  FirstOrderDate: ['First order date', 'Date'], CreditLimit: ['Credit limit', 'Decimal'], Station: ['Station', 'String'],
  ReadingTime: ['Reading time', 'DateTime'], WindSpeed: ['Wind speed', 'Decimal'],
};
const conceptDetail = (name) => {
  if (CONCEPT_DETAILS[name]) return CONCEPT_DETAILS[name];
  const vt = VALUE_TYPES[name];
  return { ...CONCEPT_DETAILS.Customer, name, type: 'ValueType', displayName: vt?.[0] ?? name, kindOf: vt ? [vt[1]] : [], attributes: [], flags: [], links: [] };
};
const CONCEPT_MAPPINGS = {
  Customer: {
    concept: 'Customer',
    object_mappings: [
      { referent_mappings: [{ relationship: 'account_number', expression: 'customers.account_no' }] },
      { referent_mappings: [{ relationship: 'account_number', expression: 'crm_accounts.acct_id' }] },
    ],
    link_mappings: [{
      object_mapping: { referent_mappings: [{ relationship: 'account_number', expression: 'customers.account_no' }] },
      children: [
        { relationship: 'name', object_mapping: { concept: 'CustomerName', expression: 'customers.name' } },
        { relationship: 'segment', object_mapping: { concept: 'Segment', expression: 'customers.segment' } },
        { relationship: 'first_order_date', object_mapping: { concept: 'FirstOrderDate', expression: 'customers.first_order_dt' } },
        { relationship: 'credit_limit', object_mapping: { concept: 'CreditLimit', expression: 'customers.credit_limit' } },
        { relationship: 'is_active', object_mapping: { expression: "customers.status = 'A'" } },
        { relationship: 'belongs_to', object_mapping: { concept: 'Territory', referent_mappings: [{ relationship: 'code', expression: 'customers.territory_code' }] } },
        { relationship: 'places', object_mapping: { concept: 'Order', referent_mappings: [{ relationship: 'id', expression: 'orders.customer_id' }] } },
      ],
    }],
  },
};

/** The response for one request, or `undefined` for the generic fallback. */
function respond(method, path) {
  const bench = BENCH.respond(method, path);
  if (bench !== undefined) return bench;
  const p = path.replace(/^\/api/, '').split('?')[0];
  const q = new URLSearchParams(path.split('?')[1] ?? '');
  if (method !== 'GET') {
    if (p === '/auth/refresh') return { accessToken: 'demo-token', expiresIn: 900 };
    if (/^\/data-agent\/chats\/[^/]+\/messages$/.test(p)) return { userMessage: { id: 'msg-s1' }, assistantMessage: { id: 'msg-s2' } };
    // BO.11: the YAML editor's live check flags the misspelt role of the edit shot.
    if (/^\/ontologies\/[^/]+\/business\/validate$/.test(p)) return { valid: false, problems: [YAML_PROBLEM] };
    return {};
  }
  // BO.12: o-2 is a large ontology (412 concepts in 12 domains) for the scale views.
  if (p.startsWith('/ontologies/o-2/business')) {
    const scale = scaleRespond(p, q);
    if (scale !== undefined) return scale;
  }
  const table = [
    [/^\/admin\/about$/, () => ABOUT],
    [/^\/auth\/providers$/, () => ({ providers: [{ name: 'google', authUrl: '/api/auth/google' }, { name: 'microsoft', authUrl: '/api/auth/microsoft' }] })],
    [/^\/auth\/me$/, () => me],
    [/^\/user-settings$/, () => userSettings],
    [/^\/system-settings$/, () => systemSettings],
    [/^\/users$/, () => page(users)],
    [/^\/allowlist$/, () => page(allowlist)],
    [/^\/connections$/, () => page(connections)],
    [/^\/connections\/([^/]+)$/, (m) => connections.find((c) => c.id === m[1]) ?? connections[0]],
    [/^\/semantic-models$/, () => page(models)],
    [/^\/semantic-models\/runs$/, () => page([])],
    [/^\/semantic-models\/([^/]+)\/runs$/, () => []],
    [/^\/semantic-models\/([^/]+)\/yaml$/, () => ({ yaml: 'semantic_model:\n  - name: Sales and customers\n', name: 'sales' })],
    [/^\/semantic-models\/([^/]+)$/, (m) => models.find((x) => x.id === m[1]) ?? models[0]],
    // The Data Agent welcome screen asks for ready ontologies only (status=ready).
    [/^\/ontologies$/, () => page(q.get('dataAgentEnabled') && q.get('status') ? ontologies.filter((o) => o.status === q.get('status')) : ontologies)],
    [/^\/ontologies\/([^/]+)\/graph$/, () => graph],
    [/^\/ontologies\/([^/]+)\/business$/, () => BUSINESS_MODEL],
    [/^\/ontologies\/([^/]+)\/business\/summary$/, () => BUSINESS_SUMMARY],
    [/^\/ontologies\/([^/]+)\/business\/hierarchy$/, () => []],
    [/^\/ontologies\/([^/]+)\/business\/concepts$/, () => {
      // The most connected concept (Explore's default centre) is Order; Browse lists them all.
      const all = [...BUSINESS_CONCEPTS, ...UNCONNECTED].map(listRow).sort((a, b) => a.displayName.localeCompare(b.displayName));
      const rows = q.get('connected') === 'false' ? UNCONNECTED : q.get('sort') === 'degree' ? [BUSINESS_CONCEPTS[3]] : all;
      return { items: rows, total: rows.length, page: 1, pageSize: Number(q.get('pageSize') ?? 50), totalPages: 1 };
    }],
    // The neighbourhood of the concept asked for, so the toolbar's "Centred on" and the drawer agree.
    [/^\/ontologies\/([^/]+)\/business\/concepts\/([^/]+)\/neighbourhood$/, (m) => {
      const name = decodeURIComponent(m[2]);
      if (BUSINESS_CONCEPTS.some((c) => c.name === name)) return { ...BUSINESS_HOOD, center: name };
      const alone = UNCONNECTED.find((c) => c.name === name);
      return alone ? { center: name, truncated: false, concepts: [alone], relationships: [], groups: [] } : BUSINESS_HOOD;
    }],
    [/^\/ontologies\/([^/]+)\/business\/concepts\/([^/]+)\/mapping$/, (m) => ({ concept: decodeURIComponent(m[2]), version: 7, mapping: CONCEPT_MAPPINGS[decodeURIComponent(m[2])] ?? null })],
    [/^\/ontologies\/([^/]+)\/business\/concepts\/([^/]+)$/, (m) => conceptDetail(decodeURIComponent(m[2]))],
    [/^\/ontologies\/([^/]+)\/verified-queries(\?.*)?$/, () => ({ items: verifiedQueries, total: verifiedQueries.length })],
    [/^\/ontologies\/([^/]+)\/answer-feedback$/, () => page(answerFeedback.filter((f) => (!q.get('reviewStatus') || f.reviewStatus === q.get('reviewStatus')) && (!q.get('rating') || f.rating === q.get('rating'))))],
    [/^\/ontologies\/([^/]+)$/, (m) => ontologies.find((x) => x.id === m[1]) ?? ontologies[0]],
    [/^\/data-imports$/, () => page(imports)],
    [/^\/data-imports\/runs$/, () => page([])],
    [/^\/data-imports\/([^/]+)\/runs$/, () => page([])],
    [/^\/data-imports\/([^/]+)$/, (m) => imports.find((x) => x.id === m[1]) ?? imports[0]],
    [/^\/data-agent\/ontologies\/([^/]+)\/starter-questions$/, (m) => ({ ontologyId: m[1], questions: STARTER_QUESTIONS[m[1]] ?? [] })],
    [/^\/data-agent\/chats$/, () => page(chats)],
    [/^\/data-agent\/chats\/([^/]+)\/share$/, () => null],
    [/^\/data-agent\/chats\/[^/]+\/messages\/[^/]+\/traces$/, () => []],
    [/^\/data-agent\/chats\/([^/]+)$/, (m) => ({ 'ch-2': feedbackChatDetail, 'ch-3': verifiedChatDetail, 'ch-4': evidenceChatDetail, 'ch-5': answerCardChatDetail, 'ch-6': insightsChatDetail, 'ch-7': researchChatDetail, 'ch-8': researchRunChatDetail, 'ch-9': researchReportChatDetail })[m[1]] ?? chatDetail],
    [/^\/data-agent\/preferences$/, () => []],
    [/^\/llm\/providers$/, () => ({ providers: llmProviders })],
    [/^\/llm\/providers\/([^/]+)$/, (m) => llmProviders.find((x) => x.id === m[1]) ?? llmProviders[0]],
    [/^\/oauth\/mcp-info$/, () => mcpInfo],
    [/^\/oauth\/requests\/([^/]+)$/, () => consentRequest],
    [/^\/oauth\/grants$/, () => grants],
    [/^\/oauth\/clients$/, () => oauthClients],
    [/^\/health\/(live|ready)$/, () => ({ status: 'ok' })],
  ];
  for (const [re, fn] of table) {
    const m = p.match(re);
    if (m) return fn(m);
  }
  return undefined;
}

// ---------------------------------------------------------------------------
// Shots
// ---------------------------------------------------------------------------
const DESKTOP = { width: 1440, height: 900 };
const PHONE = { width: 390, height: 844 };
// DA4.18: the feedback row sits at the foot of the answer card.
async function scrollToFeedback(p) {
  await p.getByRole('group', { name: 'Feedback on this answer' }).first().scrollIntoViewIfNeeded();
  await p.waitForTimeout(400);
}
async function fillFeedbackForm(p) {
  await p.getByRole('button', { name: 'Not right' }).first().click();
  await p.waitForTimeout(400);
  await p.getByLabel('A number is wrong').check();
  await p.getByLabel('Comment (optional)').fill('Permian should exclude the 7 orders on hold for permits.');
  await p.getByLabel('Ask for a review').check();
  await p.getByRole('button', { name: 'Send feedback' }).scrollIntoViewIfNeeded();
  await p.waitForTimeout(400);
}

const SHOTS = [
  { name: 'home', path: '/', viewports: ['desktop', 'phone'], modes: ['light', 'dark'] },
  { name: 'connections', path: '/connections', viewports: ['desktop', 'phone'], modes: ['light'] },
  { name: 'semantic-models', path: '/semantic-models', viewports: ['desktop'], modes: ['light', 'dark'] },
  { name: 'semantic-model-detail', path: '/semantic-models/m-1', viewports: ['desktop'], modes: ['light'] },
  { name: 'ontologies', path: '/ontologies', viewports: ['desktop', 'phone'], modes: ['light'] },
  // The Graph tab: Business (Explore) on a desktop; a phone opens on Browse (BO.15), so its Business shot asks for Explore.
  { name: 'ontology-detail', phoneScroll: true, path: '/ontologies/o-1', viewports: ['desktop', 'phone'], modes: ['light', 'dark'], settle: 2500 },
  { name: 'ontology-business', phoneScroll: true, path: '/ontologies/o-1?entry=explore', viewports: ['phone'], modes: ['light', 'dark'], settle: 2500 },
  { name: 'ontology-mapping', phoneScroll: true, path: '/ontologies/o-1?view=mapping', phonePath: '/ontologies/o-1?view=mapping&entry=explore', viewports: ['desktop', 'phone'], modes: ['light', 'dark'], settle: 2500 },
  // BO.12: the scale views on the 412-concept ontology, and the Glossary.
  { name: 'ontology-domains', phoneScroll: true, path: '/ontologies/o-2', phonePath: '/ontologies/o-2?entry=domains', viewports: ['desktop', 'phone'], modes: ['light', 'dark'], settle: 2500 },
  { name: 'ontology-overview', phoneScroll: true, path: '/ontologies/o-2?entry=overview', viewports: ['desktop', 'phone'], modes: ['light', 'dark'], settle: 3000 },
  { name: 'ontology-explore-search', phoneScroll: true, path: '/ontologies/o-2?entry=explore&centre=Well&q=what+do+we+produce+from+a+well', viewports: ['desktop', 'phone'], modes: ['light', 'dark'], settle: 3000 },
  { name: 'ontology-browse', phoneScroll: true, path: '/ontologies/o-2?entry=browse', viewports: ['desktop', 'phone'], modes: ['light', 'dark'], settle: 2000, action: async (p) => { const open = p.getByRole('button', { name: 'Open Asset' }); if (await open.isVisible()) { await open.click(); await p.waitForTimeout(400); const well = p.getByRole('button', { name: 'Open Well' }); if (await well.isVisible()) { await well.click(); await p.waitForTimeout(600); } } } },
  { name: 'ontology-glossary', path: '/ontologies/o-2?section=glossary', viewports: ['desktop', 'phone'], modes: ['light', 'dark'], settle: 2500 },
  // BO.17: a selected concept (from the URL) lit with its neighbours, the rest faded.
  { name: 'ontology-highlight', path: '/ontologies/o-1?concept=Customer', viewports: ['desktop'], modes: ['light', 'dark'], settle: 2500 },
  { name: 'ontology-physical', phoneScroll: true, path: '/ontologies/o-1?view=physical', viewports: ['desktop', 'phone'], modes: ['light', 'dark'], settle: 2500 },
  { name: 'ontology-concept', path: '/ontologies/o-1?concept=Customer', viewports: ['desktop', 'phone'], modes: ['light', 'dark'], settle: 2500 },
  { name: 'ontology-concept-data', path: '/ontologies/o-1?concept=Customer&tab=data', viewports: ['desktop', 'phone'], modes: ['light', 'dark'], settle: 2500 },
  { name: 'ontology-concept-unconnected', path: '/ontologies/o-1?concept=WeatherReading', viewports: ['desktop', 'phone'], modes: ['light', 'dark'], settle: 2500, action: async (p) => { await p.getByRole('button', { name: 'Show full description' }).click(); await p.waitForTimeout(400); } },
  { name: 'ontology-physical-fields', path: '/ontologies/o-1?view=physical', viewports: ['desktop'], modes: ['light'], settle: 2000, action: async (p) => { await p.getByLabel('Show Fields').check(); await p.waitForTimeout(1200); } },
  { name: 'ontology-concept-yaml', path: '/ontologies/o-1?concept=Customer&tab=yaml', viewports: ['desktop', 'phone'], modes: ['light', 'dark'], settle: 2500 },
  { name: 'ontology-concept-download', path: '/ontologies/o-1?concept=Customer&tab=yaml', viewports: ['desktop'], modes: ['light', 'dark'], settle: 2500, action: async (p) => { await p.getByRole('button', { name: 'Download' }).first().click(); await p.waitForTimeout(500); } },
  { name: 'ontology-concept-yaml-edit', path: '/ontologies/o-1?concept=Customer&tab=yaml', viewports: ['desktop', 'phone'], modes: ['light', 'dark'], settle: 2500, action: editYamlWithProblem },
  { name: 'agent-welcome', path: '/agent', viewports: ['desktop', 'phone'], modes: ['light', 'dark'], settle: 1200 },
  { name: 'agent', path: '/agent/ch-1', viewports: ['desktop', 'phone'], modes: ['light', 'dark'] },
  { name: 'agent-verified', path: '/agent/ch-3', viewports: ['desktop', 'phone'], modes: ['light', 'dark'] },
  // DA4.5: limitations under the answer and the "How this was answered" receipt, opened.
  { name: 'agent-evidence', path: '/agent/ch-4', viewports: ['desktop', 'phone'], modes: ['light', 'dark'], action: openEvidenceReceipt },
  // DA4.21: a data answer as a card (headline, how the question was read, chart), then its table and actions.
  { name: 'agent-answer-card', path: '/agent/ch-5', viewports: ['desktop', 'phone'], modes: ['light', 'dark'], action: (p) => scrollAnswerTo(p, 'answer-card') },
  { name: 'agent-answer-card-table', path: '/agent/ch-5', viewports: ['desktop', 'phone'], modes: ['light', 'dark'], action: (p) => scrollAnswerTo(p, 'result-table') },
  { name: 'ontology-verified-queries', path: '/ontologies/o-1', viewports: ['desktop', 'phone'], modes: ['light', 'dark'], settle: 1500, action: async (p) => { await p.getByRole('tab', { name: 'Verified queries' }).click(); await p.waitForTimeout(600); } },
  { name: 'verified-query-dialog', path: '/agent/ch-3', viewports: ['desktop'], modes: ['light'], action: async (p) => { await p.getByRole('button', { name: /mark as verified/i }).first().click(); await p.waitForTimeout(500); } },
  // DA4.20 (#353): the SQL queries at the top of the Insights panel, with Copy and Copy all.
  { name: 'agent-insights', path: '/agent/ch-6', settle: 1500, viewports: ['desktop', 'phone'], modes: ['light', 'dark'], action: openInsights },
  { name: 'agent-insights-research', path: '/agent/ch-7', settle: 1500, viewports: ['desktop', 'phone'], modes: ['light', 'dark'], action: async (p) => { await openInsights(p); await p.getByText('Finding 3', { exact: true }).click(); await p.waitForTimeout(500); await p.getByText(/^This step ran on combined results/).scrollIntoViewIfNeeded(); await p.waitForTimeout(400); } },
  // DA4.18: the feedback row on an answer, the "Not right" form and the ontology's Review tab.
  // DA4.16 (#349): Deep research switched on (`research` answers the features route with it on).
  { name: 'agent-research-toggle', path: '/agent/ch-6', research: true, settle: 1200, viewports: ['desktop', 'phone'], modes: ['light', 'dark'], action: chooseDeepResearch },
  { name: 'agent-research-running', path: '/agent/ch-8', research: true, stream: 'research', settle: 1200, viewports: ['desktop', 'phone'], modes: ['light', 'dark'], action: askResearchQuestion },
  { name: 'agent-research-report', path: '/agent/ch-9', research: true, settle: 1500, viewports: ['desktop', 'phone'], modes: ['light', 'dark'], action: (p) => scrollAnswerTo(p, 'research-report-card') },
  { name: 'agent-research-findings', path: '/agent/ch-9', research: true, settle: 1500, viewports: ['desktop', 'phone'], modes: ['light', 'dark'], action: (p) => scrollAnswerTo(p, 'report-findings') },
  { name: 'agent-research-queries', path: '/agent/ch-9', research: true, settle: 1500, viewports: ['desktop'], modes: ['light', 'dark'], action: viewFindingQueries },
  { name: 'agent-feedback', path: '/agent/ch-2', viewports: ['desktop', 'phone'], modes: ['light', 'dark'], action: scrollToFeedback },
  { name: 'agent-feedback-form', path: '/agent/ch-2', viewports: ['desktop', 'phone'], modes: ['light', 'dark'], action: fillFeedbackForm },
  { name: 'ontology-review', path: '/ontologies/o-2?section=review', viewports: ['desktop', 'phone'], modes: ['light', 'dark'], settle: 1500 },
  { name: 'agent-streaming', path: '/agent/ch-1', viewports: ['w360', 'phone', 'tablet', 'w900', 'w1024', 'desktop'], modes: ['light'], action: askStreamingQuestion },
  { name: 'agent-streaming', path: '/agent/ch-1', viewports: ['w360', 'phone', 'tablet', 'desktop'], modes: ['dark'], action: askStreamingQuestion },
  // DA4.23 (#357): the answered message with its folded progress feed, and a result table that scrolls in its own box.
  { name: 'agent-answered', path: '/agent/ch-1', stream: 'done', viewports: ['w360', 'phone', 'tablet', 'desktop'], modes: ['light', 'dark'], action: askAndWaitForAnswer },
  // The Insights panel as a full-height sheet on a phone.
  { name: 'agent-insights-sheet', path: '/agent/ch-6', settle: 1500, viewports: ['w360'], modes: ['light', 'dark'], action: openInsights },
  { name: 'data-imports', path: '/data-imports', viewports: ['desktop'], modes: ['light'] },
  { name: 'settings-hub', path: '/settings', viewports: ['desktop', 'phone'], modes: ['light'] },
  { name: 'settings-appearance', path: '/settings/appearance', viewports: ['desktop', 'phone'], modes: ['light'] },
  { name: 'admin-hub', path: '/admin/settings', viewports: ['desktop', 'phone'], modes: ['light', 'dark'] },
  { name: 'admin-users', path: '/admin/settings/users', viewports: ['desktop'], modes: ['light'] },
  { name: 'admin-llm-providers', path: '/admin/settings/llm-providers', viewports: ['desktop'], modes: ['light'] },
  { name: 'oauth-consent', path: '/oauth/consent?request=req-demo', viewports: ['desktop', 'phone'], modes: ['light', 'dark'] },
  { name: 'settings-connected-apps', path: '/settings/connected-apps', viewports: ['desktop', 'phone'], modes: ['light', 'dark'] },
  { name: 'admin-ai-clients', path: '/admin/settings/ai-clients', viewports: ['desktop', 'phone'], modes: ['light', 'dark'], fullPage: true },
  { name: 'admin-about', path: '/admin/settings/about', viewports: ['desktop', 'phone'], modes: ['light', 'dark'], fullPage: true },
  { name: 'rail-collapsed', path: '/semantic-models', viewports: ['tablet'], modes: ['light'] },
  { name: 'phone-more-sheet', path: '/', viewports: ['phone'], modes: ['light'], action: async (p) => { await p.getByRole('button', { name: /more destinations/i }).click(); await p.waitForTimeout(400); } },
  { name: 'user-menu', path: '/connections', viewports: ['desktop'], modes: ['light'], action: async (p) => { await p.getByRole('button', { name: 'Account menu' }).click(); await p.waitForTimeout(400); } },
  { name: 'confirm-dialog', path: '/connections', viewports: ['desktop'], modes: ['light'], action: async (p) => { await p.getByRole('button', { name: /^delete connection/i }).first().click(); await p.waitForTimeout(400); } },
  // Benchmarks (epic #237, docs/specs/BENCHMARKS.md §11): sample numbers, no real run.
  { name: 'benchmarks-list', path: '/admin/settings/benchmarks', viewports: ['desktop', 'phone'], modes: ['light', 'dark'], tall: true, settle: 1500 },
  {
    name: 'benchmarks-new', path: `/admin/settings/benchmarks/new?from=${BENCH.ids.release}`, viewports: ['desktop', 'phone'], modes: ['light', 'dark'], tall: true, settle: 1500,
    // The "Prefilled from" notice is dismissed: the shot shows the form and its estimate.
    action: async (p) => { await p.getByRole('alert').filter({ hasText: 'Prefilled from' }).getByRole('button', { name: /close/i }).click(); await p.waitForTimeout(400); },
  },
  // The detail page runs on through every trial: the shot stops after the questions that did not always pass begin.
  { name: 'benchmarks-detail', path: `/admin/settings/benchmarks/${BENCH.ids.release}`, viewports: ['desktop', 'phone'], modes: ['light', 'dark'], tall: true, maxHeight: { desktop: 2600, phone: 7200 }, settle: 2000 },
  { name: 'benchmarks-compare', path: `/admin/settings/benchmarks/${BENCH.ids.release}/compare/${BENCH.ids.baseline}`, viewports: ['desktop', 'phone'], modes: ['light', 'dark'], tall: true, settle: 1500 },
  { name: 'benchmarks-trial', path: BENCH_TRIAL, viewports: ['desktop', 'phone'], modes: ['light', 'dark'], tall: true, settle: 1500 },
  { name: 'benchmarks-suite', path: '/admin/settings/benchmarks/suites/knecta-fixture', viewports: ['desktop', 'phone'], modes: ['light', 'dark'], tall: true, settle: 1500 },
  { name: 'login', path: '/login', viewports: ['desktop', 'phone'], modes: ['light'], signedOut: true },
];
const VIEWPORTS = {
  desktop: DESKTOP, phone: PHONE, tablet: { width: 768, height: 900 },
  // The other widths of docs/UX-DESIGN-SYSTEM.md §1
  w360: { width: 360, height: 780 }, w900: { width: 900, height: 900 }, w1024: { width: 1024, height: 900 },
};

async function waitForServer(url, ms = 30_000) {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    try { if ((await fetch(url)).ok) return; } catch { /* not yet */ }
    await new Promise((r) => setTimeout(r, 300));
  }
  throw new Error(`preview server did not start at ${url}`);
}

const only = process.argv.slice(2);
/** Shots whose page scrolls sideways; the run fails when there are any. */
const overflowing = [];
// Never photograph someone else's build: refuse a port that already answers.
try {
  await fetch(BASE);
  throw new Error(`port ${PORT} is already serving; set UX_SCREENS_PORT to a free port`);
} catch (err) {
  if (err instanceof Error && err.message.startsWith('port ')) throw err;
}
// Its own process group, so the stop below also ends vite (killing npx alone leaves vite serving).
const server = spawn('npx', ['vite', 'preview', '--port', String(PORT), '--strictPort'], { cwd: webDir, stdio: 'ignore', detached: true });
await new Promise((ok, fail) => streamServer.once('error', fail).listen(STREAM_PORT, 'localhost', ok));
try {
  await waitForServer(BASE);
  const browser = await chromium.launch({ headless: false });
  for (const shot of SHOTS.filter((s) => only.length === 0 || only.includes(s.name))) {
    for (const vp of shot.viewports) {
      for (const mode of shot.modes) {
        const context = await browser.newContext({ viewport: VIEWPORTS[vp], deviceScaleFactor: 2, colorScheme: mode, isMobile: vp === 'phone', hasTouch: vp === 'phone' });
        await context.addInitScript(([m]) => {
          localStorage.setItem('theme_mode', m);
          localStorage.setItem('knecta.railCollapsed', 'false');
        }, [mode]);
        await context.route('**/api/**', async (route) => {
          const req = route.request();
          const path = new URL(req.url()).pathname + new URL(req.url()).search;
          if (shot.signedOut && /\/auth\/(refresh|me)/.test(path)) return route.fulfill({ status: 401, json: { message: 'Unauthorized' } });
          // Deep research (DA4.16) is off unless the shot turns it on, as in the product
          if (/\/data-agent\/features$/.test(path)) {
            return route.fulfill({ status: 200, json: { data: { webSearch: { enabled: false }, research: { enabled: Boolean(shot.research) }, suggestions: { enabled: true } } } });
          }
          if (/\/data-agent\/chats\/[^/]+\/messages\/[^/]+\/stream$/.test(path)) {
            // Streamed with real pauses by streamServer (#357)
            return route.continue({ url: `http://localhost:${STREAM_PORT}/stream/${shot.stream ?? 'live'}` });
          }
          let body = respond(req.method(), path);
          // The saved theme wins over localStorage once settings load, so the
          // fixture must report the mode being captured (else dark shots go light).
          if (/\/user-settings/.test(path) && body && typeof body === 'object') body = { ...body, theme: mode };
          await route.fulfill({ status: 200, json: { data: body === undefined ? page([]) : body } });
        });
        const p = await context.newPage();
        await p.goto(BASE + ((vp === 'phone' && shot.phonePath) || shot.path), { waitUntil: 'networkidle' });
        await p.waitForTimeout(shot.settle ?? 800);
        if (shot.action) await shot.action(p, vp);
        // A phone shot of the Graph tab starts at the section tabs, so the panel fills the screen.
        if (vp === 'phone' && shot.phoneScroll) {
          await p.evaluate(() => document.querySelector('[aria-label="Ontology sections"]')?.scrollIntoView({ block: 'start' }));
          await p.waitForTimeout(400);
        }
        const file = `web-${shot.name}-${vp}-${mode}.png`;
        // No sideways page scroll below desktop width (docs/UX-DESIGN-SYSTEM.md §1).
        if (VIEWPORTS[vp].width < DESKTOP.width) {
          const { scrollWidth, innerWidth } = await p.evaluate(() => ({ scrollWidth: document.documentElement.scrollWidth, innerWidth: window.innerWidth }));
          if (scrollWidth > innerWidth) overflowing.push(`${file}: page is ${scrollWidth}px wide in a ${innerWidth}px window`);
        }
        if (AXE) {
          // Optional audit (UX_SCREENS_AXE=<path to axe.min.js>): accessibility violations and horizontal overflow.
          await p.addScriptTag({ path: AXE });
          const audit = await p.evaluate(async () => {
            const result = await window.axe.run(document, { resultTypes: ['violations'] });
            return {
              overflow: document.documentElement.scrollWidth - document.documentElement.clientWidth,
              // The innermost elements that reach past the right edge, to find what overflows.
              wide: [...document.body.querySelectorAll('*')]
                .filter((el) => el.getBoundingClientRect().right > document.documentElement.clientWidth + 1
                  && ![...el.children].some((c) => c.getBoundingClientRect().right > document.documentElement.clientWidth + 1))
                .slice(0, 3)
                .map((el) => `${el.tagName.toLowerCase()}.${[...el.classList].slice(0, 2).join('.')} "${(el.textContent ?? '').trim().slice(0, 40)}"`),
              violations: result.violations.map((v) => `${v.impact} ${v.id} (${v.nodes.length}): ${v.nodes.slice(0, 3).map((n) => n.target.join(' ')).join(' | ')}`),
            };
          });
          console.log(`audit ${shot.name}-${vp}-${mode}: overflow ${audit.overflow}px, ${audit.violations.length} violation(s)`);
          if (audit.overflow > 0) for (const w of audit.wide) console.log(`  overflows: ${w}`);
          for (const v of audit.violations) console.log(`  ${v}`);
        }
        if (shot.tall) {
          // The whole page in one window: grow the window to the page's height, so a
          // fixed bar (the phone's bottom navigation) sits at the bottom, not mid-page.
          const height = await p.evaluate(() => document.documentElement.scrollHeight);
          const cap = shot.maxHeight?.[vp] ?? Infinity;
          await p.setViewportSize({ width: VIEWPORTS[vp].width, height: Math.min(cap, Math.max(VIEWPORTS[vp].height, height)) });
          await p.waitForTimeout(400);
        }
        await p.screenshot({ path: join(outDir, file), fullPage: shot.fullPage ?? false });
        console.log(`wrote docs/ux/screenshots/${file}`);
        await context.close();
      }
    }
  }
  await browser.close();
  if (overflowing.length > 0) {
    console.error(`Sideways scroll in ${overflowing.length} shot(s):\n  ${overflowing.join('\n  ')}`);
    process.exitCode = 1;
  }
} finally {
  streamServer.closeAllConnections();
  streamServer.close();
  try {
    process.kill(-server.pid);
  } catch {
    server.kill();
  }
}
