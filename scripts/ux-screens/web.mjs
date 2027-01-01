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
import { overLimitRespond, scaleRespond, scaleWrite } from './scaleFixture.mjs';

const require = createRequire(import.meta.url);
const { chromium } = require('playwright');
import { aiUsageFixtures } from './ai-usage-fixtures.mjs';
import { benchmarkFixtures } from './benchmark-fixtures.mjs';
import { chooseQueryTable, chooseTable, confirmThree, connectAll, connectDataFixtures, previewQueryTable, previewTable } from './connect-data-fixtures.mjs';
import { businessFirstFixtures } from './business-first-fixtures.mjs';
import { SUPPLIER_WITH_DATA, SUPPLIER_WITH_DATA_DETAIL, conceptFormFixtures, editSupplier, writeSupplier } from './concept-form-fixtures.mjs';
import { doctorFixtures } from './doctor-fixtures.mjs';
import { businessFirstHistoryFixtures, businessHistoryFixtures, historyFixtures } from './history-fixtures.mjs';
import { largeGraphRespond } from './large-graph-fixture.mjs';
import { crossSourceFixtures } from './cross-source-fixtures.mjs';
import { accessShots } from './access-fixtures.mjs';
import { packageImportShots } from './package-import-fixtures.mjs';
import { queryDatasetFixtures, QD_CROSS_SQL, QD_FAILING_SQL, QD_TESTS } from './query-dataset-fixtures.mjs';
import { LARGE_CONNECTION, LARGE_SELECTION, LARGE_TABLES, LARGE_TREE } from './large-catalog.mjs';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
const webDir = join(root, 'apps/web');
// A check that is not kept (a dark-only screen in light, say): UX_SCREENS_OUT writes elsewhere than docs/ux/screenshots.
const outDir = process.env.UX_SCREENS_OUT ?? join(root, 'docs/ux/screenshots');
// UX_SCREENS_MODES=light (or dark, or light,dark) takes the named shots in these modes instead of their own.
const MODES = process.env.UX_SCREENS_MODES?.split(',').map((m) => m.trim()).filter((m) => m === 'light' || m === 'dark') ?? null;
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
/**
 * For a shot of work that changes while the page follows it: `what` answers as
 * usual until the page is open and `action` is done, then gets `answer`, until
 * the page says `until`; then the next picture starts again. `answer` may be a
 * function of the path; `notices` is how often the page must say it (two
 * blocks that each follow their own work).
 */
const laterOn = (what, answer, until, { action, notices = 1, ...shot } = {}) => {
  let changed = false;
  return {
    ...shot,
    mock: (method, p) => (changed && method === 'GET' && what.test(p) ? (typeof answer === 'function' ? answer(p) : answer) : undefined),
    action: async (p, vp) => {
      await action?.(p, vp);
      changed = true;
      await p.getByText(until).nth(notices - 1).waitFor({ timeout: 60000 });
      changed = false;
      await p.waitForTimeout(500);
    },
  };
};
/** Three failed polls and the page says it: after 3, 6 and 12 seconds where it asks every 3. */
const connectionLost = (what, shot) => laterOn(what, { status: 503, json: { code: 'SERVICE_UNAVAILABLE', message: 'Service unavailable' } }, 'Connection lost.', shot);
/** The work ended: `what` answers `data`. */
const thenEnds = (what, data, until, shot) => laterOn(what, { status: 200, json: { data } }, until, shot);

const ADMIN_PERMISSIONS = [
  'user_settings:read', 'user_settings:write', 'system_settings:read', 'system_settings:write', 'users:read', 'users:write', 'rbac:manage',
  'allowlist:read', 'allowlist:write', 'connections:read', 'connections:write', 'connections:delete', 'connections:test',
  'semantic_models:read', 'semantic_models:write', 'semantic_models:delete', 'semantic_models:generate', 'ontologies:read', 'ontologies:write',
  'ontologies:delete', 'data_agent:read', 'data_agent:write', 'data_agent:delete', 'data_imports:read', 'data_imports:write', 'data_imports:delete',
  'llm_providers:read', 'llm_providers:write', 'llm_providers:delete', 'storage:read', 'storage:write',
  'oauth_clients:read', 'oauth_clients:write', 'benchmarks:read', 'benchmarks:run', 'data_agent:diagnostics', 'ai_usage:read',
];
const me = {
  id: 'u-1', email: 'maria.lopez@example.com', displayName: 'Maria Lopez', profileImageUrl: null,
  roles: [{ name: 'admin' }], permissions: ADMIN_PERMISSIONS, isActive: true, createdAt: ago(60 * 24 * 90),
  // The first administrator (INITIAL_ADMIN_EMAIL): may switch password sign-in (#477).
  isSuperAdmin: true,
  // Sign-in and security (epic #381, issue #391).
  signInMethods: [{ provider: 'google', email: 'maria.lopez@example.com', linkedAt: ago(60 * 24 * 60) }],
  password: { set: true, changedAt: ago(60 * 24 * 90), mustChange: false }, activeSessions: 3, passwordChangeRequired: false,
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
// SMQ.11: the metrics review of a model (mock 1, docs/semantic-models/screens/01-metrics-review.png).
// Evidence in the shape `check_metrics` writes (SMQ.8, apps/api/src/semantic-models/agent/metrics/metric-checks.ts):
// a record of check outcomes, the dry run's outcome, rows and timing (never a value), and the names a reason needs.
const SM_CHECKS = ['parses', 'columns_exist', 'join_path', 'not_key', 'not_code', 'not_plain_aggregate', 'not_duplicate', 'dry_run'];
const SM_FAIL_REASON = { parses: 'parse_error', columns_exist: 'column_missing', join_path: 'no_join_path', not_key: 'aggregates_key', not_code: 'aggregates_code', not_plain_aggregate: 'plain_aggregate', not_duplicate: 'duplicate' };
const smMetric = (id, name, question, { dataset = null, datasets = [dataset ?? 'orders'], ms = null, dryRun = null, fail = null, extra = {} } = {}) => {
  // Every static check runs; the dry run only when they all passed (else `not_run`, with no dryRun).
  const checks = Object.fromEntries(SM_CHECKS.map((c) => [c, c === fail ? 'failed' : c === 'dry_run' ? (fail ? 'not_run' : (dryRun?.outcome ?? 'passed')) : 'passed']));
  const dry = fail ? null : (dryRun ?? { outcome: 'passed', rows: 1, ms: ms ?? 40 });
  const inconclusive = !fail && dry.outcome === 'inconclusive';
  return {
    id, kind: 'metric', key: dataset ? `${dataset}::${name}` : name, name, dataset,
    summary: { expression: extra.expression ?? `SUM(${dataset ?? 'orders'}.${name})`, ...(question ? { question } : {}), synonyms: extra.synonyms ?? [] },
    origin: 'generated', reviewStatus: fail ? 'rejected' : 'needs_review', checkStatus: fail ? 'failed' : inconclusive ? 'inconclusive' : 'passed',
    reasonCode: fail ? SM_FAIL_REASON[fail] : inconclusive ? dry.reason : null,
    evidence: { checks, datasetsUsed: datasets, ...(dry ? { dryRun: dry } : {}), ...(extra.evidence ?? {}) },
    inModel: !fail, editedByUser: false, decidedByUserId: null, decidedAt: null, runId: 'r-1', updatedAt: ago(90),
  };
};
const SM_METRICS = [
  smMetric('sm-1', 'total_revenue', 'What was revenue last quarter?', { datasets: ['order_lines'], ms: 182, extra: { expression: 'SUM(order_lines.quantity * order_lines.unit_price)', synonyms: ['sales', 'turnover'] } }),
  smMetric('sm-2', 'average_order_value', 'How much does a customer spend per order?', { datasets: ['order_lines', 'orders'], ms: 236, extra: { expression: 'SUM(order_lines.quantity * order_lines.unit_price) / COUNT(DISTINCT orders.order_id)' } }),
  smMetric('sm-3', 'active_customers', 'How many customers bought in the period?', { ms: 95, extra: { expression: 'COUNT(DISTINCT orders.customer_id)' } }),
  smMetric('sm-4', 'return_rate', 'What share of orders is returned?', { datasets: ['returns', 'orders'], dryRun: { outcome: 'inconclusive', reason: 'dry_run_error', stage: 'execute', ms: 30000 }, extra: { expression: 'COUNT(DISTINCT returns.order_id) * 1.0 / COUNT(DISTINCT orders.order_id)' } }),
  smMetric('sm-5', 'order_count', 'How many orders were placed?', { ms: 71, extra: { expression: 'COUNT(DISTINCT orders.order_id)' } }),
  smMetric('sm-6', 'gross_margin', 'How much margin did we make?', { datasets: [], fail: 'columns_exist', extra: { expression: 'SUM(order_lines.margin)', evidence: { missingColumns: ['order_lines.margin'] } } }),
  smMetric('sm-7', 'sum_store_id', null, { dataset: 'orders', fail: 'not_key', extra: { expression: 'SUM(orders.store_id)', evidence: { field: 'orders.store_id', basis: 'foreign_key' } } }),
  smMetric('sm-8', 'avg_postal_code', null, { dataset: 'customers', fail: 'not_code', extra: { expression: 'AVG(customers.postal_code)', evidence: { field: 'customers.postal_code', basis: 'name' } } }),
  smMetric('sm-9', 'count_distinct_order_id', 'How many orders were placed?', { fail: 'not_duplicate', extra: { expression: 'COUNT(DISTINCT orders.order_id)', evidence: { duplicateOf: 'order_count' } } }),
  smMetric('sm-10', 'total_tax', 'How much tax was charged?', { fail: 'not_plain_aggregate', extra: { expression: 'SUM(orders.tax_amount)', evidence: { defaultAggregation: { field: 'orders.tax_amount', aggregation: 'sum' } } } }),
];
// SMQ.13: the relationships review of a model (mock 3, docs/semantic-models/screens/03-relationships-evidence.png).
// Evidence in the shape `prove_relationships` writes (SMQ.7, apps/api/src/semantic-models/agent/relationships/prove-relationship.ts).
const smRel = (id, from, fromCols, to, toCols, origin, { check = 'passed', reason = null, review = 'needs_review', ratio = 1, rows = 5000, orphans = 0, unique = 'declared', decoys = 'passed', best = 0.02, card = 'many_to_one', note = null } = {}) => ({
  id, kind: 'relationship', key: `${from}_to_${to}`, name: `${from}_to_${to}`, dataset: null,
  summary: { from, to, fromColumns: fromCols, toColumns: toCols, cardinality: card, ...(note ? { note } : {}) },
  origin, reviewStatus: review, checkStatus: check, reasonCode: reason, inModel: review !== 'rejected', editedByUser: false,
  evidence: {
    origin, uniqueness: { status: unique }, probe: { status: 'hit', castToText: false },
    containment: { ratio, fromRows: rows, fromDistinct: Math.round(rows / 4), matchedDistinct: Math.round((rows / 4) * ratio) }, orphanRows: orphans,
    decoys: { status: decoys, count: 2, bestContainment: best, margin: ratio - best, requiredMargin: 0.2 }, denseIntegers: { status: 'not_applicable' },
    cardinality: card, fullyMatching: ratio === 1 && orphans === 0, warehouseQueries: 5, ms: 412,
  },
  decidedByUserId: null, decidedAt: null, runId: 'r-1', updatedAt: ago(30),
});
const SM_RELATIONSHIPS = [
  smRel('sr-1', 'order_items', ['order_id'], 'orders', ['order_id'], 'declared', { review: 'accepted', rows: 184_220 }),
  smRel('sr-2', 'orders', ['customer_id'], 'customers', ['customer_id'], 'declared', { review: 'accepted', rows: 55_640 }),
  smRel('sr-3', 'order_items', ['product_id'], 'products', ['product_id'], 'declared', { review: 'accepted', ratio: 0.996, rows: 184_220, orphans: 41 }),
  smRel('sr-4', 'orders', ['store_code'], 'stores', ['code'], 'inferred', { ratio: 0.989, rows: 55_640, orphans: 612, unique: 'declared', note: 'Use this join for questions about sales by store or region.' }),
  smRel('sr-5', 'order_items', ['order_id', 'line_no'], 'returns', ['order_id', 'line_no'], 'inferred', { ratio: 0.97, rows: 184_220, orphans: 180_200, decoys: 'skipped', card: 'one_to_one' }),
  smRel('sr-6', 'customers', ['region_id'], 'stores', ['region_id'], 'model_suggested', { check: 'inconclusive', reason: 'target_not_unique', ratio: 1, unique: 'not_unique' }),
  smRel('sr-7', 'products', ['supplier_id'], 'stores', ['store_id'], 'inferred', { check: 'failed', reason: 'no_better_than_chance', review: 'rejected', ratio: 0.64, best: 0.61, unique: 'unique', decoys: 'failed' }),
  smRel('sr-8', 'returns', ['reason_code'], 'products', ['category_code'], 'model_suggested', { check: 'failed', reason: 'low_containment', review: 'rejected', ratio: 0.12, unique: 'unique', decoys: 'not_run' }),
];
const SM_REL_COUNTS = { total: 8, needs_review: 3, accepted: 3, rejected: 2, checks: { passed: 5, failed: 2, inconclusive: 1, not_checked: 0 } };
const smCounts = (total, needs, accepted, rejected, failed, inconclusive = 0) => ({ total, needs_review: needs, accepted, rejected, checks: { passed: total - failed - inconclusive, failed, inconclusive, not_checked: 0 } });
const SM_SUMMARY = {
  modelVersion: 7, ...smCounts(63, 14, 33, 16, 8, 1),
  byKind: { dataset: smCounts(12, 0, 11, 1, 0), field: smCounts(27, 4, 22, 1, 0), relationship: SM_REL_COUNTS, metric: smCounts(10, 5, 0, 5, 5, 1) },
};
// SMQ.12: the dataset and field editor (mock 2, docs/semantic-models/screens/02-dataset-field-editor.png).
// Datasets and fields in the shape the elements API lists them: review counts per dataset, the profile's counts as
// evidence (never a value), unique keys with their basis.
const smExt = (data) => [{ vendor_name: 'COMMON', data: JSON.stringify({ knecta: data }) }];
const smField = (name, label, type, description, extra = {}) => ({
  name, expression: { dialects: [{ dialect: 'ANSI_SQL', expression: name }] }, label, ...(description ? { description } : {}),
  ...(extra.time ? { dimension: { is_time: true } } : {}),
  ...(extra.ai ? { ai_context: extra.ai } : {}),
  custom_extensions: smExt({ data_type: type, ...(extra.pk ? { is_primary_key: true } : {}) }),
});
const SM12_ORDER_FIELDS = [
  smField('order_id', 'Order id', 'integer', 'Identifier of the order.', { pk: true }),
  smField('order_date', 'Order date', 'date', 'Day the customer placed the order.', { time: true, ai: { synonyms: ['purchase date', 'date ordered'], instructions: 'Use this date for "when was it ordered". Use ship_date for delivery questions.', examples: ['Orders by month'] } }),
  smField('customer_id', 'Customer id', 'integer', 'Customer who placed the order.'),
  smField('status', 'Status', 'varchar', 'Stage of the order: placed, shipped, delivered or returned.'),
  smField('tax_amount', 'Tax amount', 'numeric', 'Tax charged on the order. Default aggregation: sum.'),
  smField('legacy_flag', 'Legacy flag', 'varchar', 'No description: the column is empty in every row.'),
];
const SM12_DATASETS = [
  { name: 'orders', source: 'retail.public.orders', primary_key: ['order_id'], unique_keys: [['order_number']], description: 'One row per customer order, with its status, store and totals.', ai_context: { synonyms: ['purchases', 'sales orders'], instructions: 'Count orders, not order lines.' }, custom_extensions: smExt({ label: 'Orders', domain: 'Sales', domain_reason: 'One row per order.' }), fields: SM12_ORDER_FIELDS, metrics: [] },
  // SMQ.21: each dataset names its domain (Knecta extension), shown as a chip on the Datasets tab.
  ...['order_items', 'customers', 'products', 'stores'].map((n) => ({ name: n, source: `retail.public.${n}`, primary_key: [`${n.replace(/s$/, '')}_id`], fields: [], metrics: [], custom_extensions: smExt({ domain: { customers: 'Person', products: 'Production' }[n] ?? 'Sales' }) })),
];
const smRow = (id, kind, key, name, dataset, extra = {}) => ({
  id, kind, key, name, dataset, summary: extra.summary ?? {}, origin: 'generated', reviewStatus: extra.status ?? 'needs_review', checkStatus: 'not_checked',
  reasonCode: extra.reason ?? null, evidence: extra.evidence ?? {}, inModel: true, editedByUser: false, decidedByUserId: null, decidedAt: null, runId: 'r-1', updatedAt: ago(90),
  ...(extra.counts ? { reviewCounts: extra.counts } : {}),
});
const SM12_DATASET_ROWS = [
  smRow('ds-1', 'dataset', 'orders', 'orders', 'orders', { status: 'accepted', counts: { total: 7, needs_review: 2, accepted: 5, rejected: 0 }, evidence: { profileStatus: 'profiled', rowCountEstimate: 48210, sampledRows: 1000, uniqueKeys: [{ columns: ['order_number'], basis: 'declared' }] } }),
  smRow('ds-2', 'dataset', 'order_items', 'order_items', 'order_items', { status: 'accepted', counts: { total: 9, needs_review: 0, accepted: 9, rejected: 0 } }),
  smRow('ds-3', 'dataset', 'customers', 'customers', 'customers', { counts: { total: 8, needs_review: 5, accepted: 3, rejected: 0 } }),
  smRow('ds-4', 'dataset', 'products', 'products', 'products', { status: 'accepted', counts: { total: 6, needs_review: 0, accepted: 6, rejected: 0 } }),
  smRow('ds-5', 'dataset', 'stores', 'stores', 'stores', { status: 'accepted', counts: { total: 5, needs_review: 0, accepted: 5, rejected: 0 } }),
];
const SM12_FIELD_ROWS = SM12_ORDER_FIELDS.map((f, i) => smRow(`fd-${i}`, 'field', `orders.${f.name}`, f.name, 'orders', {
  status: ['order_date', 'legacy_flag'].includes(f.name) ? 'needs_review' : 'accepted',
  reason: f.name === 'legacy_flag' ? 'all_empty' : null,
  summary: { dataType: JSON.parse(f.custom_extensions[0].data).knecta.data_type, description: f.description, ...(f.dimension ? { isTime: true } : {}) },
  evidence: f.name === 'order_date' ? { profileStatus: 'profiled', sampledRows: 1000, distinctCount: 1096, emptyCount: 0, emptyShare: 0, isUnique: false, allEmpty: false }
    : f.name === 'legacy_flag' ? { profileStatus: 'profiled', sampledRows: 1000, distinctCount: 0, emptyCount: 1000, emptyShare: 1, isUnique: false, allEmpty: true } : {},
}));
// SMA.5 (#623, mocks 01-04 and 09 of docs/ux/mocks/semantic-model-authoring/): add the dataset `returns` from its table.
const SMA5_TABLES = [
  ['returns', 'TABLE', 48210], ['refunds', 'TABLE', 45977], ['shipments', 'TABLE', 512304], ['gift_cards', 'TABLE', 9120],
  ['stock_levels', 'TABLE', 1204418], ['suppliers', 'TABLE', 318], ['monthly_sales', 'VIEW', null], ['customer_overview', 'VIEW', null],
].map(([table, type, rowCountEstimate]) => ({ schema: 'public', table, type, ...(rowCountEstimate === null ? {} : { rowCountEstimate }) }));
const SMA5_DATASET = {
  name: 'returns', source: 'retail.public.returns', primary_key: ['return_id'], description: 'Items customers sent back, one row per returned order line.', custom_extensions: smExt({ label: 'Returns' }),
  fields: [
    smField('return_id', 'Return id', 'integer', 'Identifier of the return.', { pk: true }), smField('order_id', 'Order id', 'integer', 'Order the return belongs to.'),
    smField('order_item_id', 'Order item id', 'integer'), smField('product_id', 'Product id', 'integer'),
    smField('returned_at', 'Returned at', 'timestamp', 'When the shop received the return.', { time: true }), smField('reason_code', 'Reason code', 'varchar(20)', 'Reason the customer gave.'),
    smField('quantity', 'Quantity', 'integer'), smField('refund_amount', 'Refund amount', 'numeric(12,2)'),
  ],
};
const sma5Join = (to, column) => ({ name: `returns_to_${to}`, from: 'returns', to, from_columns: [column], to_columns: [column], custom_extensions: smExt({ cardinality: 'many_to_one' }) });
const sma5Check = (check, warnings = []) => ({ valid: true, problems: [], documentProblems: [], warnings, check });
/** The checks of the relationships shot, in the order they are sent: the dataset, then its ticked relationships. */
const SMA5_CHECKS = [
  sma5Check({ status: 'passed', reasonCode: null, evidence: { fields: 8, computedFields: 0, tableColumns: 8 } }),
  sma5Check({ status: 'passed', reasonCode: null, evidence: { containment: { ratio: 0.975 } } }, [{ code: 'rows_without_match', message: '1,204 rows without a match', count: 1204 }]),
  sma5Check({ status: 'passed', reasonCode: null, evidence: { containment: { ratio: 1 } } }),
  sma5Check({ status: 'failed', reasonCode: 'low_containment', evidence: { containment: { ratio: 0.38 } } }),
];
let sma5Checked = 0;
const sma5Respond = (check) => (method, path) => {
  const p = path.split('?')[0];
  if (/\/tables\/available$/.test(p)) return { schemas: [{ name: 'public', inModel: true }, { name: 'archive', inModel: false }], schema: 'public', items: SMA5_TABLES, total: SMA5_TABLES.length, page: 1, pageSize: 50 };
  if (/\/elements\/from-table$/.test(p)) return { fragment: SMA5_DATASET, warnings: [], relationships: [{ fragment: sma5Join('orders', 'order_id'), source: 'foreign_key' }] };
  if (/\/elements\/draft$/.test(p)) return { drafts: [{ fragment: sma5Join('products', 'product_id'), reason: 'Same column name, and product_id is the primary key of products.' }], dropped: [], contextUsed: true, traceId: 'tr-5' };
  if (/\/elements\/check$/.test(p)) return check();
  if (method === 'GET' && /\/semantic-models\/m-1$/.test(p)) return sma5Model();
  return undefined;
};
/** The model with a column in order_items, so a relationship to it can be filled in by hand. */
const sma5Model = () => {
  const model = { ...structuredClone(smModel(models[0])), databaseName: 'retail' };
  model.model.semantic_model[0].datasets.find((d) => d.name === 'order_items').fields = [smField('order_item_id', 'Order item id', 'integer', 'Identifier of the order line.', { pk: true })];
  return model;
};
// QDS.6 (#672, mocks of docs/ux/mocks/semantic-model-query-datasets/): a dataset from a query. Made-up names and values only.
const QDS_SQL = [
  'SELECT c.customer_id,', '       c.full_name,', '       c.email,', '       d.segment,', '       d.loyalty_tier,', '       d.city,', '       d.signed_up_at',
  'FROM public.customers c', 'JOIN public.customer_details d', '  ON d.customer_id = c.customer_id',
].join('\n');
const QDS_BLOCKED_SQL = `${QDS_SQL};\nDELETE FROM public.customer_details WHERE loyalty_tier IS NULL`;
const QDS_READS = ['customers', 'customer_details'].map((table) => ({ sourceKey: 'main', database: 'retail', schema: 'public', table }));
const QDS_COLUMNS = [
  ['customer_id', 'integer', 'customers'], ['full_name', 'text', 'customers'], ['email', 'text', 'customers', true], ['segment', 'text', 'customer_details'],
  ['loyalty_tier', 'text', 'customer_details'], ['city', 'text', 'customer_details'], ['signed_up_at', 'timestamp', 'customer_details'],
].map(([name, dataType, table, hidden]) => ({ name, dataType, fromTable: `retail.public.${table}`, ...(hidden ? { hidden: true } : {}) }));
const QDS_ROWS = [
  [1041, 'María Fernández', '[hidden]', 'Retail', 'Gold', 'San José', '2024-03-11T09:12:00Z'], [1042, 'José Ramírez', '[hidden]', 'Wholesale', 'Silver', 'Heredia', '2024-03-14T16:40:00Z'],
  [1043, 'Camila Ortega', '[hidden]', 'Retail', 'Bronze', 'Cartago', '2024-04-02T11:05:00Z'], [1044, 'Andrés Morales', '[hidden]', 'Retail', 'Gold', 'Alajuela', '2024-04-19T08:31:00Z'],
  [1045, 'Valentina Rojas', '[hidden]', 'Wholesale', 'Gold', 'San José', '2024-05-06T14:22:00Z'],
];
const QDS_CHECKS = (outcomes) => ['read_only', 'tables_exist', 'runs', 'column_names'].map((name, i) => ({ name, outcome: outcomes[i] }));
const QDS_PASSED = {
  status: 'passed', checks: QDS_CHECKS(['passed', 'passed', 'passed', 'passed']), problems: [], columns: QDS_COLUMNS, reads: QDS_READS, rows: QDS_ROWS,
  rowCount: 18204, rowCountReason: null, truncated: true, durationMs: 840, readOnlyLogin: true, readOnlySession: 'in_place',
};
// A blocked query opens no connection, so the two layers behind the rules were not checked (record §21)
const QDS_BLOCKED = {
  status: 'blocked', checks: QDS_CHECKS(['failed', 'not_run', 'not_run', 'not_run']), problems: [{ code: 'writes_data', line: 11, column: 1 }, { code: 'multiple_statements', line: 11, column: 1 }],
  columns: [], reads: [], rows: [], rowCount: null, rowCountReason: null, truncated: false, durationMs: 3, readOnlyLogin: 'unknown', readOnlySession: 'not_checked',
};
const qdsRespond = (test = QDS_PASSED) => (method, path) => {
  const p = path.split('?')[0];
  if (/\/dataset-queries\/test$/.test(p)) return test;
  if (/\/dataset-queries\/draft$/.test(p)) return { sql: QDS_SQL, explanation: 'Each customer with the details kept in customer_details, joined on customer_id. One row per customer.', reads: QDS_READS, changed: [], problems: [], traceId: 'tr-q1' };
  if (/\/elements\/check$/.test(p)) return sma5Check({ status: 'passed', reasonCode: null, evidence: { fields: 7, computedFields: 0, resultColumns: 7, primaryKey: ['customer_id'], readOnlySession: 'in_place' } });
  if (method === 'GET' && /\/semantic-models\/m-1$/.test(p)) return sma5Model();
  return undefined;
};
/** "Add dataset", "From a query", Continue: the query step, after the choice of its connection where it is asked (#1324). */
const qdsQueryStep = async (p) => {
  await p.getByRole('radio', { name: /From a query/ }).check();
  await p.getByRole('button', { name: 'Continue', exact: true }).click();
  const step = p.getByRole('heading', { name: 'New table from a query' });
  const asked = p.getByRole('heading', { name: 'Which connection does the query read?' });
  await step.or(asked).waitFor();
  if (await asked.isVisible()) await p.getByRole('button', { name: 'Continue', exact: true }).click();
  await step.waitFor();
};
const qdsAskAi = async (p) => {
  await p.getByRole('button', { name: 'Ask AI' }).click();
  await p.getByLabel('Ask for a query or a change').fill('Customers with their segment, loyalty tier and city');
  await p.getByRole('button', { name: 'Send to the AI' }).click();
  await p.getByText('In the editor').waitFor();
};
const qdsWrite = async (p, sql) => {
  await p.getByRole('textbox', { name: 'Query' }).fill(sql);
};
const qdsTest = async (p, text) => {
  await p.getByRole('button', { name: 'Test query' }).click();
  await p.getByText(text).first().waitFor();
};
/** A tab of the test result (#677): "Checks" or "Columns". */
const qdsTab = async (p, name) => {
  await p.getByRole('tab', { name: new RegExp(`^${name}`) }).click();
  await p.waitForTimeout(400);
};
/** The dialog scrolls inside itself: bring a part of the query step to the top of what it shows. */
const qdsShow = async (p, part) => {
  await part.first().evaluate((el) => el.scrollIntoView({ block: 'start' }));
  await p.waitForTimeout(400);
};
const qdsLayers = (p) => qdsShow(p, p.getByText('How read-only is enforced'));
const qdsResult = (p) => qdsShow(p, p.getByRole('tablist', { name: 'Test result' }));
/** The query step of a model on two connections, with the second connection added: the query runs in Knecta (#676). */
const qdsCrossStep = async (p) => {
  await qdsQueryStep(p);
  await p.getByRole('button', { name: 'Connection', exact: true }).click();
  await p.getByRole('menuitem', { name: /Operations/ }).click();
  await p.getByRole('list', { name: 'Connections the query reads' }).waitFor();
};
/** From a passed test to the dataset step, with a name and a primary key. */
const qdsToDataset = async (p, name) => {
  await p.getByRole('button', { name: /Continue to the table|Continue/ }).last().click();
  await p.getByRole('heading', { name: 'New table', exact: true }).waitFor();
  await p.getByLabel(/^Name/).first().fill(name);
  await sma6Pick(p, /Primary key/, 'customer_id');
  await p.getByRole('heading', { name: 'New table', exact: true }).click();
  await p.waitForTimeout(500);
};

// QSC.2 (#1324, mocks of docs/ux/mocks/semantic-model-query-connection/): a query on a connection the model does not
// read yet. The model is on Shop warehouse; the query reads Shipping. Invented names and values.
const QSC_SQL = [
  'SELECT s.shipment_id,', '       s.order_number,', '       k.carrier_name,', '       s.status,', '       s.dispatcher,', '       s.shipped_at',
  'FROM public.shipments s', 'JOIN public.carriers k', '  ON k.carrier_id = s.carrier_id',
].join('\n');
const QSC_PASSED = {
  ...QDS_PASSED, rowCount: 6480, durationMs: 610,
  reads: ['shipments', 'carriers'].map((table) => ({ sourceKey: null, database: 'shipping', schema: 'public', table })),
  columns: [['shipment_id', 'integer', 'shipments'], ['order_number', 'text', 'shipments'], ['carrier_name', 'text', 'carriers'], ['status', 'text', 'shipments'], ['dispatcher', 'text', 'shipments'], ['shipped_at', 'timestamp', 'shipments']]
    .map(([name, dataType, table]) => ({ name, dataType, fromTable: `shipping.public.${table}` })),
  rows: [
    [70211, 'SO-10482', 'Ruta Norte', 'Delivered', 'Jorge Castillo', '2026-11-02T08:15:00Z'], [70212, 'SO-10483', 'Ruta Sur', 'In transit', 'Lucía Herrera', '2026-11-02T09:40:00Z'],
    [70213, 'SO-10486', 'Envíos Valle', 'Delivered', 'Diego Vargas', '2026-11-03T07:55:00Z'],
  ],
};
const qscRespond = (method, path) => {
  const p = path.split('?')[0];
  if (/\/catalog\/connections$/.test(p)) return [catConnection('s-1', 'Shop warehouse', 'postgresql', 'shop'), catConnection('s-2', 'Shipping', 'postgresql', null), catConnection('s-3', 'Shipping archive', 'postgresql', null)];
  if (/\/catalog\/connections\/s-[23]\/tree$/.test(p)) return { databases: [{ name: 'shipping' }], listing: { status: 'complete' } };
  if (method === 'GET' && /\/semantic-models\/m-1$/.test(p)) return { ...sma5Model(), databaseName: 'shop', sources: [{ key: 'shop', connectionId: 's-1', connectionName: 'Shop warehouse', dbType: 'postgresql', databaseName: 'shop' }] };
  return qdsRespond(QSC_PASSED)(method, path);
};
/** In the source step: another connection, in the only database it has. */
const qscChoose = async (p, connection) => {
  await p.getByRole('radio', { name: /Another connection/ }).check();
  await sma6Pick(p, 'Connection', connection);
  const database = p.getByRole('combobox', { name: 'Database' });
  await database.waitFor();
  if (!(await database.textContent())?.includes('shipping')) await sma6Pick(p, 'Database', 'shipping');
};
/** "From a query", then Shipping as the connection it reads. */
const qscSourceStep = async (p) => {
  await p.getByRole('radio', { name: /From a query/ }).check();
  await p.getByRole('button', { name: 'Continue', exact: true }).click();
  await p.getByRole('heading', { name: 'Which connection does the query read?' }).waitFor();
  await qscChoose(p, /^Shipping(?! archive)/);
};
const qscTested = async (p) => {
  await qscSourceStep(p);
  await p.getByRole('button', { name: 'Continue', exact: true }).click();
  await p.getByRole('heading', { name: 'New table from a query' }).waitFor();
  await qdsWrite(p, QSC_SQL);
  await qdsTest(p, 'Test passed');
  await p.waitForTimeout(500);
};

// #647: the same model on three connections. `public.gift_cards` is new on two of them; one connection does not answer.
const SM647_SOURCES = [
  { key: 'operaciones', connectionId: 'w-2', connectionName: 'Operaciones', dbType: 'postgresql', databaseName: 'retail' },
  { key: 'ventas', connectionId: 'w-1', connectionName: 'Ventas Warehouse', dbType: 'snowflake', databaseName: 'ANALYTICS' },
  { key: 'finanzas', connectionId: 'w-4', connectionName: 'Finanzas', dbType: 'sqlserver', databaseName: 'gl' },
];
const sm647Drift = () => ({
  ...SM16_DRIFT,
  schemas: [{ sourceKey: 'operaciones', schema: 'public', status: 'checked' }, { sourceKey: 'ventas', schema: 'PUBLIC', status: 'checked' }],
  sources: [{ key: 'operaciones', status: 'partial', reasonCode: 'permission_denied' }, { key: 'ventas', status: 'checked' }, { key: 'finanzas', status: 'unavailable', reasonCode: 'timeout' }],
  newTables: [
    { sourceKey: 'operaciones', table: 'public.gift_cards', type: 'TABLE', previouslyFailed: false },
    { sourceKey: 'ventas', table: 'public.gift_cards', type: 'TABLE', previouslyFailed: true },
  ],
  newColumns: SM16_DRIFT.newColumns.map((c) => ({ sourceKey: 'operaciones', ...c })),
  removedColumns: SM16_DRIFT.removedColumns.map((c) => ({ sourceKey: 'operaciones', ...c })),
  changedTypes: SM16_DRIFT.changedTypes.map((c) => ({ sourceKey: 'ventas', ...c })),
  inconclusiveTables: SM16_DRIFT.inconclusiveTables.map((t) => ({ sourceKey: 'operaciones', ...t })),
});
const sm647Respond = (method, path) => {
  const p = path.split('?')[0];
  if (method === 'GET' && /\/semantic-models\/m-1$/.test(p)) return { ...sma5Model(), sources: SM647_SOURCES };
  if (/\/drift$/.test(p)) return sm647Drift();
  return sma5Respond(() => SMA5_CHECKS[0])(method, path);
};
/** A stored dataset or field: what the dry run of a rename answers, and the relationships of orders. */
const SMA5_DEPENDENTS = [
  { kind: 'relationship', key: 'orders_to_customers', change: 'check_reset' },
  { kind: 'metric', key: 'orders_by_month', change: 'rewritten' },
  { kind: 'metric', key: 'late_order_share', change: 'rewritten', needsEdit: true },
];
const SMA5_STORED_JOINS = [['customers', 'customer_id'], ['stores', 'store_code']].map(([to, column], i) => ({
  ...smRow(`sr-${i}`, 'relationship', `orders_to_${to}`, `orders_to_${to}`, 'orders', { status: i === 0 ? 'accepted' : 'needs_review', summary: { from: 'orders', to, fromColumns: [column], toColumns: [column], cardinality: 'many_to_one' } }), checkStatus: 'passed',
}));
const sma5Stored = (method, path) => {
  const p = path.split('?')[0];
  if (method === 'PUT' && /\/elements\/[^/]+$/.test(p)) return { modelVersion: 7, element: SM12_FIELD_ROWS[1], dependents: SMA5_DEPENDENTS };
  if (method === 'GET' && /\/elements$/.test(p) && /kind=relationship/.test(path)) return { items: SMA5_STORED_JOINS, total: 2, page: 1, pageSize: 50, totalPages: 1, modelVersion: 7 };
  return undefined;
};
/** Saving an element (PUT a stored one, POST a new one) while the model moved on: 409. */
const smaStale = (verb) => (method, path) =>
  method === verb && /\/elements(\/[^/]+)?$/.test(path) ? { status: 409, json: { code: 'MODEL_VERSION_STALE', message: 'The semantic model changed since you loaded it; reload and try again' } } : undefined;
const sma5OpenStored = async (p) => {
  await p.getByRole('button', { name: 'Edit', exact: true }).click();
  await p.getByRole('heading', { name: 'Edit orders' }).waitFor();
  await p.waitForTimeout(500);
};
const sma5OpenStoredField = async (p) => {
  await sma5OpenStored(p);
  await p.getByRole('button', { name: 'Edit order_date' }).click();
  await p.getByRole('heading', { name: 'Edit order_date' }).waitFor();
  await p.getByRole('dialog', { name: 'Edit order_date' }).getByLabel(/^Name/).fill('ordered_on');
  await p.waitForTimeout(500);
};
const sma5Editor = async (p) => {
  await p.getByRole('radio', { name: /returns/ }).check();
  await p.getByRole('button', { name: 'Use this table' }).click();
  await p.getByRole('heading', { name: 'New table' }).waitFor();
  await p.waitForTimeout(500);
};
const sma5Picker = async (p) => {
  await p.getByRole('button', { name: 'Continue' }).click();
  await p.getByRole('radio', { name: /returns/ }).waitFor();
  await p.waitForTimeout(500);
};
// SMS.3 (#462, mocks 01-05 and 07 of docs/ux/mocks/semantic-model-suggestions/): the model's generation context and
// suggestions for orders.order_date. The request body is not seen here, so each shot answers one target.
const SMS_CONTEXT = {
  semanticModelId: 'm-1',
  context: [
    'Business domain. Retail sales warehouse for the EMEA team: orders, order lines, customers, products and stores in 14 countries, including UK stores.',
    'Audience. Finance analysts and country managers. Prefer the words used in the monthly finance close: "net sales", "bookings".',
    'Glossary. Amounts are in EUR. "Net" means after discounts and before VAT.',
    'Naming conventions. Column suffixes: _amt amount, _dt date, _cd code, _flg Y/N flag. Tables starting stg_ are staging copies.',
  ].join('\n\n'),
  createdBy: { id: 'u-1', name: 'María López' },
  updatedBy: { id: 'u-7', name: 'Javier Castillo' },
  updatedAt: ago(60 * 24 * 3),
  modelVersion: 7,
};
SMS_CONTEXT.length = SMS_CONTEXT.context.length;
// #1340: what an administrator allows
SMS_CONTEXT.limits = { maxPdfMb: 50, maxPages: 1000, maxFiles: 50 };
const SMS_SYNONYMS = {
  suggestions: [
    { text: 'order day', kind: 'grounded', reason: 'From the display name and the date datatype.' },
    { text: 'placed on', kind: 'grounded', reason: 'Matches the description: the day the customer placed the order.' },
    { text: 'purchase day', kind: 'grounded', reason: 'From the dataset synonym "purchases".' },
    { text: 'booking date', kind: 'creative', reason: 'Finance teams speak of bookings, from the model\'s context.' },
    { text: 'sales date', kind: 'creative', reason: 'A common business word for when a sale happened; not shown by the data.' },
    { text: 'transaction date', kind: 'grounded', reason: 'A date of the order.', conflict: { kind: 'field', name: 'payments.transaction_date', matchedOn: 'name' } },
  ],
  contextUsed: 'model',
  traceId: 'tr-sms-1',
};
const SMS_DESCRIPTIONS = {
  suggestions: [
    { text: 'Day the customer placed the order, in the store\'s local time. Use it for "when was it ordered"; use the ship date for delivery questions.', kind: 'grounded', reason: 'From the column name, the instructions for AI and 1,096 distinct days in the sample.' },
    { text: 'Calendar date of the order (no time of day).', kind: 'grounded', reason: 'From the date datatype and the profile: no empty values.' },
    { text: 'The booking date finance uses to close the month: an order counts in the month it was placed.', kind: 'creative', reason: 'Says more than the data shows: nothing proves the finance close uses this date. Check before you use it.' },
  ],
  contextUsed: 'model',
  traceId: 'tr-sms-2',
};
/** For the metric total_revenue (synonyms sales and turnover are in the form). */
const SMA7_SYNONYMS = {
  suggestions: [
    { text: 'total sales', kind: 'grounded', reason: 'The formula adds up quantity times unit price.' },
    { text: 'sales amount', kind: 'grounded', reason: 'From the business question "What was revenue last quarter?".' },
    { text: 'sales revenue', kind: 'grounded', reason: 'From the metric name and the columns quantity and unit_price.' },
  ],
  contextUsed: 'model',
  traceId: 'tr-sma-7',
};
const smsSuggest = (answer) => (method, path) =>
  method === 'POST' && /\/api\/semantic-models\/[^/]+\/elements\/[^/]+\/suggestions$/.test(path.split('?')[0]) ? answer : undefined;
const smsOpenField = async (p, target) => {
  // SMS.4's banner on the Datasets tab has its own "Suggest synonyms" (the bulk dialog): hide it, so the field's button is the one clicked
  const hide = p.getByRole('button', { name: 'Hide for now' });
  if (await hide.count()) await hide.first().click();
  await p.getByRole('button', { name: target === 'synonyms' ? 'Suggest synonyms' : 'Suggest a description' }).first().click();
  await p.waitForTimeout(900);
};
// SMA.7 (#625): the metric editor. The AI draft and the check answer from here; nothing is stored.
const SMA7_FORMULA = "SUM(CASE WHEN orders.status = 'returned' THEN 1 ELSE 0 END)\n  / NULLIF(COUNT(DISTINCT orders.order_id), 0)";
const SMA7_FRAGMENT = {
  name: 'returned_order_share',
  expression: { dialects: [{ dialect: 'ANSI_SQL', expression: SMA7_FORMULA }] },
  description: 'Returned orders divided by all orders, counted once per order.',
  ai_context: { examples: ['What share of our orders comes back?'], synonyms: ['returns rate'] },
  custom_extensions: [{ vendor_name: 'COMMON', data: JSON.stringify({ knecta: { label: 'Returned order share' } }) }],
};
const SMA7_CHECKS = { parses: 'passed', columns_exist: 'passed', join_path: 'passed', not_key: 'passed', not_code: 'passed', not_plain_aggregate: 'passed', not_duplicate: 'passed', dry_run: 'passed' };
const SMA7_PASSED = { status: 'passed', reasonCode: null, evidence: { checks: SMA7_CHECKS, datasetsUsed: ['orders'], dryRun: { outcome: 'passed', rows: 1, ms: 412 } } };
const SMA7_WARNING = { status: 'passed', reasonCode: null, evidence: { ...SMA7_PASSED.evidence, checks: { ...SMA7_CHECKS, not_plain_aggregate: 'warning' }, warnings: ['plain_aggregate'], defaultAggregation: { field: 'orders.tax_amount', aggregation: 'sum' } } };
const SMA7_FAILED = { status: 'failed', reasonCode: 'missing_column', evidence: { checks: { ...Object.fromEntries(Object.keys(SMA7_CHECKS).map((k) => [k, 'not_run'])), parses: 'passed', columns_exist: 'failed' }, missingColumns: ['orders.returned_at'], datasetsUsed: ['orders'] } };
const sma7Respond = (check, warnings = []) => (method, path) => {
  const p = path.split('?')[0];
  if (method !== 'POST') return undefined;
  if (/\/elements\/draft$/.test(p)) return { drafts: [{ fragment: SMA7_FRAGMENT, reason: 'Uses orders. Not checked on the data yet.' }], dropped: [], contextUsed: true, traceId: null };
  if (/\/elements\/check$/.test(p)) return { valid: true, problems: [], documentProblems: [], warnings, check };
  return undefined;
};
const sma7Check = async (p) => {
  await p.getByRole('dialog').getByRole('button', { name: /^Check( again)?$/ }).click();
  await p.getByRole('region', { name: /^Check (passed|failed)/ }).or(p.getByText(/^Check (passed|failed)$/)).first().waitFor();
  await p.waitForTimeout(400);
};
const sma7New = async (p) => {
  await p.getByRole('button', { name: 'Add metric' }).first().click();
  await p.getByRole('dialog', { name: 'New metric' }).waitFor();
  await p.waitForTimeout(400);
};
const sma7Draft = async (p, vp) => {
  await sma7New(p);
  if (vp === 'phone') await p.getByRole('dialog').getByRole('button', { name: /AI/ }).first().click();
  await p.getByRole('textbox', { name: 'What should this metric measure?' }).fill('Share of orders that were returned');
  if (vp !== 'phone') await p.getByRole('dialog').getByRole('button', { name: 'Draft with AI' }).click();
  else await p.getByRole('region', { name: 'What should this metric measure?' }).getByRole('button', { name: 'Draft with AI' }).click();
  await p.getByLabel('Formula').waitFor();
  await p.waitForTimeout(600);
};
const sma7Write = async (p, name, formula) => {
  await sma7New(p);
  await p.getByRole('textbox', { name: 'Name', exact: false }).first().fill(name);
  await p.getByRole('textbox', { name: 'Formula' }).fill(formula);
};
// NF.5 (#1489, mocks of docs/ux/mocks/number-formats): the number format of a metric and of a field. tax_rate is a
// field of these shots only, so no other picture changes.
const NF_RATE = smField('tax_rate', 'Tax rate', 'numeric', 'Share of the order total charged as tax.', { ai: { synonyms: ['tax percentage'] } });
const nfRespond = (method, path) => {
  if (method !== 'GET') return undefined;
  const plain = path.split('?')[0];
  if (/\/semantic-models\/m-1$/.test(plain)) {
    const model = structuredClone(smModel(models[0]));
    model.model.semantic_model[0].datasets.find((d) => d.name === 'orders').fields.push(NF_RATE);
    return model;
  }
  if (/\/semantic-models\/m-1\/elements$/.test(plain) && /kind=field/.test(path)) {
    const items = [...SM12_FIELD_ROWS, smRow('fd-rate', 'field', 'orders.tax_rate', 'tax_rate', 'orders', { summary: { dataType: 'numeric', label: 'Tax rate' } })];
    return { items, total: items.length, page: 1, pageSize: 100, totalPages: 1, modelVersion: 7 };
  }
  return undefined;
};
const nfSection = (p) => p.getByRole('region', { name: 'Number format' });
const nfChoose = async (p, kind) => {
  await nfSection(p).getByRole('combobox', { name: 'Kind' }).click();
  await p.getByRole('option', { name: kind, exact: true }).click();
  await p.waitForTimeout(300);
};
const nfPickAmount = async (p) => {
  await nfChoose(p, 'Amount');
  await nfSection(p).getByRole('combobox', { name: 'Currency (optional)' }).fill('USD');
  await p.getByRole('option', { name: /USD/ }).first().click();
  await p.waitForTimeout(300);
};
/** The section in the middle of the window, with no field focused. */
const nfShow = async (p) => {
  await p.evaluate(() => document.activeElement?.blur());
  await nfSection(p).evaluate((el) => el.scrollIntoView({ block: 'center' }));
  await p.waitForTimeout(400);
};
// #466: "Accept all" dry runs (POST /elements/bulk with dryRun), one per screen: the request body is not seen here.
const smAcceptAll = (counts) => (method, path) =>
  method === 'POST' && /\/api\/semantic-models\/[^/]+\/elements\/bulk$/.test(path.split('?')[0]) ? { dryRun: true, ...counts } : undefined;
const SM466_ALL = { counts: { dataset: 1, field: 6, total: 7 }, excluded: { failedChecks: 1, rejected: 1 } };
const SM466_ORDERS = { counts: { dataset: 0, field: 2, total: 2 }, excluded: { failedChecks: 0, rejected: 0 } };
// SMS.4 (#463, mocks 06a/06b of docs/ux/mocks/semantic-model-suggestions/): synonym suggestions for the fields with none.
const smSug = (text, kind, reason, conflict) => ({ text, kind, reason, ...(conflict ? { conflict } : {}) });
const SM463_SUGGESTIONS = {
  items: [
    { elementId: 'fd-2', dataset: 'orders', field: 'customer_id', suggestions: [smSug('customer number', 'grounded', 'The label names the customer.'), smSug('buyer id', 'grounded', 'Common term for who placed the order.'), smSug('client id', 'creative', 'Used by account teams.')] },
    { elementId: 'fd-3', dataset: 'orders', field: 'status', suggestions: [smSug('order status', 'grounded', 'The description names the stage of the order.'), smSug('order state', 'grounded', 'Same meaning.'), smSug('fulfilment stage', 'creative', 'Operations wording.')] },
    { elementId: 'fd-4', dataset: 'orders', field: 'tax_amount', suggestions: [smSug('VAT', 'grounded', 'Tax charged on a sale.'), smSug('sales tax', 'grounded', 'Tax charged on a sale.'), smSug('tax charged', 'grounded', 'Words of the description.')] },
    { elementId: 'fd-5', dataset: 'orders', field: 'legacy_flag', suggestions: [] },
    { elementId: 'fc-1', dataset: 'customers', field: 'segment_code', suggestions: [smSug('segment', 'grounded', 'The name ends in segment.'), smSug('customer type', 'grounded', 'Business wording.'), smSug('purchases', 'grounded', 'Seen in the values.', { kind: 'dataset', name: 'orders', matchedOn: 'synonym' }), smSug('market tier', 'creative', 'Marketing wording.')] },
    { elementId: 'fc-2', dataset: 'customers', field: 'country_code', suggestions: [smSug('country', 'grounded', 'ISO country code.'), smSug('nation', 'grounded', 'Same meaning.'), smSug('market', 'creative', 'Sales wording.')] },
  ],
  skipped: [{ elementId: 'fs-1', dataset: 'stores', field: 'region_id', reason: 'llm_error' }],
  contextUsed: 'model', traceIds: ['t-1', 't-2', null], truncated: false, batches: 3, fieldCount: 7,
};
// #827: the suggestions are a background job. `states` per step: [state, done, total].
const smSynonymJob = (over, states, result = null, mode = 'grounded') => ({
  jobId: 'sj-1', mode, result,
  progress: {
    kind: 'suggest_synonyms', status: 'running', percent: 48, stepIndex: 2, stepCount: 3, startedAt: ago(0.7), finishedAt: null, updatedAt: ago(0.05),
    startedBy: { id: 'u-1', name: 'María López' }, errorCode: null, canCancel: true, canRetry: false, ...over,
    steps: ['read_fields', 'ask_model', 'check_suggestions'].map((key, i) => { const [state = 'waiting', done = null, total = null] = states[i] ?? []; return { key, state, done, total, errorCode: null }; }),
  },
});
const SM827_RUNNING = smSynonymJob({}, [['done'], ['running', 80, 168]]);
const smSynonymsDone = (mode) => smSynonymJob({ status: 'completed', percent: 100, stepIndex: 3, finishedAt: ago(0.1), canCancel: false }, [['done'], ['done', 7, 7], ['done', 7, 7]], SM463_SUGGESTIONS, mode);
const SM827_STOPPED = smSynonymJob({ status: 'cancelled', percent: 60, finishedAt: ago(3), canCancel: false }, [['done'], ['waiting', 7, 19]], { ...SM463_SUGGESTIONS, fieldCount: 19 });
/** The model with the customers fields that the suggestions name: a field that is not in the model is left out. */
const smSynonymModel = () => {
  const model = smModel(models[0]);
  const customers = [smField('segment_code', 'Segment', 'varchar', 'Market segment of the customer.'), smField('country_code', 'Country', 'varchar', 'Country of the customer.')];
  const [definition] = model.model.semantic_model;
  return { ...model, model: { ...model.model, semantic_model: [{ ...definition, datasets: definition.datasets.map((d) => (d.name === 'customers' ? { ...d, fields: customers } : d)) }] } };
};
/** `latest`: the job that is there when the page opens; without it, asking starts one that has ended by the first read. */
const smBulkSynonyms = (latest) => {
  let asked = 0;
  return (method, path) => {
    const p = path.split('?')[0];
    if (method === 'GET' && /\/semantic-models\/m-1$/.test(p)) {
      asked = 0;
      return smSynonymModel();
    }
    if (method === 'POST' && /\/suggestions\/synonyms$/.test(p)) {
      asked += 1;
      return { jobId: 'sj-1', progress: SM827_RUNNING.progress };
    }
    if (method !== 'GET' || !/\/suggestions\/synonyms\/(latest|sj-1)$/.test(p)) return undefined;
    // The second request of the shot is the Creative one
    return latest ?? (p.endsWith('/latest') ? undefined : smSynonymsDone(asked > 1 ? 'creative' : 'grounded'));
  };
};
/** The page opens on a job; the dialog is opened from its banner. */
const smSynonymShot = (name, latest, open) => ({
  name, path: '/semantic-models/m-1/datasets?dataset=orders', phonePath: '/semantic-models/m-1/datasets', viewports: ['desktop', 'phone'], modes: ['light', 'dark'], settle: 1200, respond: smBulkSynonyms(latest),
  ...(open && { action: async (p) => { await p.getByRole('button', { name: open }).click(); await p.getByRole('dialog').waitFor(); await p.waitForTimeout(900); } }),
});
const SM827_CONNECTION_LOST = {
  ...smSynonymShot('semantic-model-bulk-synonyms-connection-lost', SM827_RUNNING),
  ...connectionLost(/\/suggestions\/synonyms\/sj-1$/, {
    respond: smBulkSynonyms(SM827_RUNNING),
    action: async (p) => { await p.getByRole('button', { name: 'See progress' }).click(); await p.getByRole('dialog').waitFor(); },
  }),
};
// SMQ.16: a regeneration produced a new version of the accepted, edited orders.status field.
const SM16_STATUS_FIELD = SM12_ORDER_FIELDS.find((f) => f.name === 'status');
const SM16_STATUS_PROPOSAL = {
  ...SM16_STATUS_FIELD,
  description: 'Stage of the order in its lifecycle: placed, paid, shipped, delivered or returned.',
  ai_context: { synonyms: ['order state', 'fulfilment stage'], instructions: 'Use "delivered" for completed orders; "returned" orders are not revenue.' },
};
for (const row of SM12_FIELD_ROWS) {
  if (row.key === 'orders.status') Object.assign(row, { editedByUser: true, regeneratedProposal: { runId: 'r-2', summary: { description: SM16_STATUS_PROPOSAL.description } } });
}
const smElementDetail = (elementId) => {
  const row = [...SM12_FIELD_ROWS, ...SM12_DATASET_ROWS].find((r) => r.id === elementId) ?? SM12_FIELD_ROWS[0];
  const fragment = SM12_ORDER_FIELDS.find((f) => `orders.${f.name}` === row.key) ?? null;
  return { ...row, fragment, regeneratedProposal: row.key === 'orders.status' ? { runId: 'r-2', fragment: SM16_STATUS_PROPOSAL } : null, modelVersion: 7 };
};
// OD.16 (#584): orders.status was renamed to order_status in the warehouse. The live columns, and the dry run and the
// apply of the remap (the same shape; the request body is not seen here).
const OD16_COLUMNS = [
  ['order_id', 'integer'], ['order_date', 'date'], ['customer_id', 'integer'], ['order_status', 'character varying'], ['payment_status', 'character varying'],
  ['tax_amount', 'numeric'], ['legacy_flag', 'character varying'], ['shipped_at', 'timestamp without time zone'],
].map(([name, dataType]) => ({ name, dataType, nativeType: dataType, isNullable: name !== 'order_id', isPrimaryKey: name === 'order_id' }));
const OD16_REMAP = {
  modelVersion: 8, field: { elementId: 'fd-3', key: 'orders.status', dataset: 'orders', name: 'status' },
  from: 'status', to: 'order_status', typeFrom: 'varchar', typeTo: 'character varying', typeChange: 'compatible',
  dependents: {
    relationships: [{ elementId: 'rel-9', key: 'orders_to_order_statuses' }],
    metrics: [
      { elementId: 'me-21', key: 'delivered_orders', rewritten: true, needsEdit: false },
      { elementId: 'me-22', key: 'return_rate', rewritten: true, needsEdit: false },
      { elementId: 'me-23', key: 'late_order_share', rewritten: false, needsEdit: true },
    ],
    fields: [{ elementId: 'fd-7', key: 'orders.is_open', needsEdit: true }],
    concepts: [{ id: 'co-1', ontologyId: 'o-1', name: 'Order' }], conceptCount: 1,
    verifiedQueries: [
      { id: 'vq-1', ontologyId: 'o-1', question: 'How many orders were returned last month?' },
      { id: 'vq-2', ontologyId: 'o-1', question: 'Delivered orders by store', unread: true },
    ],
    verifiedQueryCount: 2,
  },
};
const od16Respond = (method, path) => {
  const p = path.split('?')[0];
  if (method === 'GET' && /\/tables\/[^/]+\/columns$/.test(p)) return OD16_COLUMNS;
  return method === 'POST' && /\/elements\/[^/]+\/remap$/.test(p) ? OD16_REMAP : undefined;
};
const od16Choose = async (p) => {
  await p.getByRole('button', { name: 'Change source column of status' }).click();
  await p.getByRole('combobox', { name: 'New column' }).click();
  await p.getByRole('option', { name: /^order_status/ }).click();
};
const od16Open = async (p) => {
  await od16Choose(p);
  await p.getByRole('region', { name: 'Still to edit by hand' }).waitFor();
  await p.waitForTimeout(500);
};
// The same dialog from the Doctor's finding f-1 (customers.region_code, likely renamed to sales_region).
const OD16_DOCTOR_MODEL = { semantic_model: [{ name: 'sales', datasets: [{ name: 'customers', source: 'retail.sales.customers', fields: [
  { name: 'region', expression: { dialects: [{ dialect: 'ANSI_SQL', expression: 'region_code' }] } },
] }] }] };
const OD16_DOCTOR_FIELD = { ...SM12_FIELD_ROWS[0], id: 'fc-9', key: 'customers.region', name: 'region', dataset: 'customers', editedByUser: false, regeneratedProposal: null };
const od16DoctorRespond = (method, path) => {
  const p = path.split('?')[0];
  if (method === 'POST' && /\/elements\/fc-9\/remap$/.test(p)) {
    return {
      ...OD16_REMAP, field: { elementId: 'fc-9', key: 'customers.region', dataset: 'customers', name: 'region' }, from: 'region_code', to: 'sales_region', typeFrom: 'varchar(20)',
      dependents: {
        relationships: [{ elementId: 'rel-3', key: 'customers_to_regions' }],
        metrics: ['Revenue by region', 'Active customers'].map((key, i) => ({ elementId: `me-3${i}`, key, rewritten: true, needsEdit: false })),
        fields: [{ elementId: 'fc-10', key: 'customers.region_label', needsEdit: true }],
        concepts: [{ id: 'co-2', ontologyId: 'o-1', name: 'Customer' }], conceptCount: 1,
        verifiedQueries: [{ id: 'vq-1', ontologyId: 'o-1', question: 'Revenue by region last quarter' }, { id: 'vq-2', ontologyId: 'o-1', question: 'Top 10 customers by region' }],
        verifiedQueryCount: 2,
      },
    };
  }
  if (method !== 'GET') return undefined;
  if (/\/tables\/customers\/columns$/.test(p)) return [['customer_id', 'integer'], ['full_name', 'character varying'], ['sales_region', 'character varying']].map(([name, dataType]) => ({ name, dataType, nativeType: dataType, isNullable: true, isPrimaryKey: name === 'customer_id' }));
  if (/\/semantic-models\/m-1\/elements$/.test(p)) return { items: [OD16_DOCTOR_FIELD], total: 1, page: 1, pageSize: 100, totalPages: 1, modelVersion: 7 };
  if (/\/elements\/fc-9$/.test(p)) return { ...OD16_DOCTOR_FIELD, fragment: null, modelVersion: 7 };
  return /\/semantic-models\/m-1$/.test(p) ? { ...smModel(models[0]), model: OD16_DOCTOR_MODEL } : undefined;
};
// #648: the ontology's model reads two connections, and finance could not be opened in the last check-up.
const TWO_SOURCES = [
  { key: 'analytics', connectionId: 'c-1', connectionName: 'Production warehouse', dbType: 'snowflake', databaseName: 'ANALYTICS' },
  { key: 'finance', connectionId: 'c-3', connectionName: 'Finance SQL Server', dbType: 'sqlserver', databaseName: 'gl' },
];
const twoSourcesRespond = (method, path) => {
  const p = path.split('?')[0];
  if (method !== 'GET') return undefined;
  if (/\/semantic-models\/m-1$/.test(p)) return { ...smModel(models[0]), sources: TWO_SOURCES };
  if (/\/verified-queries$/.test(p)) return { items: verifiedQueries.map((q, i) => (i === 1 ? { ...q, sourceKey: 'finance' } : q)), total: verifiedQueries.length };
  const own = DOCTOR.diagnosis(method, path);
  if (!/\/findings\/f-6$/.test(p) || !own) return own;
  return {
    ...own, code: 'connection_unavailable', subject: { kind: 'ontology', key: 'ontology' },
    evidence: { sourceKey: 'finance', count: 3, datasets: ['invoices', 'payments', 'ledger_entries'] },
    treatment: { action: 'test_connection', params: {}, alternatives: [] },
  };
};
// SMQ.16: schema drift of the model against the live catalog (names and types only, never a value).
const SM16_DRIFT = {
  semanticModelId: 'm-1', modelVersion: 7, checkedAt: ago(1), status: 'partial',
  schemas: [{ schema: 'public', status: 'checked' }, { schema: 'sales', status: 'checked' }],
  newTables: [
    { table: 'public.gift_cards', type: 'TABLE', previouslyFailed: false },
    { table: 'sales.returns_archive', type: 'TABLE', previouslyFailed: true },
  ],
  removedTables: [],
  newColumns: [{ dataset: 'orders', table: 'public.orders', column: 'sales_channel', dataType: 'character varying' }],
  removedColumns: [{ dataset: 'orders', table: 'public.orders', field: 'orders.legacy_flag', column: 'legacy_flag' }],
  changedTypes: [{ dataset: 'customers', table: 'public.customers', field: 'customers.postal_code', column: 'postal_code', modelType: 'integer', liveType: 'character varying' }],
  // #673: a dataset from a query has no table; one that was not compared says why
  inconclusiveTables: [
    { dataset: 'stores', table: 'public.stores', reasonCode: 'permission_denied' },
    { dataset: 'store_sales', table: '', reasonCode: 'query_table_missing', sourceKind: 'query' },
  ],
  uncheckedFields: 2,
  counts: { newTables: 2, removedTables: 0, newColumns: 1, removedColumns: 1, changedTypes: 1 },
};
function smDatasetElements(q) {
  let rows = q.get('kind') === 'field' ? SM12_FIELD_ROWS : SM12_DATASET_ROWS;
  const ds = q.get('dataset');
  if (ds) rows = rows.filter((r) => r.key === ds || r.key.startsWith(`${ds}.`));
  const term = (q.get('q') ?? '').toLowerCase();
  if (term) rows = rows.filter((r) => r.key.toLowerCase().includes(term));
  const pageSize = Number(q.get('pageSize') ?? 50);
  return { items: rows.slice(0, pageSize), total: rows.length, page: 1, pageSize, totalPages: Math.max(1, Math.ceil(rows.length / pageSize)), modelVersion: 7 };
}
// SMQ.21: the Domains tab (mock 5, docs/semantic-models/screens/05-domains-suggestions.png) in the shape of
// `GET /semantic-models/:id/domains` (SMQ.19): an AdventureWorks-like model with five domains of mixed status and
// three technical tables without a domain. Reasons are the AI's one-sentence placements; never a warehouse value.
const SM_DOMAIN_LIST = [
  { name: 'Sales', description: 'Orders, order lines, customers, territories and the offers behind a sale.', origin: 'ai', status: 'suggested' },
  { name: 'Production', description: 'Products, their categories, stock, work orders and bills of materials.', origin: 'schema', status: 'accepted' },
  { name: 'Person', description: 'People and how to reach them: names, addresses, phones and email.', origin: 'schema', status: 'edited' },
  { name: 'Human resources', description: 'Employees, departments, shifts and pay history.', origin: 'schema', status: 'accepted' },
  { name: 'Purchasing', description: 'Vendors, purchase orders and how goods are shipped in.', origin: 'schema', status: 'suggested' },
];
const smDomainDataset = (schema, table, label, description, domain, reason = null) => ({
  name: table.replace(/([a-z])([A-Z])/g, '$1_$2').toLowerCase(), label, schema, description, domain, reason,
});
const SM_DOMAIN_DATASETS = [
  smDomainDataset('Sales', 'SalesOrderHeader', 'Sales order header', 'One row per customer order.', 'Sales', 'One row per order.'),
  smDomainDataset('Sales', 'SalesOrderDetail', 'Sales order detail', 'The lines of an order.', 'Sales', 'Lines of an order. Joins to the order.'),
  smDomainDataset('Sales', 'Customer', 'Customer', 'A person or store that buys.', 'Sales', 'The buyer of each order.'),
  smDomainDataset('Sales', 'SalesTerritory', 'Sales territory', 'Regions sales are reported by.', 'Sales', 'Orders and customers are grouped by territory.'),
  smDomainDataset('Sales', 'SpecialOffer', 'Special offer', 'Discounts and promotions.', 'Sales', 'Discounts applied to order lines.'),
  smDomainDataset('Sales', 'CurrencyRate', 'Currency rate', 'Daily exchange rates.', 'Sales', 'Not sure: used by orders only for conversion.'),
  smDomainDataset('Production', 'Product', 'Product', 'Items sold or used to build them.', 'Production', 'Schema Production.'),
  smDomainDataset('Production', 'ProductCategory', 'Product category', 'Top level of the product hierarchy.', 'Production', 'Schema Production.'),
  smDomainDataset('Production', 'ProductSubcategory', 'Product subcategory', 'Second level of the product hierarchy.', 'Production', 'Schema Production.'),
  smDomainDataset('Production', 'ProductInventory', 'Product inventory', 'Stock per product and location.', 'Production', 'Schema Production.'),
  smDomainDataset('Production', 'WorkOrder', 'Work order', 'Manufacturing orders.', 'Production', 'Schema Production.'),
  smDomainDataset('Production', 'BillOfMaterials', 'Bill of materials', 'Components of each assembly.', 'Production', 'Schema Production.'),
  smDomainDataset('Person', 'Person', 'Person', 'Everyone the company knows: customers, employees, contacts.', 'Person', 'Schema Person.'),
  smDomainDataset('Person', 'Address', 'Address', 'Street addresses.', 'Person', 'Schema Person.'),
  smDomainDataset('Person', 'EmailAddress', 'Email address', 'Email addresses of people.', 'Person', 'Schema Person.'),
  smDomainDataset('Person', 'PersonPhone', 'Person phone', 'Phone numbers of people.', 'Person'),
  smDomainDataset('HumanResources', 'Employee', 'Employee', 'People who work for the company.', 'Human resources', 'Schema HumanResources.'),
  smDomainDataset('HumanResources', 'Department', 'Department', 'Departments of the company.', 'Human resources', 'Schema HumanResources.'),
  smDomainDataset('HumanResources', 'Shift', 'Shift', 'Work shifts.', 'Human resources', 'Schema HumanResources.'),
  smDomainDataset('HumanResources', 'EmployeePayHistory', 'Employee pay history', 'Pay rate changes per employee.', 'Human resources', 'Schema HumanResources.'),
  smDomainDataset('Purchasing', 'PurchaseOrderHeader', 'Purchase order header', 'One row per purchase order.', 'Purchasing', 'Schema Purchasing.'),
  smDomainDataset('Purchasing', 'PurchaseOrderDetail', 'Purchase order detail', 'The lines of a purchase order.', 'Purchasing', 'Schema Purchasing.'),
  smDomainDataset('Purchasing', 'Vendor', 'Vendor', 'Companies goods are bought from.', 'Purchasing', 'Schema Purchasing.'),
  smDomainDataset('Purchasing', 'ShipMethod', 'Ship method', 'Shipping companies.', 'Purchasing', 'Not sure: also used by sales orders.'),
  smDomainDataset('dbo', 'AWBuildVersion', 'Build version', 'Version of the sample database.', null),
  smDomainDataset('dbo', 'DatabaseLog', 'Database log', 'Log of schema changes.', null),
  smDomainDataset('dbo', 'ErrorLog', 'Error log', 'Errors raised by stored procedures.', null),
];
const smDomainCount = (rows, name) => rows.filter((d) => d.domain === name).length;
const SM_DOMAINS = {
  modelVersion: 7,
  domains: SM_DOMAIN_LIST.map((d) => ({ ...d, datasetCount: smDomainCount(SM_DOMAIN_DATASETS, d.name) })),
  unassignedCount: smDomainCount(SM_DOMAIN_DATASETS, null),
  datasets: SM_DOMAIN_DATASETS,
};
// `POST /domains/suggest`: the AI splits Sales in two by meaning and finds a home for one technical table. Nothing is saved.
const SM_SUGGESTED_MOVES = {
  customer: ['Customers and territories', 'Describes who buys, not an order.'],
  sales_territory: ['Customers and territories', 'Customers and sales people are grouped by territory.'],
  person_phone: ['Customers and territories', 'Not sure: phone numbers are mostly used to reach customers.'],
  ship_method: ['Sales', 'Not sure: orders name how they were shipped.'],
};
const SM_SUGGESTION_DATASETS = SM_DOMAIN_DATASETS.map((d) => ({
  ...d, currentDomain: d.domain, domain: SM_SUGGESTED_MOVES[d.name]?.[0] ?? d.domain, reason: SM_SUGGESTED_MOVES[d.name]?.[1] ?? d.reason,
}));
const SM_DOMAIN_SUGGESTION = {
  modelVersion: 7,
  domains: [
    ...SM_DOMAIN_LIST.map((d) => ({ ...d, datasetCount: smDomainCount(SM_SUGGESTION_DATASETS, d.name), existing: true })),
    { name: 'Customers and territories', description: 'Who buys and where: customers, their territories and how to reach them.', origin: 'ai', status: 'suggested', datasetCount: 3, existing: false },
  ],
  unassignedCount: 3,
  datasets: SM_SUGGESTION_DATASETS,
  assignments: SM_SUGGESTION_DATASETS.map((d) => ({ dataset: d.name, domain: d.domain, reason: d.reason })),
  report: { answer: 'suggested', suggested: 6, fromSchema: 4, fromAi: 2, unassignedDatasets: 3, droppedNames: 0 },
  usage: { promptTokens: 4200, completionTokens: 900 },
};
// #1223: what the Data Agent reads about the whole model ("Instructions for AI", first on Overview).
const SM1223_CONTEXT = {
  instructions: 'Covers sales orders, order lines, customers and products since 2022. Amounts are in USD unless the field says otherwise. The fiscal year starts on July 1. Leave out internal test orders (channel = TEST) unless the question asks for them. "Active customer" means at least one order in the last 12 months.',
  examples: ['Net sales by region for the last fiscal year', 'Top 10 customers by number of orders'],
};
const SM_DOCUMENT = {
  version: '0.1.1',
  semantic_model: [{
    name: 'Sales and customers',
    ai_context: SM1223_CONTEXT,
    // SMQ.21: the domain list of the model (the tab count and the Overview figure read it)
    custom_extensions: smExt({ domains: SM_DOMAIN_LIST }),
    datasets: SM12_DATASETS,
    relationships: [],
    metrics: SM_METRICS.filter((m) => m.inModel && !m.dataset).map((m) => ({
      name: m.name,
      expression: { dialects: [{ dialect: 'ANSI_SQL', expression: m.summary.expression }] },
      ai_context: { synonyms: m.summary.synonyms, examples: m.summary.question ? [m.summary.question] : [] },
    })),
  }],
};
// SMQ.15: a dry run of an edited copy of the model (replace), and "Validate against Ossie" on the stored model.
const smKind = (added = [], changed = [], removed = []) => ({ added, changed, removed });
const smKindCount = (d) => ({ added: d.added.length, changed: d.changed.length, removed: d.removed.length });
const SM_IMPORT_DIFF = {
  dataset: smKind(['promotions'], ['orders'], ['returns_archive']),
  field: smKind(['promotions.promotion_id', 'promotions.discount_pct', 'orders.promotion_id'], ['orders.order_date'], ['returns_archive.return_id']),
  relationship: smKind(['orders_promotions'], [], []),
  metric: smKind(['promotion_uplift'], ['total_revenue'], ['count_distinct_order_id']),
};
const smImportCounts = (diff = SM_IMPORT_DIFF) => {
  const per = Object.fromEntries(Object.entries(diff).map(([k, d]) => [k, smKindCount(d)]));
  const total = Object.values(per).reduce((t, c) => ({ added: t.added + c.added, changed: t.changed + c.changed, removed: t.removed + c.removed }), { added: 0, changed: 0, removed: 0 });
  return { ...per, total };
};
const SM_IMPORT_DRY_RUN = {
  dryRun: true, mode: 'replace', valid: true, problems: [],
  warnings: [{
    source: 'knecta', severity: 'warning', code: 'SOURCE_NOT_FOUND', pointer: '/semantic_model/0/datasets/1/source',
    message: 'Dataset promotions: source ANALYTICS.SALES.PROMOTIONS was not found on the connection', element: { kind: 'dataset', key: 'promotions' },
  }],
  fixedIssues: ['Field orders.Order_Date renamed to order_date to match the column'],
  diff: SM_IMPORT_DIFF, counts: smImportCounts(), modelChanged: false, documentChanged: true,
  sources: { status: 'checked', checked: 2, missing: [{ dataset: 'promotions', source: 'ANALYTICS.SALES.PROMOTIONS', pointer: '/semantic_model/0/datasets/1/source' }], unchecked: [] },
  specVersion: '0.1.1', modelVersion: 7,
};
// #768: the dry run of an Ossie 0.3 document from another tool, with details the stored 0.1.1 shape cannot hold.
const SM768_DIFF = {
  dataset: smKind(['tiendas', 'vendedores']),
  field: smKind(['tiendas.tienda_id', 'tiendas.fecha_apertura', 'tiendas.provincia', 'vendedores.vendedor_id', 'vendedores.tienda_id']),
  relationship: smKind(['vendedores_tiendas']),
  metric: smKind(['ventas_por_tienda', 'tiendas_abiertas']),
};
const sm768Lossy = (code, kind, key, pointer, detail) => ({ pointer, code, element: { kind, key }, ...(detail ? { detail } : {}) });
const SM768_DRY_RUN = {
  ...SM_IMPORT_DRY_RUN, mode: 'merge', warnings: [], fixedIssues: [], specVersion: '0.3.0.dev0', diff: SM768_DIFF, counts: smImportCounts(SM768_DIFF),
  sources: { status: 'checked', checked: 2, missing: [], unchecked: [] },
  lossy: [
    sm768Lossy('dialect_dropped', 'field', 'tiendas.fecha_apertura', '/datasets/0/fields/1/expression/nonportable_dialects/0', 'BIGQUERY'),
    sm768Lossy('dataset_metric_dropped', 'metric', 'tiendas::ventas_promedio', '/datasets/0/metrics/0'),
    sm768Lossy('hidden_dropped', 'field', 'vendedores.vendedor_id', '/datasets/1/fields/0/extended_metadata/hidden'),
    sm768Lossy('dialect_dropped', 'metric', 'ventas_por_tienda', '/metrics/0/expression/nonportable_dialects/0', 'BIGQUERY'),
    sm768Lossy('desired_direction_dropped', 'metric', 'ventas_por_tienda', '/metrics/0/extended_metadata/desired_direction'),
  ],
};
// OSL.9 (#1512): an import that takes data from concepts, said before the button (mock 17 of from-connection-to-answer).
const smImpactConcept = (name, reason, table, renamedTo) => ({ ontologyId: 'o-supply', ontologyName: 'Supplier management', name, displayName: name, reason, table, ...(renamedTo ? { renamedTo } : {}) });
const smImpact = (concepts, hidden = 0) => ({ concepts, verifiedQueries: 0, ontologiesToRebuild: [{ id: 'o-supply', name: 'Supplier management' }], hidden: { concepts: hidden, verifiedQueries: 0, ontologies: hidden ? 1 : 0 } });
const SM_IMPACT_DRY_RUN = {
  ...SM_IMPORT_DRY_RUN, warnings: [], fixedIssues: [], sources: { status: 'checked', checked: 2, missing: [], unchecked: [] },
  impact: smImpact([smImpactConcept('Contract', 'table_removed', 'contracts'), smImpactConcept('Payment', 'field_removed', 'payments')], 2),
};
const SM_VALIDATION = {
  stored: true, modelVersion: 7, validatedAt: ago(0),
  ossie: {
    specVersion: '0.1.1', valid: false, truncated: false,
    problems: [{ source: 'ossie', severity: 'error', pointer: '/semantic_model/0/metrics/2/expression/dialects/0/dialect', message: 'must be equal to one of the allowed values', element: { kind: 'metric', key: 'active_customers' } }],
  },
  knecta: {
    valid: true, problems: [], fixedIssues: [],
    warnings: [{ source: 'knecta', severity: 'warning', code: 'SOURCE_CHECK_INCONCLUSIVE', pointer: '/semantic_model/0/datasets/0/source', message: 'Dataset orders: the catalog of ANALYTICS.SALES could not be listed', element: { kind: 'dataset', key: 'orders' } }],
    sources: { status: 'inconclusive', checked: 0, missing: [], unchecked: [{ dataset: 'orders', source: 'ANALYTICS.SALES.ORDERS', pointer: '/semantic_model/0/datasets/0/source', reason: 'listing_failed' }] },
  },
};
/** Open the preview of a restore and wait until it is there. */
async function openRestore(p, name = 'Restore this one, version 44') {
  await p.getByRole('button', { name, exact: true }).click();
  await p.getByRole('dialog').getByRole('button', { name: 'Restore as version 49' }).waitFor();
  await p.waitForTimeout(500);
}
async function confirmRestore(p) {
  await p.getByRole('button', { name: 'Restore as version 49' }).click();
  await p.getByRole('dialog').waitFor({ state: 'detached' });
  await p.waitForTimeout(500);
}
const restoreShot = (name, over = {}) => ({
  name, path: '/semantic-models/m-1/history/elements/l-net', viewports: ['desktop', 'phone'], modes: ['light', 'dark'], tall: true, settle: 1200, respond: HISTORY.restoring(), action: (p) => openRestore(p), ...over,
});

/** #1176: a page of the business ontology's history. */
const historyShot = (name, over = {}) => ({
  name, path: '/ontologies/o-1?section=history', viewports: ['desktop', 'phone'], modes: ['dark'], tall: true, settle: 1200, respond: BUSINESS_HISTORY, ...over,
});
async function openConceptRestore(p) {
  await p.getByRole('button', { name: 'Restore this concept from version 111' }).click();
  await p.getByRole('button', { name: 'Restore as version 113' }).waitFor();
  await p.waitForTimeout(500);
}

/** Open a header action: a button from sm up, an item of the More menu on a phone. */
async function headerAction(p, vp, name) {
  // A phone has every action in "More", a wide screen the lesser ones
  if (vp === 'phone' || (await p.getByRole('button', { name, exact: true }).count()) === 0) {
    await p.getByRole('button', { name: 'More', exact: true }).click();
    await p.getByRole('menuitem', { name }).click();
  } else {
    // The header comes first: the steps to data on the page offer "Connect data" too.
    await p.getByRole('button', { name, exact: true }).first().click();
  }
}

/** An action of a graph toolbar, which a phone keeps in its menu. */
async function graphAction(p, vp, name) {
  if (vp === 'phone') {
    await p.getByRole('button', { name: 'More graph tools', exact: true }).click();
    await p.getByRole('menuitem', { name }).click();
  } else {
    await p.getByRole('button', { name, exact: true }).click();
  }
}

function smElements(q) {
  if (q.get('kind') === 'dataset' || q.get('kind') === 'field') return smDatasetElements(q);
  const all = [...SM_METRICS, ...SM_RELATIONSHIPS];
  let rows = q.get('kind') ? all.filter((m) => m.kind === q.get('kind')) : all;
  if (q.get('status')) rows = rows.filter((m) => m.reviewStatus === q.get('status'));
  if (q.get('check')) rows = rows.filter((m) => q.get('check').split(',').includes(m.checkStatus));
  if (q.get('origin')) rows = rows.filter((m) => q.get('origin').split(',').includes(m.origin));
  const term = (q.get('q') ?? '').toLowerCase();
  if (term) rows = rows.filter((m) => m.key.toLowerCase().includes(term) || (m.summary.question ?? '').toLowerCase().includes(term) || JSON.stringify(m.summary).toLowerCase().includes(term));
  const pageSize = Number(q.get('pageSize') ?? 50);
  return { items: rows.slice(0, pageSize), total: rows.length, page: 1, pageSize, totalPages: Math.max(1, Math.ceil(rows.length / pageSize)), modelVersion: 7 };
}
// SMQ.14: the run report (mock 4) of m-1's newest run, an older run, and a run that is still going.
const SM_PHASES = [
  ['profile_tables', 'partial', 0, 0, 0, 52, 61000], ['collect_evidence', 'partial', 0, 0, 0, 2, 3200], ['describe_datasets', 'done', 13, 150000, 30000, 0, 120000],
  ['discover_relationships', 'done', 0, 0, 0, 12, 4000], ['generate_relationships', 'done', 1, 20000, 3000, 0, 9000],
  ['prove_relationships', 'done', 0, 0, 0, 54, 15000], ['suggest_domains', 'done', 1, 4200, 900, 0, 5000], ['propose_metrics', 'done', 1, 25000, 4000, 0, 12000],
  ['check_metrics', 'done', 0, 0, 0, 23, 6000], ['assemble_model', 'done', 0, 0, 0, 0, 100], ['validate_model', 'done', 4, 17400, 1900, 0, 25000],
].map(([name, status, llmCalls, promptTokens, completionTokens, warehouseQueries, ms]) => ({ name, status, llmCalls, promptTokens, completionTokens, warehouseQueries, ms }));
const SM_REPORT = {
  version: 1, outcome: 'completed_with_warnings',
  datasets: { selected: 13, generated: 12, failed: [{ table: 'SALES.INVENTORY_SNAPSHOTS', reasonCode: 'timeout', message: 'Timed out' }] },
  relationships: { kept: 14, rejected: 3, proofEnabled: true, checks: { passed: 13, inconclusive: 1, failed: 3, notChecked: 0 } },
  metrics: { kept: 5, rejected: 5, proposed: 10, answer: 'proposed', items: [] },
  validation: { fatal: [], warnings: ['w1', 'w2'], autoFixes: [] }, review: { ran: true, findings: [] }, phases: SM_PHASES,
  // SMQ.19: how the domain suggestion of the run went (counts only)
  domains: { answer: 'suggested', suggested: 5, fromSchema: 4, fromAi: 1, unassignedDatasets: 3, droppedNames: 0 },
};
const smRun = (id, minutes, over = {}) => ({
  id, semanticModelId: 'm-1', connectionId: 'c-1', databaseName: 'ANALYTICS', selectedSchemas: ['SALES'],
  selectedTables: Array.from({ length: 13 }, (_, i) => `SALES.T${i}`), name: 'Sales and customers', instructions: 'Amounts are in US dollars.',
  status: 'completed', plan: null, progress: null, errorMessage: null, startedAt: ago(minutes), completedAt: ago(minutes - 4.2),
  createdAt: ago(minutes), updatedAt: ago(minutes - 4.2), report: SM_REPORT, promptTokens: 212400, completionTokens: 38900, llmCalls: 19, ...over,
});
// SMQ.16: a regeneration of the orders dataset, with its merge report (the `regeneration` block of the run report).
const SM_REGENERATION_RUN = smRun('r-2', 60 * 20, {
  instructions: 'Status codes follow the order lifecycle.', selectedTables: ['SALES.ORDERS'], promptTokens: 18400, completionTokens: 4100, llmCalls: 3,
  report: {
    ...SM_REPORT, outcome: 'completed_with_warnings',
    phases: SM_PHASES.map((ph) => (ph.status === 'partial' ? { ...ph, status: 'done' } : ph)),
    datasets: { selected: 1, generated: 1, failed: [] },
    relationships: { kept: 3, rejected: 0, proofEnabled: true, checks: { passed: 3, inconclusive: 0, failed: 0, notChecked: 0 } },
    metrics: { kept: 0, rejected: 0, answer: 'skipped', items: [] },
    regeneration: {
      semanticModelId: 'm-1', scope: 'datasets', datasets: ['orders'], tables: ['SALES.ORDERS'], includeMetrics: false, baseModelVersion: 6, modelVersion: 7,
      merge: { replaced: 6, unchanged: 9, added: 1, keptProtected: 2, proposals: 1, keptRejected: 1, noLongerGenerated: 0, columnMissing: 1, notRegenerated: 0, renamed: 0 },
      items: { added: ['field:orders.sales_channel'], proposals: ['field:orders.status'], columnMissing: ['field:orders.legacy_flag'], keptRejected: ['relationship:orders_to_promotions'] },
      renamed: [], outOfDateOntologies: [{ id: 'o-1', name: 'Sales knowledge graph' }],
    },
  },
});
const SM_RUNS = [smRun('r-1', 95), SM_REGENERATION_RUN, smRun('r-0', 60 * 26, { report: { ...SM_REPORT, outcome: 'completed', datasets: { selected: 12, generated: 12, failed: [] } } })];
// #822: the progress of a run as the API answers it. `counts` per step: [done, total]; the steps before `at` are done.
const RUN_STEPS = ['read_context', 'profile_tables', 'collect_evidence', 'describe_datasets', 'prove_relationships', 'cross_source_relationships', 'suggest_domains', 'check_metrics', 'verify_and_save'];
const runProgress = (at, percent, counts = {}, { across = false, ...over } = {}) => {
  const keys = RUN_STEPS.filter((key) => across || key !== 'cross_source_relationships');
  const index = keys.indexOf(at);
  const stoppedState = { failed: 'failed', cancelled: 'waiting', completed: 'done' }[over.status] ?? 'running';
  return {
    kind: 'generate', status: 'running', percent, stepIndex: index + 1, stepCount: keys.length,
    steps: keys.map((key, i) => ({ key, state: i < index ? 'done' : i === index ? stoppedState : 'waiting', done: counts[key]?.[0] ?? null, total: counts[key]?.[1] ?? null, errorCode: i === index ? (over.errorCode ?? null) : null })),
    startedAt: ago(12), finishedAt: null, updatedAt: ago(0), startedBy: { id: 'u-2', name: 'María López' }, errorCode: null, canCancel: !over.status, canRetry: false,
    failedTables: [], tokensUsed: { prompt: 64200, completion: 11800, total: 76000 }, ...over,
  };
};
/** A run without a model. */
const smRunOnly = (id, minutes, over) => smRun(id, minutes, { semanticModelId: null,
  sources: [{ key: null, connectionId: 'c-1', connectionName: 'Production warehouse', dbType: 'snowflake', databaseName: 'ANALYTICS' }], status: 'executing', completedAt: null, report: null, promptTokens: null, completionTokens: null, llmCalls: null, ...over });
const RUN_COUNTS = { read_context: [3, 3], profile_tables: [120, 120], collect_evidence: [214, 214], describe_datasets: [46, 120] };
const SM_LIVE_RUN = smRunOnly('r-live', 12, {
  name: 'Ventas y clientes', connectionId: 'c-1', selectedTables: Array.from({ length: 120 }, (_, i) => `SALES.T${i}`),
  progress: runProgress('describe_datasets', 31, RUN_COUNTS, { failedTables: ['SALES.RETURNS_2019', 'SALES.LEGACY_ORDERS'] }),
});
/** A regeneration of m-1, found again when its page opens. */
const SM_LIVE_REGENERATION = smRunOnly('r-regen', 3, {
  semanticModelId: 'm-1', selectedTables: ['SALES.ORDERS', 'SALES.CUSTOMERS'],
  progress: runProgress('prove_relationships', 62, { profile_tables: [2, 2], describe_datasets: [2, 2], prove_relationships: [5, 9] }, { kind: 'regenerate', startedAt: ago(3) }),
});
const SM_STOPPED_RUN = smRunOnly('r-stopped', 64, {
  name: 'Inventario', status: 'failed', completedAt: ago(41),
  progress: runProgress('prove_relationships', 58, { profile_tables: [120, 120], describe_datasets: [120, 120], prove_relationships: [14, 61] }, { status: 'failed', errorCode: 'interrupted', startedAt: ago(64), finishedAt: ago(41) }),
});
/** #1370: the AI provider refused the key, so no table was described. */
const SM_KEY_TABLES = ['SALES.ORDERS', 'SALES.CUSTOMERS', 'SALES.PRODUCTS'];
const SM_KEY_REFUSED_RUN = smRunOnly('r-key', 9, {
  name: 'Pedidos y clientes', status: 'failed', selectedTables: SM_KEY_TABLES, completedAt: ago(8), updatedAt: ago(8),
  progress: runProgress('describe_datasets', 24, { profile_tables: [3, 3], collect_evidence: [18, 18], describe_datasets: [3, 3] }, { status: 'failed', errorCode: 'llm_key_refused', startedAt: ago(9), finishedAt: ago(8), failedTables: SM_KEY_TABLES, tokensUsed: null }),
  report: {
    ...SM_REPORT, outcome: 'failed', phases: [{ ...SM_PHASES[0], name: 'read_context', warehouseQueries: 0 }, ...SM_PHASES.slice(0, 3)].map((ph, i) => ({ ...ph, status: i === 3 ? 'failed' : 'done', llmCalls: i === 3 ? 3 : 0, promptTokens: 0, completionTokens: 0 })), domains: undefined,
    datasets: { selected: 3, generated: 0, failed: SM_KEY_TABLES.map((table) => ({ table, reasonCode: 'llm_key_refused', message: 'The AI provider refused the key' })) },
    relationships: { kept: 0, rejected: 0, proofEnabled: true }, metrics: { kept: 0, rejected: 0, answer: 'skipped', items: [] },
    validation: { fatal: [], warnings: [], autoFixes: [] }, review: { ran: false, findings: [] },
  },
});
/** The model page finds the live regeneration; `show` opens its view. */
const regenerationShot = (name, { mock, action }) => ({
  name, path: '/semantic-models/m-1', viewports: ['desktop', 'phone'], modes: ['light', 'dark'], settle: 1500, mock, action,
  respond: (method, path) => (method === 'GET' && /\/semantic-models\/m-1\/runs$/.test(path.split('?')[0]) ? [SM_LIVE_REGENERATION, ...SM_RUNS] : undefined),
});
const seeRegeneration = async (p) => { await p.getByRole('button', { name: 'See progress' }).click(); await p.getByRole('dialog').getByRole('button', { name: 'Stop the run' }).waitFor(); await p.waitForTimeout(600); };
const REGENERATION = /\/semantic-models\/runs\/r-regen$/;
const SM_REGENERATION_ENDS = {
  done: { ...SM_LIVE_REGENERATION, status: 'completed', completedAt: ago(0), report: SM_REGENERATION_RUN.report, progress: runProgress('verify_and_save', 100, { profile_tables: [2, 2], describe_datasets: [2, 2], prove_relationships: [9, 9] }, { kind: 'regenerate', status: 'completed', startedAt: ago(3), finishedAt: ago(0) }) },
  stopped: { ...SM_LIVE_REGENERATION, status: 'failed', completedAt: ago(0), progress: runProgress('prove_relationships', 62, { profile_tables: [2, 2], describe_datasets: [2, 2], prove_relationships: [5, 9] }, { kind: 'regenerate', status: 'failed', errorCode: 'interrupted', startedAt: ago(3), finishedAt: ago(0) }) },
};
const SM_ALL_RUNS = [SM_LIVE_RUN, SM_LIVE_REGENERATION, SM_STOPPED_RUN, ...SM_RUNS];
/** The answers of the run lists: the live ones only (`?status=executing`), or all. */
const smRunList = (runs, q) => { const found = runs.filter((r) => !q.get('status') || r.status === q.get('status')); return { items: found, total: found.length, page: 1, pageSize: 20, totalPages: 1 }; };
// #641: the catalog of the wizard: six connections, their databases and schemas, and the tables of a few of them.
// One (#896) has a saved database and its login reads more. The step "Tables" (#1343) adds a warehouse with 196 databases.
const catConnection = (id, name, dbType, databaseName, extra = {}) => ({ id, name, dbType, kind: dbType === 's3' ? 'files' : 'warehouse', databaseName, capabilities: { discovery: true }, lastTestedAt: ago(42), ...extra });
const CAT_CONNECTIONS = [
  catConnection('w-1', 'Ventas Warehouse', 'snowflake', null),
  catConnection('w-2', 'Operaciones', 'postgresql', null),
  catConnection('w-3', 'Lago de datos', 's3', 'ventas-raw'),
  catConnection('w-4', 'Finanzas', 'sqlserver', null),
  catConnection('w-5', 'Lakehouse', 'databricks', null, { capabilities: { discovery: false } }),
  catConnection('w-6', 'Servidor Central', 'postgresql', 'produccion'),
];
// #1349: the query history of a connection. By default as a new deployment has it: switched off for everyone.
const queryHistory = (over = {}) => ({ supported: true, access: 'yes', windowDays: 365, available: true, enabled: false, days: 90, excludeLogins: [], grantSql: null, summary: null, ...over });
const QUERY_HISTORY_OFF = queryHistory({ available: false, access: 'not_supported', windowDays: null });
const QUERY_HISTORY_NONE = queryHistory({ supported: false, access: 'not_supported', windowDays: null });
// As `historyGrant` of apps/api/src/connections/drivers/snowflake-query-history.ts writes it
const QUERY_HISTORY_GRANT = 'USE ROLE ACCOUNTADMIN;\nGRANT DATABASE ROLE SNOWFLAKE.GOVERNANCE_VIEWER TO ROLE KNECTA_READER;';
const QUERY_HISTORY_ON = queryHistory({ enabled: true, summary: { queries: 48_200, people: 37, days: 90 } });
const QUERY_HISTORY_ASK = queryHistory({ access: 'needs_permission', windowDays: null, grantSql: QUERY_HISTORY_GRANT });
/** The cards of mock 03: w-1 can be read, w-2 and w-6 are of a type without it, w-3 holds files, w-8 lacks the permission. */
const wizardHistories = (over = {}) => {
  const histories = { 'w-1': QUERY_HISTORY_ON, 'w-8': QUERY_HISTORY_ASK, ...over };
  return (method, path) => {
    if (/\/catalog\/connections$/.test(path)) return ['w-1', 'w-2', 'w-3'].map((id) => CAT_CONNECTIONS.find((c) => c.id === id)).concat(catConnection('w-8', 'Tesorería', 'snowflake', 'FINANZAS'));
    if (method === 'POST' && /\/context\/files$/.test(path)) return { fileId: 'cf-20', jobId: 'cj-20', progress: null };
    if (/\/context\/files\/cf-20$/.test(path)) return { fileId: 'cf-20', jobId: 'cj-20', staged: false, kind: 'sql', fileName: 'reporte_de_compras.sql', mime: 'application/sql', bytes: 6200, pages: null, pagesRead: null, pagesWithoutText: null, chars: 6100, words: 740, readStatus: 'read', readCode: null, progress: null };
    const [, id] = /\/connections\/([^/]+)\/query-history$/.exec(path) ?? [];
    return id && method === 'GET' ? (histories[id] ?? QUERY_HISTORY_NONE) : undefined;
  };
};
const CAT_ALL = [...CAT_CONNECTIONS, catConnection(LARGE_CONNECTION.id, LARGE_CONNECTION.name, LARGE_CONNECTION.dbType, null)];
const catOf = (id) => CAT_ALL.find((c) => c.id === id);
const CAT_TREE = {
  'w-7': LARGE_TREE,
  'w-1': { ANALYTICS: { FINANCE: 61, MARKETING: 313, SALES: 38 }, RAW: { LANDING: 655 } },
  'w-2': { crm: { public: 88 }, erp: { audit: 52, public: 143 }, reporting: { public: 41 } },
  'w-3': { 'ventas-raw': { _root: 4, pedidos: 9 } },
  'w-4': { gl: { dbo: 197 } },
  'w-6': {
    ...Object.fromEntries(['analitica', 'catalogo', 'clientes', 'compras', 'facturacion', 'inventario', 'logistica', 'mantenimiento', 'nomina', 'produccion', 'reportes', 'seguridad'].map((name) => [name, { public: 12 }])),
    produccion: { public: 2 },
    ventas: { comercial: 9, finanzas: 12, public: 3 },
  },
};
const catTable = (connectionId, database, schema, name, type, rowCountEstimate, columnCount, comment) => ({
  connectionId, connectionName: catOf(connectionId).name, dbType: catOf(connectionId).dbType,
  database, schema, name, type, ...(rowCountEstimate === null ? {} : { rowCountEstimate }), ...(columnCount === null ? {} : { columnCount }), ...(comment ? { comment } : {}),
});
const CAT_TABLES = [
  catTable('w-1', 'ANALYTICS', 'SALES', 'ORDERS', 'table', 1_204_331, 24, 'One row per confirmed order, web and stores'),
  catTable('w-1', 'ANALYTICS', 'SALES', 'ORDER_LINES', 'table', 4_871_002, 18, 'Products and quantities of each order'),
  catTable('w-1', 'ANALYTICS', 'SALES', 'ORDER_RETURNS', 'table', 81_220, 12, 'Returned lines with the reason and the refund'),
  catTable('w-1', 'ANALYTICS', 'SALES', 'V_ORDER_SUMMARY', 'view', null, 15, 'Orders with customer, store and totals'),
  catTable('w-2', 'erp', 'public', 'order_status_history', 'table', 2_140_880, 7),
  catTable('w-2', 'erp', 'public', 'purchase_orders', 'table', 312_440, 31, 'Orders placed with suppliers'),
  catTable('w-3', 'ventas-raw', 'pedidos', 'orders_2025', 'files', null, 22),
  ...[['clientes', 9_420, 14, 'Una fila por cliente'], ['clientes_contactos', 15_310, 7], ['devoluciones', 2_204, 9], ['pedidos', 184_220, 16, 'Pedidos confirmados de tiendas y web'],
    ['pedidos_detalle', 702_118, 8, 'Productos y cantidades de cada pedido'], ['productos', 3_420, 21], ['promociones', 310, 11], ['vendedores', 86, 6]]
    .map(([name, rows, cols, comment]) => catTable('w-6', 'ventas', 'comercial', name, 'table', rows, cols, comment)),
  catTable('w-6', 'ventas', 'comercial', 'v_resumen_pedidos', 'view', null, 12, 'Pedidos con cliente, vendedor y total'),
  catTable('w-6', 'ventas', 'finanzas', 'facturas_pedido', 'table', 180_455, 13),
  catTable('w-6', 'ventas', 'public', 'pedidos_historico', 'table', 1_930_004, 15),
  catTable('w-6', 'produccion', 'public', 'ordenes_produccion', 'table', 48_210, 19),
  ...['CUSTOMERS', 'CUSTOMER_SEGMENTS', 'PRODUCTS', 'PROMOTIONS', 'REGIONS', 'STORES'].map((name, i) => catTable('w-1', 'ANALYTICS', 'SALES', name, 'table', [92_410, 12, 3_420, 310, 9, 214][i], [28, 6, 21, 11, 5, 14][i])),
  ...LARGE_TABLES.map(([database, schema, name, type]) => catTable('w-7', database, schema, name, type, null, 14)),
];
const CAT_COLUMNS = [['ORDER_ID', 'NUMBER(38,0)', 'Order number', true], ['CUSTOMER_ID', 'NUMBER(38,0)', 'Customer who placed the order'], ['STORE_ID', 'NUMBER(38,0)', null], ['ORDERED_AT', 'TIMESTAMP_NTZ', 'When the order was confirmed'], ['STATUS', 'VARCHAR(20)', 'Confirmed, shipped, delivered or cancelled'], ['TOTAL_AMOUNT', 'NUMBER(14,2)', 'Total with tax, in US dollars']]
  .map(([name, nativeType, comment, isPrimaryKey = false], i) => ({ name, dataType: nativeType, nativeType, isNullable: i > 1, isPrimaryKey, ...(comment ? { comment } : {}) }));
/** The tables a filter means: `q` is text in the table's, schema's or database's name; without a database only Snowflake is searched in all. */
const searchesAll = (id) => catOf(id).dbType === 'snowflake' || !catOf(id).databaseName;
function catalogMatches({ connectionIds, q = '', ...filter }) {
  const word = q.toLowerCase();
  return CAT_TABLES.filter((t) => connectionIds.includes(t.connectionId) && [t.name, t.schema, t.database].some((v) => v.toLowerCase().includes(word))
    && ['database', 'schema', 'type'].every((k) => !filter[k] || t[k] === filter[k])
    && (filter.database || searchesAll(t.connectionId) || t.database === catOf(t.connectionId).databaseName))
    .sort((a, b) => a.name.localeCompare(b.name));
}
/** One page of a list, as the API answers it. */
const pageOfList = (items, q, size) => {
  const at = Number(q.get('page') ?? 1);
  const pageSize = Number(q.get('pageSize') ?? size);
  return { items: items.slice((at - 1) * pageSize, at * pageSize), total: items.length, page: at, pageSize, totalPages: Math.ceil(items.length / pageSize) };
};
function catalogTables(q) {
  const connectionIds = q.getAll('connectionIds');
  const found = pageOfList(catalogMatches({ ...Object.fromEntries(q), connectionIds }), q, 50);
  return {
    ...found, totalIsExact: true, hasMore: found.page < found.totalPages, partial: [],
    scope: connectionIds.map((id) => ({ connectionId: id, searched: q.get('database') ? 'database' : searchesAll(id) ? 'account' : 'saved_database' })),
  };
}
function catalogTree(id, q) {
  const tree = CAT_TREE[id] ?? {};
  const database = q.get('database');
  const named = (names) => names.filter((name) => name.toLowerCase().includes((q.get('q') ?? '').toLowerCase())).sort();
  if (database) return pageOfList(named(Object.keys(tree[database] ?? {})).map((name) => ({ name, tableCount: tree[database][name] })), q, 50);
  const saved = catOf(id)?.databaseName;
  return { ...pageOfList(named(Object.keys(tree)).map((name) => (name === saved ? { name, default: true } : { name })), q, 50), listing: { status: 'complete' } };
}
/** The columns of a table: those of the Spanish tables of Servidor Central, else the sales orders'. */
const CAT_COLUMNS_ES = [['id', 'bigint', 'Numero del pedido', true], ['cliente_id', 'bigint', 'Cliente que hizo el pedido'], ['vendedor_id', 'integer', null], ['fecha', 'timestamp', 'Cuando se confirmo el pedido'], ['estado', 'varchar(20)', 'Confirmado, enviado, entregado o anulado'], ['total', 'numeric(14,2)', 'Total con impuestos, en dolares']]
  .map(([name, nativeType, comment, isPrimaryKey = false], i) => ({ name, dataType: nativeType, nativeType, isNullable: i > 1, isPrimaryKey, ...(comment ? { comment } : {}) }));
const catalogColumns = (q) => (q.get('connectionId') === 'w-6' ? CAT_COLUMNS_ES : CAT_COLUMNS);
// The live log of a run: the collapsed Activity section under its card.
const RUN_STREAM_EVENTS = [
  { type: 'run_start' },
  { type: 'step_start', step: 'profile_tables', label: 'Profiling Tables' },
  { type: 'progress', currentTable: 3, totalTables: 3, tableName: 'SALES.ORDERS', phase: 'discover', percentComplete: 20 },
  { type: 'table_complete', tableName: 'SALES.ORDERS', tableIndex: 0, totalTables: 3, datasetName: 'orders' },
  { type: 'progress', currentTable: 3, totalTables: 3, tableName: 'SALES.ORDER_LINES', phase: 'discover', percentComplete: 20 },
  { type: 'table_complete', tableName: 'SALES.ORDER_LINES', tableIndex: 1, totalTables: 3, datasetName: 'order_lines' },
  { type: 'progress', currentTable: 3, totalTables: 3, tableName: 'SALES.ORDER_RETURNS', phase: 'discover', percentComplete: 20 },
  { type: 'table_complete', tableName: 'SALES.ORDER_RETURNS', tableIndex: 2, totalTables: 3, datasetName: 'order_returns' },
  { type: 'step_end', step: 'profile_tables' },
  { type: 'step_start', step: 'describe_datasets', label: 'Describing Datasets' },
  { type: 'progress', currentTable: 1, totalTables: 3, tableName: 'SALES.ORDERS', phase: 'generate', percentComplete: 45 },
  { type: 'token_update', tokensUsed: { prompt: 18400, completion: 3100, total: 21500 } },
];

// #646: a run and a model over two connections (docs/ux/mocks/semantic-model-connections/03-generate-running.png).
const SM646_SOURCES = [
  { key: 'ventas', connectionId: 'w-1', connectionName: 'Ventas Warehouse', dbType: 'snowflake', databaseName: 'ANALYTICS' },
  { key: 'operaciones', connectionId: 'w-2', connectionName: 'Operaciones', dbType: 'postgresql', databaseName: 'erp' },
];
const SM646_SELECTION = [
  ...['ORDERS', 'ORDER_LINES', 'ORDER_RETURNS', 'CUSTOMERS', 'CUSTOMER_SEGMENTS', 'PRODUCTS', 'REGIONS', 'STORES'].map((table) => ({ connectionId: 'w-1', database: 'ANALYTICS', schema: 'SALES', table })),
  ...['purchase_orders', 'warehouses', 'order_status_history'].map((table) => ({ connectionId: 'w-2', database: 'erp', schema: 'public', table })),
];
const sm646Pair = (crossSource, outcome, from, fromColumn, to, toColumn, over = {}) => ({ fromDataset: from, fromColumns: [fromColumn], toDataset: to, toColumns: [toColumn], crossSource, outcome, engine: crossSource ? 'duckdb' : 'warehouse', ...over });
const SM646_REFUSED = sm646Pair(true, 'failed', 'purchase_orders', 'customer_ref', 'customers', 'customer_key', { reasonCode: 'low_containment', sampledKeys: 5000, matchedKeys: 20, matchRate: 0.004 });
const SM646_FOUND = [
  sm646Pair(false, 'passed', 'order_lines', 'order_id', 'orders', 'order_id', { matchRate: 1 }),
  sm646Pair(false, 'passed', 'order_lines', 'product_sku', 'products', 'product_sku', { matchRate: 0.998 }),
  sm646Pair(false, 'passed', 'orders', 'customer_key', 'customers', 'customer_key', { matchRate: 1 }),
  sm646Pair(false, 'passed', 'purchase_orders', 'warehouse_id', 'warehouses', 'warehouse_id', { matchRate: 0.996 }),
  sm646Pair(false, 'passed', 'order_returns', 'order_id', 'orders', 'order_id', { matchRate: 1 }),
  sm646Pair(false, 'passed', 'orders', 'store_id', 'stores', 'store_id', { matchRate: 1 }),
  sm646Pair(false, 'passed', 'stores', 'region_id', 'regions', 'region_id', { matchRate: 1 }),
  sm646Pair(true, 'passed', 'purchase_orders', 'item_code', 'products', 'product_sku', { sampledKeys: 5000, matchedKeys: 4935, matchRate: 0.987 }),
  sm646Pair(true, 'passed', 'purchase_orders', 'store_code', 'stores', 'store_code', { sampledKeys: 214, matchedKeys: 214, matchRate: 1 }),
  SM646_REFUSED,
];
const sm646Run = (over = {}) => smRun('r-646', 4, {
  connectionId: 'w-1', databaseName: 'ANALYTICS', selectedTables: SM646_SELECTION.map((t) => `${t.schema}.${t.table}`), selection: SM646_SELECTION, sources: SM646_SOURCES,
  contextSummary: { parts: 3, files: 2, characters: 328_400 }, contextParts: null, instructions: null, name: 'Ventas y operaciones', createdByUserId: me.id, ...over,
});
const SM646_LIVE = {
  status: 'executing', report: null, completedAt: null, semanticModelId: null,
  progress: runProgress('cross_source_relationships', 72, { read_context: [5, 6], profile_tables: [11, 11], collect_evidence: [48, 48], describe_datasets: [11, 11], prove_relationships: [7, 7], cross_source_relationships: [3, 4] }, { across: true, startedAt: ago(4), tokensUsed: { prompt: 902_000, completion: 34_100, total: 936_100 }, relationships: SM646_FOUND }),
};
// #1347: what the run learned from views and a SQL file
const sm1347Source = (over) => ({ sourceKind: 'view', sourceKey: null, partId: null, status: 'read', code: null, read: 0, parsed: 0, failed: {}, claims: {}, claimsLeftOut: 0, unreadable: 0, leftOut: 0, databasesFailed: 0, durationMs: 1200, ...over });
const SM1347_EVIDENCE = {
  statementsRead: 48, statementsParsed: 43, claims: { table_use: 11, join: 9, filter: 14, grouping: 8, expression: 12 },
  sources: [
    sm1347Source({ sourceKey: 'ventas', read: 26, parsed: 24, failed: { no_known_table: 2 } }),
    sm1347Source({ sourceKey: 'operaciones', status: 'partial', code: 'permission_denied', read: 6, parsed: 6, unreadable: 2 }),
    sm1347Source({ sourceKind: 'sql_file', partId: 'part-sql', read: 16, parsed: 13, failed: { parse_failed: 1, not_a_query: 2 } }),
  ],
};
const SM1347_SUMMARY = { semanticModelId: 'm-1', claims: SM1347_EVIDENCE.claims, sources: [{ sourceKind: 'sql_file', partId: 'part-sql', title: 'consultas_de_compras.sql' }] };
// #1349: the same run with query history: read on one connection, not on the other
const SM1349_EVIDENCE = {
  statementsRead: 48_248, statementsParsed: 41_953, claims: { table_use: 11, join: 14, filter: 22, grouping: 17, expression: 19 },
  sources: [
    sm1347Source({ sourceKind: 'query_history', sourceKey: 'ventas', read: 48_200, parsed: 41_910, failed: { no_known_table: 6_112, parse_failed: 178 }, claimsLeftOut: 40, people: 37, since: ago(60 * 24 * 90), until: ago(95) }),
    sm1347Source({ sourceKind: 'query_history', sourceKey: 'operaciones', status: 'skipped', code: 'not_supported' }),
    ...SM1347_EVIDENCE.sources,
  ],
};
// #1339: a large context, read in parts; one file is a scan. The names of the files: `contextFilesRespond`.
const SM1339_CONTEXT = {
  mode: 'selected', estimatedTokens: 214_600, windowTokens: 200_000, notes: { parts: 1 },
  files: { total: 5, read: 4, notRead: [{ partId: 'cp-5', code: 'NO_TEXT' }] },
  sections: { total: 412, general: 38, targeted: 374 },
  steps: [
    { step: 'describe_datasets', calls: 11, sent: 352, heldBack: 12 },
    { step: 'prove_relationships', calls: 1, sent: 118, heldBack: 0 },
    { step: 'cross_source_relationships', calls: 1, sent: 96, heldBack: 0 },
    { step: 'check_metrics', calls: 1, sent: 131, heldBack: 3 },
    { step: 'verify_and_save', calls: 2, sent: 140, heldBack: 0 },
  ],
  notInRun: { sections: 10, partIds: ['cp-3'] },
};
const SM646_REPORT = {
  ...SM_REPORT,
  datasets: { selected: 11, generated: 10, failed: [{ table: 'public.order_status_history', sourceKey: 'operaciones', reasonCode: 'timeout', message: 'Timed out' }] },
  relationships: {
    kept: 9, rejected: 2, proofEnabled: true, checks: { passed: 6, inconclusive: 0, failed: 1, notChecked: 0 },
    crossSource: {
      candidates: 4, fromCode: 2, fromContext: 1, modelProposed: 1, dropped: 0, overLimit: 0, selectionFailed: false,
      excluded: [{ fromDataset: 'purchase_orders', fromColumns: ['tax_id'], toDataset: 'customers', toColumns: ['customer_key'], reasonCode: 'excluded_by_context' }],
      rejected: [SM646_REFUSED], checks: { passed: 2, inconclusive: 1, failed: 1, notChecked: 0 }, reasons: { low_containment: 1, dense_integer_keys: 1 },
    },
  },
  metrics: { ...SM_REPORT.metrics, notChecked: 2 },
  evidence: SM1347_EVIDENCE,
  context: SM1339_CONTEXT,
  sources: [{ sourceKey: 'ventas', tables: 8, failedTables: 0, durationMs: 84_000 }, { sourceKey: 'operaciones', tables: 3, failedTables: 1, durationMs: 131_000 }],
  phases: SM_PHASES.flatMap((ph) => (ph.name === 'profile_tables' ? [{ ...ph, name: 'read_context', status: 'partial', llmCalls: 0, warehouseQueries: 0 }, ph] : ph.name === 'prove_relationships' ? [ph, { ...ph, name: 'cross_source_relationships', llmCalls: 1, warehouseQueries: 9 }] : [ph])),
};
/** The datasets of m-1 that Operaciones holds; the others are of Ventas Warehouse. */
const SM646_OPS = ['purchase_orders', 'warehouses'];
const SM646_ROWS = [...SM12_DATASET_ROWS, ...SM646_OPS.map((name, i) => smRow(`ds-ops-${i}`, 'dataset', name, name, name, { counts: { total: 6 + i, needs_review: 2 - i, accepted: 4 + 2 * i, rejected: 0 } }))];
const sm646Evidence = (matchedKeys, sampledKeys, over = {}) => ({
  kind: 'cross_source', engine: 'duckdb', sampleLimit: 5000, sampledKeys, matchedKeys, matchRate: matchedKeys / sampledKeys, coercions: ['text_cast', 'trim'],
  uniqueness: { status: 'unique', keyRows: 3420, keyDistinct: 3420 }, decoys: { status: 'passed', count: 3, bestContainment: 0.02, requiredMargin: 0.2, denseLeftOut: 1 }, denseIntegers: { status: 'not_dense' }, ...over,
});
const SM646_ACROSS = [
  { ...smRel('sx-1', 'purchase_orders', ['item_code'], 'products', ['product_sku'], 'model_suggested', { note: 'The generation context says both are the same item code.' }), evidence: sm646Evidence(4935, 5000) },
  { ...smRel('sx-2', 'purchase_orders', ['store_code'], 'stores', ['code'], 'inferred'), evidence: sm646Evidence(214, 214) },
  { ...smRel('sx-3', 'purchase_orders', ['customer_ref'], 'customers', ['customer_key'], 'inferred', { check: 'failed', reason: 'low_containment', review: 'rejected' }), evidence: sm646Evidence(20, 5000, { decoys: { status: 'not_run' } }) },
];
const sm646Page = (items, q) => ({ items, total: items.length, page: 1, pageSize: Number(q.get('pageSize') ?? 50), totalPages: 1, modelVersion: 7 });
const sm646Respond = (method, path) => {
  const { pathname: p, searchParams: q } = new URL(path, 'http://x');
  if (method !== 'GET') return undefined;
  if (/\/semantic-models\/m-1$/.test(p)) {
    const model = structuredClone(smModel(models[0]));
    const def = model.model.semantic_model[0];
    for (const d of def.datasets) {
      const known = JSON.parse(d.custom_extensions?.[0]?.data ?? '{"knecta":{}}').knecta;
      d.source = d.source.replace(/^retail\.public\./, 'ANALYTICS.SALES.');
      d.custom_extensions = smExt({ ...known, source_key: 'ventas' });
    }
    def.datasets.push(...SM646_OPS.map((name) => ({ name, source: `erp.public.${name}`, primary_key: ['id'], fields: [], custom_extensions: smExt({ source_key: 'operaciones', domain: 'Purchasing' }) })));
    return { ...model, sources: SM646_SOURCES, connection: { name: 'Ventas Warehouse', dbType: 'snowflake' }, failedTables: SM646_REPORT.datasets.failed, lastRun: { id: 'r-646', outcome: 'completed_with_warnings', failedTables: SM646_REPORT.datasets.failed } };
  }
  if (/\/semantic-models\/m-1\/elements$/.test(p)) {
    const word = (q.get('q') ?? '').toLowerCase();
    if (q.get('kind') === 'dataset') return sm646Page(SM646_ROWS.filter((r) => (!q.get('dataset') || r.key === q.get('dataset')) && r.key.includes(word)), q);
    if (q.get('kind') === 'relationship' && !q.get('origin') && !q.get('check')) return sm646Page([...SM646_ACROSS, ...SM_RELATIONSHIPS], q);
  }
  if (/\/semantic-models\/m-1\/evidence\/summary$/.test(p)) return SM1347_SUMMARY;
  if (/\/semantic-models\/m-1\/context$/.test(p)) return contextFilesRespond(method, path);
  if (/\/semantic-models\/m-1\/runs$/.test(p)) return [sm646Run({ report: SM646_REPORT, startedAt: ago(95), createdAt: ago(95), completedAt: ago(89), updatedAt: ago(89) })];
  if (/\/semantic-models\/runs$/.test(p)) return smRunList([sm646Run(SM646_LIVE), ...SM_ALL_RUNS.slice(2)], q);
  if (/\/semantic-models\/runs\/(r-646|r-new)$/.test(p)) return sm646Run({
    ...SM646_LIVE, promptTokens: null, completionTokens: null, llmCalls: null,
  });
  return undefined;
};

const sm1349Respond = (method, path, data) => {
  if (method === 'GET' && /\/semantic-models\/m-1\/runs(\?|$)/.test(path)) return [sm646Run({ report: { ...SM646_REPORT, evidence: SM1349_EVIDENCE }, startedAt: ago(95), createdAt: ago(95), completedAt: ago(89), updatedAt: ago(89) })];
  return sm646Respond(method, path, data);
};

// #1223: the edit form, and a save answered with the next version and one ontology to rebuild
const sm1223Respond = (method, path, data) => {
  if (method !== 'PATCH' || !/\/semantic-models\/m-1$/.test(path)) return sm646Respond(method, path);
  return { ...sm646Respond('GET', path), model: JSON.parse(data).model, modelVersion: 8, ontologiesOutOfDate: [{ id: 'o-1', name: 'Sales knowledge graph', builtFromVersion: 7 }] };
};
const sm1223Edit = async (p) => {
  await p.getByRole('button', { name: 'Edit instructions for AI' }).click();
  await p.getByRole('textbox', { name: 'Instructions' }).waitFor();
  await p.waitForTimeout(500);
};
const sm1223Save = async (p) => {
  await sm1223Edit(p);
  await p.getByRole('textbox', { name: 'Instructions' }).fill(`${SM1223_CONTEXT.instructions} Weeks start on Monday.`);
  await p.getByRole('button', { name: 'Save', exact: true }).click();
  await p.getByText('Ontology "Sales knowledge graph" is out of date').waitFor();
  await p.waitForTimeout(500);
};

// #650: the models list, with one connection, two and four.
const SM650_MODELS = [
  { ...model('m-1', 'Ventas y operaciones', 'ready', { id: 'w-1', name: 'Ventas Warehouse', dbType: 'snowflake', databaseName: 'ANALYTICS' }, 11, 126, 9, 18, 90), sources: SM646_SOURCES },
  {
    ...model('m-2', 'Cadena de suministro', 'ready', { id: 'w-2', name: 'Operaciones', dbType: 'postgresql', databaseName: 'erp' }, 24, 301, 31, 22, 60 * 7),
    sources: [SM646_SOURCES[1], SM646_SOURCES[0], SM647_SOURCES[2], { key: 'archivo', connectionId: 'w-3', connectionName: 'Archivo S3', dbType: 's3', databaseName: null }],
  },
  models[1], models[2],
];
const sm650Respond = (method, path) => (method === 'GET' && /\/semantic-models$/.test(new URL(path, 'http://x').pathname) ? page(SM650_MODELS) : undefined);

const smModel = (m) => (m.id === 'm-1'
  ? { ...m, model: SM_DOCUMENT, modelVersion: 7, specVersion: '0.1.1', specValid: true, specProblems: [], lastRun: { id: 'r-1', outcome: 'completed_with_warnings', failedTables: [{ table: 'ANALYTICS.SALES.RETURNS_ARCHIVE', reasonCode: 'timeout', message: 'Timed out' }, { table: 'SALES.INVENTORY_SNAPSHOTS', reasonCode: 'timeout', message: 'Timed out' }] }, failedTables: [{ table: 'ANALYTICS.SALES.RETURNS_ARCHIVE', reasonCode: 'timeout', message: 'Timed out', runId: 'r-1' }, { table: 'SALES.INVENTORY_SNAPSHOTS', reasonCode: 'timeout', message: 'Timed out', runId: 'r-1' }] }
  : m);

// #1509: the path of the data of o-1 (model m-1, two connections) and the ontologies on that model.
const FLOW_SOURCES = [
  { key: 'shop', connectionId: 'c-1', connectionName: 'Production warehouse', dbType: 'snowflake', databaseName: 'ANALYTICS' },
  { key: 'crm', connectionId: 'c-2', connectionName: 'Operations Postgres', dbType: 'postgresql', databaseName: 'operations' },
];
const DATA_LINK = {
  semanticModel: { id: 'm-1', name: 'Sales and customers', version: 7, canEdit: true },
  graph: 'current',
  sources: FLOW_SOURCES.map(({ connectionId, ...source }) => source),
  tables: ['customers', 'crm_accounts', 'orders', 'order_items', 'products', 'returns', 'territories', 'sales_reps'].map((name, i) => ({ name, kind: 'table', sourceKey: name === 'crm_accounts' ? 'crm' : 'shop', fieldCount: 14 - i, inGraph: true })),
  notInGraph: 0,
  truncated: false,
};
const onModel = (id, name, graph, withData) => ({ id, name, status: 'ready', graph, canEdit: true, dataAgentEnabled: true, concepts: { total: 9, withData } });
const MODEL_ONTOLOGIES = {
  items: [onModel('o-1', 'Sales knowledge graph', 'out_of_date', 8), onModel('o-2', 'Customer service', 'current', 5)],
  hidden: 1,
  tables: [['customers', 'Customer'], ['orders', 'Order'], ['products', 'Product'], ['returns', 'Return']].map(([dataset, name]) => ({ dataset, concepts: [{ ontologyId: 'o-1', name, displayName: name }] })),
};

// #1173: the change history of the model m-1
const HISTORY = historyFixtures({ ago, me, model: () => smModel(models[0]) });
const BUSINESS_HISTORY = businessHistoryFixtures({ ago, me });

// #624: the relationship editor (mocks 05 and 06, docs/ux/mocks/semantic-model-authoring). A document with the fields of
// four datasets, a check result per shot and three AI candidates.
const SMA6_FIELD = (name) => ({ name, expression: { dialects: [{ dialect: 'ANSI_SQL', expression: name }] } });
const SMA6_MODEL = { version: '0.1.1', semantic_model: [{ name: 'sales', relationships: [], metrics: [], datasets: Object.entries({
  orders: ['order_id', 'customer_id', 'store_code', 'ordered_at', 'status', 'total_amount'],
  order_items: ['order_item_id', 'order_id', 'product_id', 'quantity', 'unit_price'],
  products: ['product_id', 'product_name', 'category_code'],
  returns: ['return_id', 'order_id', 'order_item_id', 'product_id', 'returned_at', 'reason_code', 'refund_amount'],
}).map(([name, fields]) => ({ name, source: `retail.public.${name}`, fields: fields.map(SMA6_FIELD) })) }] };
const SMA6_CHECK = (status, reasonCode, { distinct, matched, rows, orphans }) => ({
  valid: true, problems: [], documentProblems: [],
  warnings: status === 'passed' && orphans > 0 ? [{ code: 'rows_without_match', message: `${orphans.toLocaleString('en-US')} rows without a match`, count: orphans }] : [],
  check: { status, reasonCode, evidence: {
    uniqueness: { status: 'unique', keyRows: 55_640, keyDistinct: 55_640 }, probe: { status: 'hit', castToText: false },
    containment: { ratio: matched / distinct, fromRows: rows, fromDistinct: distinct, matchedDistinct: matched }, orphanRows: orphans,
    decoys: { status: status === 'passed' ? 'passed' : 'not_run', count: 2, bestContainment: 0.03, requiredMargin: 0.2 }, denseIntegers: { status: 'not_applicable' },
  } },
});
const SMA6_PASSED = SMA6_CHECK('passed', null, { distinct: 17_036, matched: 17_036, rows: 17_410, orphans: 0 });
const SMA6_WARNING = SMA6_CHECK('passed', null, { distinct: 17_036, matched: 16_201, rows: 17_410, orphans: 1_204 });
const SMA6_FAILED = SMA6_CHECK('failed', 'low_containment', { distinct: 9_120, matched: 2_827, rows: 17_300, orphans: 11_930 });
const SMA6_DRAFT = (to, column, reason) => ({ reason, fragment: {
  name: `returns_to_${to}`, from: 'returns', to, from_columns: [column], to_columns: [column],
  custom_extensions: [{ vendor_name: 'COMMON', data: JSON.stringify({ knecta: { source: 'model_suggested', cardinality: 'many_to_one' } }) }],
} });
const SMA6_CANDIDATES = {
  drafts: [
    SMA6_DRAFT('orders', 'order_id', 'Same column name, and order_id is the primary key of orders.'),
    SMA6_DRAFT('order_items', 'order_item_id', 'order_item_id is the primary key of order_items.'),
    SMA6_DRAFT('products', 'product_id', 'Same column name, and product_id is the primary key of products.'),
  ],
  dropped: [], contextUsed: 'model', traceId: 'tr-sma-6',
};
const sma6Respond = (check) => (method, path) => {
  const p = path.split('?')[0];
  if (/\/semantic-models\/m-1$/.test(p)) return { ...smModel(models[0]), model: SMA6_MODEL };
  if (method === 'POST' && /\/elements\/check$/.test(p)) return check;
  return method === 'POST' && /\/elements\/draft$/.test(p) ? SMA6_CANDIDATES : undefined;
};
const sma6Pick = async (p, label, option) => {
  await p.getByRole('combobox', { name: label }).click();
  await p.getByRole('option', { name: option, exact: true }).click();
};
/** "Add relationship", with both datasets, the column pair and a description, as a person fills it in. */
const sma6Fill = async (p) => {
  await p.getByRole('button', { name: 'Add relationship' }).click();
  await sma6Pick(p, /From dataset/, 'returns');
  await sma6Pick(p, /To dataset/, 'orders');
  await sma6Pick(p, /Column of returns/, 'order_id');
  await sma6Pick(p, /Column of orders/, 'order_id');
  await p.getByLabel('Description').fill('Each return belongs to one order.');
};
const sma6Check = async (p) => {
  await p.getByRole('button', { name: 'Check', exact: true }).click();
  await p.getByRole('region', { name: 'Check result' }).scrollIntoViewIfNeeded();
  await p.waitForTimeout(600);
};
/** "Suggest with AI" with one dataset chosen, then the first candidate into the form. */
const sma6Candidates = async (p) => {
  await p.getByRole('button', { name: 'Add relationship' }).click();
  await sma6Pick(p, /From dataset/, 'returns');
  await p.getByRole('button', { name: 'Suggest with AI' }).click();
  await p.getByRole('button', { name: 'Use returns to orders', exact: true }).click();
  await p.waitForTimeout(600);
};

const ontologies = [
  { id: 'o-1', name: 'Sales knowledge graph', description: 'Customers, orders, products and territories', semanticModelId: 'm-1', semanticModel: { name: 'Sales and customers', status: 'ready' }, status: 'ready', nodeCount: 232, relationshipCount: 268, errorMessage: null, createdByUserId: 'u-1', createdAt: ago(80), updatedAt: ago(80) },
  { id: 'o-2', name: 'Asset maintenance graph', description: 'Wells, equipment, work orders and crews', semanticModelId: 'm-2', semanticModel: { name: 'Asset maintenance', status: 'ready' }, status: 'ready', nodeCount: 152, relationshipCount: 171, errorMessage: null, createdByUserId: 'u-1', createdAt: ago(60 * 6), updatedAt: ago(60 * 6) },
  { id: 'o-3', name: 'Ledger graph', description: 'Accounts and journal entries', semanticModelId: 'm-3', semanticModel: { name: 'General ledger', status: 'generating' }, status: 'creating', nodeCount: 0, relationshipCount: 0, errorMessage: null, createdByUserId: 'u-1', createdAt: ago(3), updatedAt: ago(3) },
];
const CONCEPT_FORM = conceptFormFixtures({ ago, ontology: ontologies[0] });
// Ontology builds (#695): the content of docs/ux/mocks/ontology-build.
const BUILD_STEPS = ['load_graph', 'embed_graph', 'seed_concepts', 'project_concepts', 'embed_concepts'];
/** `states`: per step, "done", "running", "failed" or "waiting", with its counts and error code. */
const ontologyBuild = (over, states) => ({
  kind: 'create', status: 'running', stepCount: 5, startedAt: ago(4 / 3), finishedAt: over.status && over.status !== 'running' ? ago(1) : null, report: null, ...over,
  steps: BUILD_STEPS.map((key, i) => { const [state = 'waiting', done = 0, total = 0, errorCode = null] = states[i] ?? []; return { key, state, done, total, errorCode }; }),
});
const BUILDS = {
  building: ontologyBuild({ percent: 27, stepIndex: 2 }, [['done', 10501, 10501], ['running', 6400, 10500]]),
  rebuilding: ontologyBuild({ kind: 'rebuild', percent: 84, stepIndex: 5 }, [['done', 152, 152], ['done', 151, 151], ['done', 160, 160], ['done', 160, 160], ['running', 192, 320]]),
  partial: ontologyBuild({ status: 'partial', percent: 45, stepIndex: 4 }, [['done', 2140, 2140], ['done', 2139, 2139], ['done', 2139, 2139], ['failed', 900, 2139, 'graph_out_of_memory']]),
  failed: ontologyBuild({ status: 'failed', percent: 5, stepIndex: 1 }, [['failed', 16000, 42001, 'graph_out_of_memory']]),
  // Retry from step 4 (#696): the ontology stays ready.
  retrying: ontologyBuild({ kind: 'retry', percent: 52, stepIndex: 4 }, [['done', 2140, 2140], ['done', 2139, 2139], ['done', 2139, 2139], ['running', 1000, 2139]]),
  // A rebuild (#696) that disabled verified queries and found concepts without their table or field.
  rebuilt: ontologyBuild({ kind: 'rebuild', status: 'completed', percent: 100, stepIndex: 5, report: { verifiedQueries: { checked: 14, disabled: ['vq-1', 'vq-2'], notChecked: ['vq-3'] }, concepts: { checked: 160, gaps: ['Sales territory'] } } }, BUILD_STEPS.map(() => ['done', 152, 152])),
  // Ended well, with no embedding provider: steps 2 and 5 skipped.
  noSearch: ontologyBuild({ status: 'completed', percent: 100, stepIndex: 5 }, [['done', 152, 152], ['skipped', 0, 0, 'no_embedding_provider'], ['done', 160, 160], ['done', 160, 160], ['skipped', 0, 0, 'no_embedding_provider']]),
};
// #1229: an ontology with concepts and no semantic model, and one with no concept yet.
const BUSINESS_FIRST = businessFirstFixtures({ ago, modelOntology: ontologies[0] });
const CONNECT_DATA = connectDataFixtures({ ago, business: BUSINESS_FIRST.respond, build: BUILDS });
const buildOntology = (over) => ({ ...ontologies[0], createdAt: ago(80), ...over });
// The two whose pages show a graph are about sales, as the mocked graph is. A rebuild makes the ontology `creating` (#696).
const BUILD_ONTOLOGIES = [
  buildOntology({ id: 'o-b1', name: 'Upstream operations', description: 'Wells, facilities, production and maintenance', semanticModel: { name: 'Upstream operations', status: 'ready' }, status: 'creating', nodeCount: 0, relationshipCount: 0, build: BUILDS.building }),
  buildOntology({ id: 'o-b2', name: 'Sales', description: 'Customers, orders and products', status: 'creating', nodeCount: 152, relationshipCount: 171, build: BUILDS.rebuilding }),
  buildOntology({ id: 'o-b3', name: 'Retail sales', description: 'Stores, products and returns', semanticModel: { name: 'Retail sales', status: 'ready' }, nodeCount: 2140, relationshipCount: 2391, build: BUILDS.partial }),
  buildOntology({ id: 'o-b4', name: 'Asset maintenance', description: 'Equipment, work orders and crews', semanticModel: { name: 'Asset maintenance', status: 'ready' }, build: null }),
  buildOntology({ id: 'o-b5', name: 'General ledger', description: 'Accounts and journal entries', semanticModel: { name: 'General ledger', status: 'ready' }, status: 'failed', nodeCount: 0, relationshipCount: 0, errorMessage: 'Graph creation failed', dataAgentEnabled: false, build: BUILDS.failed }),
];
/** The list, or one of its ontologies (`over` changes it), for a shot of a build. */
const buildRespond = (id, over) => (method, path) => {
  const p = path.split('?')[0];
  if (method !== 'GET') return undefined;
  if (/\/api\/ontologies$/.test(p)) return page(BUILD_ONTOLOGIES);
  return id && p.endsWith(`/ontologies/${id}`) ? { ...BUILD_ONTOLOGIES.find((o) => o.id === id), ...over } : undefined;
};
// #825: a refresh of the value index of o-1, running or failed. Counts and codes only, as the API returns.
const valueRefresh = (over, state, done) => ({
  kind: 'value_refresh', status: 'running', percent: 15, stepIndex: 1, stepCount: 1, startedAt: ago(1), finishedAt: null, updatedAt: ago(0), startedBy: { id: 'u-1', name: 'María López' }, errorCode: null, canCancel: false, canRetry: false, ...over,
  steps: [{ key: 'index_fields', state, done, total: 20, errorCode: over.errorCode ?? null }],
});
const VALUE_REFRESHES = {
  running: valueRefresh({}, 'running', 3),
  failed: valueRefresh({ status: 'failed', percent: 45, finishedAt: ago(1), errorCode: 'interrupted', canRetry: true }, 'failed', 9),
  done: valueRefresh({ status: 'completed', percent: 100, finishedAt: ago(1) }, 'done', 20),
};
const valuesRespond = (refresh) => (method, path) => (method === 'GET' && /\/ontologies\/o-1\/values$/.test(path.split('?')[0])
  ? { ontologyId: 'o-1', enabled: true, state: refresh.status === 'running' ? 'running' : 'idle', progress: null, refresh, lastRefreshedAt: refresh.status === 'completed' ? refresh.finishedAt : ago(60 * 5), fieldsIndexed: 18, fieldsSkipped: 24, valuesStored: 642, fields: [] }
  : undefined);
// Deleting an ontology (#750, #751): the content of docs/ux/mocks/ontology-delete. `states` as for a build.
const DELETION_STEPS = ['take_out_of_use', 'delete_graph', 'delete_glossary', 'delete_chats', 'delete_rest'];
const ontologyDeletion = (over, states) => ({
  status: 'running', stepCount: 5, errorCode: null, startedAt: ago(4), startedBy: { id: 'u-2', displayName: 'María López' }, stoppedAt: null, ...over,
  steps: DELETION_STEPS.map((key, i) => { const [state = 'waiting', done = 0, total = null, errorCode = null] = states[i] ?? []; return { key, state, done, total, errorCode }; }),
});
const DELETIONS = {
  running: ontologyDeletion({ percent: 45, stepIndex: 2 }, [['done', 1, 1], ['running', 8412, 14380]]),
  listed: ontologyDeletion({ percent: 71, stepIndex: 3 }, [['done', 1, 1], ['done', 14380, 14380], ['running', 190, 706]]),
  stopped: ontologyDeletion({ status: 'stopped', errorCode: 'graph_unavailable', stoppedAt: ago(1), percent: 45, stepIndex: 2 }, [['done', 1, 1], ['failed', 8412, 14380, 'graph_unavailable']]),
};
const deleteTarget = buildOntology({ id: 'o-d1', name: 'Upstream operations', description: 'Wells, facilities, production and maintenance', semanticModel: { name: 'Upstream operations', status: 'ready' }, nodeCount: 14062, relationshipCount: 13968, dataAgentEnabled: true, build: null });
const DELETE_LIST = [
  deleteTarget,
  buildOntology({ id: 'o-d2', name: 'Sales', description: 'Customers, orders and products', build: null }),
  buildOntology({ id: 'o-d3', name: 'Asset maintenance', description: 'Equipment, work orders and crews', semanticModel: { name: 'Asset maintenance', status: 'ready' }, nodeCount: 152, relationshipCount: 171, build: null }),
];
const DELETE_PREVIEW = {
  chats: { count: 47, people: 9, yours: 12, activeShares: 6 }, concepts: { count: 386, byPeople: 124 }, verifiedQueries: 23,
  graph: { datasets: 412, fields: 13640, metrics: 10, relationships: 318 }, checkups: 58, semanticModel: { id: 'm-1', name: 'Upstream operations' }, blockedBy: null,
};
/** The list and the ontology in the state `over` gives it. */
const deletionRespond = (over = {}) => (method, path) => {
  const p = path.split('?')[0];
  if (method !== 'GET') return undefined;
  if (/\/api\/ontologies$/.test(p)) return page([{ ...deleteTarget, ...over }, ...DELETE_LIST.slice(1)]);
  if (/\/ontologies\/o-d1\/deletion\/preview$/.test(p)) return DELETE_PREVIEW;
  return /\/ontologies\/o-d1$/.test(p) ? { ...deleteTarget, ...over } : undefined;
};
const askToDelete = async (p) => {
  await p.getByRole('button', { name: 'Delete Upstream operations' }).click();
  await p.getByText('Deleted for good').waitFor();
  await p.waitForTimeout(700);
};
/** The row is there once, then gone; the ontology answers 404, and that ends the round for the next picture. */
let deletedListReads = 0;
const DELETED = {
  respond: (method, path) => {
    if (method !== 'GET' || !/\/api\/ontologies$/.test(path.split('?')[0])) return undefined;
    deletedListReads += 1;
    return page(deletedListReads === 1 ? [{ ...deleteTarget, status: 'deleting', deletion: DELETIONS.listed }, ...DELETE_LIST.slice(1)] : DELETE_LIST.slice(1));
  },
  mock: (method, p) => {
    if (method !== 'GET' || !/\/ontologies\/o-d1$/.test(p)) return undefined;
    deletedListReads = 0;
    return { status: 404, json: { code: 'NOT_FOUND', message: 'Ontology not found' } };
  },
  action: async (p) => {
    await p.getByText('was deleted. Its semantic model is still there.').waitFor({ timeout: 15000 });
    await p.waitForTimeout(500);
  },
};
// Deleting a semantic model (#826; docs/ux/mocks/long-running-work/06). `states` as for a build.
const MODEL_DELETION_STEPS = ['take_out_of_use', 'delete_review', 'delete_runs', 'delete_model'];
const modelDeletion = (over, states) => ({
  kind: 'semantic_model_deletion', status: 'running', stepCount: 4, errorCode: null, startedAt: ago(4), finishedAt: null, updatedAt: ago(0), startedBy: { id: 'u-2', name: 'María López' }, canCancel: false, canRetry: false, ...over,
  steps: MODEL_DELETION_STEPS.map((key, i) => { const [state = 'waiting', done = null, total = null, errorCode = null] = states[i] ?? []; return { key, state, done, total, errorCode }; }),
});
const MODEL_DELETIONS = {
  running: modelDeletion({ percent: 29, stepIndex: 2 }, [['done'], ['running', 1310, 2264]]),
  stopped: modelDeletion({ status: 'stopped', errorCode: 'database_error', finishedAt: ago(1), canRetry: true, percent: 29, stepIndex: 2 }, [['done'], ['failed', 1310, 2264, 'database_error']]),
};
const deletingModel = (deletion) => ({ ...model('m-d1', 'Upstream operations', 'deleting', connections[1], 120, 1842, 96, 14, 60), deletion });
/** The list and the model, with its deletion. */
const modelDeletionRespond = (deletion) => (method, path) => {
  const p = path.split('?')[0];
  if (method !== 'GET') return undefined;
  if (/\/api\/semantic-models$/.test(p)) return page([deletingModel(deletion), ...models.slice(0, 2)]);
  return /\/semantic-models\/m-d1$/.test(p) ? deletingModel(deletion) : undefined;
};
/** As `DELETED`: the row is there once, then gone. */
let deletedModelReads = 0;
const MODEL_DELETED = {
  respond: (method, path) => {
    if (method !== 'GET' || !/\/api\/semantic-models$/.test(path.split('?')[0])) return undefined;
    deletedModelReads += 1;
    return page(deletedModelReads === 1 ? [deletingModel(MODEL_DELETIONS.running), ...models.slice(0, 2)] : models.slice(0, 2));
  },
  mock: (method, p) => {
    if (method !== 'GET' || !/\/semantic-models\/m-d1$/.test(p)) return undefined;
    deletedModelReads = 0;
    return { status: 404, json: { code: 'NOT_FOUND', message: 'Semantic model not found' } };
  },
  action: async (p) => {
    await p.getByText('“Upstream operations” was deleted.').waitFor({ timeout: 15000 });
    await p.waitForTimeout(500);
  },
};
/** The benchmark suite's own ontology with a build. */
const suiteBuildRespond = (over) => (method, path) =>
  method === 'GET' && /\/ontologies\/o-bench$/.test(path) ? buildOntology({ id: 'o-bench', name: 'Knecta fixture', nodeCount: 87, relationshipCount: 95, ...over }) : undefined;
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
// GET /graph/overview (#698) of a graph above: names, counts and links only; ends are indices into `datasets`.
const graphOverview = (g) => {
  const of = (label) => g.nodes.filter((n) => n.label === label);
  const datasets = of('Dataset');
  const at = new Map(datasets.map((d, i) => [d.id, i]));
  const edges = (type) => g.edges.filter((e) => e.type === type);
  const relationships = edges('RELATES_TO').map((e) => ({ name: e.properties.name, from: at.get(e.source), to: at.get(e.target), ...(e.properties.crossSource ? { crossSource: true } : {}) }));
  const metrics = of('Metric').map((m) => ({ name: m.name, label: m.properties.label ?? '', datasets: edges('USES').filter((e) => e.source === m.id).map((e) => at.get(e.target)) }));
  return {
    datasets: datasets.map((d) => ({ name: d.name, label: d.properties.label ?? '', fieldCount: edges('HAS_FIELD').filter((e) => e.source === d.id).length, ...(d.properties.sourceKey ? { sourceKey: d.properties.sourceKey } : {}) })),
    relationships, metrics, totals: { datasets: datasets.length, fields: of('Field').length, relationships: relationships.length, metrics: metrics.length }, truncated: false,
  };
};
/** An import run (#823, mock 05): its job view, by how it stands. */
const importRun = (status, { at = 2, percent = 36, counts = [], rowsDone = 1_204_880, minutes = 2, errorMessage = null, stepState = 'running' } = {}) => {
  const live = status === 'running';
  const steps = ['parsing', 'converting', 'uploading', 'connecting'].map((key, i) => ({
    key, state: i + 1 < at ? 'done' : i + 1 === at ? stepState : 'waiting', done: null, total: null, errorCode: null, ...counts[i],
  }));
  return {
    id: 'ir-1', importId: 'i-2', status: { running: ['parsing', 'converting', 'uploading', 'connecting'][at - 1], partial: 'completed' }[status] ?? status, currentPhase: null, config: null, errorMessage,
    startedAt: ago(minutes), completedAt: live ? null : ago(1), createdByUserId: 'u-8', createdAt: ago(minutes), updatedAt: ago(0),
    progress: {
      kind: 'import', status, percent, stepIndex: at, stepCount: 4, steps, startedAt: ago(minutes), finishedAt: live ? null : ago(1), updatedAt: ago(0),
      startedBy: { id: 'u-8', name: 'Lucía Fernández' }, errorCode: null, canCancel: live, canRetry: !live && status !== 'completed', rowsDone,
    },
  };
};
const SEVEN = { done: 7, total: 7 };
const IMPORT_RUNS = {
  running: importRun('running', { counts: [SEVEN, { done: 3, total: 7 }] }),
  partial: importRun('partial', { at: 4, percent: 100, stepState: 'done', counts: [SEVEN, { state: 'failed', done: 5, total: 7, errorCode: 'tables_failed' }, { done: 5, total: 5 }], minutes: 5 }),
  failed: importRun('failed', { stepState: 'failed', counts: [SEVEN, { done: 3, total: 7 }], minutes: 5, errorMessage: 'Knecta restarted while this was running. Nothing is lost; try again.' }),
  cancelled: importRun('cancelled', { stepState: 'waiting', counts: [SEVEN, { done: 3, total: 7 }], minutes: 3 }),
  done: importRun('completed', { at: 4, percent: 100, stepState: 'done', counts: [SEVEN, SEVEN, SEVEN], minutes: 6, rowsDone: 2_608_330 }),
};
const imports = [
  { id: 'i-1', name: 'Q3 production volumes', sourceFileName: 'q3-production.xlsx', sourceFileType: 'xlsx', sourceFileSizeBytes: 2_480_000, sourceStoragePath: 'x', status: 'ready', config: null, parseResult: null, outputTables: [{ tableName: 'q3_production', s3Key: 'data-imports/i-1/ir-0/q3_production.parquet', rowCount: 48_210, sizeBytes: 6_100_000, connectionId: 'c-2', columns: [{ name: 'well_id', type: 'VARCHAR' }, { name: 'volume_bbl', type: 'DOUBLE' }] }], totalRowCount: 48_210, totalSizeBytes: 6_100_000, errorMessage: null, connectionId: 'c-2', connection: { id: 'c-2', name: 'Operations Postgres', dbType: 'postgresql' }, createdByUserId: 'u-1', createdAt: ago(60 * 20), updatedAt: ago(60 * 19) },
  { id: 'i-2', name: 'Production volumes 2026', sourceFileName: 'production-volumes-2026.xlsx', sourceFileType: 'excel', sourceFileSizeBytes: 88_080_384, sourceStoragePath: 'x', status: 'importing', config: null, parseResult: null, outputTables: null, totalRowCount: null, totalSizeBytes: null, errorMessage: null, connectionId: null, connection: null, createdByUserId: 'u-8', createdAt: ago(6), updatedAt: ago(1), liveRun: IMPORT_RUNS.running },
  { id: 'i-3', name: 'Crew roster', sourceFileName: 'crews.csv', sourceFileType: 'csv', sourceFileSizeBytes: 54_000, sourceStoragePath: 'x', status: 'pending', config: null, parseResult: null, outputTables: null, totalRowCount: null, totalSizeBytes: null, errorMessage: null, connectionId: null, connection: null, createdByUserId: 'u-1', createdAt: ago(2), updatedAt: ago(2) },
];
const SHEET_COLUMNS = [['well_name', 'VARCHAR'], ['reading_date', 'DATE'], ['oil_barrels', 'DOUBLE'], ['gas_volume', 'DOUBLE'], ['water_barrels', 'DOUBLE'], ['hours_on', 'DOUBLE']].map(([name, type]) => ({ name, type }));
/** An output table as the API returns it (`data-imports.responses.ts`). */
const sheetTable = (tableName, rowCount) => ({ tableName, s3Key: `data-imports/i-2/ir-1/${tableName}.parquet`, rowCount, sizeBytes: 6_100_000, connectionId: 'c-2', columns: SHEET_COLUMNS });
/** Import i-2 in the state `over` gives it, and the run it ended with. */
const importRespond = (over, run = over.liveRun) => (method, path) => {
  const p = path.split('?')[0];
  if (method !== 'GET') return undefined;
  if (/\/data-imports\/runs\/ir-1$/.test(p)) return run;
  if (/\/data-imports\/i-2\/runs$/.test(p)) return page([run]);
  return /\/data-imports\/i-2$/.test(p) ? { ...imports[1], ...over } : undefined;
};
const SHEETS = [['north_field', 410_220], ['south_field', 398_740], ['east_field', 372_510], ['west_field', 365_900], ['injection_wells', 351_460], ['gas_wells', 361_300], ['water_wells', 348_200]].map(([name, rows]) => sheetTable(name, rows));
/** Import i-2, live when its page opens; its run then ends as `run`, and `over` is the import after it. */
const importEnds = (run, over, until) => laterOn(/\/data-imports\/(runs\/ir-1|i-2)$/, (p) => ({ status: 200, json: { data: p.endsWith('ir-1') ? run : { ...imports[1], liveRun: null, ...over } } }), until);
// GET /api/data-agent/chats items carry `lastAnswer` (HOME.8, #405): the Chats page and the rail show it.
const SALES = { id: 'o-1', name: 'Sales knowledge graph', status: 'ready', datasetCount: 7, semanticModelId: 'm-1' };
const ASSETS = { id: 'o-2', name: 'Asset maintenance graph', status: 'ready', datasetCount: 12, semanticModelId: 'm-2' };
const LEDGER = { id: 'o-4', name: 'Ledger', status: 'ready', datasetCount: 9, semanticModelId: 'm-3' };
const answer = (status, mode = 'standard', extra = {}) => ({ status, mode, verified: false, caveatCount: 0, ...extra });
const chats = [
  { id: 'ch-1', name: 'Top customers by revenue', ontologyId: 'o-1', ontology: SALES, ownerId: 'u-1', createdAt: ago(30), updatedAt: ago(25), lastAnswer: answer('answered', 'standard', { verified: true }) },
  { id: 'ch-4', name: 'Why did returns rise in the third quarter?', ontologyId: 'o-1', ontology: SALES, ownerId: 'u-1', createdAt: ago(9), updatedAt: ago(1), lastAnswer: answer('running', 'deep_research') },
  { id: 'ch-2', name: 'Overdue work orders by field', ontologyId: 'o-2', ontology: ASSETS, ownerId: 'u-1', createdAt: ago(60 * 3), updatedAt: ago(60 * 3), lastAnswer: answer('answered', 'standard', { caveatCount: 1 }) },
  { id: 'ch-3', name: 'Returns trend this quarter', ontologyId: 'o-1', ontology: SALES, ownerId: 'u-1', createdAt: ago(60 * 26), updatedAt: ago(60 * 26), lastAnswer: answer('answered') },
  { id: 'ch-5', name: 'Crew hours by supervisor, Lucía Hernández', ontologyId: 'o-2', ontology: ASSETS, ownerId: 'u-1', createdAt: ago(60 * 27), updatedAt: ago(60 * 27), lastAnswer: answer('clarification') },
  { id: 'ch-6', name: 'Unreconciled entries by account', ontologyId: 'o-4', ontology: LEDGER, ownerId: 'u-1', createdAt: ago(60 * 28), updatedAt: ago(60 * 28), lastAnswer: answer('cannot_answer') },
  { id: 'ch-7', name: 'Contractor cost per work order', ontologyId: 'o-2', ontology: ASSETS, ownerId: 'u-1', createdAt: ago(60 * 24 * 9), updatedAt: ago(60 * 24 * 9), lastAnswer: answer('answered') },
  { id: 'ch-8', name: 'Accounts managed by Carlos Ramírez', ontologyId: 'o-1', ontology: SALES, ownerId: 'u-1', createdAt: ago(60 * 24 * 12), updatedAt: ago(60 * 24 * 12), lastAnswer: answer('failed') },
  { id: 'ch-9', name: 'Customers with no order in 90 days', ontologyId: 'o-1', ontology: SALES, ownerId: 'u-1', createdAt: ago(60 * 24 * 40), updatedAt: ago(60 * 24 * 40), lastAnswer: null },
].sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
/** The list honours the page's `search`, `ontologyId` and `mode` (HOME.10) filters. */
function chatList(q) {
  const search = (q.get('search') ?? '').toLowerCase();
  const ontologyId = q.get('ontologyId');
  const researchOnly = q.get('mode') === 'deep_research';
  return page(chats.filter((c) => (!search || c.name.toLowerCase().includes(search)) && (!ontologyId || c.ontologyId === ontologyId) && (!researchOnly || c.lastAnswer?.mode === 'deep_research')));
}
// HOME.4 (epic #397): GET /api/home/summary for a workspace that is ready to ask.
const HOME_SUMMARY = {
  state: 'ready',
  defaultOntologyId: 'o-1',
  ontologies: [
    { id: 'o-1', name: 'Sales', description: 'Customers, orders, products and territories', conceptCount: 214, datasetCount: 42, verifiedAnswerCount: 18, valuesRefreshedAt: ago(120), outOfDate: false },
    { id: 'o-2', name: 'Field operations', description: 'Wells, equipment, work orders and crews', conceptCount: 96, datasetCount: 12, verifiedAnswerCount: 6, valuesRefreshedAt: ago(60 * 9), outOfDate: false },
    { id: 'o-4', name: 'Ledger', description: 'Accounts and journal entries', conceptCount: null, datasetCount: 9, verifiedAnswerCount: 0, valuesRefreshedAt: null, outOfDate: true },
  ],
  recentChats: [
    { id: 'ch-4', name: 'Why did returns rise in the third quarter?', ontologyId: 'o-1', ontologyName: 'Sales', updatedAt: ago(4), lastAnswer: { status: 'running', mode: 'deep_research', verified: false, caveatCount: 0 } },
    { id: 'ch-1', name: 'Top customers by revenue', ontologyId: 'o-1', ontologyName: 'Sales', updatedAt: ago(25), lastAnswer: { status: 'answered', mode: 'standard', verified: true, caveatCount: 0 } },
    { id: 'ch-2', name: 'Overdue work orders by field', ontologyId: 'o-2', ontologyName: 'Field operations', updatedAt: ago(60 * 3), lastAnswer: { status: 'answered', mode: 'standard', verified: false, caveatCount: 1 } },
    { id: 'ch-3', name: 'Crew hours by supervisor, Lucía Hernández', ontologyId: 'o-2', ontologyName: 'Field operations', updatedAt: ago(60 * 26), lastAnswer: { status: 'clarification', mode: 'standard', verified: false, caveatCount: 0 } },
  ],
  attention: [
    { kind: 'semantic_model_run_failed', severity: 'error', entityId: 'm-4', entityName: 'Inventory snapshot', at: ago(40), count: null },
    { kind: 'ontology_needs_treatment', severity: 'error', entityId: 'o-2', entityName: 'Field operations', at: ago(60 * 6), count: 2 },
    { kind: 'ontology_out_of_date', severity: 'warning', entityId: 'o-4', entityName: 'Ledger', at: ago(60 * 20), count: null },
    { kind: 'draft_concepts', severity: 'info', entityId: 'o-1', entityName: 'Sales', at: ago(90), count: 14 },
  ],
  counts: { connections: 3, semanticModels: 4, ontologies: 3, dataImports: 2 },
  canCreateConnections: true,
  setup: null,
  sectionErrors: [],
};
// HOME.5 (epic #397, mock 3): GET /api/home/summary on first run, a semantic model run under way.
const HOME_SUMMARY_FIRST_RUN = {
  state: 'setup',
  defaultOntologyId: null,
  ontologies: [],
  recentChats: [],
  attention: [],
  counts: { connections: 1, semanticModels: 0, ontologies: 0 },
  setup: {
    step: 'model',
    connection: { id: 'c-1', name: 'Sales warehouse' },
    run: { id: 'run-1', semanticModelName: 'Sales', status: 'executing', progress: { done: 14, total: 23 } },
  },
  sectionErrors: [],
};
// `GET /llm/models`: the models a person may use (#1394), and what the question box shows of them.
const askProviders = { anthropic: { id: 'p-1', name: 'Anthropic' }, azure: { id: 'p-2', name: 'Azure OpenAI, East US' }, own: { id: 'p-3', name: 'In-house models' } };
const ASK_MODELS = [
  { id: 'lm-1', name: 'Claude Sonnet', description: 'Balanced, for everyday questions', provider: askProviders.anthropic, isDefault: true },
  { id: 'lm-2', name: 'Claude Opus', description: 'Best for hard analysis', provider: askProviders.anthropic, isDefault: false },
  { id: 'lm-4', name: 'GPT', description: 'Strong general model', provider: askProviders.azure, isDefault: false },
  { id: 'lm-5', name: 'In-house model', description: 'Runs inside our own network', provider: askProviders.own, isDefault: false },
];
const answeredBy = (index) => ({ answerModel: { id: ASK_MODELS[index].id, name: ASK_MODELS[index].name, provider: ASK_MODELS[index].provider.name } });
const chatDetail = {
  ...chats[0],
  messages: [
    { id: 'msg-1', chatId: 'ch-1', role: 'user', content: 'Who were our top 5 customers by revenue last quarter, and how did they change from the quarter before?', status: 'complete', createdAt: ago(30) },
    {
      id: 'msg-2', chatId: 'ch-1', role: 'assistant', status: 'complete', createdAt: ago(29),
      content: 'Your top five customers brought in **$4.82M** last quarter, 31% of revenue.\n\n| Customer | Q3 revenue | Change vs Q2 |\n|---|---:|---:|\n| Northwind Energy | $1.42M | +12% |\n| Contoso Drilling | $1.10M | +4% |\n| Fabrikam Midstream | $0.91M | −6% |\n| Tailspin Logistics | $0.74M | +21% |\n| Adatum Services | $0.65M | +2% |\n\nTailspin grew fastest, driven by two new contracts in the Permian territory. Fabrikam is the only one that shrank.',
      metadata: {
        datasetsUsed: ['customers', 'orders', 'territories'], ...answeredBy(0), durationMs: 8400, tokensUsed: { prompt: 5120, completion: 640, total: 5760 },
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
        datasetsUsed: ['orders', 'territories'], ...answeredBy(0), durationMs: 5200, tokensUsed: { prompt: 3900, completion: 410, total: 4310 },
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
        datasetsUsed: ['work_orders', 'assets'], ...answeredBy(1), durationMs: 6900, tokensUsed: { prompt: 3650, completion: 560, total: 4210 },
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
// DA6.16 (#860): the same report from a run that searched again and probed (docs/specs/DATA_AGENT_RESEARCH.md section 11).
const loopCounts = (retrieves, probes, submits, codes = []) => ({ mode: 'tools', toolCalls: retrieves + probes + submits, retrieves, probes, submits, rejected: codes.map((code) => ({ code })) });
const explored = (o) => xq({ stepId: null, kind: 'exploration', subQuestionId: 'sq2', findingId: 'f2', ...o });
const investigatedMetadata = {
  ...researchMetadata,
  research: {
    ...researchMetadata.research,
    subQuestions: [
      { subQuestionId: 'sq1', investigation: loopCounts(0, 0, 1) },
      { subQuestionId: 'sq2', investigation: loopCounts(1, 2, 2, ['join_not_declared']) },
      { subQuestionId: 'sq3', investigation: loopCounts(1, 1, 1) },
    ],
  },
  executedQueries: [
    ...researchMetadata.executedQueries.filter((q) => q.kind !== 'probe'),
    explored({ id: 'q-sq2-look-1', purpose: 'Check how the regions are written', sql: 'SELECT region, COUNT(*) AS assets\nFROM maintenance.assets\nGROUP BY region\nORDER BY assets DESC', rowCount: 4, durationMs: 60 }),
    explored({ id: 'q-sq2-look-2', purpose: 'See whether every work order of the two quarters has an asset with a region', sql: "SELECT COUNT(*) AS orders,\n  COUNT(a.region) AS with_region\nFROM maintenance.work_orders w\nJOIN maintenance.assets a ON a.id = w.asset_id\nWHERE w.completed_at >= DATE '2026-04-01'\n  AND w.completed_at < DATE '2026-10-01'", rowCount: 1, durationMs: 95 }),
  ],
};
const investigatedChatDetail = {
  id: 'ch-860', name: 'Why did maintenance cost rise in Q3?', ontologyId: 'o-2', ontology: chats[1].ontology, ownerId: 'u-1', createdAt: ago(20), updatedAt: ago(17),
  messages: [
    { id: 'msg-861', chatId: 'ch-860', role: 'user', content: RESEARCH_QUESTION, status: 'complete', createdAt: ago(20) },
    { id: 'msg-862', chatId: 'ch-860', role: 'assistant', status: 'complete', createdAt: ago(17), content: researchReportText, metadata: investigatedMetadata, feedback: null },
  ],
};
const researchRunChatDetail = {
  id: 'ch-8', name: 'Maintenance cost in Q3', ontologyId: 'o-2', ontology: chats[1].ontology, ownerId: 'u-1', createdAt: ago(2), updatedAt: ago(2), messages: [],
};
const researchReportChatDetail = {
  id: 'ch-9', name: 'Why did maintenance cost rise in Q3?', ontologyId: 'o-2', ontology: chats[1].ontology, ownerId: 'u-1', createdAt: ago(20), updatedAt: ago(17),
  messages: [
    { id: 'msg-61', chatId: 'ch-9', role: 'user', content: RESEARCH_QUESTION, status: 'complete', createdAt: ago(20) },
    { id: 'msg-62', chatId: 'ch-9', role: 'assistant', status: 'complete', createdAt: ago(17), content: researchReportText, metadata: { ...researchMetadata, ...answeredBy(1) }, feedback: null },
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
        datasetsUsed: ['work_orders', 'assets'], ...answeredBy(0), durationMs: 6900, tokensUsed: { prompt: 3800, completion: 410, total: 4210 },
        toolCalls: [{ phase: 'executor', name: 'query_database', args: { sql: overdueSql }, result: '6 rows' }],
      },
      feedback: null,
    },
  ],
};
const answerFeedback = [
  { id: 'fb-1', messageId: 'msg-6', chatId: 'ch-2', ontologyId: 'o-2', question: 'Which regions have the most overdue work orders this month?', sql: overdueSql, canSaveVerified: { allowed: true, reason: null, sql: overdueSql }, evidenceSummary: { datasets: ['Work orders', 'Assets'], concepts: [], metrics: [], queryCount: 1, rowCount: 6, timeWindow: '1 to 21 December 2026', grain: null, verification: 'passed', findings: [] }, outcome: 'answer', user: { id: 'u-6', displayName: 'Lucía Fernández' }, resolvedBy: null, messageCreatedAt: ago(60 * 3), rating: 'down', reason: 'wrong_number', comment: 'Permian should exclude the 7 orders on hold for permits.', reviewRequested: true, reviewStatus: 'open', resolvedAt: null, createdAt: ago(60 * 2), updatedAt: ago(60 * 2) },
  { id: 'fb-2', messageId: 'msg-7', chatId: 'ch-9', ontologyId: 'o-2', question: 'Average time to close a work order per crew last quarter', sql: "SELECT c.name, AVG(w.closed_at - w.opened_at) AS avg_close\nFROM work_orders w\nJOIN crews c ON c.id = w.crew_id\nGROUP BY c.name", canSaveVerified: { allowed: true, reason: null, sql: "SELECT c.name, AVG(w.closed_at - w.opened_at) AS avg_close\nFROM work_orders w\nJOIN crews c ON c.id = w.crew_id\nGROUP BY c.name" }, evidenceSummary: { datasets: ['Work orders', 'Crews'], concepts: [], metrics: [], queryCount: 1, rowCount: 14, timeWindow: null, grain: null, verification: 'passed', findings: [] }, outcome: 'answer', user: { id: 'u-7', displayName: 'Javier Castillo' }, resolvedBy: null, messageCreatedAt: ago(60 * 10), rating: 'down', reason: 'misunderstood', comment: 'I meant business days, not calendar days.', reviewRequested: true, reviewStatus: 'open', resolvedAt: null, createdAt: ago(60 * 9), updatedAt: ago(60 * 9) },
  { id: 'fb-3', messageId: 'msg-8', chatId: 'ch-10', ontologyId: 'o-2', question: 'Wells with more than three failures this year', sql: null, canSaveVerified: { allowed: false, reason: 'no_sql', sql: null }, evidenceSummary: null, outcome: 'cannot_answer', user: { id: 'u-6', displayName: 'Lucía Fernández' }, resolvedBy: null, messageCreatedAt: ago(60 * 27), rating: 'down', reason: 'incomplete', comment: null, reviewRequested: true, reviewStatus: 'open', resolvedAt: null, createdAt: ago(60 * 26), updatedAt: ago(60 * 26) },
];
// DIAG2.3 (#545): the queue with a recorded review, and the review form with an unknown dataset kept from before a rename.
const answerReview = {
  messageId: 'msg-6', chatId: 'ch-2', ontologyId: 'o-2', rootCause: 'wrong_filter_or_date', expectedOutcome: 'answer',
  expectedDatasets: ['work_orders', 'assets', 'work_permits'], expectedConcepts: ['WorkOrder', 'Permit'],
  correctedSql: "SELECT a.region, COUNT(*) AS overdue_orders\nFROM maintenance.work_orders w\nJOIN maintenance.assets a ON a.id = w.asset_id\nWHERE w.status NOT IN ('completed', 'on_hold')\n  AND w.due_date < CURRENT_DATE\nGROUP BY a.region\nORDER BY overdue_orders DESC",
  correctedSqlCheckedAt: ago(40), note: 'Orders on hold for a permit are not overdue. Confirmed with Lucía Fernández.', keepTraces: true, keepTracesSetAt: ago(40),
  createdBy: { id: 'u-1', displayName: 'María López' }, updatedBy: { id: 'u-7', displayName: 'Javier Castillo' }, createdAt: ago(60), updatedAt: ago(40),
};
const reviewDataset = (name, label) => ({ id: `rd-${name}`, label: 'Dataset', name, properties: { label } });
const reviewRespond = (stored) => (method, path) => {
  const p = path.replace(/^\/api/, '').split('?')[0];
  if (/\/answer-feedback$/.test(p)) return page(answerFeedback.map((f) => ({ ...f, review: f.id === 'fb-1' ? answerReview : null, tracesPurged: f.id === 'fb-3' })));
  if (/\/answer-reviews\//.test(p)) return stored;
  if (/\/ontologies\/o-2\/graph\/overview$/.test(p)) return graphOverview({ nodes: [reviewDataset('work_orders', 'Work orders'), reviewDataset('assets', 'Assets'), reviewDataset('crews', 'Crews'), reviewDataset('permits', 'Permits')], edges: [] });
  if (/\/business\/attributes$/.test(p)) return { items: answerReview.expectedConcepts.map((concept) => ({ concept, total: 0, attributes: [] })), layerVersion: 7 };
  return undefined;
};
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
        datasetsUsed: ['work_orders', 'assets'], ...answeredBy(1), durationMs: 6900, tokensUsed: { prompt: 3600, completion: 610, total: 4210 },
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
// NF.2 (#1486): sales by year. A year is a label (no separator), amounts keep
// their decimals and a share shows %. Invented numbers.
const salesByYearRows = [
  [2023, 8120, '9874120.5', 1216.02, 31.4],
  [2024, 9645, '11203980', 1161.64, 33.05],
  [2025, 10212, '12480350.75', 1222.13, 34.8],
  [2026, 9987, '11965004.2', 1198.06, 36.25],
];
const salesByYearColumns = [
  { name: 'order_year', label: 'Order year', type: 'number', format: { kind: 'year', source: 'sql' } },
  { name: 'orders', label: 'Orders', type: 'number', format: { kind: 'count', decimals: 0, source: 'sql' } },
  { name: 'total_net_amount', label: 'Total net amount', type: 'number', format: { kind: 'amount', decimals: 2, source: 'sql' } },
  { name: 'avg_order_value', label: 'Average order value', type: 'number', format: { kind: 'number', decimals: 2, source: 'default' } },
  { name: 'repeat_share', label: 'Repeat customers', type: 'number', format: { kind: 'percent', decimals: 1, percentScale: 'percent', source: 'sql' } },
];
const salesByYearSql = "SELECT EXTRACT(YEAR FROM o.order_date) AS order_year, COUNT(*) AS orders,\n  SUM(o.net_amount) AS total_net_amount, AVG(o.net_amount) AS avg_order_value,\n  100.0 * SUM(o.is_repeat) / COUNT(*) AS repeat_share\nFROM sales.orders o\nGROUP BY 1\nORDER BY 1";
const salesByYearChatDetail = {
  ...evidenceChatDetail, id: 'ch-years', name: 'Sales by year, Sofía Ramírez', ontologyId: 'o-1', ontology: { id: 'o-1', name: 'Sales knowledge graph', status: 'ready', datasetCount: 8, semanticModelId: 'm-1' },
  messages: [
    { ...evidenceChatDetail.messages[0], id: 'msg-y1', chatId: 'ch-years', content: 'What were the total sales for each year?' },
    {
      ...evidenceChatDetail.messages[1], id: 'msg-y2', chatId: 'ch-years',
      content: 'The best year was **2025**, with a total net amount of 12,480,350.75.',
      metadata: {
        ...evidenceChatDetail.messages[1].metadata,
        datasetsUsed: ['orders'], caveats: [],
        dataLineage: { datasets: ['orders'], joins: [], grain: 'year', rowCount: 4, timeWindow: 'All data' },
        toolCalls: [{ phase: 'executor', name: 'query_database', args: { sql: salesByYearSql }, result: '4 rows' }],
        evidence: undefined,
        stepResults: [{
          stepId: 1, description: 'Sales by year', strategy: 'sql',
          sqlResult: { rowCount: 4, columns: salesByYearColumns.map((c) => c.name), data: '', truncated: false, rows: salesByYearRows },
          columns: salesByYearColumns,
        }],
      },
    },
  ],
};
// NF.3 (#1487): the four chart types with their column formats. Invented numbers.
const nfAmount = { kind: 'amount', decimals: 2, source: 'sql' };
const nfShare = { kind: 'percent', decimals: 2, percentScale: 'fraction', source: 'sql' };
const nfStep = (stepId, description, columns, rows, chartSpec) => ({
  stepId, description, strategy: 'sql',
  sqlResult: { rowCount: rows.length, columns: columns.map((c) => c.name), data: '', truncated: false, rows },
  columns, chartSpec,
});
const nfText = (name, label) => ({ name, label, type: 'string' });
const nfNumber = (name, label, format) => ({ name, label, type: 'number', format });
const nfMonths = [['Jan 2026', 12480350.75], ['Feb 2026', 12904110.2], ['Mar 2026', 13876540], ['Apr 2026', 13250980.5], ['May 2026', 14620775.25], ['Jun 2026', 15906120.4]];
const nfStores = [['Monterrey Centro', 4218340.5], ['Guadalajara Norte', 3654120.75], ['Puebla Angelópolis', 2910480], ['Mérida Altabrisa', 2204615.25], ['Querétaro Sur', 1498220.8]];
const nfReturns = [['Online', 0.0518], ['Stores', 0.0342], ['Partners', 0.0427]];
const nfScatter = [['Monterrey Centro', 0.0342, 4218340.5], ['Guadalajara Norte', 0.0389, 3654120.75], ['Puebla Angelópolis', 0.0427, 2910480], ['Mérida Altabrisa', 0.0471, 2204615.25], ['Querétaro Sur', 0.0518, 1498220.8]];
const nfBar = (title, x, y, rows, format, layout) => ({
  type: 'bar', title, xAxisLabel: x, yAxisLabel: y, layout, valueFormat: format,
  categories: rows.map((r) => r[0]), series: [{ label: y, data: rows.map((r) => r[1]) }], alternatives: ['bar', 'line', 'pie'],
});
const chartFormatsChatDetail = {
  ...salesByYearChatDetail, id: 'ch-charts', name: 'Net sales charts, Javier Castillo',
  messages: [
    { ...salesByYearChatDetail.messages[0], id: 'msg-c1', chatId: 'ch-charts', content: 'Show net sales by month and by store, and the return rates.' },
    {
      ...salesByYearChatDetail.messages[1], id: 'msg-c2', chatId: 'ch-charts',
      content: 'Net sales rose from **12,480,350.75** in January to **15,906,120.40** in June.',
      metadata: {
        ...salesByYearChatDetail.messages[1].metadata,
        stepResults: [
          nfStep(1, 'Net sales by month', [nfText('month', 'Month'), nfNumber('net_sales', 'Net sales', nfAmount)], nfMonths, {
            type: 'line', title: 'Net sales by month', xAxisLabel: 'Month', yAxisLabel: 'Net sales', valueFormat: nfAmount,
            categories: nfMonths.map((r) => r[0]), series: [{ label: 'Net sales', data: nfMonths.map((r) => r[1]) }], alternatives: ['bar', 'line', 'pie'],
          }),
          nfStep(2, 'Net sales by store', [nfText('store', 'Store'), nfNumber('net_sales', 'Net sales', nfAmount)], nfStores, nfBar('Net sales by store', 'Store', 'Net sales', nfStores, nfAmount, 'vertical')),
          nfStep(3, 'Net sales by store, ranked', [nfText('store', 'Store'), nfNumber('net_sales', 'Net sales', nfAmount)], nfStores, nfBar('Store ranking', 'Store', 'Net sales', nfStores, nfAmount, 'horizontal')),
          nfStep(4, 'Return rate by channel', [nfText('channel', 'Channel'), nfNumber('return_rate', 'Return rate', nfShare)], nfReturns, nfBar('Return rate by channel', 'Channel', 'Return rate', nfReturns, nfShare, 'vertical')),
          nfStep(5, 'Net sales share by store', [nfText('store', 'Store'), nfNumber('net_sales', 'Net sales', nfAmount)], nfStores, {
            type: 'pie', title: 'Net sales share by store', yAxisLabel: 'Net sales', valueFormat: nfAmount,
            slices: nfStores.map(([label, value]) => ({ label, value })), alternatives: ['bar', 'pie'],
          }),
          nfStep(6, 'Return rate and net sales by store', [nfText('store', 'Store'), nfNumber('return_rate', 'Return rate', nfShare), nfNumber('net_sales', 'Net sales', nfAmount)], nfScatter, {
            type: 'scatter', title: 'Return rate and net sales', xAxisLabel: 'Return rate', yAxisLabel: 'Net sales', xFormat: nfShare, valueFormat: nfAmount,
            points: nfScatter.map(([label, x, y]) => ({ label, x, y })), alternatives: ['scatter'],
          }),
        ],
      },
    },
  ],
};
/** Bring the nth chart of the answer into view; `point` puts the pointer on a mark of it, for the tooltip. */
async function showChart(p, nth, point) {
  const chart = p.getByTestId('answer-chart').nth(nth);
  await chart.evaluate((el) => el.scrollIntoView({ block: 'center' }));
  await p.waitForTimeout(600);
  if (point) {
    await chart.locator(point).nth(1).hover({ force: true });
    await p.waitForTimeout(600);
  }
}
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
const passedCheck = { status: 'passed' };
const llmProviders = [
  { id: 'p-1', type: 'anthropic', name: 'Anthropic', enabled: true, isDefault: true, model: 'claude-sonnet', lastTestedAt: ago(60), lastTestResult: true, lastTestMessage: 'OK', lastTestChecks: { connection: passedCheck, structuredOutput: passedCheck, toolCalling: passedCheck } },
  { id: 'p-2', type: 'openai', name: 'OpenAI', enabled: true, isDefault: false, model: 'gpt-4o', lastTestedAt: ago(60 * 24), lastTestResult: true, lastTestMessage: 'OK', lastTestChecks: { connection: passedCheck, structuredOutput: passedCheck, toolCalling: { status: 'failed', message: '400 Function tools with reasoning_effort are not supported for this model in /v1/chat/completions.' } } },
  { id: 'p-3', type: 'azure', name: 'Azure OpenAI', enabled: false, isDefault: false, model: 'gpt-4o', lastTestedAt: null, lastTestResult: null, lastTestMessage: null, lastTestChecks: null },
];
// The same providers with their models, as administrators see them (`?scope=all`, #1391).
const allChecksPassed = { connection: passedCheck, structuredOutput: passedCheck, toolCalling: passedCheck };
const toolCheckFailed = { ...allChecksPassed, toolCalling: { status: 'failed', message: 'The model answered without calling the tool.' } };
const adminModel = (providerId, id, model, name, description, change = {}) => ({
  id, providerId, model, name, description, enabled: true, isDefault: false, sharedWith: 'administrators', steps: null, position: 0, contextWindow: null, prices: null,
  lastTestedAt: ago(60 * 24), lastTestResult: true, lastTestMessage: 'OK', lastTestChecks: allChecksPassed, needsTest: false, createdAt: ago(60 * 24 * 30), updatedAt: ago(60 * 24), ...change,
});
const adminProvider = (id, type, name, config, models, change = {}) => ({
  id, type, name, enabled: true, isDefault: false, model: '', config, models, lastTestedAt: ago(60), lastTestResult: true, lastTestMessage: 'OK', lastTestChecks: null, createdAt: ago(60 * 24 * 30), updatedAt: ago(60), ...change,
});
const adminLlmProviders = [
  adminProvider('p-1', 'anthropic', 'Anthropic', { apiKey: '********' }, [
    adminModel('p-1', 'lm-1', 'claude-sonnet', 'Claude Sonnet', 'Balanced, for everyday questions', { isDefault: true }),
    adminModel('p-1', 'lm-2', 'claude-opus', 'Claude Opus', 'Best for hard analysis, slower', { sharedWith: 'some' }),
    adminModel('p-1', 'lm-3', 'claude-haiku', 'Claude Haiku', 'Fastest, for simple lookups'),
  ]),
  adminProvider('p-2', 'azure_openai', 'Azure OpenAI, Europe', { apiKey: '********', endpoint: 'https://sample.openai.azure.com', deployment: 'gpt-main' }, [
    adminModel('p-2', 'lm-4', 'gpt-main', 'GPT', 'Strong general model', { sharedWith: 'everyone' }),
  ], { lastTestChecks: { ...allChecksPassed, toolCalling: { status: 'failed', message: 'Function tools are not supported for this deployment.' } } }),
  adminProvider('p-3', 'openai_compatible', 'In-house models', { baseUrl: 'https://models.example.internal/v1', apiKey: '********' }, [
    adminModel('p-3', 'lm-5', 'house-70b', 'House large', 'Runs in our own data center'),
    adminModel('p-3', 'lm-6', 'house-8b', 'House small', 'For simple questions', { enabled: false, lastTestResult: false, lastTestChecks: toolCheckFailed, needsTest: true }),
  ]),
];
// The longest names the API allows: 100 characters for a model, and as long an ontology name.
const LONG_MODELS = [
  { ...ASK_MODELS[1], id: 'lm-long', name: 'Claude Opus for the quarterly analysis of maintenance spend, budgets and suppliers in all regions 20', description: 'The longest name an administrator can give a model, with a description that needs more than one line on a phone', isDefault: true },
  ...ASK_MODELS.slice(2),
];
const longNames = (method, path) => {
  const p = path.split('?')[0];
  if (method !== 'GET') return undefined;
  if (/\/llm\/models$/.test(p)) return { models: LONG_MODELS };
  if (/\/home\/summary$/.test(p)) return { ...HOME_SUMMARY, ontologies: HOME_SUMMARY.ontologies.map((o) => ({ ...o, name: 'Maintenance spend, budgets and suppliers of all regions and all plants since the start of the year' })) };
  if (/\/data-agent\/chats\/ch-6$/.test(p)) return { ...insightsChatDetail, model: { id: 'lm-long', name: LONG_MODELS[0].name }, ontology: { ...insightsChatDetail.ontology, name: 'Maintenance spend, budgets and suppliers of all regions and all plants since the start of the year' } };
  return undefined;
};
const oneModel = (method, path) => (method === 'GET' && /\/llm\/models$/.test(path) ? { models: ASK_MODELS.slice(0, 1), available: true } : undefined);
const openAnswerOptions = async (p) => {
  await p.getByRole('button', { name: 'Answer options' }).click();
  await p.getByRole('menuitemradio', { name: /^Deep research/ }).waitFor();
  await p.waitForTimeout(400);
};
const openModelList = async (p) => {
  await openAnswerOptions(p);
  await p.getByRole('menuitem', { name: /^Model/ }).click();
  await p.getByRole('menuitemradio', { name: /^Claude|^GPT/ }).first().waitFor();
  await p.waitForTimeout(400);
};
const modelRemoved = (method, path) => (method === 'GET' && /\/data-agent\/chats\/ch-6$/.test(path) ? { ...insightsChatDetail, model: { id: 'lm-1', name: 'Claude Sonnet' }, modelNotice: { code: 'model_unavailable', from: 'Claude Opus', to: 'Claude Sonnet' } } : undefined);
const noModelYet = { status: 'skipped', message: 'Not run: the provider has no model yet.' };
/** Who can use a model: a group and a person; the default model (lm-1) is everyone's. */
const modelAccess = (method, path) => {
  const id = /\/llm\/models\/([^/]+)\/access$/.exec(path)?.[1];
  if (method !== 'GET' || !id) return undefined;
  return {
    owner: null, myLevel: 'owner', canShare: true, isDefault: id === 'lm-1', everyone: null, everyoneGrantId: null,
    grants: [
      { id: 'mg-1', subject: { kind: 'group', id: 'g-modelers', name: 'Data modelers', detail: 2 }, level: 'use' },
      { id: 'mg-2', subject: { kind: 'user', id: 'u-javier', name: 'Javier Castillo', detail: 'javier.castillo@example.com' }, level: 'use' },
    ],
  };
};
/** Answers for the tests and refusals of the page. */
const llmAdminReplies = (method, path) => {
  if (method === 'POST' && /\/llm\/providers\/test$/.test(path)) return { success: true, message: 'The server answers and offers 3 models.', checks: { connection: { status: 'passed', message: 'The server answers and offers 3 models.' }, structuredOutput: noModelYet, toolCalling: noModelYet } };
  if (method === 'POST' && /\/llm\/providers\/[^/]+\/models\/test$/.test(path)) return { success: true, message: 'OK', checks: allChecksPassed, testToken: 'sample' };
  return undefined;
};
const fillModel = async (p) => {
  await p.getByRole('button', { name: 'Add model to In-house models' }).click();
  await p.getByLabel(/^Model ID/).fill('house-coder-30b');
  await p.getByLabel(/^Display name/).fill('House coder');
  await p.getByLabel(/^Short description/).fill('Good at SQL');
};
const passModelTest = async (p) => {
  await p.getByRole('button', { name: 'Test', exact: true }).click();
  await p.getByText('Test passed', { exact: true }).waitFor();
  await p.waitForTimeout(400);
};
const fillOwnServer = async (p) => {
  await p.getByRole('button', { name: 'Add provider' }).click();
  await p.getByRole('combobox', { name: /Provider type/ }).click();
  await p.getByRole('option', { name: 'OpenAI-compatible (your own server)' }).click();
  await p.getByLabel(/^Name/).first().fill('In-house models, test');
  await p.getByLabel(/^Server address/).fill('https://models-test.example.internal/v1');
};
// The "Add provider" dialog filled for the hosted providers (docs/guides/AI-PROVIDERS.md, #1571). Every key is made up.
const addProvider = async (p, type, fields) => {
  await p.getByRole('button', { name: 'Add provider' }).click();
  await p.getByRole('combobox', { name: /Provider type/ }).click();
  await p.getByRole('option', { name: type, exact: true }).click();
  for (const [label, value] of fields) await p.getByLabel(label).first().fill(value);
  await p.evaluate(() => document.activeElement?.blur());
  await p.mouse.move(2, 2);
  await p.waitForTimeout(500);
};
const providerTestPassed = (method, path) => (method === 'POST' && /\/llm\/providers\/test$/.test(path) ? { success: true, message: 'Connection successful', checks: allChecksPassed } : undefined);
// Users with their sign-in methods and status (epic #381, issue #391; mock 07).
const fixtureUser = (id, email, displayName, role, signInMethods, passwordStatus, extra = {}) => ({
  id, email, displayName, providerDisplayName: displayName, profileImageUrl: null, isActive: true, roles: [role],
  createdAt: ago(60 * 24 * 30), updatedAt: ago(60), signInMethods, passwordStatus, status: 'active', lockedUntil: null, dailyTokenCap: null, ...extra,
});
const users = [
  fixtureUser('u-1', 'maria.lopez@example.com', 'María López', 'admin', ['local', 'google'], 'set', { dailyTokenCap: 1_000_000 }),
  fixtureUser('u-2', 'daniel.rojas@example.com', 'Daniel Rojas', 'contributor', ['local'], 'set'),
  fixtureUser('u-3', 'ana.jimenez@example.com', 'Ana Jiménez', 'contributor', ['local'], 'must_change', { dailyTokenCap: 2_000_000 }),
  fixtureUser('invite:a-3', 'lucas.herrera@example.com', null, 'viewer', [], 'none', { status: 'invited' }),
  fixtureUser('u-5', 'javier.castillo@example.com', 'Javier Castillo', 'viewer', ['google'], 'none', { dailyTokenCap: 5_000_000 }),
  fixtureUser('u-6', 'paola.vargas@example.com', 'Paola Vargas', 'contributor', ['local'], 'locked', { dailyTokenCap: 2_000_000, lockedUntil: new Date(now + 3 * 60_000).toISOString() }),
  fixtureUser('u-7', 'tomas.guerrero@example.com', 'Tomás Guerrero', 'viewer', ['microsoft', 'local'], 'set', { isActive: false, status: 'disabled' }),
];
// #477: password sign-in is switched in Administration by the first administrator.
const AUTH_STATUS = {
  methods: {
    password: { enabled: true, setting: true, forced: false, canSwitch: true },
    google: { enabled: true, variable: 'GOOGLE_CLIENT_ID / GOOGLE_CLIENT_SECRET' },
    microsoft: { enabled: false, variable: 'MICROSOFT_CLIENT_ID / MICROSOFT_CLIENT_SECRET' },
  },
  users: { total: 7, withPassword: 5, withSso: 3, locked: 1, mustChange: 1, passwordOnly: 3 },
  initialAdmin: { email: 'maria.lopez@example.com', method: 'password', state: 'set_up' },
};
const allowlist = [
  { id: 'a-1', email: 'maria.lopez@example.com', addedBy: null, addedAt: ago(60 * 24 * 90), claimedBy: { id: 'u-1', email: 'maria.lopez@example.com' }, claimedAt: ago(60 * 24 * 90), notes: 'Initial admin' },
  { id: 'a-2', email: 'james.chen@example.com', addedBy: { id: 'u-1', email: 'maria.lopez@example.com' }, addedAt: ago(60 * 24 * 61), claimedBy: { id: 'u-2', email: 'james.chen@example.com' }, claimedAt: ago(60 * 24 * 60), notes: 'Data engineering' },
  { id: 'a-3', email: 'lena.fischer@example.com', addedBy: { id: 'u-1', email: 'maria.lopez@example.com' }, addedAt: ago(60 * 5), claimedBy: null, claimedAt: null, notes: 'Finance analyst' },
];
const userSettings = { theme: 'light', profile: { displayName: 'Maria Lopez', useProviderImage: true, customImageUrl: null }, defaultModelId: 'lm-2', updatedAt: ago(60), version: 3 };
// Settings > Access tokens: one of each status.
const accessTokens = [
  { id: 't-1', name: 'Nightly report script', tokenPrefix: 'pat_9f2c', durationValue: 90, durationUnit: 'days', expiresAt: ago(-60 * 24 * 71), lastUsedAt: ago(60 * 7), createdAt: ago(60 * 24 * 19), revokedAt: null },
  { id: 't-2', name: 'CI pipeline', tokenPrefix: 'pat_41be', durationValue: 1, durationUnit: 'months', expiresAt: ago(60 * 24 * 4), lastUsedAt: ago(60 * 24 * 5), createdAt: ago(60 * 24 * 34), revokedAt: null },
  { id: 't-3', name: 'Old laptop', tokenPrefix: 'pat_c07d', durationValue: 180, durationUnit: 'days', expiresAt: ago(-60 * 24 * 100), lastUsedAt: null, createdAt: ago(60 * 24 * 80), revokedAt: ago(60 * 24 * 40) },
];
const systemSettings = {
  apiDocs: { enabled: true },
  // Token budgets (#995): as the API starts, with no default cap.
  aiUsage: { defaultDailyTokenCap: null, warnAtPercent: 80, retentionDays: 365 },
  // Change history (#1172): as the API starts.
  changeHistory: { retentionDays: 365, fullCopyEvery: 25 },
  // Who can reach what (#1384): as a new installation starts.
  access: { publicChatLinks: { enabled: false }, contributorsCreateConnections: false },
  // How OpenAI and Azure OpenAI are called (#1562, #1563): as the API starts.
  llm: { openaiResponsesApi: { enabled: true }, azureOpenaiResponsesApi: { enabled: false } },
  ui: { allowUserThemeOverride: true }, features: { dataImports: true, webSearchEnabled: true, sharing: true },
  auth: { password: { minLength: 12, blockCommon: true, lockoutThreshold: 5, lockoutMinutes: 15 } },
  agents: {},
  // Semantic models card (SMQ.21, #484; SMC.10, #645; QDS.6, #672): domains, relationships between connections and datasets from a query, as the API defaults them.
  semanticModel: {
    domains: { enabled: true, max: 12 }, describe: { columnsPerCall: 40 }, evidence: { enabled: true, views: { enabled: true }, minFingerprints: 3, queryHistory: { enabled: false, defaultDays: 90, maxStatements: 50000 } }, context: { files: { maxPdfMb: 50, maxPages: 1000 }, wholeShare: 0.25, callShare: 0.4 }, crossSource: { enabled: true, sampleKeys: 5000, maxCandidates: 40 },
    queryDatasets: { enabled: true, maxQueryLength: 20000, testRowLimit: 50, testTimeoutSeconds: 30, ai: { enabled: true } },
    // #741 and DA6.1 (#845): how long suggestion traces are kept, and the output-token limit of a model call.
    traces: { retentionDays: 90 }, llm: { callTimeoutSeconds: 120, maxOutputTokens: 16000 },
  },
  // Ontology Doctor card (OD.13, #581), as the API defaults it.
  ontologyDoctor: {
    enabled: true, schedule: { enabled: true, quickTime: '06:00', quickTimeZone: 'America/Mexico_City', fullWeekday: 0, fullTime: '02:00', fullTimeZone: 'Europe/Madrid' }, quick: { timeoutSeconds: 120, maxQueryDatasets: 50 },
    full: { timeoutSeconds: 900, maxRelationships: 200, maxMetrics: 200, maxVerifiedQueries: 200, concurrency: 2, orphanWarnPercent: 1 },
    retention: { runsPerOntology: 200 }, renameSuggestion: { enabled: true },
  },
  // Deep research card (DRD.1, #447): a few limits changed from the defaults.
  dataAgent: {
    research: { maxSubQuestions: 6, maxQueries: 24, maxLlmCalls: 40, maxConceptToolCalls: 15, maxDurationSeconds: 420, maxParallel: 3, budgetUsd: 1.5, intermediateRowCap: 10000,
      investigation: { mode: 'tools', maxToolCallsPerSubQuestion: 24, maxProbesPerSubQuestion: 10, probeRowCap: 100 } },
    // DA5.1/DA5.2 (#471, #472): live activity and the model call time limit
    activity: { enabled: true, slowCallSeconds: 30, reasoningSummary: { enabled: false } },
    llm: { callTimeoutSeconds: 120, callMaxSeconds: 300, degenerateOutputChars: 4000, maxOutputTokens: 16000 },
    // DIAG.3/DIAG.5 (#517, #519) and ANS.4 (#975): Answers and diagnostics downloads, the history, and feedback in chats
    diagnostics: { enabled: true, retentionDays: 90 },
    feedback: { enabled: true },
    usage: { enabled: true, retentionDays: 365 },
    // Guards as the API defaults them: "Answers of the Data Agent" on the Ontology Doctor card (OD.17, #585), and the four
    // on Agent configuration (#736, #853, #855, #1233).
    guards: {
      sourceChanges: { enabled: false, maxAgeHours: 48 }, datasetsOnly: { enabled: true }, competingMeasures: { enabled: false }, periodCoverage: { enabled: true },
      partialAnswer: { mode: 'observe' },
    },
  },
  mcp: { enabled: true, allowDynamicRegistration: true, acceptClientMetadataDocuments: true, redirectHostAllowlist: ['chatgpt.com', 'claude.ai'], sessionIdleMinutes: 30, askQuestionTimeoutSeconds: 120 },
  updatedAt: ago(60 * 24), updatedBy: { id: 'u-1', email: 'maria.lopez@example.com' }, version: 7,
};
// TZ.9 (#1159): the next run of a clock time in a zone, for the shots only (the API works it out in the product).
function nextDoctorRun(time, zone, weekday) {
  const offset = (at) => {
    const p = Object.fromEntries(new Intl.DateTimeFormat('en-US', { timeZone: zone, hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit' })
      .formatToParts(at).map((x) => [x.type, x.value]));
    return Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute) - Math.floor(at.getTime() / 60000) * 60000;
  };
  const [h, m] = time.split(':').map(Number);
  for (let i = 0; i <= 8; i += 1) {
    const now = new Date();
    const day = new Date(now.getTime() + offset(now));
    const wall = Date.UTC(day.getUTCFullYear(), day.getUTCMonth(), day.getUTCDate() + i, h, m);
    const at = new Date(wall - offset(new Date(wall)));
    if (at > now && (weekday === undefined || new Date(wall).getUTCDay() === weekday)) return at;
  }
  return new Date();
}
function doctorPreview(time, zone, weekday) {
  const at = nextDoctorRun(time, zone, weekday);
  return { nextRunAt: at.toISOString(), utcTime: at.toISOString().slice(11, 16), utcWeekday: at.getUTCDay(), adjusted: 'none' };
}
function doctorGlobalSchedule() {
  const quick = doctorPreview('06:00', 'America/Mexico_City');
  const full = doctorPreview('02:00', 'Europe/Madrid', 0);
  return {
    enabled: true,
    quick: { time: '06:00', timeZone: 'America/Mexico_City', source: 'set', changedBy: null, changedAt: null, nextRunAt: quick.nextRunAt, utcTime: quick.utcTime },
    full: {
      time: '02:00', timeZone: 'Europe/Madrid', weekday: 0, source: 'set', changedBy: { id: 'u-8', displayName: 'Lucía Fernández' },
      changedAt: ago(60 * 24 * 23), nextRunAt: full.nextRunAt, utcTime: full.utcTime, utcWeekday: full.utcWeekday,
    },
  };
}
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

// DA5.2 (#472): the activity line. The `activity` events of DA5.1 say what the
// agent does inside each phase; without `atMs` the server below stamps the time
// since the stream started. Model names and texts are invented.
const ACT = (kind, detail = {}, phase = 'router', extra = {}) => ({ type: 'activity', kind, phase, detail, ...extra });
const ACTIVITY_HEAD = [
  { wait: 0, e: { type: 'message_start' } },
  { wait: 0, e: { type: 'phase_start', phase: 'router', description: 'Reading the question' } },
  { wait: 100, e: ACT('context_read', { followUp: false }) },
  { wait: 200, e: ACT('datasets_found', { count: 12, names: ['work_orders', 'assets', 'regions', 'crews'], more: 8 }, 'grounding') },
  { wait: 200, e: ACT('joins_resolved', { count: 3 }, 'grounding') },
  { wait: 100, e: ACT('llm_sent', { callIndex: 0, model: 'reasoning-large', effort: 'medium', promptTokens: 8400 }) },
  { wait: 700, e: ACT('llm_first_token', { callIndex: 0, waitedMs: 700 }) },
  { wait: 600, e: ACT('llm_thinking', { callIndex: 0, text: 'Overdue means open past its due date; region comes from the asset of each work order' }) },
  { wait: 700, e: ACT('llm_field', { callIndex: 0, field: 'route', summary: 'simple' }) },
  { wait: 300, e: ACT('llm_field', { callIndex: 0, field: 'datasets', summary: { count: 2, names: ['work_orders', 'assets'], more: 0 } }) },
  { wait: 0, e: { type: 'phase_complete', phase: 'router' } },
  { wait: 0, e: { type: 'phase_start', phase: 'sql_builder', description: 'Writing SQL' } },
  { wait: 100, e: ACT('llm_sent', { callIndex: 1, model: 'reasoning-large', effort: 'low', promptTokens: 5200 }, 'sql_builder') },
  { wait: 400, e: ACT('llm_first_token', { callIndex: 1, waitedMs: 400 }, 'sql_builder') },
  { wait: 300, e: ACT('llm_field', { callIndex: 1, field: 'sql', summary: { lines: 5 } }, 'sql_builder') },
  { wait: 300, e: ACT('llm_field', { callIndex: 1, field: 'sql', summary: { lines: 11 } }, 'sql_builder') },
  { wait: 300, e: ACT('llm_field', { callIndex: 1, field: 'sql', summary: { lines: 14 } }, 'sql_builder') },
];
const ACTIVITY_DONE = [
  ...ACTIVITY_HEAD,
  { wait: 200, e: { type: 'phase_complete', phase: 'sql_builder' } },
  ...STREAM_HEAD.slice(STREAM_HEAD.findIndex((x) => x.e.type === 'phase_start' && x.e.phase === 'executor')),
  { wait: 600, e: { type: 'text', content: ANSWERED_TEXT } },
  { wait: 0, e: { type: 'phase_complete', phase: 'explainer' } },
  { wait: 0, e: { type: 'message_complete', content: ANSWERED_TEXT, status: 'complete', metadata: { ...insightsChatDetail.messages[1].metadata, durationMs: 12_000 } } },
];
// A model call that sends nothing: slow notices, then a second attempt (times are the server's).
const ACTIVITY_SLOW = [
  { wait: 0, e: { type: 'message_start' } },
  { wait: 0, e: { type: 'phase_start', phase: 'router', description: 'Reading the question' } },
  { wait: 50, e: ACT('context_read', { followUp: true }, 'router', { atMs: 100 }) },
  { wait: 50, e: ACT('datasets_found', { count: 12, names: ['work_orders', 'assets', 'regions', 'crews'], more: 8 }, 'grounding', { atMs: 300 }) },
  { wait: 50, e: ACT('llm_sent', { callIndex: 0, model: 'reasoning-large', effort: 'medium', promptTokens: 8400 }, 'router', { atMs: 600 }) },
  { wait: 50, e: ACT('llm_slow', { callIndex: 0, waitedMs: 30_000 }, 'router', { atMs: 30_600 }) },
  { wait: 50, e: ACT('llm_slow', { callIndex: 0, waitedMs: 60_000 }, 'router', { atMs: 60_600 }) },
  { wait: 50, e: ACT('llm_retry', { callIndex: 0, attempt: 2, maxAttempts: 2, reason: 'timeout' }, 'router', { atMs: 60_700 }) },
];
// Deep research on the same line (mock 09): two sub-questions run at once.
const rbSpent = (sq, used, costUsd) => ({ ...rb(sq, used), costUsd, costKnown: true, budgetUsd: 2 });
const RESEARCH_ACTIVITY = [
  { wait: 0, e: { type: 'message_start' } },
  { wait: 0, e: { type: 'phase_start', phase: 'research_scope' } },
  { wait: 200, e: ACT('concept_lookup', { tool: 'search_concepts', concept: 'Maintenance cost', used: 2, limit: 15 }, 'research_scope') },
  { wait: 200, e: ACT('concept_lookup', { tool: 'get_concept', concept: 'Work order', used: 4, limit: 15 }, 'research_scope') },
  { wait: 200, e: ACT('concept_lookup', { tool: 'concept_neighbourhood', concept: 'Asset', used: 6, limit: 15 }, 'research_scope') },
  { wait: 300, e: { type: 'phase_complete', phase: 'research_scope' } },
  { wait: 0, e: { type: 'research_brief', brief: researchBrief } },
  { wait: 200, e: ACT('data_located', { datasets: 5, concepts: 3, unmapped: 1 }, 'research_locate') },
  { wait: 100, e: { type: 'sub_question_start', subQuestionId: 'sq1', text: researchBrief.subQuestions[0].text, purpose: 'Size of the rise', dependsOn: [], index: 1, total: 4 } },
  { wait: 100, e: ACT('llm_sent', { callIndex: 0, model: 'reasoning-large', effort: 'low' }, 'router', { subQuestionId: 'sq1' }) },
  { wait: 300, e: ACT('llm_field', { callIndex: 1, field: 'sql', summary: { lines: 9 } }, 'sql_builder', { subQuestionId: 'sq1' }) },
  { wait: 300, e: { type: 'tool_end', subQuestionId: 'sq1', stepId: 1, name: 'query_database', queryId: 'q1', result: '2 rows returned' } },
  { wait: 200, e: { type: 'sub_question_complete', subQuestionId: 'sq1', findingId: 'f1', status: 'confirmed', durationMs: 21000, queries: 2, budget: rbSpent(1, 6, 0.31) } },
  { wait: 0, e: { type: 'sub_question_start', subQuestionId: 'sq2', text: researchBrief.subQuestions[1].text, purpose: 'Where', dependsOn: ['sq1'], index: 2, total: 4 } },
  { wait: 0, e: { type: 'sub_question_start', subQuestionId: 'sq4', text: researchBrief.subQuestions[3].text, purpose: 'Who', dependsOn: [], index: 4, total: 4 } },
  { wait: 200, e: ACT('llm_sent', { callIndex: 0, model: 'reasoning-large', effort: 'low' }, 'router', { subQuestionId: 'sq2' }) },
  { wait: 100, e: ACT('llm_sent', { callIndex: 0, model: 'reasoning-large', effort: 'low' }, 'router', { subQuestionId: 'sq4' }) },
  { wait: 400, e: ACT('llm_field', { callIndex: 1, field: 'sql', summary: { lines: 22 } }, 'sql_builder', { subQuestionId: 'sq2' }) },
  { wait: 300, e: { type: 'phase_start', subQuestionId: 'sq4', phase: 'executor' } },
];
// DA6.16 (#860): a sub-question that searched again, looked at a sample and had a statement sent back.
const RESEARCH_STEPS = [
  ...RESEARCH_ACTIVITY.slice(0, RESEARCH_ACTIVITY.findIndex((x) => x.e.subQuestionId === 'sq2') + 1),
  { wait: 200, e: ACT('retrieve_done', { datasetsAdded: 2 }, 'research_investigate', { subQuestionId: 'sq2' }) },
  { wait: 300, e: ACT('probe_done', { rowCount: 37 }, 'research_investigate', { subQuestionId: 'sq2' }) },
  { wait: 300, e: ACT('submit_checked', { accepted: false, code: 'join_not_declared' }, 'research_investigate', { subQuestionId: 'sq2' }) },
];

const STREAMS = {
  live: STREAM_HEAD,
  research: RESEARCH_STREAM,
  activity: ACTIVITY_HEAD,
  'activity-done': ACTIVITY_DONE,
  'activity-slow': ACTIVITY_SLOW,
  'research-activity': RESEARCH_ACTIVITY,
  'research-dropped': RESEARCH_ACTIVITY,
  'research-steps': RESEARCH_STEPS,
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
  const t0 = Date.now();
  for (const { wait, e } of stream) {
    if (wait) await new Promise((r) => setTimeout(r, wait));
    if (res.destroyed) return;
    const event =
      e.type === 'message_start'
        ? { ...e, startedAt: Date.now() }
        : e.type === 'activity' && e.atMs === undefined
          ? { ...e, atMs: Date.now() - t0 }
          : e;
    res.write(`data: ${JSON.stringify(event)}\n\n`);
  }
  // `research-dropped` breaks off with no end of the answer (#817)
  if (name === 'done' || name === 'activity-done') res.end();
  else if (name === 'research-dropped') res.destroy();
  // `live` stays open: the page shows a running step until the shot is taken
});
const STREAM_PORT = PORT + 1;

// Sends the question from the composer and waits for the early table.
const askStreamingQuestion = async (p) => {
  // The docked composer's placeholder names the chat's ontology ("Ask a follow-up about …").
  const input = p.getByPlaceholder(/^Ask a /);
  await input.fill(STREAMING_QUESTION);
  await input.press('Enter');
  await p.getByTestId('step-result-preview').waitFor({ timeout: 20_000 });
  await p.waitForTimeout(1600);
  // The feed is the subject: bring it to the top of the thread (a phone would show only the table)
  await p.getByTestId('agent-progress-feed').evaluate((el) => el.scrollIntoView({ block: 'start' }));
  await p.waitForTimeout(400);
};

// DA5.2 (#472): the activity line. Sends the question and waits until the line
// names `text`; `open` presses the line to open its log. The line is brought to the top.
const askForActivity = (text, { open = false } = {}) => async (p) => {
  const input = p.getByPlaceholder(/^Ask a /);
  await input.fill(STREAMING_QUESTION);
  await input.press('Enter');
  await p.getByTestId('activity-line-text').filter({ hasText: text }).waitFor({ timeout: 20_000 });
  if (open) await p.getByRole('button', { name: /Activity log$/ }).click();
  await p.waitForTimeout(700);
  await p.getByTestId('agent-progress-feed').evaluate((el) => el.scrollIntoView({ block: 'start' }));
  await p.waitForTimeout(300);
};
// DA5.2: a Deep research run on the same line, two sub-questions running, its log open.
const askResearchActivity = async (p) => {
  await pickDeepResearch(p);
  const input = p.getByLabel('Your question');
  await input.fill(RESEARCH_QUESTION);
  await input.press('Enter');
  await p.getByTestId('activity-line-text').filter({ hasText: '2 sub-questions running' }).waitFor({ timeout: 20_000 });
  await p.waitForTimeout(500);
  await p.getByRole('button', { name: /Activity log$/ }).click();
  await p.waitForTimeout(700);
  await p.getByTestId('agent-progress-feed').evaluate((el) => el.scrollIntoView({ block: 'start' }));
  await p.waitForTimeout(300);
};

// #817 (mock 10 of docs/ux/mocks/long-running-work): the stream of a Deep research answer drops, and
// the chat cannot be read until the shot is taken.
let droppedAnswerAsked = false;
const ANSWER_CONNECTION_LOST = {
  mock: (method, p) => {
    if (method === 'POST' && /\/chats\/ch-8\/messages$/.test(p)) droppedAnswerAsked = true;
    if (method !== 'GET' || !droppedAnswerAsked || !/\/chats\/ch-8$/.test(p)) return undefined;
    return { status: 503, json: { code: 'SERVICE_UNAVAILABLE', message: 'Service unavailable' } };
  },
  action: async (p) => {
    await askResearchActivity(p);
    await p.getByText('Connection lost.').waitFor({ timeout: 20_000 });
    droppedAnswerAsked = false;
    await p.waitForTimeout(400);
  },
};
// The chat opened again while its answer is written: the line and log come from the stored activity.
const answerBeingWritten = {
  ...researchRunChatDetail,
  messages: [
    { id: 'msg-w1', chatId: 'ch-8', role: 'user', content: STREAMING_QUESTION, status: 'complete', createdAt: ago(1) },
    {
      id: 'msg-w2', chatId: 'ch-8', role: 'assistant', content: '', status: 'generating', createdAt: ago(1),
      metadata: {
        claimed: true,
        activity: ACTIVITY_HEAD.map(({ e }) => e).filter((e) => e.type === 'activity').map((e, i) => ({ kind: e.kind, phase: e.phase, detail: e.detail, atMs: e.atMs ?? i * 1400 })),
      },
    },
  ],
};
// The same answer after the person stopped it: it keeps what was written and the steps it took.
const answerStopped = {
  ...answerBeingWritten,
  messages: answerBeingWritten.messages.map((m) => (m.role === 'user' ? m : {
    ...m, status: 'cancelled', content: 'The Norte region had the most overdue work orders this month. Behind it come', metadata: { activity: m.metadata.activity },
  })),
};
const showStoredActivity = async (p) => {
  await p.getByTestId('activity-line').getByRole('button', { name: /Activity log$/ }).click();
  await p.waitForTimeout(500);
};
// DA6.16 (#860): a research run whose sub-question searched again, its log open over the running finding.
const askResearchSteps = async (p) => {
  await pickDeepResearch(p);
  const input = p.getByLabel('Your question');
  await input.fill(RESEARCH_QUESTION);
  await input.press('Enter');
  await p.getByTestId('research-finding-step').filter({ hasText: 'join not declared' }).waitFor({ timeout: 20_000 });
  await p.getByRole('button', { name: /Activity log$/ }).click();
  await p.waitForTimeout(700);
  await p.getByTestId('agent-progress-feed').evaluate((el) => el.scrollIntoView({ block: 'start' }));
  await p.waitForTimeout(300);
};
// DA6.16 (#860): the exploration of a finding, open under its evidence.
const openExploration = async (p) => {
  const finding = p.getByTestId('report-finding').nth(1);
  await finding.getByText(/^Permian accounts for/).click();
  await finding.getByRole('button', { name: /^Exploration \(/ }).click();
  await finding.getByTestId('exploration-entry').first().waitFor();
  await p.waitForTimeout(600);
  await finding.getByTestId('evidence-receipt').evaluate((el) => el.scrollIntoView({ block: 'start' }));
  await p.waitForTimeout(400);
};

// Asks the question and waits for the answer to end: the feed folds to one line.
const askAndWaitForAnswer = async (p) => {
  const input = p.getByLabel('Your question');
  await input.fill(STREAMING_QUESTION);
  await input.press('Enter');
  await p.getByRole('button', { name: /^Answered in/ }).waitFor({ timeout: 20_000 });
  await p.waitForTimeout(600);
};

// DA4.16: the mode control set to Deep research, with its hint, under a Standard answer.
// Deep research is chosen in the plus menu of the question box (#1394); on a phone in its sheet.
const pickDeepResearch = async (p) => {
  await openAnswerOptions(p);
  await p.getByRole('menuitemradio', { name: /^Deep research/ }).click();
  await p.getByText(/^Deep research plans the work/).waitFor();
  await p.waitForTimeout(300);
};
const chooseDeepResearch = async (p) => {
  await pickDeepResearch(p);
  await p.getByLabel('Your question').fill(RESEARCH_QUESTION);
  await p.getByTestId('investigate-further').scrollIntoViewIfNeeded();
  await p.waitForTimeout(400);
};
// DA4.16: a Deep research question sent and caught while it investigates.
const askResearchQuestion = async (p) => {
  await pickDeepResearch(p);
  const input = p.getByLabel('Your question');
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
  // The header shows an Insights button on a wide window and puts it in the More menu on a narrow one (epic #397).
  const button = p.getByRole('button', { name: 'Insights', exact: true });
  if (await button.isVisible()) await button.click();
  else {
    await p.getByRole('button', { name: 'More actions' }).click();
    await p.getByRole('menuitem', { name: 'Insights', exact: true }).click();
  }
  await p.getByTestId('sql-queries-section').waitFor();
  await p.waitForTimeout(500);
};

// Benchmarks (epic #237): sample figures, computed from seeded sample trials.
const BENCH = benchmarkFixtures({ root, ago, now });
const DOCTOR = doctorFixtures({ ago });
// #649: answers over two connections, and the suite that measures them.
const crossSourceRespond = crossSourceFixtures({
  ago, root, suiteDetail: BENCH.respond('GET', '/benchmarks/suites/knecta-fixture'),
  benchModel: BENCH.respond('GET', '/semantic-models/m-bench'), benchOntology: BENCH.respond('GET', '/ontologies/o-bench'),
})(smModel(models[0]));
// #677: datasets from a query on a model with two connections (query-dataset-fixtures.mjs).
const QDF = queryDatasetFixtures({ ago, baseModel: () => smModel(models[0]), smField, smExt, smRow, datasetRows: SM12_DATASET_ROWS, fieldRows: SM12_FIELD_ROWS, check: sma5Check });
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

// #512: "Show every concept" of o-1, a small ontology (13 concepts in 3 domains, two of them not connected),
// and the attributes its cards ask for (`GET /business/attributes?concept=...`).
const SMALL_CONCEPTS = [
  // [name, domain index, attributes: [name, value type, identifier]]
  ['Customer', 0, [['account number', 'Account Number', true], ['name', 'Text', false], ['segment', 'Segment Code', false], ['billing address', 'Address', false], ['credit limit', 'Money', false], ['is active', 'Flag', false]]],
  ['Invoice', 2, [['invoice number', 'Document Number', true], ['issued on', 'Date', false], ['amount due', 'Money', false], ['due date', 'Date', false], ['currency', 'Currency Code', false]]],
  ['Order', 0, [['order number', 'Document Number', true], ['ordered on', 'Date', false], ['status', 'Status Code', false], ['total amount', 'Money', false], ['channel', 'Channel Code', false], ['discount', 'Percent', false], ['note', null, false]]],
  ['Payment', 2, [['payment reference', 'Text', true], ['paid on', 'Date', false], ['amount', 'Money', false], ['method', 'Method Code', false]]],
  ['Product', 1, [['sku', 'Product Code', true], ['name', 'Text', false], ['list price', 'Money', false], ['category', 'Category Code', false]]],
  ['Promotion', 0, [['promotion code', 'Text', true], ['starts on', 'Date', false], ['ends on', 'Date', false]]],
  ['Return', 0, [['return number', 'Document Number', true], ['returned on', 'Date', false], ['reason', 'Reason Code', false], ['refund amount', 'Money', false]]],
  ['SalesRep', 0, [['employee number', 'Text', true], ['name', 'Text', false], ['quota', 'Money', false]]],
  ['Store', 1, [['store code', 'Site Code', true], ['name', 'Text', false], ['city', 'Text', false], ['opened on', 'Date', false], ['floor area', 'Area', false]]],
  ['Supplier', 1, [['supplier number', 'Text', true], ['name', 'Text', false], ['country', 'Country Code', false], ['lead time', 'Duration', false], ['rating', 'Score', false], ['payment terms', 'Text', false], ['contact', 'Text', false], ['website', 'Text', false], ['tax number', 'Text', false]]],
  ['TaxJurisdiction', 2, [['jurisdiction code', 'Text', true], ['tax rate', 'Percent', false]]],
  ['Territory', 0, [['territory code', 'Region Code', true], ['name', 'Text', false], ['annual target', 'Money', false]]],
  ['WeatherReading', 1, [['station', 'Text', true], ['read at', 'Timestamp', true], ['wind speed', 'Speed', false], ['temperature', 'Temperature', false], ['humidity', 'Percent', false]]],
];
const SMALL_LINKS = [['Customer', 'Territory'], ['SalesRep', 'Territory'], ['Customer', 'Order'], ['SalesRep', 'Order'], ['Order', 'Product'], ['Order', 'Return'], ['Supplier', 'Product'], ['Order', 'Invoice'], ['Invoice', 'Payment'], ['Customer', 'Invoice'], ['Order', 'Promotion'], ['Store', 'Order'], ['Store', 'Product']];
const SMALL_OVERVIEW = (() => {
  const names = SMALL_CONCEPTS.map((c) => c[0]);
  const links = SMALL_LINKS.map(([a, b]) => [names.indexOf(a), names.indexOf(b)].sort((x, y) => x - y));
  const degree = names.map((_, i) => links.filter((l) => l.includes(i)).length);
  return { names, domain: SMALL_CONCEPTS.map((c) => c[1]), degree, status: names.map(() => 3), domains: ['Sales', 'Stores and products', 'Finance'], links: links.flat() };
})();
const smallAttributes = (q) => ({
  layerVersion: 4,
  items: q.getAll('concept').flatMap((name) => {
    const c = SMALL_CONCEPTS.find((x) => x[0] === name);
    if (!c) return [];
    const all = c[2].map(([n, valueType, identifier]) => ({ name: n, valueType, identifier }));
    return [{ concept: name, total: all.length, attributes: all.slice(0, 8) }];
  }),
});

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

/** Bring a part of the page to the middle of its scroll area (#649 shots). */
async function centreOn(p, testId) {
  await p.getByTestId(testId).last().evaluate((el) => el.scrollIntoView({ block: 'center' }));
  await p.waitForTimeout(600);
}

// BO.11: the problem the YAML editor shows in the edit shot.
const YAML_PROBLEM = {
  severity: 'error', code: 'unknown_reference', document: 'ontology', suggestion: 'Territory',
  message: 'Teritory is not a concept in this ontology. Did you mean Territory?',
  path: '/concepts/3/relationships/1/roles/0/concept', concept: 'Customer', conceptPath: '/relationships/1/roles/0/concept',
};

/** Misspell the role of Customer.belongs_to in the YAML editor (BO.11 edit shot). */
/** #1343: the step "Tables", in the warehouse with 196 databases. */
const wizardSearch = async (p, text) => {
  await p.getByRole('searchbox', { name: 'Search tables' }).fill(text);
  await p.getByRole('list', { name: 'Tables', exact: true }).waitFor();
  await p.waitForTimeout(500);
};
const wizardBrowse = async (p) => {
  await p.getByRole('combobox', { name: 'Connection to browse' }).click();
  await p.getByRole('option', { name: 'Almacén de ventas' }).click();
  await p.getByRole('searchbox', { name: 'Filter databases' }).fill('demo');
  await p.getByRole('button', { name: 'VENTAS_DEMO', exact: true }).click();
  await p.getByRole('button', { name: /^VENTAS/ }).last().click();
  await p.getByRole('button', { name: 'Add the whole schema' }).waitFor();
  await p.waitForTimeout(500);
};
const scrollTop = async (p) => { await p.evaluate(() => window.scrollTo(0, 0)); await p.waitForTimeout(500); };

/** #896: fills the New connection page and tests it. */
async function fillNewConnection(p) {
  await p.getByRole('textbox', { name: /^Connection Name/ }).fill('Sucursales Guanacaste');
  await p.getByRole('textbox', { name: 'Description' }).fill('Ventas de las sucursales, solo lectura');
  await p.getByRole('textbox', { name: /^Host/ }).fill('db.ejemplo.test');
  await p.getByRole('textbox', { name: /^Database Name/ }).fill('sucursales');
  await p.getByRole('textbox', { name: /^Username/ }).fill('lectura_valeria');
  await p.getByLabel(/^Password/).fill('solo-un-ejemplo');
  await p.getByRole('button', { name: 'Test connection' }).click();
  await p.getByText(/^Connection successful/).waitFor();
  await p.evaluate(() => { document.activeElement?.blur(); window.scrollTo(0, 0); });
  await p.waitForTimeout(500);
}
const testConnectionOk = (method, path) => (method === 'POST' && /\/connections\/test$/.test(path.split('?')[0]) ? { success: true, message: 'Connection successful', latencyMs: 84 } : undefined);
/** Step 1's screens are taken at the tablet the owner used (#890), not the 768px one of other shots. */
const MODEL_YAML = `version: 0.1.1
semantic_model:
  - name: sales_and_customers
    description: Sales and customers across 18 tables
    datasets:
      - name: orders
        source: retail.public.orders
        primary_key: [order_id]
        fields:
          - name: status
            description: Status of the order. TEST orders are left out of sales.
            expression:
              dialects:
                - dialect: ANSI_SQL
                  expression: status
    relationships:
      - name: orders_to_stores
        from: orders
        to: stores
        from_columns: [store_code]
        to_columns: [code]
    metrics:
      - name: net_sales
        description: Sales without returns and test orders.
        expression:
          dialects:
            - dialect: ANSI_SQL
              expression: SUM(orders.total_amount)
`;
const WIZARD_SIZES = { tablet: { width: 900, height: 1180 } };
const wizardShot = (name, extra) => ({ name, path: '/semantic-models/new?draft=d-tables', viewports: ['desktop', 'tablet', 'phone'], modes: ['light', 'dark'], sizes: WIZARD_SIZES, settle: 1000, ...extra });
/** #1343: the step "Tables"; `answer` changes what a search answers. */
const tablesShot = (name, { answer, usage, ...extra }) => wizardShot(`semantic-model-wizard-tables-${name}`, {
  tall: true,
  respond: (method, path) => {
    const url = new URL(path, 'http://x');
    if (url.pathname.endsWith('/catalog/connections')) return CAT_ALL;
    if (answer && url.pathname.endsWith('/catalog/tables')) return answer(catalogTables(url.searchParams));
    if (usage && url.pathname.endsWith(`/connections/${LARGE_CONNECTION.id}/query-history`)) return QUERY_HISTORY_ON;
    if (usage && url.pathname.endsWith('/catalog/usage')) return usage;
    return undefined;
  },
  ...extra,
});

/** #643: a text of so many words, as a glossary file would hold. */
const contextWords = (count) => Array.from({ length: Math.ceil(count / 8) }, (_, i) => `- Termino ${i + 1}: lo que significa en ventas`).join('\n').split(/(?<=\s)/).slice(0, count).join('');
/** #1340: the notes of the draft on the steps after Name. */
const CONTEXT_TEXT = `# Business
We sell industrial parts to distributors in Costa Rica, Panamá and Colombia.
An "order" is a customer order. A "purchase order" is what we send a supplier.

# How the connections relate
ORDER_LINES.PRODUCT_SKU in Ventas Warehouse is the same code as
purchase_orders.item_code in Operaciones. Customer ids do not match: the
warehouse uses CUSTOMER_KEY, the ERP uses the tax id (cedula_juridica).

# Rules
Net sales exclude returns and orders with STATUS = 'TEST'.
Fiscal year starts on October 1. Amounts are in USD unless the column ends in _CRC.

# Ignore
Columns that start with ETL_ and every table in the audit schema.
`;
/** #1337: a file of a stored context, as `GET .../context` returns it. */
const contextFile = (id, fileName, facts) => ({
  id, kind: 'file', title: fileName, text: 'Texto del archivo.', addedBy: SMS_CONTEXT.updatedBy, addedAt: ago(60 * 24 * 3),
  fileName, mime: 'application/pdf', bytes: 3_400_000, pages: null, pagesWithoutText: 0, chars: 90_000, readStatus: 'read', readCode: null, ...facts,
});
/** #1337: a context with a file of each state. Of the uploaded ones the first is at page 31 of 58, the second is read. */
let contextUploads = 0;
const contextFilesRespond = (method, path) => {
  const file = { fileId: 'cf-9', jobId: 'cj-9', staged: true, kind: 'file', fileName: 'Política de devoluciones.pdf', mime: 'application/pdf', bytes: 2_100_000, pages: 58, pagesRead: 31, pagesWithoutText: null, chars: null, readStatus: null, readCode: null };
  const progress = {
    kind: 'context_file', status: 'running', percent: 53, stepIndex: 1, stepCount: 3, steps: [{ key: 'read_file', state: 'running', done: 31, total: 58, errorCode: null }, { key: 'save_text', state: 'waiting', done: null, total: null, errorCode: null }, { key: 'split_sections', state: 'waiting', done: null, total: null, errorCode: null }],
    startedAt: ago(0), finishedAt: null, updatedAt: ago(0), startedBy: { id: 'u-1', name: 'María López' }, errorCode: null, canCancel: true, canRetry: false,
  };
  if (/\/semantic-models\/m-1\/context\/files/.test(path)) {
    if (method === 'POST') contextUploads += 1;
    const second = method === 'POST' ? contextUploads % 2 === 0 : path.endsWith('cf-10');
    if (second) return { ...file, fileId: 'cf-10', jobId: 'cj-10', fileName: 'Política de precios.pdf', pages: 61, pagesRead: 61, pagesWithoutText: 0, chars: 150_000, words: 24_000, readStatus: 'read', progress: null };
    return { ...file, progress };
  }
  if (method !== 'GET' || !/\/semantic-models\/m-1\/context$/.test(path)) return undefined;
  return {
    ...SMS_CONTEXT,
    parts: [
      { id: 'cp-1', kind: 'text', title: '', text: SMS_CONTEXT.context, addedBy: SMS_CONTEXT.createdBy, addedAt: ago(60 * 24 * 9) },
      contextFile('cp-2', 'Glosario de ventas.md', { mime: 'text/markdown', bytes: 112_000, words: 18_400 }),
      contextFile('cp-3', 'Diccionario de datos ERP.pdf', { pages: 214, chars: 610_000 }),
      contextFile('cp-4', 'Acuerdos con proveedores.pdf', { pages: 40, pagesWithoutText: 6, readStatus: 'partial', readCode: 'NO_TEXT' }),
      contextFile('cp-5', 'Manual escaneado 2019.pdf', { pages: 96, pagesWithoutText: 96, text: '', chars: 0, readStatus: 'unreadable', readCode: 'NO_TEXT' }),
    ],
  };
};
/** #1348: "Where this comes from" of some elements of m-1, by element id, in the shape of the elements API. */
const PROVENANCE = {
  'ds-1': [{ kind: 'catalog' }, { kind: 'document', partId: 'cp-3', sectionId: 'cs-12', pageFrom: 12, pageTo: 14 }],
  'fd-1': [{ kind: 'document', partId: 'cp-3', sectionId: 'cs-12', pageFrom: 12, pageTo: 14 }, { kind: 'note', partId: 'cp-1', sectionId: 'cs-1' }, { kind: 'profile' }],
  'sr-4': [
    { kind: 'sql_file', partId: 'cp-6', statements: 9, fingerprints: 4 }, { kind: 'view', viewName: 'ventas.v_ingresos' },
    { kind: 'document', partId: 'cp-3', sectionId: 'cs-14', pageFrom: 14, pageTo: 14 }, { kind: 'profile' },
  ],
  'sr-6': [{ kind: 'sql_file', partId: 'cp-6', statements: 1, fingerprints: 1 }, { kind: 'document', partId: 'cp-3', sectionId: 'cs-14', pageFrom: 14, pageTo: 14 }],
  'sm-1': [{ kind: 'view', viewName: 'ventas.v_ingresos' }, { kind: 'note', partId: 'cp-1', sectionId: 'cs-1' }, { kind: 'document', partId: 'cp-0', sectionId: 'cs-90', pageFrom: 3, pageTo: 3 }],
};
const provenanceRespond = (method, path) => {
  if (/\/semantic-models\/m-1\/context\/sections\/cs-12$/.test(path)) {
    return {
      id: 'cs-12', partId: 'cp-3', title: 'Diccionario de datos ERP.pdf', fileName: 'Diccionario de datos ERP.pdf', kind: 'file', heading: '3.2 Pedidos de venta', pageFrom: 12, pageTo: 14,
      text: [
        'Tabla ORDERS. Una fila por pedido confirmado por el cliente.',
        'ORDER_DATE: día en que el cliente hizo el pedido. No es la fecha de entrega (SHIP_DATE).\nSTATUS: etapa del pedido. Valores: placed, shipped, delivered, returned.\nTAX_AMOUNT: impuesto cobrado, en la moneda del pedido.',
        'Los pedidos con STATUS = \'TEST\' son de prueba y no cuentan en ningún informe. En la pantalla del ERP aparecen con la marca <b>PRUEBA</b>.',
        'Un pedido pertenece a una sola tienda. STORE_CODE usa los mismos códigos que CODE en la tabla STORES; el campo STORE_ID es de un sistema anterior.',
      ].join('\n\n'),
    };
  }
  if (/\/semantic-models\/m-1\/context$/.test(path)) {
    const context = contextFilesRespond(method, path);
    return context && { ...context, parts: [...context.parts, contextFile('cp-6', 'consultas.sql', { kind: 'sql', mime: 'application/sql', bytes: 48_000 })] };
  }
  if (method !== 'GET' || !/\/semantic-models\/m-1\/elements(\/[^/?]+)?(\?|$)/.test(path)) return undefined;
  const body = respond(method, path);
  const withSource = (row) => (PROVENANCE[row.id] ? { ...row, provenance: PROVENANCE[row.id], ...(row.id === 'sr-4' ? { evidence: { ...row.evidence, candidateSource: 'query_join' } } : {}) } : row);
  return body?.items ? { ...body, items: body.items.map(withSource) } : body && withSource(body);
};
// #1350: the review order of m-1, by a short form of the API's rules (review-score.ts)
const REVIEW_SOURCES = {
  ...PROVENANCE,
  'sr-4': [{ kind: 'query_history', statements: 3120, fingerprints: 42 }, { kind: 'document', partId: 'cp-3', sectionId: 'cs-14', pageFrom: 14, pageTo: 14 }],
  'sm-2': [{ kind: 'sql_file', partId: 'cp-6', statements: 14, fingerprints: 5 }],
  'sm-4': [{ kind: 'view', viewName: 'ventas.v_devoluciones' }],
  'ds-3': [{ kind: 'document', partId: 'cp-3', sectionId: 'cs-9', pageFrom: 9, pageTo: 9 }],
  'sr-1': [{ kind: 'catalog' }], 'sr-2': [{ kind: 'catalog' }], 'sr-3': [{ kind: 'catalog' }],
};
const reviewed = (row) => {
  const provenance = REVIEW_SOURCES[row.id] ?? null;
  const namesOnly = (provenance ?? []).every((e) => e.kind === 'catalog' || e.kind === 'profile');
  const uses = (provenance ?? []).reduce((sum, e) => sum + (e.statements ?? (e.kind === 'view' ? 1 : 0)), 0);
  const checked = row.kind === 'relationship' || row.kind === 'metric';
  const risks = [
    ['check_failed', row.checkStatus === 'failed' && 300], ['check_inconclusive', row.checkStatus === 'inconclusive' && 200], ['not_checked', checked && row.checkStatus === 'not_checked' && 100],
    ['model_suggested', row.origin === 'model_suggested' && 20], ['inferred', row.origin === 'inferred' && 15], ['names_only', namesOnly && 10],
  ].filter(([, points]) => points);
  const risk = risks.reduce((sum, [, points]) => sum + points, 0);
  return { row: { ...row, provenance, review: { rank: risk >= 200 ? 'high' : risk >= 25 ? 'medium' : 'low', reasons: [...risks.map(([code]) => code), ...(uses >= 10 ? ['used_often'] : [])].slice(0, 4), uses: uses || null } }, risk, uses, namesOnly };
};
const sm1350Respond = (method, path) => {
  const { pathname, searchParams: q } = new URL(path, 'http://x');
  if (method !== 'GET' || !/\/semantic-models\/m-1\/elements$/.test(pathname)) return provenanceRespond(method, path);
  const all = new URLSearchParams([...q].filter(([k]) => k !== 'sort' && k !== 'source'));
  all.set('pageSize', '100');
  const kinds = q.get('kind') ? [q.get('kind')] : ['relationship', 'metric', 'dataset', 'field'];
  let rows = kinds.flatMap((kind) => { all.set('kind', kind); return smElements(all).items; }).map(reviewed);
  if (q.get('status')) rows = rows.filter((r) => r.row.reviewStatus === q.get('status'));
  if (q.get('source')) rows = rows.filter((r) => r.namesOnly);
  const waits = (r) => Number(r.row.reviewStatus === 'needs_review');
  rows.sort((a, b) => (q.get('sort') === 'review' ? waits(b) - waits(a) || b.risk - a.risk || b.uses - a.uses : 0) || a.row.key.localeCompare(b.row.key));
  const pageSize = Number(q.get('pageSize') ?? 50);
  return { items: rows.slice(0, pageSize).map((r) => r.row), total: rows.length, page: 1, pageSize, totalPages: Math.max(1, Math.ceil(rows.length / pageSize)), modelVersion: 7 };
};
/** #1350: the run of #646 with the three blocks: a connection whose views cannot be read, and its SQL file in their place. */
const SM1350_REPORT = {
  ...SM646_REPORT,
  metrics: { ...SM646_REPORT.metrics, kept: 12, rejected: 1, checks: { passed: 10, inconclusive: 0, failed: 1, notChecked: 2 }, ran: 11 },
  evidence: {
    ...SM1347_EVIDENCE,
    sources: [
      SM1347_EVIDENCE.sources[0],
      sm1347Source({ sourceKey: 'operaciones', status: 'skipped', code: 'not_supported' }),
      { ...SM1347_EVIDENCE.sources[2], sourceKeys: ['operaciones'] },
    ],
  },
};
const sm1350RunRespond = (method, path) => {
  const body = sm646Respond(method, path);
  return Array.isArray(body) && /\/semantic-models\/m-1\/runs$/.test(new URL(path, 'http://x').pathname) ? body.map((run) => ({ ...run, report: SM1350_REPORT })) : body;
};
/** #1348: brings the block into the picture. */
const toWhereFrom = async (p) => {
  await p.getByRole('list', { name: 'Where this comes from' }).last().evaluate((el) => el.scrollIntoView({ block: 'center' }));
  await p.waitForTimeout(300);
};
/** #1341: the Context card of the model page, the editor, what a change affects and the update (mocks 07 to 12). */
const CARD_NOTES = `Net sales exclude returns and orders with STATUS = 'TEST'.
Fiscal year starts on July 1.
An "order" is a customer order. A "purchase order" is what we send a supplier.`;
const CARD_NEW_NOTE = 'A customer is active when it has an order in the last 12 months.';
/** Uploaded again: a file replaces the one of its own name. */
const CARD_POLICY = 'Política de devoluciones.pdf';
const CARD_ACTIVE = 'Clientes activos.md';
const cardContext = (parts, over = {}) => {
  const context = parts.map((x) => x.text).filter(Boolean).join('\n\n') || null;
  return { ...SMS_CONTEXT, createdBy: { id: 'u-2', name: 'María López' }, updatedBy: { id: 'u-2', name: 'María López' }, updatedAt: ago(200), context, length: context?.length ?? 0, parts, ...over };
};
const cardParts = (notes, { newPolicy = false } = {}) => [
  { id: 'cp-1', kind: 'text', title: '', text: notes, addedBy: { id: 'u-2', name: 'María López' }, addedAt: ago(200) },
  contextFile('cp-2', 'Glosario de ventas.md', { mime: 'text/markdown', bytes: 112_000, words: 18_400 }),
  contextFile('cp-3', 'Diccionario de datos ERP.pdf', { pages: 214, chars: 610_000 }),
  newPolicy ? contextFile('cf-10', CARD_POLICY, { pages: 61 }) : contextFile('cp-4', CARD_POLICY, { pages: 58 }),
];
const CARD_BEFORE = cardContext(cardParts(CARD_NOTES));
const CARD_AFTER = cardContext([...cardParts(CARD_NOTES, { newPolicy: true }), contextFile('cf-11', CARD_ACTIVE, { mime: 'text/markdown', bytes: 2_400, words: 380 })], { updatedAt: ago(0), modelVersion: 8 });
const CARD_EMPTY = cardContext([], { createdBy: null, updatedBy: null, updatedAt: null });
const CARD_IMPACT = {
  changes: [
    { kind: 'file_replaced', partId: 'cp-4', title: CARD_POLICY, everything: false, datasets: ['returns', 'order_lines'], metrics: ['net_sales', 'return_rate'] },
    { kind: 'file_added', partId: null, title: CARD_ACTIVE, everything: false, datasets: ['customers'], metrics: ['active_customers', 'orders_per_customer'] },
  ],
  everything: false, datasets: ['customers', 'order_lines', 'returns'], metrics: ['active_customers', 'net_sales', 'orders_per_customer', 'return_rate'], unchanged: false,
};
const CARD_IMPACT_ALL = {
  changes: [{ kind: 'note_changed', partId: 'cp-1', title: '', everything: true, datasets: SM_DOCUMENT.semantic_model[0].datasets.map((d) => d.name), metrics: ['active_customers', 'net_sales', 'return_rate'] }, CARD_IMPACT.changes[0]],
  everything: true, datasets: SM_DOCUMENT.semantic_model[0].datasets.map((d) => d.name), metrics: ['active_customers', 'net_sales', 'return_rate'], unchanged: false,
};
const CARD_WAITING = [
  ['relationship', 'orders_to_returns'], ['field', 'orders.status'], ['metric', 'net_sales'], ['metric', 'return_rate'],
];
const CARD_UPDATE_RUN = smRun('r-ctx', 0, {
  completedAt: ago(0),
  report: {
    ...SM_REGENERATION_RUN.report,
    regeneration: {
      ...SM_REGENERATION_RUN.report.regeneration, scope: 'context_change', datasets: ['customers', 'order_lines', 'orders', 'returns'], includeMetrics: true,
      merge: { ...SM_REGENERATION_RUN.report.regeneration.merge, proposals: 4 }, items: { proposals: CARD_WAITING.map(([kind, key]) => `${kind}:${key}`) },
    },
  },
});
const cardWaitingRow = ([kind, key], i) => ({
  ...SM_METRICS[0], id: `pw-${i}`, kind, key, name: key.split('.').at(-1), dataset: kind === 'field' ? 'orders' : null, reviewStatus: 'accepted', regeneratedProposal: { runId: 'r-ctx', summary: {} },
});
/** `after`: the page after a save; the GET answers the new context once it is written. */
const contextCard = ({ context = CARD_BEFORE, impact = CARD_IMPACT, runs = SM_RUNS, runRefused } = {}) => {
  let saved = false;
  let uploads = 0;
  return (method, path) => {
    const p = path.split('?')[0];
    const q = new URLSearchParams(path.split('?')[1] ?? '');
    // The page is loaded again for the next size
    if (p.endsWith('/auth/refresh')) { saved = false; uploads = 0; }
    if (/\/m-1\/context\/impact$/.test(p)) return impact;
    // `cardAddFile` adds CARD_ACTIVE after the policy
    if (method === 'POST' && /\/m-1\/context\/files$/.test(p)) uploads += 1;
    if (p.endsWith('/context/files/cf-11') || (method === 'POST' && /\/m-1\/context\/files$/.test(p) && uploads > 1)) return { fileId: 'cf-11', jobId: 'cj-11', staged: true, kind: 'file', fileName: CARD_ACTIVE, mime: 'text/markdown', bytes: 2_400, pages: null, pagesRead: null, pagesWithoutText: null, chars: 2_300, words: 380, readStatus: 'read', progress: null };
    if (/\/m-1\/context\/files/.test(p)) return { fileId: 'cf-10', jobId: 'cj-10', staged: true, kind: 'file', fileName: CARD_POLICY, mime: 'application/pdf', bytes: 2_100_000, pages: 61, pagesRead: 61, pagesWithoutText: 0, chars: 150_000, words: 24_000, readStatus: 'read', progress: null };
    if (/\/m-1\/context$/.test(p)) {
      if (method !== 'GET') { saved = true; return CARD_AFTER; }
      return saved ? CARD_AFTER : context;
    }
    if (method === 'POST' && /\/m-1\/runs$/.test(p)) return runRefused ? undefined : CARD_UPDATE_RUN;
    if (method !== 'GET') return undefined;
    if (/\/semantic-models\/runs\/r-ctx$/.test(p)) return CARD_UPDATE_RUN;
    if (/\/m-1\/runs$/.test(p)) return saved && !runRefused ? [CARD_UPDATE_RUN, ...SM_RUNS] : runs;
    if (saved && !runRefused && /\/m-1\/elements$/.test(p) && q.get('sort') !== 'review') {
      const items = CARD_WAITING.map(cardWaitingRow).filter((r) => r.kind === q.get('kind'));
      return { items, total: items.length, page: 1, pageSize: 100, totalPages: 1, modelVersion: 9 };
    }
    if (/\/semantic-models\/m-1$/.test(p)) return { ...smModel(models[0]), name: 'Ventas y operaciones', description: 'Orders, returns and supplier purchases', modelVersion: saved ? 8 : 7, hasGenerationContext: saved || context.context !== null };
    return undefined;
  };
};
const cardNewPolicy = async (p) => {
  await p.getByLabel('Files to add', { exact: true }).setInputFiles({ name: CARD_POLICY, mimeType: 'application/pdf', buffer: Buffer.from('%PDF-1.7') });
  await p.getByText('New', { exact: true }).waitFor();
  // The stored one: the new one is under it
  await p.getByRole('button', { name: `Remove ${CARD_POLICY}` }).first().click();
  await p.waitForTimeout(900);
};
/** A changed note and a file uploaded again. */
const cardEdit = async (p) => {
  await p.getByRole('button', { name: 'Edit context' }).click();
  await p.getByRole('dialog', { name: /Edit context/ }).getByRole('textbox', { name: 'Context' }).press('Control+End');
  await p.getByRole('textbox', { name: 'Context' }).pressSequentially(`\n${CARD_NEW_NOTE}`);
  await cardNewPolicy(p);
};
/** Files only: a changed note would affect the whole model. */
const cardAddFile = async (p) => {
  await p.getByRole('button', { name: 'Edit context' }).click();
  await cardNewPolicy(p);
  await p.getByLabel('Files to add', { exact: true }).setInputFiles({ name: CARD_ACTIVE, mimeType: 'text/markdown', buffer: Buffer.from('# Clientes activos') });
  await p.getByRole('button', { name: `Remove ${CARD_ACTIVE}` }).waitFor();
  await p.getByText('New', { exact: true }).nth(1).waitFor();
};
const cardImpactOf = (edit) => async (p) => {
  await edit(p);
  await p.getByRole('dialog').getByRole('button', { name: 'Save', exact: true }).click();
  await p.getByRole('radio', { name: /Save only/ }).waitFor();
  await p.waitForTimeout(500);
};
const cardImpact = cardImpactOf(cardAddFile);
const cardSave = async (p) => {
  await cardImpact(p);
  await p.getByRole('button', { name: 'Save and update' }).click();
};
/** The history with a changed context and the update after it, as its two newest versions. */
const contextHistory = (method, path) => {
  const body = HISTORY.respond(method, path);
  if (method === 'GET' && /\/semantic-models\/m-1$/.test(path)) return { ...body, modelVersion: 50 };
  if (!body?.items || !/\/history$/.test(path.split('?')[0])) return body;
  const [newest] = body.items;
  const maria = { id: 'u-maria', displayName: 'María López' };
  const own = (version, minutes, action, over) => ({ ...newest, version, action, createdAt: ago(minutes), actor: maria, current: false, labels: [], counts: {}, elementCount: 0, ...over });
  return {
    ...body, currentVersion: 50, total: body.total + 2,
    items: [
      own(50, 2, 'regenerated', { regenerationScope: 'context_change', current: true, labels: [{ kind: 'dataset', key: 'returns', fields: ['description'] }], counts: { dataset: { added: 0, changed: 3, removed: 0, affected: 0 }, metric: { added: 0, changed: 4, removed: 0, affected: 0 } }, elementCount: 7 }),
      own(49, 6, 'context_updated', { contextChange: { notesAdded: 0, notesChanged: 0, notesRemoved: 0, filesAdded: 1, filesReplaced: 1, filesRemoved: 0 } }),
      { ...newest, current: false }, ...body.items.slice(1),
    ],
  };
};
const cardShot = (name, extra) => ({ name: `semantic-model-context-${name}`, path: '/semantic-models/m-1', viewports: ['desktop', 'phone'], modes: ['light', 'dark'], settle: 1200, ...extra });

/** #643: what `context/measure` answers for a request, against a window of `window` tokens (null: not known). */
function measureAnswer({ parts = [], tables, columns }, window = 1_000_000) {
  const characters = parts.map((x) => (x.kind === 'file' ? `### File: ${x.title}\n${x.text}` : x.text)).join('\n\n').length;
  const tokensEstimate = Math.ceil(characters / 4);
  const perRunCalls = tables === undefined ? null : tables * Math.max(1, Math.ceil(columns / tables / 40)) + 4;
  return {
    characters, tokensEstimate, estimateMethod: 'characters_per_4', modelWindowTokens: window,
    share: window && tokensEstimate / window, fitsOneCall: window && tokensEstimate <= window,
    perRunCalls, perRunTokensEstimate: perRunCalls && perRunCalls * tokensEstimate,
    // #1339: up to a quarter of the window every step reads all of it
    mode: window && (tokensEstimate <= window * 0.25 ? 'whole' : 'selected'),
    limits: { windowTokens: window ?? 120_000, windowKnown: window !== null, wholeTokens: (window ?? 120_000) * 0.25, callTokens: (window ?? 120_000) * 0.4 },
  };
}

/** #1340: the drafts of the wizard, one per step (docs/ux/mocks/semantic-model-context-and-evidence/01-name to 05-generate). */
const wizardDraft = (id, step, extra = {}, parts = []) => ({
  draft: { id, name: 'Ventas y operaciones', description: 'Orders, returns and supplier purchases', step, connectionIds: [], selection: [], createdAt: ago(130), updatedAt: ago(4), expiresAt: new Date(now + 7 * 86_400_000).toISOString(), ...extra },
  parts,
});
const wizardFile = (id, fileName, facts) => ({ ...contextFile(id, fileName, facts), progress: null });
const WIZARD_NOTES = { id: 'dp-1', kind: 'text', title: '', text: CONTEXT_TEXT, addedBy: SMS_CONTEXT.createdBy, addedAt: ago(120), readStatus: null };
const WIZARD_FILES = [
  wizardFile('dp-2', 'Glosario de ventas.md', { mime: 'text/markdown', bytes: 112_000, words: 18_400 }),
  wizardFile('dp-3', 'Diccionario de datos ERP.pdf', { pages: 214, chars: 610_000 }),
  wizardFile('dp-4', 'Manual escaneado 2019.pdf', { pages: 96, pagesWithoutText: 96, text: '', chars: 0, readStatus: 'unreadable', readCode: 'NO_TEXT' }),
];
const WIZARD_READING = {
  ...wizardFile('dp-5', 'Política de devoluciones.pdf', { bytes: 2_100_000, text: '', chars: null, readStatus: null }),
  progress: {
    kind: 'context_file', status: 'running', percent: 53, stepIndex: 1, stepCount: 3, steps: [{ key: 'read_file', state: 'running', done: 31, total: 58, errorCode: null }, { key: 'save_text', state: 'waiting', done: null, total: null, errorCode: null }, { key: 'split_sections', state: 'waiting', done: null, total: null, errorCode: null }],
    startedAt: ago(0), finishedAt: null, updatedAt: ago(0), startedBy: null, errorCode: null, canCancel: true, canRetry: false,
  },
};
const WIZARD_SQL = wizardFile('dp-6', 'Reporte mensual de ventas.sql', { kind: 'sql', mime: 'application/sql', bytes: 6_200, chars: 6_100, words: 740 });
const WIZARD_TABLES = [
  ...['CUSTOMERS', 'PRODUCTS', 'STORES', 'ORDERS', 'ORDER_LINES', 'ORDER_RETURNS'].map((table) => ({ connectionId: 'w-1', database: 'ANALYTICS', schema: 'SALES', table })),
  ...['order_status_history', 'purchase_orders'].map((table) => ({ connectionId: 'w-2', database: 'erp', schema: 'public', table })),
  ...['clientes', 'pedidos', 'productos'].map((table) => ({ connectionId: 'w-6', database: 'ventas', schema: 'comercial', table })),
];
const WIZARD_DRAFTS = {
  'd-new': wizardDraft('d-new', 'context'),
  'd-name': wizardDraft('d-name', 'name'),
  'd-context-empty': wizardDraft('d-context-empty', 'context'),
  'd-context': wizardDraft('d-context', 'context', {}, [WIZARD_NOTES, ...WIZARD_FILES, WIZARD_READING]),
  // #1339: a typed text that alone is over what one call may take
  'd-context-over': wizardDraft('d-context-over', 'context', {}, [{ ...WIZARD_NOTES, text: contextWords(14_000) }, ...WIZARD_FILES]),
  'd-connections': wizardDraft('d-connections', 'connections', { connectionIds: ['w-1', 'w-2', 'w-6'] }, [WIZARD_NOTES]),
  'd-history': wizardDraft('d-history', 'connections', { connectionIds: ['w-1', 'w-2'], queryHistory: {} }, [WIZARD_NOTES]),
  'd-tables': wizardDraft('d-tables', 'tables', { connectionIds: ['w-7', 'w-2', 'w-3'] }, [WIZARD_NOTES]),
  'd-tables-lake': wizardDraft('d-tables-lake', 'tables', { connectionIds: ['w-3'] }, [WIZARD_NOTES]),
  'd-tables-chosen': wizardDraft('d-tables-chosen', 'tables', { connectionIds: ['w-7', 'w-2', 'w-3'], selection: LARGE_SELECTION }, [WIZARD_NOTES]),
  'd-generate': wizardDraft('d-generate', 'generate', { connectionIds: ['w-1', 'w-2', 'w-6'], selection: WIZARD_TABLES }, [WIZARD_NOTES, ...WIZARD_FILES, WIZARD_SQL]),
  'd-reading': wizardDraft('d-reading', 'generate', { connectionIds: ['w-1', 'w-2', 'w-6'], selection: WIZARD_TABLES }, [WIZARD_NOTES, WIZARD_READING]),
};
const wizardContext = (id) => ({ ...SMS_CONTEXT, semanticModelId: null, modelVersion: undefined, draftId: id, context: null, parts: WIZARD_DRAFTS[id].parts });
const wizardSummary = ({ draft: { selection, ...draft }, parts }, extra) => ({ ...draft, tables: selection.length, contextParts: parts.length, files: parts.filter((x) => x.kind !== 'text').length, ...extra });
/** #1343: the tables that the documents of a draft name, the most named first. */
const wizardDocumentTables = (q) => ({
  ...pageOfList(['ORDERS', 'CUSTOMERS', 'PRODUCTS', 'ORDER_LINES', 'STORES'].map((name, i) => {
    const { connectionId, connectionName, dbType, database, schema, type } = CAT_TABLES.find((t) => t.connectionId === 'w-7' && t.name === name);
    return { connectionId, connectionName, dbType, database, schema, table: name, type, sections: 9 - i };
  }), q, 25),
  partial: [], namesRead: 41, namesCut: false,
});
/** #1349: Almacén de ventas has its query history on; one table of the answer was dropped since. */
const wizardUsage = (() => {
  const order = ['ORDERS', 'ORDER_LINES', 'ORDER_RETURNS', 'ORDERS_2019', 'ORDER_STATUS'];
  const rest = LARGE_TABLES.filter(([, , name]) => !order.includes(name));
  const places = [...order.map((name) => ['VENTAS_DEMO', 'VENTAS', name]), ...rest];
  const tables = places.map(([database, schema, table], i) => ({ database, schema, table, queries: [9_840, 7_212, 1_905, 640, 388][i] ?? Math.max(1, 380 - i), people: Math.max(1, 34 - i) }));
  return { status: 'ok', days: 90, tables, truncated: false };
})();
/** `POST catalog/tables/resolve`: the tables of the fixtures that a filter means. */
function resolveTables({ filter }) {
  const items = catalogMatches(filter);
  return { items: items.map(({ connectionId, database, schema, name, type, columnCount }) => ({ connectionId, database, schema, table: name, type, columnCount })), total: items.length, partial: [] };
}
/** The box may take 70% of the window's height, which "tall" changes after it measured the page. */
async function wizardWholeNotes(p) {
  await p.getByRole('textbox', { name: 'Your notes' }).evaluate((box) => { box.style.maxHeight = 'none'; });
  await p.waitForTimeout(1500);
}

/** The edit dialog of the first connection. */
async function openConnectionToEdit(p) {
  await p.getByRole('button', { name: /^edit connection/i }).first().click();
  await p.getByRole('dialog').waitFor();
  await p.getByRole('heading', { name: 'Query history' }).waitFor();
}

/** #1339: a long text stays in a box of its own height. */
async function wizardLongNotes(p) {
  await p.getByRole('textbox', { name: 'Your notes' }).evaluate((box) => { box.style.maxHeight = '360px'; });
  await p.waitForTimeout(1500);
}

/** Start a run from the wizard, as far as its card. */
async function startWizardRun(p) {
  await p.getByRole('button', { name: 'Generate', exact: true }).click();
  await p.getByRole('button', { name: 'Stop the run' }).waitFor();
  await p.waitForTimeout(600);
}

/** #646: the relationships between two connections only. */
async function sm646Across(p) {
  await p.getByRole('button', { name: 'Across connections', exact: true }).click();
  await p.getByRole('button', { name: 'Across connections · 3' }).waitFor();
  await p.waitForTimeout(500);
}

/** #467: enter full screen: the button at the end of the graph toolbar, or F where the drawer covers it. */
async function enterFullscreen(p) {
  const button = p.getByRole('button', { name: 'Full screen (F)' }).first();
  try {
    await button.click({ timeout: 2000 });
  } catch {
    await p.keyboard.press('f');
  }
  await p.waitForTimeout(1200);
}

// #537: "Download PNG" opens its dialog. On a phone the action sits in the toolbar's menu.
async function openDownloadPng(p, vp) {
  if (vp === 'phone') {
    await p.getByRole('button', { name: 'More graph tools' }).click();
    await p.getByRole('menuitem', { name: 'Download PNG' }).click();
  } else {
    await p.getByRole('button', { name: 'Download PNG' }).click();
  }
  await p.getByRole('dialog', { name: 'Download PNG' }).waitFor();
  // The small-text notice comes after the whole diagram is measured.
  await p.waitForTimeout(1500);
}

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

// ANS.5 (#976): Administration > Answers. Rows in the shape of `GET /api/ontologies/:id/answers`
// (apps/web/src/types/answers.ts). The people, questions and figures are invented.
const answerRow = (n, userId, userName, minutes, question, { outcome = 'answer', status = 'complete', mode = 'standard', tier = 'simple', followUp = false, durationMs = 6200, llmCalls = 3, tokens = 14200, provider = 'openai', model = 'gpt-5.5', models = model ? [model] : [], rating = null, reason = null, reviewRequested = false, verified = null, signals = [] } = {}) => ({
  messageId: `am-${n}`, chatId: `ac-${n}`, userId, userName, createdAt: ago(minutes), question, followUp, mode, outcome, status, tier, durationMs, llmCalls,
  tokens: tokens === null ? null : { prompt: Math.round(tokens * 0.85), completion: tokens - Math.round(tokens * 0.85), total: tokens },
  provider, model, models, rating, reason, reviewRequested, reviewOpen: reviewRequested, verified, verifiedQueryId: verified ? `vq-${n}` : null, signals,
});
const ANSWER_ROWS = [
  answerRow(1, 'u-2', 'María López', 14, 'What was gross revenue by store last month?', { rating: 'up' }),
  answerRow(2, 'u-3', 'Javier Castillo', 52, 'Which products had the highest gross margin in Q3 2026?', { rating: 'up', tokens: 21800, durationMs: 9400 }),
  answerRow(3, 'u-5', 'Andrés Morales', 95, 'Net revenue by region against last year', { rating: 'down', reason: 'wrong_number', reviewRequested: true, tokens: 17700, durationMs: 7900 }),
  answerRow(4, 'u-6', 'Camila Rojas', 60 * 3, 'How many orders were returned last week?', { outcome: 'cannot_answer', provider: 'anthropic', model: 'claude-sonnet-5-6', tokens: 6400, durationMs: 3200, signals: ['cannot_answer'] }),
  answerRow(5, 'u-2', 'María López', 60 * 5, 'Show the same for October', { followUp: true, rating: 'up', tokens: 12600, durationMs: 5800 }),
  answerRow(6, 'u-4', 'Lucía Fernández', 60 * 8, 'Gross revenue by product name', { verified: 'saved', tokens: 13300, durationMs: 5500 }),
  answerRow(7, 'u-7', 'Diego Herrera', 60 * 26, 'Why did net revenue in the north region fall between the second and the third quarter of 2026, and which stores, product categories and customer segments explain most of the difference?', { mode: 'deep_research', tier: null, provider: 'anthropic', model: 'claude-opus-5-6', models: ['claude-haiku-4-5', 'claude-opus-5-6', 'claude-sonnet-5-6'], tokens: 412600, durationMs: 214000, llmCalls: 27 }),
  answerRow(8, 'u-3', 'Javier Castillo', 60 * 30, 'Units sold by product category this year', { outcome: 'error', status: 'failed', provider: null, model: null, tokens: null, durationMs: 124000 }),
  answerRow(9, 'u-6', 'Camila Rojas', 60 * 31, 'Top 10 products by units on hand', { rating: 'up', verified: 'matched', provider: 'anthropic', model: 'claude-sonnet-5-6', tokens: 13900, durationMs: 4700 }),
];
function answersList(q) {
  const is = (key, value) => !q.get(key) || q.get(key) === value;
  const items = ANSWER_ROWS.filter((r) => is('outcome', r.outcome) && is('mode', r.mode) && is('rating', r.rating) && is('userId', r.userId) && is('model', r.model)
    && (!q.get('signal') || r.signals.includes(q.get('signal'))) && (!q.get('verified') || (q.get('verified') === 'yes') === Boolean(r.verified))
    // #1061: as the route, `savable=no` keeps answers of outcome `answer` that cannot be saved; here those are the Deep research reports.
    && (!q.get('savable') || (r.outcome === 'answer' && (q.get('savable') === 'yes') === (r.mode !== 'deep_research'))));
  return { items, total: items.length, page: 1, pageSize: Number(q.get('pageSize') ?? 25), totalPages: 1 };
}
const ANSWERS_SUMMARY = { answers: 412, rated: 96, helpful: 75, notRight: 21, openReviews: 5, cannotAnswer: 18, toVerify: 34 };
// ANS.8 (#979): Administration > Answers > Insights, in the shape of `GET /api/ontologies/:id/answers/insights`
// (`AnswerInsights` in apps/web/src/types/answers.ts). The names and figures are invented and add up.
const answersInsights = () => {
  const day = 86_400_000;
  const today = Math.floor(Date.now() / day) * day;
  const monday = today - ((new Date(today).getUTCDay() + 6) % 7) * day;
  return {
    period: { from: new Date(today - 29 * day).toISOString(), to: new Date(today + day).toISOString() },
    truncated: false,
    totals: { answers: 412, rated: 96, helpful: 75, notRight: 21, openReviews: 5, toVerify: 34, verifiedQueries: 11, medianDurationMs: 6800, tokensPerAnswer: 17900, tokensTotal: 7_374_800 },
    outcomes: { answer: 371, clarification: 14, cannot_answer: 18, error: 6, stopped: 3 },
    weekly: [[9, 6], [14, 5], [16, 4], [17, 3], [19, 3]].map(([helpful, notRight], i) => ({ weekStart: new Date(monday - (4 - i) * 7 * day).toISOString().slice(0, 10), helpful, notRight })),
    reasons: [['wrong_number', 9], ['misunderstood', 6], ['wrong_data', 3], ['incomplete', 2], ['other', 1]].map(([reason, count]) => ({ reason, count })),
    datasets: [['orders', 188, 52, 44, 6], ['order_items', 97, 24, 17, 2], ['products', 74, 12, 10, 3], ['inventory', 53, 8, 4, 0], ['suppliers', 11, 3, 2, null]]
      .map(([dataset, answers, rated, helpful, verifiedQueries]) => ({ dataset, answers, rated, helpful, verifiedQueries })),
    models: [['azure_openai', 'gpt-main', 'GPT', 266, 60, 45, 7400, 18400], ['anthropic', 'claude-sonnet', 'Claude Sonnet', 142, 35, 29, 5900, 16900], [null, null, null, 4, 1, 1, null, null]]
      .map(([provider, model, modelName, answers, rated, helpful, medianDurationMs, tokensPerAnswer]) => ({ provider, model, modelName, answers, rated, helpful, medianDurationMs, tokensPerAnswer })),
    cannotAnswer: [['Returns', 'concept', 7, 4], ['Store staffing', 'concept', 5, 3], ['Supplier costs', 'concept', 3, 2], ['no_join_path', 'reason', 2, 2], ['Sales forecast', 'concept', 1, 1]]
      .map(([topic, kind, questions, people]) => ({ topic, kind, questions, people })),
  };
};
// QU.7 (#1058): Administration > Answers > Questions, in the shapes of `GET /api/ontologies/:id/answers/usage/...`
// (`UsageSummary` and the types after it in apps/web/src/types/answers.ts). Names follow the Adventure Works
// example; the questions and figures are invented and add up.
const usagePeriod = () => {
  const day = 86_400_000;
  const today = Math.floor(Date.now() / day) * day;
  return { from: new Date(today - 29 * day).toISOString(), to: new Date(today + day).toISOString() };
};
const usageSummary = () => ({
  period: usagePeriod(),
  answers: 412, dataAnswers: 372,
  patterns: { complete: 268, partial: 98, none: 12, distinct: 190 },
  repeated: { answers: 247, patterns: 54 },
  gaps: [['no_model_metric', 46], ['extra_calculation', 21], ['adapted_metric', 19], ['several_statements', 17], ['grain_untyped', 14], ['filter_after_aggregation', 9], ['deep_research', 8], ['repeated_dataset', 7], ['no_sql', 6]].map(([code, answers]) => ({ code, answers })),
  nearVerified: { matched: 58, high: 47, medium: 96, low: 0, none: 171 },
  byTier: [['simple', 236, 2_265_600, 940, 5200], ['analytical', 134, 4_824_000, 1204, 11800], ['information', 30, 201_000, 61, 3900], [null, 12, 84_600, 40, 2400]]
    .map(([tier, answers, tokensTotal, llmCalls, medianDurationMs]) => ({ tier, answers, tokensTotal, answersWithTokens: answers, llmCalls, medianDurationMs })),
  periodKinds: [{ kind: 'stated', answers: 231 }, { kind: 'none', answers: 142 }, { kind: 'recency', answers: 39 }],
});
const USAGE_GROUPS = [
  ['net_sales_revenue by productcategory.name, per month', 'What was net sales revenue by product category each month this year?', 24, 9, 11, 1, 11200, 14],
  ['net_sales_revenue by salesterritory.group, per quarter', 'Show net sales revenue by sales region for each quarter of 2026', 19, 8, 8, 0, 12400, 60 * 3],
  ['average_order_value by salesterritory.name', 'What is the average order value in each sales territory?', 16, 7, 6, 1, 9700, 60 * 47],
  ['estimated_gross_margin_rate by productcategory.name, filtered by salesterritory.group', 'What is the gross margin by product category in Europe?', 14, 5, 3, 3, 21900, 60 * 70],
  ['rows of product, salesorderdetail and salesorderheader by product.productline, per month', 'How many units did we sell per product line each month?', 12, 6, 2, 2, 28300, 60 * 49, ['no_model_metric']],
  ['on_time_shipment_rate by salesterritory.name, per month, with salesorderdetail', 'For orders with items, what share shipped on time in each territory, month by month?', 11, 4, 5, 0, 13600, 60 * 95],
  ['rows of product and productreview by product.productline', 'How many reviews did each product line get?', 9, 4, 0, 1, 16800, 60 * 120, ['no_model_metric']],
  ['quota_attainment_rate by salesperson_quota_performance.quota_start_date', 'How close were we to the sales quota in each period?', 8, 3, 4, 0, 10900, 60 * 168],
  ['net_sales_revenue and a changed metric by salesperson.businessentityid', 'Compare net sales revenue and commission by salesperson', 7, 3, 1, 1, 24700, 60 * 190, ['adapted_metric']],
  ['average_order_value by salesorderheader.onlineorderflag, per quarter', null, 6, 2, 0, 0, null, 60 * 24 * 21],
].map(([label, question, answers, people, helpful, notRight, tokensPerAnswer, minutes, gaps = []], i) => ({
  patternKey: String(i).padStart(64, '0'), label, patternStatus: gaps.length ? 'partial' : 'complete', gaps,
  pattern: { v: 1, metrics: [], adaptedMetrics: [], groupBy: [], filters: [], time: null, datasets: ['salesorderheader'], relationships: [] },
  answers, people, helpful, notRight, verified: 0, tokensPerAnswer, medianDurationMs: 6800, sqlFingerprints: 1, firstAskedAt: ago(minutes + 60 * 200), lastAskedAt: ago(minutes),
  example: question ? { messageId: `am-${i + 1}`, question } : null,
}));
const USAGE_ELEMENTS = {
  metric: { modelTotal: 12, usedInModel: 10, untracked: 0, total: 11, items: [['net_sales_revenue', 'verbatim', 142, 14, 0], ['average_order_value', 'verbatim', 48, 11, 0], ['estimated_gross_margin_rate', 'verbatim', 37, 9, 2], ['on_time_shipment_rate', 'verbatim', 22, 6, 3], ['quota_attainment_rate', 'verbatim', 19, 4, 4], ['units_per_order', 'verbatim', 14, 6, 4], ['net_sales_revenue', 'adapted', 11, 5, 6], ['online_sales_share', 'verbatim', 9, 4, 7], ['positive_review_rate', 'verbatim', 6, 3, 9], ['discount_rate', 'verbatim', 4, 2, 12]] },
  // `untracked`: fields that are calculated or share a column, so no answer can be said to use them (#1079).
  field: { modelTotal: 2614, usedInModel: 96, untracked: 38, total: 131, items: [['salesorderheader.orderdate', 'time', 268, 14, 0], ['productcategory.name', 'group_by', 112, 12, 0], ['salesterritory.name', 'group_by', 97, 11, 0], ['salesorderdetail.orderqty', 'other', 88, 10, 0], ['salesorderdetail.unitprice', 'other', 86, 10, 0], ['salesterritory.group', 'filter', 61, 9, 1], ['product.productline', 'group_by', 44, 8, 2], ['salesorderheader.onlineorderflag', 'group_by', 19, 6, 3], ['salesorderheader.onlineorderflag', 'filter', 12, 4, 5], ['product.standardcost', 'other', 37, 9, 2]] },
};
const USAGE_UNUSED_FIELDS = Object.entries({
  countryregioncurrency: 'modifieddate', currencyrate: 'averagerate currencyratedate endofdayrate fromcurrencycode modifieddate tocurrencycode', productcategory: 'modifieddate rowguid',
  product: 'class color daystomanufacture discontinueddate finishedgoodsflag makeflag modifieddate reorderpoint rowguid safetystocklevel sellenddate size style weight',
  productreview: 'comments emailaddress modifieddate reviewername', salesorderdetail: 'carriertrackingnumber modifieddate rowguid specialofferid',
  salesorderheader: 'accountnumber billtoaddressid comment creditcardapprovalcode creditcardid currencyrateid modifieddate purchaseordernumber revisionnumber rowguid shipmethodid shiptoaddressid taxamt',
  salesperson: 'bonus commissionpct modifieddate rowguid saleslastyear', salesterritory: 'costlastyear costytd modifieddate rowguid', specialoffer: 'category description enddate maxqty minqty modifieddate',
}).flatMap(([dataset, fields]) => fields.split(' ').map((field) => ({ name: `${dataset}.${field}` })));
function usagePatterns(q) {
  const by = { people: (g) => g.people, tokens: (g) => (g.tokensPerAnswer ?? 0) * g.answers }[q.get('sort')] ?? ((g) => g.answers);
  return { items: [...USAGE_GROUPS].sort((a, b) => by(b) - by(a)), total: 190, page: Number(q.get('page') ?? 1), pageSize: 10, totalPages: 19 };
}
function usageElements(q) {
  if (q.get('used') === 'false') return { items: USAGE_UNUSED_FIELDS.slice(0, 30), total: 2000, page: 1, pageSize: 30, totalPages: 67, modelTotal: 2614, usedInModel: 96, untracked: 38, truncated: true };
  const { items, total, ...counts } = USAGE_ELEMENTS[q.get('kind')] ?? USAGE_ELEMENTS.metric;
  return { ...counts, total, page: 1, pageSize: 10, totalPages: Math.ceil(total / 10), truncated: false, items: items.map(([name, role, answers, people, days]) => ({ name, role, answers, people, lastUsedAt: ago(60 * 24 * days + 30) })) };
}
// QU.8 (#1059): the suggestions of the Questions tab, one of them dismissed, and a running rebuild on Settings.
const QUERY_SUGGESTIONS = [
  ['on_time_shipment_rate by salesterritory.name, per month', 'What share of orders shipped on time in each territory, month by month?', 14, 5, 7, 14, 14, 4, ['asked_often', 'rated_helpful', 'several_people', 'same_query_every_time']],
  ['net_sales_revenue by productcategory.name, per month, filtered by salesterritory.group', 'What was net sales revenue by product category per month in Europe?', 6, 4, 5, 6, 6, 1, ['asked_often', 'rated_helpful', 'several_people', 'same_query_every_time']],
  ['units_per_order by product.productline, per quarter', 'How many units are in an average order for each product line, per quarter?', 7, 3, 3, 5, 7, 8, ['asked_often', 'rated_helpful', 'several_people']],
  ['freight_to_sales_ratio by salesterritory.countryregioncode', 'How much of our sales goes to freight in each country?', 4, 2, 2, 4, 4, 15, ['rated_helpful', 'same_query_every_time']],
  ['discount_rate by productcategory.name', 'What discount do we give on each product category?', 3, 2, 1, 2, 3, 22, ['rated_helpful']],
].map(([label, question, answers, people, helpful, dominant, total, days, reasons], i) => ({
  patternKey: String(i + 100).padStart(64, '0'), label, pattern: { v: 1, metrics: [], adaptedMetrics: [], groupBy: [], filters: [], time: null, datasets: ['salesorderheader'], relationships: [] },
  answers, people, helpful, notRight: 0, sqlAgreement: { dominant, total }, lastAskedAt: ago(60 * 24 * days), answer: { messageId: `am-${i + 1}`, question }, reasons,
}));
const DISMISSED_SUGGESTIONS = [{ patternKey: '7'.padStart(64, '0'), label: 'quota_attainment_rate by salesperson_quota_performance.quota_start_date', dismissedBy: 'Lucía Fernández', dismissedAt: ago(60 * 24 * 4) }];
const onePage = (items, pageSize) => ({ items, total: items.length, page: 1, pageSize, totalPages: 1 });
const runningUsageRebuild = () => ({
  jobId: 'ur-1',
  progress: {
    kind: 'usage_rebuild', status: 'running', steps: [{ key: 'read_answers', status: 'running', done: 800, total: 1240 }], percent: 65,
    startedAt: new Date(Date.now() - 16_000).toISOString(), heartbeatAt: new Date().toISOString(), finishedAt: null, errorCode: null, canCancel: true, canRetry: false,
    counts: { answersRead: 800, recordsWritten: 512, skipped: 288 },
  },
});
// ANS.6 (#977): the first of those answers, opened, in the shape of `GET /api/ontologies/:id/answers/:messageId`;
// `am-1-saved` is the same one after "Save as verified query".
const storeRevenue = [['Centro', 48210], ['Escazú', 41975], ['Heredia', 33640], ['Cartago', 27105], ['Liberia', 19880]];
const storeRevenueSql = "SELECT s.store_name, SUM(o.gross_amount) AS gross_revenue\nFROM sales.orders o\nJOIN sales.stores s ON s.store_id = o.store_id\nWHERE o.order_date >= DATE '2026-11-01'\n  AND o.order_date < DATE '2026-12-01'\nGROUP BY s.store_name\nORDER BY gross_revenue DESC";
const answerDetail = (messageId) => {
  const saved = messageId.endsWith('-saved');
  const row = ANSWER_ROWS[0];
  return {
    fullAccess: true,
    summary: { ...row, messageId, llmCalls: 4, verified: saved ? 'saved' : null, verifiedQueryId: saved ? 'vq-1' : null },
    question: row.question,
    message: {
      id: messageId, chatId: row.chatId, role: 'assistant', status: 'complete', createdAt: row.createdAt,
      content: 'Gross revenue in November 2026 was **$170,810** across 5 stores. Centro had the most, with $48,210.',
      metadata: {
        durationMs: row.durationMs, tokensUsed: row.tokens, datasetsUsed: ['orders', 'stores'],
        followUps: [{ kind: 'compare', text: 'How does that compare with October?' }],
        stepResults: [{
          stepId: 1, description: 'Gross revenue by store', strategy: 'sql',
          sqlResult: { rowCount: 5, columns: ['store_name', 'gross_revenue'], data: '', truncated: false, rows: storeRevenue },
          columns: [{ name: 'store_name', label: 'Store', type: 'string' }, { name: 'gross_revenue', label: 'Gross revenue', type: 'number' }],
          chartSpec: { type: 'bar', title: 'Gross revenue by store', xAxisLabel: 'Store', yAxisLabel: 'Gross revenue', layout: 'horizontal', categories: storeRevenue.map((r) => r[0]), series: [{ label: 'Gross revenue', data: storeRevenue.map((r) => r[1]) }], alternatives: ['bar', 'line', 'pie'] },
        }],
        evidence: {
          version: 1, mappings: [], metrics: [{ name: 'gross_revenue', expression: 'SUM(orders.gross_amount)', fingerprint: 'f1', usage: 'verbatim' }],
          datasets: ['orders', 'stores'], columns: ['orders.gross_amount', 'orders.order_date', 'stores.store_name'],
          joins: [{ relationship: 'order_store', from: 'orders', to: 'stores', on: 'orders.store_id = stores.store_id' }],
          filters: [{ column: 'orders.order_date', operator: '>=', value: "DATE '2026-11-01'" }], timeWindow: 'November 2026', grain: 'store',
          queries: [{ queryId: 'step-1', sql: storeRevenueSql, engine: 'warehouse', rowCount: 5, truncated: false, executedAt: row.createdAt }],
          checks: [{ name: 'row_count', outcome: 'ok', detail: '5 rows' }], caveats: [], source: 'parsed_sql',
        },
      },
    },
    feedback: [{ userId: row.userId, userName: row.userName, rating: 'up', reason: null, comment: null, reviewRequested: false, reviewStatus: 'none', createdAt: ago(12) }],
    review: null,
    conversation: [
      { messageId, question: row.question, outcome: 'answer', rating: 'up', current: true },
      { messageId: 'am-1b', question: 'Show the same for October', outcome: 'answer', rating: 'up', current: false },
      { messageId: 'am-1c', question: 'Which store grew the most between the two months?', outcome: 'answer', rating: null, current: false },
    ],
    verifiedQuery: saved ? { id: 'vq-1', status: 'active', createdAt: ago(0), createdByUserId: me.id, createdByUserName: me.displayName } : null,
    canSaveVerified: { allowed: true, reason: null, sql: storeRevenueSql },
  };
};
/** Open the Insights panel's "Download diagnostics" menu and choose "Full", so its warning shows. */
const openDiagnosticsMenu = async (p) => {
  await openInsights(p);
  await p.getByRole('button', { name: 'Download diagnostics' }).click();
  await p.getByRole('menuitemradio', { name: /^Full/ }).click();
  await p.waitForTimeout(400);
};

/** The response for one request, or `undefined` for the generic fallback. */
const AI_USAGE = aiUsageFixtures(now);
function respond(method, path) {
  const aiUsage = method === 'GET' ? AI_USAGE.respond(path) : undefined;
  if (aiUsage !== undefined) return aiUsage;
  const bench = BENCH.respond(method, path);
  if (bench !== undefined) return bench;
  const doctor = DOCTOR.respondNever(method, path);
  if (doctor !== undefined) return doctor;
  const p = path.replace(/^\/api/, '').split('?')[0];
  const q = new URLSearchParams(path.split('?')[1] ?? '');
  if (method !== 'GET') {
    if (p === '/auth/refresh') return { accessToken: 'demo-token', expiresIn: 900 };
    if (p === '/users/password/generate') return { password: 'harbor-Violet-77-compass' };
    if (/^\/data-agent\/chats\/[^/]+\/messages$/.test(p)) return { userMessage: { id: 'msg-s1' }, assistantMessage: { id: 'msg-s2' } };
    if (p === '/semantic-models/runs') return smRunOnly('r-new', 0);
    if (p === '/semantic-models/drafts') return WIZARD_DRAFTS['d-new'].draft;
    // BO.11: the YAML editor's live check flags the misspelt role of the edit shot.
    if (/^\/ontologies\/[^/]+\/business\/validate$/.test(p)) return { valid: false, problems: [YAML_PROBLEM] };
    if (/^\/semantic-models\/[^/]+\/validate$/.test(p)) return SM_VALIDATION;
    // SMQ.21: a suggestion writes nothing; a domain write answers the domains again.
    if (/^\/semantic-models\/[^/]+\/domains\/suggest$/.test(p)) return SM_DOMAIN_SUGGESTION;
    if (/^\/semantic-models\/[^/]+\/domains$/.test(p)) return SM_DOMAINS;
    // SMQ.21, the ontology side: a concept suggestion writes nothing; a domain write answers the new version and the domains.
    if (/^\/ontologies\/[^/]+\/business\/(domains\/(suggest|assign|rename|remove)|seed)$/.test(p)) return scaleWrite(p) ?? {};
    return {};
  }
  // BO.12: o-2 is a large ontology (412 concepts in 12 domains) for the scale views.
  if (p.startsWith('/ontologies/o-2/business')) {
    const scale = scaleRespond(p, q);
    if (scale !== undefined) return scale;
  }
  const table = [
    [/^\/admin\/about$/, () => ABOUT],
    [/^\/home\/summary$/, () => HOME_SUMMARY],
    [/^\/jobs\/mine$/, () => ({ items: [], unavailable: [] })],
    [/^\/ai-usage\/me\/budget$/, () => aiBudget('none')],
    // Mock 10's deployment: password and Google on, Microsoft not configured.
    [/^\/auth\/providers$/, () => ({ providers: [{ name: 'google', enabled: true, authUrl: '/api/auth/google' }], password: { enabled: true } })],
    [/^\/admin\/auth-status$/, () => AUTH_STATUS],
    [/^\/auth\/me$/, () => me],
    [/^\/user-settings$/, () => userSettings],
    [/^\/system-settings$/, () => systemSettings],
    [/^\/change-history\/stats$/, () => ({ versions: 1284, semanticModels: 6, ontologies: 4, bytes: 38 * 1024 * 1024, pinnedVersions: 17 })],
    [/^\/ontology-doctor\/schedule$/, () => doctorGlobalSchedule()],
    [/^\/ontology-doctor\/schedule\/preview$/, () => doctorPreview(q.get('time'), q.get('timeZone'), q.has('weekday') ? Number(q.get('weekday')) : undefined)],
    [/^\/api-docs\/status$/, () => ({ enabled: true })],
    [/^\/pat$/, () => accessTokens],
    [/^\/users$/, () => page(users)],
    [/^\/allowlist$/, () => page(allowlist)],
    [/^\/connections$/, () => ({ ...page(connections), canCreate: true })],
    [/^\/connections\/[^/]+\/query-history$/, () => QUERY_HISTORY_OFF],
    [/^\/connections\/([^/]+)$/, (m) => connections.find((c) => c.id === m[1]) ?? connections[0]],
    [/^\/semantic-models$/, () => page(models)],
    [/^\/semantic-models\/runs$/, () => smRunList(SM_ALL_RUNS, q)],
    [/^\/semantic-models\/runs\/([^/]+)\/traces$/, () => ({ data: [] })],
    [/^\/semantic-models\/runs\/([^/]+)$/, (m) => SM_ALL_RUNS.find((r) => r.id === m[1]) ?? SM_LIVE_RUN],
    [/^\/semantic-models\/([^/]+)\/runs$/, (m) => (m[1] === 'm-1' ? SM_RUNS : [])],
    [/^\/semantic-models\/drafts$/, () => ({ items: [], max: 10 })],
    [/^\/semantic-models\/drafts\/([^/]+)$/, (m) => WIZARD_DRAFTS[m[1]].draft],
    [/^\/semantic-models\/drafts\/[^/]+\/context\/files\/dp-5$/, () => ({ ...WIZARD_READING, fileId: 'dp-5', jobId: 'cj-5', staged: false, pages: 58, pagesRead: 31 })],
    [/^\/semantic-models\/drafts\/([^/]+)\/context$/, (m) => wizardContext(m[1])],
    [/^\/semantic-models\/drafts\/[^/]+\/tables-in-documents$/, () => wizardDocumentTables(q)],
    [/^\/catalog\/connections$/, () => CAT_CONNECTIONS],
    [/^\/catalog\/connections\/([^/]+)\/tree$/, (m) => catalogTree(m[1], q)],
    [/^\/catalog\/tables$/, () => catalogTables(q)],
    [/^\/catalog\/tables\/columns$/, () => catalogColumns(q)],
    [/^\/semantic-models\/([^/]+)\/yaml$/, () => ({ yaml: MODEL_YAML, name: 'sales' })],
    [/^\/semantic-models\/([^/]+)\/elements\/summary$/, () => SM_SUMMARY],
    [/^\/semantic-models\/([^/]+)\/elements$/, () => smElements(q)],
    [/^\/semantic-models\/([^/]+)\/elements\/([^/]+)$/, (m) => smElementDetail(m[2])],
    [/^\/semantic-models\/([^/]+)\/drift$/, () => SM16_DRIFT],
    [/^\/semantic-models\/([^/]+)\/domains$/, () => SM_DOMAINS],
    [/^\/semantic-models\/([^/]+)\/context$/, () => SMS_CONTEXT],
    [/^\/semantic-models\/([^/]+)$/, (m) => smModel(models.find((x) => x.id === m[1]) ?? models[0])],
    // The Data Agent welcome screen asks for ready ontologies only (status=ready).
    [/^\/ontologies$/, () => page(q.get('dataAgentEnabled') && q.get('status') ? ontologies.filter((o) => o.status === q.get('status')) : ontologies)],
    [/^\/ontologies\/([^/]+)\/graph$/, () => graph],
    // #1509: how connection, semantic model, ontology and Data Agent fit together.
    [/^\/ontologies\/([^/]+)\/data-link$/, () => DATA_LINK],
    [/^\/semantic-models\/m-1\/ontologies$/, () => MODEL_ONTOLOGIES],
    [/^\/ontologies\/([^/]+)\/graph\/overview$/, (m) => ({ ontologyId: m[1], ...graphOverview(graph) })],
    [/^\/ontologies\/([^/]+)\/business$/, () => BUSINESS_MODEL],
    [/^\/ontologies\/([^/]+)\/business\/summary$/, () => BUSINESS_SUMMARY],
    // SMQ.21: the domains the drawer's picker and "Assign domain…" offer, with the layer version the writes send.
    [/^\/ontologies\/([^/]+)\/business\/domains$/, () => ({ layerVersion: BUSINESS_MODEL.version, domains: BUSINESS_SUMMARY.domains.map((d) => ({ name: d.name, description: null, concepts: d.concepts })), unassigned: 0 })],
    [/^\/ontologies\/([^/]+)\/business\/hierarchy$/, () => []],
    // #512: every concept of the small ontology, and the attributes its cards show.
    [/^\/ontologies\/([^/]+)\/business\/overview$/, () => SMALL_OVERVIEW],
    [/^\/ontologies\/([^/]+)\/business\/attributes$/, () => smallAttributes(q)],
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
    // ANS.5 (#976): the administrator's list of answers and its figures.
    [/^\/ontologies\/([^/]+)\/answers$/, () => answersList(q)],
    [/^\/ontologies\/([^/]+)\/answers\/summary$/, () => ANSWERS_SUMMARY],
    [/^\/ontologies\/([^/]+)\/answers\/insights$/, answersInsights],
    // QU.7 (#1058): what people ask and what the answers used.
    [/^\/ontologies\/([^/]+)\/answers\/usage\/summary$/, usageSummary],
    [/^\/ontologies\/([^/]+)\/answers\/usage\/patterns$/, () => usagePatterns(q)],
    [/^\/ontologies\/([^/]+)\/answers\/usage\/elements$/, () => usageElements(q)],
    // QU.8 (#1059): the suggested verified queries
    [/^\/ontologies\/([^/]+)\/answers\/suggestions$/, () => onePage(QUERY_SUGGESTIONS, 5)],
    [/^\/ontologies\/([^/]+)\/answers\/suggestions\/dismissed$/, () => onePage(DISMISSED_SUGGESTIONS, 20)],
    [/^\/ontologies\/([^/]+)\/answers\/([^/]+)$/, (m) => answerDetail(m[2])],
    [/^\/ontologies\/([^/]+)\/answer-feedback$/, () => page(answerFeedback.filter((f) => (!q.get('reviewStatus') || f.reviewStatus === q.get('reviewStatus')) && (!q.get('rating') || f.rating === q.get('rating'))))],
    [/^\/ontologies\/([^/]+)$/, (m) => ontologies.find((x) => x.id === m[1]) ?? ontologies[0]],
    [/^\/data-imports$/, () => page(imports)],
    [/^\/data-imports\/runs$/, () => page([])],
    [/^\/data-imports\/runs\/([^/]+)$/, () => IMPORT_RUNS.running],
    [/^\/data-imports\/([^/]+)\/runs$/, () => page([])],
    [/^\/data-imports\/([^/]+)$/, (m) => imports.find((x) => x.id === m[1]) ?? imports[0]],
    [/^\/data-agent\/ontologies\/([^/]+)\/starter-questions$/, (m) => ({ ontologyId: m[1], questions: STARTER_QUESTIONS[m[1]] ?? [] })],
    [/^\/data-agent\/chats$/, () => chatList(q)],
    [/^\/data-agent\/chats\/([^/]+)\/share$/, () => null],
    [/^\/data-agent\/chats\/[^/]+\/messages\/[^/]+\/traces$/, () => []],
    [/^\/data-agent\/chats\/([^/]+)$/, (m) => ({ 'ch-2': feedbackChatDetail, 'ch-3': verifiedChatDetail, 'ch-4': evidenceChatDetail, 'ch-5': answerCardChatDetail, 'ch-6': insightsChatDetail, 'ch-7': researchChatDetail, 'ch-8': researchRunChatDetail, 'ch-9': researchReportChatDetail, 'ch-years': salesByYearChatDetail, 'ch-charts': chartFormatsChatDetail, 'ch-860': investigatedChatDetail })[m[1]] ?? chatDetail],
    [/^\/data-agent\/preferences$/, () => []],
    [/^\/llm\/models$/, () => ({ models: ASK_MODELS, available: true })],
    [/^\/llm\/providers$/, () => ({ providers: q.get('scope') === 'all' ? adminLlmProviders : llmProviders })],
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
/** Password sign-in switched on next to Google and Microsoft (a shot's `mock`). */
const PASSWORD_ON = (method, path) => (/\/auth\/providers$/.test(path)
  ? { status: 200, json: { data: { providers: [{ name: 'google', authUrl: '/api/auth/google' }, { name: 'microsoft', authUrl: '/api/auth/microsoft' }], password: { enabled: true } } } }
  : undefined);
/** Fill the sign-in form and press Enter (the shot's mock answers the attempt). */
async function signInAttempt(p) {
  await p.getByRole('textbox', { name: 'Email' }).fill('maria.lopez@example.com');
  await p.locator('input[name=password]').fill('not-the-password');
  await p.locator('input[name=password]').press('Enter');
  await p.waitForTimeout(600);
}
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

/** DIAG2.3: opens the recorded review of the first queue item. */
async function openReviewForm(p) {
  await p.getByRole('button', { name: 'Edit review' }).first().click();
  await p.getByRole('dialog').waitFor();
  await p.waitForTimeout(900);
}
// #830: GET /api/jobs/mine, the header's "Work in progress". Nothing runs unless a shot says so.
const myJob = (type, id, name, href, progress) => ({
  type, id, subject: { kind: href.startsWith('/ontologies') ? 'ontology' : 'semantic_model', id, name }, href,
  progress: {
    kind: type, status: 'running', percent: 0, stepIndex: 1, startedAt: ago(12), finishedAt: null, updatedAt: ago(0), startedBy: { id: 'u-1', name: 'María López' },
    errorCode: null, canCancel: true, canRetry: false, ...progress, stepCount: progress.steps.length,
    steps: progress.steps.map((key, i) => ({ key, state: progress.status || i + 1 < progress.stepIndex ? 'done' : i + 1 === progress.stepIndex ? 'running' : 'waiting', done: null, total: null, errorCode: null })),
  },
});
const GENERATE_STEPS = ['read_context', 'profile_tables', 'collect_evidence', 'describe_datasets', 'prove_relationships', 'suggest_domains', 'check_metrics', 'verify_and_save'];
const EXAMINATION_STEPS = ['loading', 'catalog', 'warehouse', 'semantic_model', 'business_ontology', 'verified_queries', 'proving_relationships', 'dry_running_metrics', 'dry_running_verified_queries', 'saving'];
const MY_LIVE_JOBS = [
  myJob('semantic_model_run', 'r-901', 'Upstream operations', '/semantic-models/runs/r-901', { kind: 'generate', percent: 31, stepIndex: 4, steps: GENERATE_STEPS }),
  myJob('doctor_check_up', 'o-901', 'Upstream operations', '/ontologies/o-901?section=doctor', { kind: 'check_up_full', percent: 44, stepIndex: 7, steps: EXAMINATION_STEPS }),
  myJob('data_import_run', 'i-901', 'Production volumes 2026', '/data-imports/i-901', { kind: 'import', percent: 36, stepIndex: 2, steps: ['parsing', 'converting', 'uploading', 'connecting'] }),
];
const MY_JOBS = {
  items: [
    ...MY_LIVE_JOBS,
    myJob('ontology_build', 'o-902', 'Sales', '/ontologies/o-902', { kind: 'create', status: 'completed', percent: 100, stepIndex: 5, finishedAt: ago(0), steps: ['load_graph', 'embed_graph', 'seed_concepts', 'project_concepts', 'embed_concepts'] }),
    myJob('semantic_model_run', 'r-902', 'Asset maintenance', '/semantic-models/runs/r-902', { kind: 'generate', status: 'failed', errorCode: 'interrupted', percent: 52, stepIndex: 5, finishedAt: ago(0), canRetry: true, steps: GENERATE_STEPS }),
  ],
  unavailable: [],
};
const respondJobs = (jobs) => (method, path) => (/\/api\/jobs\/mine$/.test(path) ? jobs : undefined);
// #998: a person's daily AI budget; the count starts again in 2 h 14 min.
const aiBudget = (state) => ({
  ...(state === 'none' ? { limit: null, source: 'none', used: 0, remaining: null } : { limit: 2_000_000, source: 'default', used: state === 'reached' ? 2_003_412 : 1_724_180, remaining: state === 'reached' ? 0 : 275_820 }),
  resetsAt: new Date(Date.now() + (2 * 60 + 14) * 60_000).toISOString(),
  warnAtPercent: 80,
  state,
});
const budgetRespond = (state) => (method, path) => {
  if (/\/ai-usage\/me\/budget$/.test(path)) return aiBudget(state);
  // An answer with no figure in money, under its own name
  if (/\/data-agent\/chats\/ch-2$/.test(path)) return { ...feedbackChatDetail, ...chats.find((c) => c.id === 'ch-2') };
  return undefined;
};
const openWorkInProgress = async (p) => { await p.getByRole('button', { name: /show work in progress/ }).click(); await p.getByRole('dialog', { name: 'Work in progress' }).waitFor(); await p.waitForTimeout(400); };
// #1007: Administration > Sample data. `at` is the key of the step that runs or failed.
const SAMPLE_STEPS = {
  install: ['download', 'verify', 'create_database', 'load_data', 'create_connection', 'create_model', 'build_ontology', 'add_questions'],
  remove: ['delete_ontology', 'delete_model', 'delete_connection', 'drop_database'],
};
const sampleJob = (kind, at, step = {}, over = {}) => {
  const index = SAMPLE_STEPS[kind].indexOf(at);
  return {
    kind, status: 'running', percent: 0, stepIndex: index + 1, stepCount: SAMPLE_STEPS[kind].length, startedAt: ago(1), finishedAt: null, updatedAt: ago(0),
    startedBy: { id: 'u-1', name: 'María López' }, errorCode: null, canCancel: false, canRetry: false, ...over,
    steps: SAMPLE_STEPS[kind].map((key, i) => ({ key, state: i < index ? 'done' : i === index ? 'running' : 'waiting', done: null, total: null, errorCode: null, ...(i === index && step) })),
  };
};
const SAMPLE_NAME = 'Adventure Works (sample)';
const sampleData = (state, over = {}) => ({
  state, complete: false, databaseName: 'knecta_sample_adventureworks',
  sample: {
    key: 'adventure-works', title: 'Adventure Works', description: 'A fictitious bicycle maker: its products, orders, sales people, territories and currency rates.', tables: 13, datasets: 14, questions: 40,
    downloadBytes: 21_456_242, downloadHost: 'raw.githubusercontent.com', sourceUrl: 'https://github.com/microsoft/sql-server-samples', licence: 'MIT',
  },
  embeddingsAvailable: true, blocker: null, progress: null, errorCode: null, connection: null, semanticModel: null, ontology: null, questionsAdded: 0, installedAt: null, ...over,
});
const SAMPLE_PARTS = { connection: { id: 'c-9', name: SAMPLE_NAME }, semanticModel: { id: 'm-9', name: SAMPLE_NAME }, installedAt: ago(30) };
const SAMPLE_READY = sampleData('ready', { ...SAMPLE_PARTS, complete: true, ontology: { id: 'o-9', name: SAMPLE_NAME, status: 'ready' }, questionsAdded: 40 });
const SAMPLE_SQL = 'ALTER ROLE "knecta" CREATEDB CREATEROLE;';
const sampleShot = (name, view, shot = {}) => ({
  name: `admin-sample-data-${name}`, path: '/admin/settings/sample-data', viewports: ['desktop', 'phone'], modes: ['dark'], tall: true,
  respond: (method, path) => (method === 'GET' && /\/api\/sample-data$/.test(path) ? view : undefined), ...shot,
});
const openNewOntology = async (p) => {
  await p.getByRole('button', { name: 'New ontology' }).click();
  await p.getByRole('dialog').waitFor();
  await p.waitForTimeout(600);
};

// #1266: Excel export and import of a semantic model (mocks in docs/ux/mocks/excel-workbooks/).
const xlStep = (key, state, extra) => ({ key, state, done: null, total: null, errorCode: null, ...extra });
const xlProgress = (kind, status, steps, extra) => ({
  kind, status, percent: status === 'completed' ? 100 : 58, stepIndex: Math.max(1, steps.findIndex((x) => x.state === 'running') + 1), stepCount: steps.length, steps,
  startedAt: ago(0.15), finishedAt: status === 'running' ? null : ago(0.1), updatedAt: ago(0.05), startedBy: null, errorCode: null, canCancel: status === 'running', canRetry: false, ...extra,
});
const XL_EXPORT_STEPS = (s) => ['read_content', 'write_workbook', 'store_file'].map((k, i) => xlStep(k, s[i], i === 0 && s[0] === 'done' ? { done: 165, total: 165 } : {}));
const XL_EXPORT_RUNNING = { jobId: 'x-1', kind: 'export', progress: xlProgress('excel_export', 'running', XL_EXPORT_STEPS(['done', 'running', 'waiting'])), report: null, file: null };
const XL_EXPORT_READY = { jobId: 'x-1', kind: 'export', progress: xlProgress('excel_export', 'completed', XL_EXPORT_STEPS(['done', 'done', 'done'])), report: null, file: { name: 'adventure-works-sales.xlsx', size: 49_152, version: 7, availableUntil: new Date(now + 86_400_000).toISOString() } };
const XL_CHECK_STEPS = ['read_file', 'check_rows', 'check_document', 'look_up_tables', 'compare'];
const xlCheck = (report, status = 'completed') => ({
  jobId: 'x-2', kind: 'check', file: null, report: status === 'completed' ? report : null,
  progress: xlProgress('excel_check', status, XL_CHECK_STEPS.map((k, i) => (status === 'completed' || i === 0 ? xlStep(k, 'done', i === 0 ? { done: 168, total: 168 } : {}) : xlStep(k, i === 1 ? 'running' : 'waiting', i === 1 ? { done: 92, total: 168 } : {})))),
});
const xlCounts = (added, changed, renamed, removed) => ({ added, changed, renamed, removed, unchanged: 40 });
const xlChange = (kind, key, change, row, extra) => ({ kind, key, change, fields: ['description'], sheet: kind === 'metric' ? 'Metrics' : 'Fields', row, changedSince: false, ...extra });
const XL_REPORT = {
  kind: 'semantic_model', mode: 'merge', valid: true, file: { name: 'adventure-works-sales.xlsx', version: 7, rows: 168 },
  counts: { field: xlCounts(2, 8, 1, 0), metric: xlCounts(1, 0, 0, 0) },
  changes: [
    xlChange('field', 'Sales order.Order total', 'renamed', 18, { previousKey: 'Sales order.Total due', fields: ['name'], followed: { metrics: 1 } }),
    xlChange('field', 'Sales order.Status', 'changed', 21, { fields: ['description', 'synonyms'] }),
    xlChange('metric', 'Average order value', 'added', 6),
    ...Array.from({ length: 9 }, (_, i) => xlChange('field', `Customer.Field ${i + 1}`, 'changed', 30 + i)),
  ],
  changesTotal: 12, problems: [], problemsTotal: 0,
};
const xlProblem = (sheet, row, column, code, message) => ({ severity: 'error', sheet, row, column, code, message });
const XL_PROBLEMS = { ...XL_REPORT, valid: false, changes: [], problemsTotal: 4, problems: [
  xlProblem('Fields', 18, 'Dataset', 'UNKNOWN_DATASET', 'There is no dataset "Sales ordr". Did you mean "Sales order"?'),
  xlProblem('Fields', 24, 'Time field', 'VALUE_NOT_ALLOWED', 'Time field is Yes or No.'),
  xlProblem('Metrics', 4, 'Expression', 'CELL_REQUIRED', 'A metric needs an expression.'),
  xlProblem('Metrics', 9, 'Name', 'NAME_DUPLICATE', 'Another row has the name "Net sales".'),
] };
const XL_OUTDATED = { ...XL_REPORT, file: { ...XL_REPORT.file, exportedAt: ago(60 * 24 * 6) }, outdated: { fileVersion: 7, currentVersion: 9, changedByTotal: 2, marked: true, changedBy: [{ displayName: 'María López', at: ago(60 * 24 * 3) }, { displayName: 'Javier Castillo', at: ago(60 * 24 * 2) }] }, changes: XL_REPORT.changes.map((c, i) => (i === 1 ? { ...c, changedSince: true } : c)) };
const XL_MODES = ['light', 'dark'];
const xlShot = (name, job, extra) => ({
  name: `excel-${name}`, path: `/semantic-models/m-1?excel=${job.jobId}`, viewports: ['desktop', 'phone'], modes: XL_MODES, settle: 1500,
  respond: (method, path) => (method === 'GET' && new RegExp(`/excel/jobs/${job.jobId}$`).test(path) ? job : undefined), ...extra,
});
const XL_EXPORT_FAILED = {
  ...XL_EXPORT_READY, file: null,
  progress: xlProgress('excel_export', 'failed', XL_EXPORT_STEPS(['done', 'failed', 'skipped']), { percent: 25, errorCode: 'workbook_too_slow' }),
};
const XL_IMPORTED = {
  jobId: 'x-3', kind: 'import', file: null, report: { ...XL_REPORT, modelVersion: 8, needsReview: 1 },
  progress: xlProgress('excel_import', 'completed', ['read_file', 'check_document', 'look_up_tables', 'save'].map((k) => xlStep(k, 'done'))),
};
// #1263: a new model from a workbook. Its sources are not known until the person says them.
const XL_NEW_CHOICES = { name: 'Adventure Works sales' };
const XL_NEW_PREVIEW = {
  ...XL_REPORT, file: { name: 'adventure-works-sales.xlsx', rows: 168 }, choices: XL_NEW_CHOICES,
  counts: { dataset: xlCounts(3, 0, 0, 0), field: xlCounts(24, 0, 0, 0), metric: xlCounts(2, 0, 0, 0) },
  changes: [
    xlChange('dataset', 'Sales order', 'added', 2, { sheet: 'Datasets' }),
    xlChange('dataset', 'Customer', 'added', 3, { sheet: 'Datasets' }),
    xlChange('field', 'Sales order.Order total', 'added', 4),
    xlChange('metric', 'Average order value', 'added', 2),
  ],
  changesTotal: 29,
};
const XL_NEW_SOURCES = {
  ...XL_NEW_PREVIEW, valid: false, changes: [], changesTotal: 0,
  unmapped: [{ key: 'adventure_works', datasets: ['Sales order', 'Customer', 'Product'], databases: ['adventure_works'] }],
};
const xlNewShot = (name, report) => {
  const job = { ...xlCheck(report), jobId: `x-n-${name}` };
  return xlShot(`new-${name}`, job, { path: `/semantic-models?excel=${job.jobId}`, dialog: true });
};
// #1512: a workbook that removes and renames tables.
const XL_IMPACT = {
  ...XL_REPORT, mode: 'replace', file: { name: 'procurement.xlsx', version: 7, rows: 168 },
  counts: { dataset: xlCounts(0, 0, 1, 1), field: xlCounts(0, 2, 0, 0) },
  changes: [
    xlChange('dataset', 'contracts', 'removed', null, { sheet: 'Datasets', fields: [] }),
    xlChange('dataset', 'vendor_sites', 'renamed', 4, { sheet: 'Datasets', previousKey: 'supplier_sites', fields: ['name'] }),
    xlChange('field', 'payments.amount', 'changed', 21),
    xlChange('field', 'payments.paid_at', 'changed', 22),
  ],
  changesTotal: 4,
  impact: smImpact([smImpactConcept('Contract', 'table_removed', 'contracts'), smImpactConcept('Site', 'table_renamed', 'supplier_sites', 'vendor_sites')]),
};
// OSL.14 (#1536): a semantic model's YAML or JSON file, checked in the background in the workbook's window.
const smFileJob = (kind, jobId, report, status = 'completed') => ({
  jobId, kind, file: null, report: status === 'completed' ? report : null,
  progress: xlProgress(`document_${kind}`, status, (kind === 'check' ? ['read_file', 'check_document', 'look_up_tables', 'compare'] : ['read_file', 'check_document', 'look_up_tables', 'save'])
    .map((k, i) => (status === 'completed' || i === 0 ? xlStep(k, 'done') : xlStep(k, i === 1 ? 'running' : 'waiting')))),
});
/** What a check reports, from the change lists of `dry`. */
function smFileReport(dry, over = {}) {
  const KINDS = ['dataset', 'field', 'relationship', 'metric'];
  const SHEETS = { dataset: 'Datasets', field: 'Fields', relationship: 'Relationships', metric: 'Metrics' };
  const changes = KINDS.flatMap((kind) => ['added', 'changed', 'removed'].flatMap((change) => (dry.diff?.[kind]?.[change] ?? []).map((key) => ({ kind, key, change, fields: [], sheet: SHEETS[kind], row: null, changedSince: false }))));
  return {
    kind: 'semantic_model', mode: dry.mode ?? 'merge', valid: true, outdated: null, file: { name: 'sales-and-customers.yaml', rows: 4 },
    counts: Object.fromEntries(KINDS.map((k) => [k, xlCounts(...['added', 'changed'].map((c) => dry.diff?.[k]?.[c].length ?? 0), 0, dry.diff?.[k]?.removed.length ?? 0)])),
    changes, changesTotal: changes.length, problems: (dry.warnings ?? []).map((w) => ({ sheet: null, row: null, column: null, ...w })), problemsTotal: (dry.warnings ?? []).length,
    sources: dry.sources, impact: dry.impact, specVersion: dry.specVersion, lossy: dry.lossy, fixedIssues: dry.fixedIssues ?? [], documentChanged: true,
    ...over,
  };
}
const smFileShot = (name, job, extra) => ({
  name, path: `/semantic-models/m-1?document=${job.jobId}`, viewports: ['desktop', 'phone'], modes: XL_MODES, settle: 1500, dialog: true,
  respond: (method, path) => (method === 'GET' && new RegExp(`/document/jobs/${job.jobId}$`).test(path) ? job : undefined), ...extra,
});
/** A model on several connections: the file names databases it does not have. */
const sm647File = (jobId, report) => (method, path, body) => (method === 'GET' && new RegExp(`/document/jobs/${jobId}$`).test(path) ? smFileJob('check', jobId, report) : sm647Respond(method, path, body));
const SM647_UNMAPPED = smFileReport(SM_IMPORT_DRY_RUN, {
  valid: false, changes: [], changesTotal: 0, counts: {}, problems: [], problemsTotal: 0,
  unmapped: [{ key: 'dwh_ventas', datasets: ['orders', 'promotions'], databases: ['dwh_ventas'] }, { key: 'contabilidad', datasets: ['ledger_entries'], databases: ['contabilidad'] }],
});
const SM647_CHECKED = smFileReport(SM_IMPORT_DRY_RUN, {
  problems: [], problemsTotal: 0,
  sourceMapping: ['orders', 'promotions', 'ledger_entries'].map((dataset, i) => ({ dataset, sourceKey: i < 2 ? 'ventas' : 'finanzas' })),
  sources: { ...SM_IMPORT_DRY_RUN.sources, status: 'inconclusive', unchecked: [{ dataset: 'ledger_entries', source: 'contabilidad.dbo.ledger_entries', pointer: '/semantic_model/0/datasets/2/source', reason: 'listing_failed' }] },
});
// #958: a new model from a file. Sources by name (dwh_ventas, not on any connection), by connection (operaciones) and over two databases.
const SM958_BASE = {
  kind: 'semantic_model', mode: null, valid: true, outdated: null, problems: [], problemsTotal: 0, changes: [], changesTotal: 0, counts: {}, specVersion: '0.1.1', lossy: [], fixedIssues: [],
  file: { name: 'ventas-y-compras.yaml', rows: 5 }, choices: { name: 'Ventas y compras' },
};
const SM958_SOURCES = {
  ...SM958_BASE, valid: false,
  unmapped: [
    { key: 'dwh_ventas', databases: ['dwh_ventas'], datasets: ['pedidos', 'promociones'] },
    { key: 'operaciones', databases: ['erp'], datasets: ['ordenes_compra'] },
    { key: 'servidor-central', databases: ['ventas', 'inventario'], datasets: ['tiendas', 'inventario'] },
  ],
};
const SM958_ADDED = [['dataset', 'pedidos'], ['dataset', 'promociones'], ['dataset', 'ordenes_compra'], ['dataset', 'tiendas'], ['dataset', 'inventario'], ['metric', 'ventas_totales']]
  .map(([kind, key]) => ({ kind, key, change: 'added', fields: [], sheet: kind === 'metric' ? 'Metrics' : 'Datasets', row: null, changedSince: false }));
const SM958_CHECKED = {
  ...SM958_BASE,
  counts: { dataset: xlCounts(5, 0, 0, 0), field: xlCounts(48, 0, 0, 0), relationship: xlCounts(4, 0, 0, 0), metric: xlCounts(6, 0, 0, 0) },
  changes: SM958_ADDED, changesTotal: 63, documentChanged: true,
  sources: { status: 'checked', checked: 5, missing: [{ dataset: 'promociones', source: 'ANALYTICS.SALES.PROMOCIONES', pointer: '/semantic_model/0/datasets/1/source' }], unchecked: [] },
  modelSources: [
    { key: 'dwh-ventas', connectionId: 'w-1', connectionName: 'Ventas Warehouse', dbType: 'snowflake', databaseName: 'ANALYTICS' },
    { key: 'operaciones', connectionId: 'w-2', connectionName: 'Operaciones', dbType: 'postgresql', databaseName: 'erp' },
    { key: 'servidor-central', connectionId: 'w-6', connectionName: 'Servidor Central', dbType: 'postgresql', databaseName: null },
  ],
  sourceMapping: [['pedidos', 'dwh-ventas'], ['promociones', 'dwh-ventas'], ['ordenes_compra', 'operaciones'], ['tiendas', 'servidor-central'], ['inventario', 'servidor-central']].map(([dataset, sourceKey]) => ({ dataset, sourceKey })),
  databasesChanged: [{ from: 'dwh_ventas', to: 'ANALYTICS', datasets: 2 }],
};
const SM958_INVALID = {
  ...SM958_BASE, valid: false, problemsTotal: 2,
  problems: [
    { source: 'ossie', severity: 'error', code: 'SCHEMA_INVALID', pointer: '/semantic_model/0/datasets/2', message: "must have required property 'source'", element: { kind: 'dataset', key: 'ordenes_compra' }, sheet: null, row: null, column: null },
    { source: 'knecta', severity: 'error', code: 'DUPLICATE_NAME', pointer: '/semantic_model/0/datasets/4/name', message: 'Two datasets are named inventario', element: { kind: 'dataset', key: 'inventario' }, sheet: null, row: null, column: null },
  ],
};
const sm958Answer = async (p) => {
  const step = p.getByRole('region', { name: 'Which connection is each source?' });
  await step.getByRole('combobox', { name: 'Connection for dwh_ventas' }).click();
  await p.getByRole('option', { name: /Ventas Warehouse/ }).click();
  await step.getByRole('combobox', { name: 'Database for dwh_ventas' }).click();
  await p.getByRole('option', { name: 'ANALYTICS' }).click();
  await step.evaluate((el) => el.scrollIntoView({ block: 'start' }));
};
const smNewFileShot = (name, report, action) => {
  const job = smFileJob('check', `n-${name}`, report);
  return smFileShot(name, job, { path: `/semantic-models?document=${job.jobId}`, ...(action ? { action: async (p) => { await action(p); await p.waitForTimeout(500); } } : {}) });
};
const EXCEL_SHOTS = [
  xlShot('import-impact', xlCheck(XL_IMPACT), {
    dialog: true,
    action: async (p) => {
      await p.getByRole('region', { name: 'Concepts that lose their data' }).evaluate((el) => el.scrollIntoView({ block: 'center' }));
      await p.waitForTimeout(400);
    },
  }),
  xlShot('export-running', XL_EXPORT_RUNNING),
  xlShot('export-ready', XL_EXPORT_READY),
  xlShot('export-failed', XL_EXPORT_FAILED),
  xlShot('export-connection-lost', XL_EXPORT_RUNNING, connectionLost(/\/excel\/jobs\/x-1$/)),
  { name: 'excel-export-menu', path: '/semantic-models/m-1', viewports: ['desktop', 'phone'], modes: XL_MODES, settle: 1500, action: async (p, vp) => { await p.getByRole('button', { name: vp === 'phone' ? 'More' : 'Export', exact: true }).click(); await p.waitForTimeout(500); } },
  { name: 'excel-import-pick', path: '/semantic-models/m-1', viewports: ['desktop', 'phone'], modes: XL_MODES, settle: 1500, dialog: true, action: async (p, vp) => { await headerAction(p, vp, 'Import'); await p.waitForTimeout(500); } },
  xlShot('import-checking', xlCheck(null, 'running'), { dialog: true }),
  xlShot('import-connection-lost', xlCheck(null, 'running'), { dialog: true, ...connectionLost(/\/excel\/jobs\/x-2$/) }),
  xlShot('import-preview', xlCheck(XL_REPORT), { dialog: true }),
  xlShot('import-problems', xlCheck(XL_PROBLEMS), { dialog: true }),
  xlShot('import-outdated', xlCheck(XL_OUTDATED), { dialog: true }),
  xlShot('imported', XL_IMPORTED),
  {
    name: 'excel-new-pick', path: '/semantic-models', viewports: ['desktop', 'phone'], modes: XL_MODES, settle: 1500, dialog: true,
    action: async (p, vp) => {
      await headerAction(p, vp, 'From a file');
      await p.locator('input[type="file"][accept=".xlsx"]').setInputFiles({ name: 'adventure-works-sales.xlsx', mimeType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', buffer: Buffer.from('sample') });
      await p.waitForTimeout(500);
    },
  },
  xlNewShot('sources', XL_NEW_SOURCES),
  xlNewShot('preview', XL_NEW_PREVIEW),
];

// #1267: the same on an ontology; the preview is grouped by concept (mocks 10 and 11).
const xlOntologyCheck = (report, status = 'completed') => ({
  jobId: 'o-k', kind: 'check', report, file: null,
  progress: xlProgress('excel_check', status, ['read_file', 'check_rows', 'check_document', 'compare'].map((k, i) => (status === 'completed' || i === 0 ? xlStep(k, 'done', i === 0 ? { done: 141, total: 141 } : {}) : xlStep(k, i === 1 ? 'running' : 'waiting', i === 1 ? { done: 80, total: 141 } : {})))),
});
const xlConceptChange = (kind, concept, part, change, row, extra) => ({
  kind, key: part ? `${concept}/${part}` : concept, change, fields: [], changedSince: false, concept, title: part ? `${concept} \u203a ${part}` : concept, row,
  sheet: kind === 'concept' ? 'Concepts' : kind === 'attribute' ? 'Attributes' : 'Relationships', ...extra,
});
const XL_ONTOLOGY_REPORT = {
  kind: 'ontology', mode: 'merge', valid: true, file: { name: 'adventure-works-ontology.xlsx', version: 4, rows: 141 }, outdated: null,
  counts: { concept: xlCounts(1, 0, 1, 0), attribute: xlCounts(2, 0, 0, 0), relationship: xlCounts(2, 1, 0, 0) },
  changes: [
    xlConceptChange('concept', 'Sales representative', null, 'renamed', 12, { previousTitle: 'Salesperson', fields: ['Concept', 'Description'] }),
    xlConceptChange('attribute', 'Sales representative', 'Start date', 'added', 40, { valueKind: 'Date' }),
    xlConceptChange('concept', 'Supplier risk', null, 'added', 13),
    xlConceptChange('attribute', 'Supplier risk', 'Risk level', 'added', 41, { valueKind: 'Text' }),
    xlConceptChange('relationship', 'Supplier', 'delivers Product', 'added', 17, { verb: 'delivers' }),
    xlConceptChange('relationship', 'Product', 'is made by Supplier', 'added', 18, { verb: 'is made by' }),
    xlConceptChange('concept', 'Product', null, 'changed', 6, { fields: ['Synonyms'] }),
  ],
  changesTotal: 7,
  problems: [{ severity: 'warning', sheet: 'Relationships', row: 18, column: 'Data relationship', code: 'ALREADY_CONNECTED', concept: 'Product', conceptKey: 'Product', message: 'Change the data of this concept in Knecta.' }],
  problemsTotal: 1,
};
const xlOntologyShot = (name, path, extra) => ({ name: `excel-ontology-${name}`, path, viewports: ['desktop', 'phone'], modes: XL_MODES, settle: 2500, respond: BUSINESS_FIRST.respond, ...extra });
const xlOntologyJob = (name, job, extra) =>
  xlOntologyShot(name, `/ontologies/o-supply?excel=${job.jobId}`, {
    respond: (method, path, body) => (method === 'GET' && new RegExp(`/excel/jobs/${job.jobId}$`).test(path) ? job : BUSINESS_FIRST.respond(method, path, body)), ...extra,
  });
const EXCEL_ONTOLOGY_SHOTS = [
  xlOntologyShot('empty', '/ontologies/o-new', { tall: 'phone' }),
  xlOntologyShot('export-menu', '/ontologies/o-supply', { dialog: true, action: async (p, vp) => { await headerAction(p, vp, 'Export'); await p.waitForTimeout(700); } }),
  xlOntologyShot('import-pick', '/ontologies/o-new', { dialog: true, action: async (p) => { await p.getByRole('button', { name: 'Start from Excel' }).click(); await p.waitForTimeout(500); } }),
  xlOntologyJob('import-checking', xlOntologyCheck(null, 'running'), { dialog: true }),
  xlOntologyJob('import-preview', xlOntologyCheck(XL_ONTOLOGY_REPORT), { dialog: true }),
  xlOntologyJob('imported', {
    jobId: 'o-i', kind: 'import', file: null, report: { ...XL_ONTOLOGY_REPORT, modelVersion: 5 },
    progress: xlProgress('excel_import', 'completed', ['read_file', 'check_document', 'save', 'update_graph'].map((k) => xlStep(k, 'done'))),
  }),
];

// #1513: the Export window of an ontology and the cards of its package (mocks 13, 18 and 19 of from-connection-to-answer).
const PACKAGE_STEPS = (states, tables) =>
  ['read_content', 'read_model', 'write_package', 'store_file'].map((k, i) => xlStep(k, states[i], k === 'read_model' && tables ? { done: tables, total: 11 } : {}));
const packageJob = (status, states, extra = {}, tables = null) => ({
  jobId: 'p-1', kind: 'export', report: null,
  file: status === 'completed' ? { name: 'supplier-management.knecta.zip', size: 188_416, version: 9, availableUntil: new Date(now + 86_400_000).toISOString() } : null,
  progress: xlProgress('package_export', status, PACKAGE_STEPS(states, tables), { percent: status === 'completed' ? 100 : 45, ...extra }),
});
const PACKAGE_TABLES = ['suppliers', 'contracts', 'purchase_orders', 'certifications'].map((dataset, i) => ({
  dataset, concepts: [{ ontologyId: 'o-supply', name: `C${i}`, displayName: `C${i}` }],
}));
const packageShot = (name, { job = null, hidden = false, choose = null } = {}) => {
  const rest = CONNECT_DATA.respond('connected');
  return {
    name: `package-${name}`, path: job ? `/ontologies/o-supply?package=${job.jobId}` : '/ontologies/o-supply', viewports: ['desktop', 'phone'], modes: XL_MODES, settle: 2500, dialog: !job,
    respond: (method, path, body) => {
      if (job && method === 'GET' && /\/package\/jobs\/p-1$/.test(path)) return job;
      if (/\/semantic-models\/m-procurement\/ontologies$/.test(path)) return { items: [], hidden: 0, tables: PACKAGE_TABLES };
      const answer = rest(method, path, body);
      if (hidden && method === 'GET' && /\/ontologies\/o-supply$/.test(path)) return { ...answer, semanticModelId: undefined, semanticModel: { hidden: true } };
      return answer;
    },
    action: job
      ? undefined
      : async (p, vp) => {
          await headerAction(p, vp, 'Export');
          if (choose) await p.getByRole('radio', { name: choose }).check();
          await p.waitForTimeout(700);
        },
  };
};
const PACKAGE_SHOTS = [
  packageShot('export'),
  packageShot('export-hidden-model', { hidden: true }),
  packageShot('export-files', { choose: 'Separate files' }),
  packageShot('running', { job: packageJob('running', ['done', 'running', 'waiting', 'waiting'], {}, 7) }),
  packageShot('ready', { job: packageJob('completed', ['done', 'done', 'done', 'done'], {}, 11) }),
  packageShot('failed', { job: packageJob('failed', ['done', 'done', 'failed', 'skipped'], { errorCode: 'package_too_large' }, 11) }),
];

// #1511: the same window over a YAML or JSON file, with its data links.
const xlFileJob = (kind, jobId, report, status = 'completed') => ({
  jobId, kind, file: null, report: status === 'completed' ? report : null,
  progress: xlProgress(`document_${kind}`, status, (kind === 'check' ? ['read_file', 'check_document', 'check_links', 'compare'] : ['read_file', 'check_document', 'save', 'update_graph'])
    .map((k, i) => (status === 'completed' || i === 0 ? xlStep(k, 'done') : xlStep(k, i === 1 ? 'running' : 'waiting', i === 1 ? { done: 2, total: 4 } : {})))),
});
const fileChange = (concept, change) => ({ kind: 'concept', key: concept, change, fields: change === 'changed' ? ['Description'] : [], changedSince: false, concept, title: concept, row: null, sheet: 'Concepts' });
const FILE_NOT_FITTING = [
  { concept: 'Certification', column: 'Data field', value: 'certifications.expiry', reason: 'unknown_field' },
  { concept: 'Audit finding', column: 'Data table', value: 'audit_findings', reason: 'unknown_table' },
];
const FILE_ALL_LINKS = [
  ['Certification', 'Data table', 'certifications'], ['Certification', 'Data field', 'certifications.expiry'], ['Audit finding', 'Data table', 'audit_findings'],
  ['Audit finding', 'Data field', 'audit_findings.severity'], ['Site visit', 'Data table', 'site_visits'], ['Site visit', 'Data relationship', 'site_visits_supplier'],
].map(([concept, column, value]) => ({ concept, column, value, reason: 'no_model' }));
const fileReport = (dataLinks) => ({
  kind: 'ontology', mode: 'merge', valid: true, outdated: null, losingData: [],
  file: { name: 'supplier-concepts.yaml', exportedAt: ago(60 * 26), version: 4, sameSubject: true, rows: 4 },
  counts: { concept: xlCounts(3, 1, 0, 0) },
  changes: [fileChange('Certification', 'added'), fileChange('Audit finding', 'added'), fileChange('Site visit', 'added'), fileChange('Supplier', 'changed')],
  changesTotal: 4, problems: [], problemsTotal: 0, dataLinks,
});
const FILE_NO_MODEL = fileReport({
  state: 'no_model', file: { name: 'Procurement', version: 13 }, here: null, concepts: 3, links: 6, fit: 0,
  notFitting: FILE_ALL_LINKS,
});
const FILE_OTHER = fileReport({
  state: 'other', file: { name: 'Procurement test', version: 4 }, here: { name: 'Procurement', version: 13 }, concepts: 3, links: 6, fit: 4, notFitting: FILE_NOT_FITTING,
});
const fileShot = (name, ontology, job, extra, rest = BUSINESS_FIRST.respond) =>
  xlOntologyShot(name, `/ontologies/${ontology}?document=${job.jobId}`, {
    name: `ontology-file-${name}`,
    respond: (method, path, body) => (method === 'GET' && new RegExp(`/document/jobs/${job.jobId}$`).test(path) ? job : rest(method, path, body)), ...extra,
  });
const ONTOLOGY_FILE_SHOTS = [
  {
    name: 'ontology-file-pick', path: '/ontologies/o-supply', viewports: ['desktop', 'phone'], modes: XL_MODES, settle: 2500, respond: BUSINESS_FIRST.respond, dialog: true,
    action: async (p, vp) => {
      await headerAction(p, vp, 'Import business model');
      await p.getByRole('button', { name: 'YAML or JSON' }).click();
      await p.waitForTimeout(500);
    },
  },
  fileShot('checking', 'o-supply', xlFileJob('check', 'f-r', null, 'running'), { dialog: true }),
  fileShot('no-model', 'o-new', xlFileJob('check', 'f-n', FILE_NO_MODEL), { dialog: true }),
  // These two name the model of the ontology: it is a connected one here
  fileShot('other-model', 'o-supply', xlFileJob('check', 'f-o', FILE_OTHER), { dialog: true }, CONNECT_DATA.respond('connected')),
  fileShot('imported', 'o-supply', xlFileJob('import', 'f-i', { ...FILE_OTHER, modelVersion: 5 }), {}, CONNECT_DATA.respond('connected')),
];

// #1293: the preview of a filled workbook on an ontology with no concept
// (mock 04 of docs/ux/mocks/ontology-start-and-domains/).
const WD_ONTOLOGY = { id: 'o-ws', name: 'Workplace safety', description: null, semanticModelId: null, semanticModel: null, status: 'ready', nodeCount: 0, relationshipCount: 0, errorMessage: null, dataAgentEnabled: true, createdByUserId: me.id, createdAt: ago(5), updatedAt: ago(5), sourceModelVersion: null, build: null, deletion: null };
const WD_DOMAINS = [
  ['Incidents', 'What went wrong and what was done about it', ['Incident', 'Near miss', 'Corrective action']],
  ['People', 'Who works here and what they are trained for', ['Employee', 'Contractor', 'Certification']],
  ['Sites', 'Where the work happens', ['Site', 'Work area', 'Equipment']],
  ['Training', 'Courses and attendance', []],
];
const wdChange = (kind, title, extra) => ({ kind, key: title, title, concept: kind === 'concept' ? title : '', change: 'added', fields: [], sheet: kind === 'domain' ? 'Domains' : 'Concepts', row: 6, changedSince: false, ...extra });
const wdCount = (added) => ({ added, changed: 0, renamed: 0, removed: 0, unchanged: 0 });
const WD_CHECK = {
  jobId: 'wd-1', kind: 'check', progress: xlProgress('excel_check', 'completed', XL_CHECK_STEPS.map((k) => xlStep(k, 'done'))), file: null,
  report: {
    kind: 'ontology', mode: 'merge', valid: true, outdated: null, problems: [], problemsTotal: 0,
    file: { name: 'workplace-safety.xlsx', exportedAt: null, version: null, sameSubject: false, rows: 44 },
    counts: { domain: wdCount(4), concept: wdCount(9), attribute: wdCount(23), relationship: wdCount(8) },
    changes: WD_DOMAINS.flatMap(([name, description, concepts]) => [wdChange('domain', name, { description }), ...concepts.map((c) => wdChange('concept', c, { domain: name }))]),
    changesTotal: 13,
  },
};
const WD_SHOT = {
  name: 'excel-ontology-first-import', path: '/ontologies/o-ws', viewports: ['desktop', 'phone'], modes: ['dark'], settle: 1500,
  mock: (method, path) => {
    const json = (data, status = 200) => ({ status, json: { data } });
    if (/\/ontologies\/o-ws$/.test(path)) return json(WD_ONTOLOGY);
    if (/\/ontologies\/o-ws\/business$/.test(path)) return json({ ontologyId: 'o-ws', exists: false, name: 'Workplace safety', description: null, specVersion: '0.3.0.dev0', version: 0, counts: { concepts: 0, entityTypes: 0, valueTypes: 0, relationships: 0, mappings: 0, domains: 0 }, updatedAt: null });
    if (/\/ontologies\/o-ws\/business\/summary$/.test(path)) return json({ concepts: 0, links: 0, domains: [], domainLinks: [], status: { none: 0 }, notConnected: 0, calculated: 0 });
    if (/\/business\/excel\/check$/.test(path)) return json(WD_CHECK, 202);
    if (/\/business\/excel\/jobs\/wd-1$/.test(path)) return json(WD_CHECK);
    return undefined;
  },
  action: async (p) => {
    await p.getByRole('button', { name: 'Start from Excel' }).click();
    await p.locator('input[type="file"]').setInputFiles({ name: 'workplace-safety.xlsx', mimeType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', buffer: Buffer.from('x') });
    await p.getByRole('dialog').getByRole('button', { name: 'Check the file' }).click();
    await p.getByRole('button', { name: 'Import everything' }).waitFor();
    await p.waitForTimeout(500);
  },
};

const SHOTS = [
  ...packageImportShots({ ago, openNewOntology, businessFirst: BUSINESS_FIRST }),
  WD_SHOT,
  { name: 'home', path: '/', viewports: ['desktop', 'phone'], modes: ['light', 'dark'] },
  // HOME.10 (#452): the composer offers the Deep research mode; starter questions under the status line.
  { name: 'home-research', path: '/', settle: 1200, viewports: ['desktop', 'phone'], modes: ['light', 'dark'], tall: true },
  // #1394: the plus menu of the question box, its model list, Deep research as a tag, one model only, and the longest names.
  { name: 'ask-options', path: '/', settle: 1200, viewports: ['desktop', 'phone'], modes: ['dark'], action: openAnswerOptions },
  { name: 'ask-models', path: '/', settle: 1200, viewports: ['desktop', 'phone'], modes: ['dark'], action: openModelList },
  { name: 'ask-deep-research', path: '/', settle: 1200, viewports: ['desktop', 'phone', 'w360'], modes: ['dark'], action: pickDeepResearch },
  { name: 'ask-one-model', path: '/', settle: 1200, viewports: ['desktop', 'phone'], modes: ['dark'], respond: oneModel, action: openAnswerOptions },
  { name: 'ask-long-names', path: '/', settle: 1200, viewports: ['desktop', 'w360'], modes: ['dark'], respond: longNames, action: pickDeepResearch },
  { name: 'ask-long-names-list', path: '/', settle: 1200, viewports: ['desktop', 'w360'], modes: ['dark'], respond: longNames, action: openModelList },
  { name: 'agent-long-names', path: '/agent/ch-6', settle: 1200, viewports: ['desktop', 'w360'], modes: ['dark'], respond: longNames },
  { name: 'agent-options', path: '/agent/ch-6', settle: 1200, viewports: ['desktop', 'phone'], modes: ['dark'], webSearch: true, action: openAnswerOptions },
  { name: 'agent-model-list', path: '/agent/ch-6', settle: 1200, viewports: ['desktop', 'phone'], modes: ['dark'], action: async (p) => { await p.getByTestId('ask-model').click(); await p.getByRole('menuitemradio', { name: /^GPT/ }).waitFor(); await p.waitForTimeout(400); } },
  { name: 'agent-model-removed', path: '/agent/ch-6', settle: 1200, viewports: ['desktop', 'phone'], modes: ['dark'], respond: modelRemoved },
  // Nothing is connected yet: an administrator may start with the sample data (#1007).
  { name: 'home-first-run-connect', path: '/', viewports: ['desktop', 'phone'], modes: ['dark'], tall: true, respond: (method, path) => (method === 'GET' && /\/api\/home\/summary$/.test(path.split('?')[0]) ? { ...HOME_SUMMARY_FIRST_RUN, state: 'new', setup: { step: 'connect', connection: null, run: null } } : undefined) },
  { name: 'home-first-run', path: '/', viewports: ['desktop', 'phone'], modes: ['light', 'dark'], tall: true, respond: (method, path) => (method === 'GET' && /\/api\/home\/summary$/.test(path.split('?')[0]) ? HOME_SUMMARY_FIRST_RUN : undefined) },
  // #998: the daily AI budget is used up
  { name: 'home-budget-reached', path: '/', settle: 1200, viewports: ['desktop', 'phone'], modes: ['light', 'dark'], respond: budgetRespond('reached') },
  { name: 'connections', path: '/connections', viewports: ['desktop', 'phone'], modes: ['light', 'dark'] },
  // #1349: the query history settings at the end of the edit dialog
  {
    name: 'connection-query-history', path: '/connections', viewports: ['desktop', 'phone'], modes: ['dark'], sizes: { desktop: { width: 1440, height: 1000 } },
    respond: (method, path) => (method === 'GET' && /\/query-history$/.test(path) ? { ...QUERY_HISTORY_ASK, enabled: true, excludeLogins: ['SVC_CARGA_NOCTURNA', 'SVC_TABLEROS'] } : undefined),
    action: async (p) => {
      await openConnectionToEdit(p);
      await p.getByRole('button', { name: /^Show what to ask for/ }).click();
      await p.waitForTimeout(400);
      await p.getByLabel('Logins to leave out').evaluate((el) => el.scrollIntoView({ block: 'end' }));
      await p.waitForTimeout(400);
    },
  },
  // #1508: the empty lists say what the part is for and name the next step.
  { name: 'connections-empty', path: '/connections', viewports: ['desktop', 'phone'], modes: ['light', 'dark'], respond: (method, path) => (method === 'GET' && /\/connections(\?|$)/.test(path) ? { ...page([]), canCreate: true } : undefined) },
  { name: 'connections-linked', path: '/connections?connection=c-3', viewports: ['desktop', 'phone'], modes: ['dark'] },
  { name: 'semantic-models', path: '/semantic-models', viewports: ['desktop', 'phone'], modes: ['light', 'dark'] },
  // #650: the models list with models over two and over four connections
  { name: 'semantic-models-connections', path: '/semantic-models', viewports: ['desktop', 'phone'], modes: ['light', 'dark'], tall: true, respond: sm650Respond },
  { name: 'semantic-model-detail', path: '/semantic-models/m-1', viewports: ['desktop'], modes: ['light', 'dark'] },
  // SMQ.11: the metrics review (mock 1) with the panel of a metric the checks rejected; on a phone the panel is a full-screen drawer.
  { name: 'semantic-model-metrics', path: '/semantic-models/m-1/metrics', viewports: ['desktop', 'phone'], modes: ['light', 'dark'], tall: true, maxHeight: { phone: 844 }, settle: 1200, action: async (p) => { await p.getByText('sum_store_id', { exact: true }).first().click(); await p.waitForTimeout(500); } },
  // SMQ.15 and OSL.14 (#1536): Import of a YAML or JSON file, checked and imported in the background; then Validate against Ossie.
  {
    name: 'semantic-model-import-pick', path: '/semantic-models/m-1', viewports: ['desktop', 'phone'], modes: ['light', 'dark'], settle: 1200, dialog: true,
    action: async (p, vp) => {
      await headerAction(p, vp, 'Import');
      await p.getByRole('button', { name: 'YAML or JSON' }).click();
      await p.getByLabel('YAML or JSON file').waitFor({ state: 'attached' });
      await p.waitForTimeout(400);
    },
  },
  smFileShot('semantic-model-import-checking', smFileJob('check', 'd-r', null, 'running')),
  smFileShot('semantic-model-import', smFileJob('check', 'd-p', smFileReport(SM_IMPORT_DRY_RUN, { mode: 'replace' }))),
  // #1512: an import that takes data from concepts, one of them in an ontology that cannot be seen.
  smFileShot('semantic-model-import-impact', smFileJob('check', 'd-i', smFileReport(SM_IMPACT_DRY_RUN, { mode: 'replace' })), {
    action: async (p) => {
      await p.getByRole('region', { name: 'Concepts that lose their data' }).evaluate((el) => el.scrollIntoView({ block: 'center' }));
      await p.waitForTimeout(400);
    },
  }),
  smFileShot('semantic-model-import-problems', smFileJob('check', 'd-x', smFileReport(SM_IMPORT_DRY_RUN, {
    valid: false, changes: [], changesTotal: 0, counts: {}, problemsTotal: 2,
    problems: [
      { severity: 'error', source: 'ossie', code: 'SCHEMA_INVALID', pointer: '/semantic_model/0/datasets/2', message: "must have required property 'source'", element: { kind: 'dataset', key: 'orders' }, sheet: null, row: null, column: null },
      { severity: 'error', source: 'knecta', code: 'DUPLICATE_NAME', pointer: '/semantic_model/0/metrics/1/name', message: 'Two metrics are named total_sales', element: { kind: 'metric', key: 'total_sales' }, sheet: null, row: null, column: null },
    ],
  }))),
  smFileShot('semantic-model-imported', smFileJob('import', 'd-d', smFileReport(SM_IMPORT_DRY_RUN, { modelVersion: 8, needsReview: 3 })), {
    dialog: false,
    action: async (p) => { await p.getByText(/^Imported \d+ changes/).evaluate((el) => el.scrollIntoView({ block: 'center' })); await p.waitForTimeout(400); },
  }),
  // #768: an Ossie 0.3 file: the version read and what will be left out
  smFileShot('semantic-model-import-ossie-03', smFileJob('check', 'd-3', smFileReport(SM768_DRY_RUN)), {
    modes: ['dark'],
    action: async (p) => { await p.getByTestId('ossie-03-left-out').evaluate((el) => el.scrollIntoView({ block: 'start' })); await p.waitForTimeout(400); },
  }),
  // #958: "From a file" of the list: the sources to answer, a file that fits, a file with problems; and the empty list with both ways to start.
  smNewFileShot('semantic-model-from-file-sources', SM958_SOURCES, async (p) => { await sm958Answer(p); }),
  smNewFileShot('semantic-model-from-file-checked', SM958_CHECKED),
  smNewFileShot('semantic-model-from-file-problems', SM958_INVALID),
  { name: 'semantic-models-empty', path: '/semantic-models', viewports: ['desktop', 'phone'], modes: ['light', 'dark'], respond: (method, path) => (method === 'GET' && /\/semantic-models(\/runs)?(\?|$)/.test(path) ? page([]) : undefined) },
  {
    name: 'semantic-model-validate', path: '/semantic-models/m-1', viewports: ['desktop', 'phone'], modes: ['light', 'dark'], settle: 1200,
    action: async (p, vp) => {
      await headerAction(p, vp, 'Validate against Ossie');
      await p.getByTestId('ossie-validation-result').waitFor();
      await p.waitForTimeout(400);
    },
  },
  // SMQ.13: the relationships review (mock 3) with the panel of an inferred join; on a phone cards and a full-screen panel.
  { name: 'semantic-model-relationships', path: '/semantic-models/m-1/relationships', viewports: ['desktop', 'phone'], modes: ['light', 'dark'], tall: true, maxHeight: { phone: 844 }, settle: 1200, action: async (p) => { await p.getByText('orders.store_code → stores.code', { exact: true }).first().click(); await p.waitForTimeout(500); } },
  { name: 'semantic-model-relationships-list', path: '/semantic-models/m-1/relationships', viewports: ['phone'], modes: ['light', 'dark'], tall: true, settle: 1200 },
  // NF.5 (#1489): the Number format section in the metric editor, the field panel and a percent that still needs its storage
  { name: 'semantic-model-number-format-metric', path: '/semantic-models/m-1/metrics', viewports: ['desktop', 'phone'], modes: ['dark'], settle: 1200, action: async (p) => { await sma7Write(p, 'average_order_value', 'SUM(orders.total_amount) / NULLIF(COUNT(DISTINCT orders.order_id), 0)'); await nfPickAmount(p); await nfShow(p); } },
  { name: 'semantic-model-number-format-field', path: '/semantic-models/m-1/datasets?dataset=orders&field=orders.tax_amount', viewports: ['desktop', 'phone'], modes: ['dark'], settle: 1200, respond: nfRespond, action: async (p) => { await nfPickAmount(p); await nfShow(p); } },
  { name: 'semantic-model-number-format-percent', path: '/semantic-models/m-1/datasets?dataset=orders&field=orders.tax_rate', viewports: ['desktop', 'phone'], modes: ['dark'], settle: 1200, respond: nfRespond, action: async (p) => { await nfChoose(p, 'Percent'); await nfShow(p); } },
  { name: 'semantic-model-number-format-percent-save', path: '/semantic-models/m-1/datasets?dataset=orders&field=orders.tax_rate', viewports: ['desktop'], modes: ['dark'], settle: 1200, respond: nfRespond, action: async (p) => { await nfChoose(p, 'Percent'); await p.getByRole('button', { name: 'Save and accept' }).evaluate((el) => el.scrollIntoView({ block: 'center' })); await p.waitForTimeout(400); } },
  // SMA.7 (#625, mocks 07 and 08): a new metric drafted by the AI and checked; the insert menu; a plain total (a warning); a failed check; Suggest on a stored metric
  { name: 'semantic-model-metric-editor', path: '/semantic-models/m-1/metrics', viewports: ['desktop', 'phone'], modes: ['dark'], settle: 1200, respond: sma7Respond(SMA7_PASSED), action: async (p, vp) => { await sma7Draft(p, vp); await sma7Check(p); } },
  { name: 'semantic-model-metric-editor-checks', path: '/semantic-models/m-1/metrics', viewports: ['phone'], modes: ['dark'], settle: 1200, respond: sma7Respond(SMA7_PASSED), action: async (p, vp) => { await sma7Draft(p, vp); await sma7Check(p); await p.getByRole('button', { name: 'See the checks' }).click(); await p.waitForTimeout(900); } },
  { name: 'semantic-model-metric-editor-ask', path: '/semantic-models/m-1/metrics', viewports: ['desktop', 'phone'], modes: ['dark'], settle: 1200, action: async (p, vp) => { await sma7New(p); if (vp === 'phone') await p.getByRole('dialog').getByRole('button', { name: /AI/ }).first().click(); await p.waitForTimeout(400); } },
  { name: 'semantic-model-metric-editor-insert', path: '/semantic-models/m-1/metrics', viewports: ['desktop', 'phone'], modes: ['dark'], settle: 1200, action: async (p) => { await sma7Write(p, 'late_orders', 'COUNT('); await p.getByRole('button', { name: 'Insert a field' }).click(); await p.getByRole('combobox', { name: 'Search fields' }).fill('order'); await p.waitForTimeout(500); } },
  {
    name: 'semantic-model-metric-editor-warning', path: '/semantic-models/m-1/metrics', viewports: ['desktop', 'phone'], modes: ['dark'], settle: 1200,
    respond: sma7Respond(SMA7_WARNING, [{ code: 'plain_aggregate', message: 'This is a plain total of one column.' }]),
    action: async (p, vp) => { await sma7Write(p, 'tax_charged', 'SUM(orders.tax_amount)'); await sma7Check(p); if (vp === 'phone') { await p.getByRole('button', { name: 'See the checks' }).click(); await p.waitForTimeout(900); } },
  },
  { name: 'semantic-model-metric-editor-failed', path: '/semantic-models/m-1/metrics', viewports: ['desktop', 'phone'], modes: ['dark'], settle: 1200, respond: sma7Respond(SMA7_FAILED), action: async (p, vp) => { await sma7Write(p, 'returned_orders', 'COUNT(orders.returned_at)'); await sma7Check(p); if (vp === 'phone') { await p.getByRole('button', { name: 'See the checks' }).click(); await p.waitForTimeout(900); } } },
  {
    name: 'semantic-model-metric-editor-suggest', path: '/semantic-models/m-1/metrics', viewports: ['desktop', 'phone'], modes: ['dark'], settle: 1200, respond: smsSuggest(SMA7_SYNONYMS),
    action: async (p, vp) => {
      await p.getByText('total_revenue', { exact: true }).first().click();
      await p.getByRole('button', { name: 'Edit', exact: true }).click();
      await p.getByRole('button', { name: 'Suggest synonyms' }).click();
      await p.waitForTimeout(900);
      // A phone has a bottom sheet; a wider screen opens the panel under Synonyms, at the end of the form
      if (vp !== 'phone') await p.getByText('Suggested synonyms').evaluate((el) => el.scrollIntoView({ block: 'center' }));
      await p.waitForTimeout(300);
    },
  },
  // #624: the relationship editor: a check that passed (mock 05), one with rows without a match, one that failed and the AI candidates (mock 06), and the YAML
  { name: 'semantic-model-relationship-editor', path: '/semantic-models/m-1/relationships', viewports: ['desktop', 'phone'], modes: ['light', 'dark'], settle: 1200, respond: sma6Respond(SMA6_PASSED), action: async (p) => { await sma6Fill(p); await sma6Check(p); } },
  { name: 'semantic-model-relationship-editor-warning', path: '/semantic-models/m-1/relationships', viewports: ['desktop', 'phone'], modes: ['light', 'dark'], settle: 1200, respond: sma6Respond(SMA6_WARNING), action: async (p) => { await sma6Fill(p); await sma6Check(p); } },
  { name: 'semantic-model-relationship-editor-failed', path: '/semantic-models/m-1/relationships', viewports: ['desktop', 'phone'], modes: ['light', 'dark'], settle: 1200, respond: sma6Respond(SMA6_FAILED), action: async (p) => { await sma6Fill(p); await sma6Check(p); } },
  { name: 'semantic-model-relationship-editor-ai', path: '/semantic-models/m-1/relationships', viewports: ['desktop', 'phone'], modes: ['light', 'dark'], settle: 1200, respond: sma6Respond(SMA6_PASSED), action: sma6Candidates },
  { name: 'semantic-model-relationship-editor-yaml', path: '/semantic-models/m-1/relationships', viewports: ['desktop', 'phone'], modes: ['light', 'dark'], settle: 1200, respond: sma6Respond({ ...SMA6_PASSED, check: null }), action: async (p) => { await sma6Fill(p); await p.getByRole('tab', { name: 'YAML' }).click(); await p.waitForTimeout(800); } },
  // #626: a new element refused the same way: its draft always stays, so there is one button
  {
    name: 'semantic-model-editor-stale-new', path: '/semantic-models/m-1/relationships', viewports: ['desktop', 'phone'], modes: ['dark'], settle: 1200, respond: sma6Respond(SMA6_PASSED), mock: smaStale('POST'),
    action: async (p) => { await sma6Fill(p); await p.getByRole('button', { name: 'Save', exact: true }).click(); await p.getByRole('button', { name: 'Reload' }).waitFor(); await p.waitForTimeout(500); },
  },
  { name: 'semantic-model-metrics-list', path: '/semantic-models/m-1/metrics', viewports: ['phone'], modes: ['light', 'dark'], tall: true, settle: 1200 },
  // #1173: the History tab (mock 01, docs/ux/mocks/change-history), its filters on a phone, and a filter that matches nothing
  { name: 'semantic-model-history', path: '/semantic-models/m-1/history', viewports: ['desktop', 'phone'], modes: ['light', 'dark'], tall: true, settle: 1200, respond: HISTORY.respond },
  {
    name: 'semantic-model-history-filters', path: '/semantic-models/m-1/history?who=u-maria', viewports: ['phone'], modes: ['light', 'dark'], settle: 1200, respond: HISTORY.respond,
    action: async (p) => { await p.getByRole('button', { name: 'Filters (1)' }).click(); await p.waitForTimeout(500); },
  },
  { name: 'semantic-model-history-empty', path: '/semantic-models/m-1/history?change=check', viewports: ['desktop', 'phone'], modes: ['dark'], tall: true, settle: 1200, respond: HISTORY.respond },
  // #1174: one version (mock 02) with its list of elements and the pin dialog, two versions compared, and one element through time (mock 03)
  { name: 'semantic-model-version', path: '/semantic-models/m-1/history/48', viewports: ['desktop', 'phone'], modes: ['light', 'dark'], tall: true, settle: 1200, respond: HISTORY.respond },
  {
    name: 'semantic-model-version-elements', path: '/semantic-models/m-1/history/48', viewports: ['phone'], modes: ['dark'], settle: 1200, respond: HISTORY.respond,
    action: async (p) => { await p.getByRole('button', { name: 'All 2 elements' }).click(); await p.waitForTimeout(500); },
  },
  {
    name: 'semantic-model-version-pin', path: '/semantic-models/m-1/history/44', viewports: ['desktop', 'phone'], modes: ['dark'], settle: 1200, respond: HISTORY.respond,
    action: async (p, vp) => { await headerAction(p, vp, 'Rename the pin'); await p.getByRole('dialog').waitFor(); await p.waitForTimeout(500); },
  },
  { name: 'semantic-model-compare', path: '/semantic-models/m-1/history/compare?from=44&to=48', viewports: ['desktop', 'phone'], modes: ['light', 'dark'], tall: true, settle: 1200, respond: HISTORY.respond },
  { name: 'semantic-model-element-history', path: '/semantic-models/m-1/history/elements/l-net', viewports: ['desktop', 'phone'], modes: ['light', 'dark'], tall: true, settle: 1200, respond: HISTORY.respond },
  { name: 'semantic-model-element-history-compare', path: '/semantic-models/m-1/history/elements/l-net?version=44', viewports: ['phone'], modes: ['light', 'dark'], settle: 1200, respond: HISTORY.respond },
  // #1175: what a restore would do (mock 04), one that cannot be done, what follows it (mock 05), and the whole model (mock 06)
  restoreShot('semantic-model-restore-element'),
  restoreShot('semantic-model-restore-refused', { modes: ['dark'], respond: HISTORY.restoring({ refuse: true }) }),
  restoreShot('semantic-model-restored', { action: async (p) => { await openRestore(p); await confirmRestore(p); } }),
  restoreShot('semantic-model-restored-validated', { modes: ['dark'], action: async (p) => { await openRestore(p); await confirmRestore(p); await p.getByRole('button', { name: 'Validate now' }).click(); await p.getByText('1 of 2 passed.').waitFor(); } }),
  restoreShot('semantic-model-restore-whole', { path: '/semantic-models/m-1/history', tall: 'desktop', action: async (p) => { await openRestore(p, 'Restore version 46'); } }),
  // SMQ.14: the run report (mock 4), the Runs list, the wizard's table step with its search.
  { name: 'semantic-model-run-report', path: '/semantic-models/m-1/run-report', viewports: ['desktop', 'phone'], modes: ['light', 'dark'], tall: true, settle: 1500 },
  { name: 'semantic-model-run-report-regeneration', path: '/semantic-models/m-1/run-report?run=r-2', viewports: ['desktop', 'phone'], modes: ['light', 'dark'], tall: true, settle: 1500 },
  // #822: the one view of a run (docs/ux/mocks/long-running-work 01 to 03, 08): running, connection lost, stopped, and a regeneration found again on its model's page.
  { name: 'semantic-model-run-running', path: '/semantic-models/runs/r-live', viewports: ['desktop', 'phone'], modes: ['light', 'dark'], tall: true, settle: 1500 },
  { name: 'semantic-model-run-connection-lost', path: '/semantic-models/runs/r-live', viewports: ['desktop', 'phone'], modes: ['light', 'dark'], tall: true, ...connectionLost(/\/semantic-models\/runs\/r-live(\/stream)?$/) },
  { name: 'semantic-model-run-stopped', path: '/semantic-models/runs/r-stopped', viewports: ['desktop', 'phone'], modes: ['light', 'dark'], tall: true, settle: 1200 },
  { name: 'semantic-model-run-key-refused', path: '/semantic-models/runs/r-key', viewports: ['desktop', 'phone'], modes: ['light', 'dark'], tall: true, settle: 1200, respond: (method, path) => (/\/semantic-models\/runs\/r-key$/.test(path) ? SM_KEY_REFUSED_RUN : undefined) },
  regenerationShot('semantic-model-regeneration-status', {}),
  regenerationShot('semantic-model-regeneration-running', { action: seeRegeneration }),
  regenerationShot('semantic-model-regeneration-connection-lost', connectionLost(REGENERATION, { action: seeRegeneration })),
  regenerationShot('semantic-model-regeneration-stopped', thenEnds(REGENERATION, SM_REGENERATION_ENDS.stopped, 'The run stopped at step 5', { action: seeRegeneration })),
  regenerationShot('semantic-model-regeneration-done', thenEnds(REGENERATION, SM_REGENERATION_ENDS.done, 'The model is up to date', { action: seeRegeneration })),
  { name: 'semantic-model-runs', path: '/semantic-models', viewports: ['desktop', 'phone'], modes: ['light', 'dark'], settle: 1000, action: async (p) => { await p.getByRole('tab', { name: 'Runs' }).click(); await p.waitForTimeout(800); } },
  // #1340: the steps of the wizard (docs/ux/mocks/semantic-model-context-and-evidence/01-name to 05-generate), and the offer of an unfinished one.
  wizardShot('semantic-model-wizard-name', { path: '/semantic-models/new?draft=d-name' }),
  wizardShot('semantic-model-wizard-name-taken', {
    path: '/semantic-models/new?draft=d-name',
    action: async (p) => {
      await p.getByRole('textbox', { name: /^Model name/ }).fill('Sales and customers');
      await p.getByRole('button', { name: 'Next: context' }).click();
      await p.getByText('A semantic model already has this name.').waitFor();
      await p.waitForTimeout(400);
    },
  }),
  wizardShot('semantic-model-wizard-context-empty', { path: '/semantic-models/new?draft=d-context-empty', tall: true }),
  wizardShot('semantic-model-wizard-context', { path: '/semantic-models/new?draft=d-context', tall: true, action: wizardWholeNotes }),
  // #1339: read in parts; then a typed text that is too large
  wizardShot('semantic-model-wizard-context-selected', { path: '/semantic-models/new?draft=d-context', viewports: ['desktop', 'phone'], tall: true, contextWindow: 400_000, action: wizardWholeNotes }),
  wizardShot('semantic-model-wizard-context-over', { path: '/semantic-models/new?draft=d-context-over', viewports: ['desktop', 'phone'], tall: true, contextWindow: 16_000, action: wizardLongNotes }),
  wizardShot('semantic-model-wizard-connections', { path: '/semantic-models/new?draft=d-connections', tall: true }),
  // #1349: query history on the cards (mock 03): each state, what to ask for, and SQL files instead
  wizardShot('semantic-model-wizard-query-history', { tall: true, path: '/semantic-models/new?draft=d-history', respond: wizardHistories() }),
  wizardShot('semantic-model-wizard-query-history-ask', {
    tall: true, path: '/semantic-models/new?draft=d-history', viewports: ['desktop', 'phone'], modes: ['dark'], respond: wizardHistories({ 'w-1': queryHistory({ access: 'unknown', windowDays: null }) }),
    action: async (p) => {
      await p.getByRole('button', { name: 'Show what to ask for: Tesorería' }).click();
      await p.getByLabel('SQL files to add: Operaciones').setInputFiles({ name: 'reporte_de_compras.sql', mimeType: 'application/sql', buffer: Buffer.from('SELECT 1;') });
      await p.getByText(/ · Read$/).waitFor();
      await p.waitForTimeout(500);
    },
  }),
  wizardShot('semantic-model-wizard-query-history-off', { tall: true, path: '/semantic-models/new?draft=d-history', viewports: ['desktop', 'phone'], modes: ['dark'], respond: wizardHistories({ 'w-1': queryHistory({ windowDays: 7 }) }) }),
  wizardShot('semantic-model-wizard-generate', { path: '/semantic-models/new?draft=d-generate', tall: true, settle: 2000 }),
  // #1370: a start that is refused because there is no AI provider
  wizardShot('semantic-model-wizard-generate-no-provider', {
    path: '/semantic-models/new?draft=d-generate', viewports: ['desktop', 'phone'], tall: true, settle: 1500,
    mock: (method, p) => (method === 'POST' && /\/semantic-models\/runs$/.test(p) ? { status: 409, json: { code: 'LLM_NOT_CONFIGURED', message: 'No AI provider is configured' } } : undefined),
    action: async (p) => { await p.getByRole('button', { name: 'Generate', exact: true }).click(); await p.getByText('No AI provider is set up.').waitFor(); },
  }),
  wizardShot('semantic-model-wizard-generate-reading', { path: '/semantic-models/new?draft=d-reading', viewports: ['desktop', 'phone'], tall: true, settle: 2000 }),
  wizardShot('semantic-model-wizard-resume', {
    path: '/semantic-models/new', viewports: ['desktop', 'phone'],
    respond: (method, path) => (method === 'GET' && /\/semantic-models\/drafts$/.test(path)
      ? { items: [wizardSummary(WIZARD_DRAFTS['d-generate']), wizardSummary(WIZARD_DRAFTS['d-context'], { name: 'Compras de Guanacaste', updatedAt: ago(60 * 26) })], max: 10 } : undefined),
  }),
  // #1343: the step Tables of the wizard (docs/ux/mocks/semantic-model-context-and-evidence/04-tables.png).
  tablesShot('search', { action: (p) => wizardSearch(p, 'order') }),
  tablesShot('browse', { action: wizardBrowse }),
  tablesShot('tray', { path: '/semantic-models/new?draft=d-tables-chosen', action: (p) => wizardSearch(p, 'order') }),
  tablesShot('partial', {
    answer: (body) => ({ ...body, items: body.items.filter((t) => t.connectionId !== 'w-2'), total: 316, totalIsExact: false, partial: [{ connectionId: 'w-2', reason: 'timeout' }] }), action: (p) => wizardSearch(p, 'order'),
  }),
  tablesShot('over-limit', { answer: (body) => ({ ...body, total: 4_812, totalPages: 193, hasMore: true }), action: (p) => wizardSearch(p, 'order') }),
  // #1349: only the tables people query, the most queried first
  tablesShot('queried', {
    usage: wizardUsage, modes: ['dark'],
    action: async (p) => {
      await p.getByRole('button', { name: 'Queried in 90 days' }).click();
      await wizardSearch(p, 'order');
      await p.getByText(/Knecta does not find it any more/).waitFor();
      await p.waitForTimeout(500);
    },
  }),
  tablesShot('documents', { action: async (p) => { await p.getByRole('button', { name: 'In your documents' }).click(); await p.getByRole('list', { name: 'Tables', exact: true }).waitFor(); await p.waitForTimeout(500); } }),
  tablesShot('lake', { path: '/semantic-models/new?draft=d-tables-lake', action: async (p) => { await p.getByRole('button', { name: /^pedidos/ }).click(); await p.waitForTimeout(500); } }),
  // The window as a person sees it: the notice of an added search and, on a phone, the bar
  tablesShot('added', { tall: false, action: async (p) => { await wizardSearch(p, 'order'); await p.getByRole('button', { name: /^Select all/ }).click(); await p.getByText(/tables added/).waitFor(); await p.waitForTimeout(500); } }),
  tablesShot('selection', { tall: false, path: '/semantic-models/new?draft=d-tables-chosen', action: async (p) => { await p.getByRole('button', { name: /^See the \d+ tables$/ }).click(); await p.getByRole('dialog').waitFor(); await p.waitForTimeout(600); } }),
  tablesShot('scope', { tall: false, action: async (p) => { await p.getByRole('button', { name: /^Connection/ }).first().click(); await p.getByRole('menuitemradio', { name: 'Almacén de ventas' }).click(); await p.getByRole('button', { name: /^Database/ }).click(); await p.getByRole('dialog').getByRole('button', { name: 'VENTAS_DEMO' }).or(p.getByRole('dialog').getByRole('button', { name: 'ANALITICA' })).first().waitFor(); await p.waitForTimeout(500); } }),
  tablesShot('columns', { tall: false, action: async (p) => { await wizardSearch(p, 'order'); await p.getByRole('button', { name: 'Show the columns of ORDERS', exact: true }).click(); await p.getByText('CUSTOMER_ID').waitFor(); await p.waitForTimeout(500); } }),
  // #895: the New connection page, opened directly and from the wizard with a selection kept.
  { name: 'connection-new', path: '/connections/new', viewports: ['desktop', 'tablet', 'phone'], modes: ['light', 'dark'], sizes: WIZARD_SIZES, tall: true, settle: 1000, respond: testConnectionOk, action: fillNewConnection },
  wizardShot('connection-new-from-wizard', { tall: true, respond: testConnectionOk, path: '/semantic-models/new?draft=d-connections', action: async (p) => { await p.getByRole('link', { name: 'New connection' }).click(); await fillNewConnection(p); } }),
  // #646: a run over two connections: the end of the wizard, the runs list, its report, and the review of what it found
  { name: 'semantic-model-run-connections', path: '/semantic-models/new?draft=d-generate', viewports: ['desktop', 'phone'], modes: ['light', 'dark'], tall: true, settle: 1000, respond: sm646Respond, action: startWizardRun },
  { name: 'semantic-model-runs-connections', path: '/semantic-models', viewports: ['desktop', 'phone'], modes: ['light', 'dark'], settle: 1000, respond: sm646Respond, action: async (p) => { await p.getByRole('tab', { name: 'Runs' }).click(); await p.waitForTimeout(800); } },
  { name: 'semantic-model-run-report-query-history', path: '/semantic-models/m-1/run-report', viewports: ['desktop', 'phone'], modes: ['dark'], tall: true, settle: 1500, respond: sm1349Respond },
  { name: 'semantic-model-run-report-connections', path: '/semantic-models/m-1/run-report', viewports: ['desktop', 'phone'], modes: ['light', 'dark'], tall: true, settle: 1500, respond: sm646Respond },
  { name: 'semantic-model-overview-connections', path: '/semantic-models/m-1', viewports: ['desktop', 'phone'], modes: ['light', 'dark'], tall: true, settle: 1200, respond: sm646Respond },
  // #1223: "Instructions for AI" in edit mode, and after a save that leaves an ontology out of date (reading is the shot above)
  { name: 'semantic-model-ai-instructions-edit', path: '/semantic-models/m-1', viewports: ['desktop', 'phone'], modes: ['light', 'dark'], tall: true, settle: 1200, respond: sm646Respond, action: sm1223Edit },
  { name: 'semantic-model-ai-instructions-saved', path: '/semantic-models/m-1', viewports: ['desktop', 'phone'], modes: ['light', 'dark'], tall: true, settle: 1200, respond: sm1223Respond, action: sm1223Save },
  { name: 'semantic-model-relationships-across-list', path: '/semantic-models/m-1/relationships', viewports: ['phone'], modes: ['light', 'dark'], tall: true, settle: 1200, respond: sm646Respond, action: sm646Across },
  { name: 'semantic-model-relationships-across', path: '/semantic-models/m-1/relationships', viewports: ['desktop', 'phone'], modes: ['light', 'dark'], tall: true, maxHeight: { phone: 844 }, settle: 1200, respond: sm646Respond, action: async (p) => { await sm646Across(p); await p.getByText('purchase_orders.item_code → products.product_sku', { exact: true }).first().click(); await p.waitForTimeout(500); } },
  {
    name: 'semantic-model-datasets-connection-filter', path: '/semantic-models/m-1/datasets', viewports: ['desktop', 'phone'], modes: ['light', 'dark'], tall: true, settle: 1200, respond: sm646Respond,
    action: async (p) => { await p.getByRole('combobox', { name: 'Connection' }).click(); await p.getByRole('option', { name: 'Operaciones' }).click(); await p.getByText('1–2 of 2').waitFor(); await p.waitForTimeout(500); },
  },
  { name: 'semantic-model-datasets', path: '/semantic-models/m-1/datasets?dataset=orders&field=orders.order_date', phonePath: '/semantic-models/m-1/datasets?dataset=orders', viewports: ['desktop', 'phone'], modes: ['light', 'dark'], tall: true, settle: 1200 },
  // #626: on a phone the list of datasets, with Add dataset, is a screen of its own
  { name: 'semantic-model-datasets-list', path: '/semantic-models/m-1/datasets', viewports: ['phone'], modes: ['dark'], tall: true, settle: 1200 },
  // SMQ.21: the Domains tab (mock 5), and the review of an AI suggestion before anything is saved.
  { name: 'semantic-model-domains', path: '/semantic-models/m-1/domains', viewports: ['desktop', 'phone'], modes: ['light', 'dark'], tall: true, settle: 1200 },
  {
    name: 'semantic-model-domains-suggest', path: '/semantic-models/m-1/domains', viewports: ['desktop', 'phone'], modes: ['light', 'dark'], settle: 1200,
    action: async (p) => {
      await p.getByRole('button', { name: 'Suggest again' }).click();
      await p.getByRole('button', { name: 'Suggest', exact: true }).click();
      await p.getByRole('heading', { name: 'Review the suggested domains' }).waitFor();
      await p.waitForTimeout(500);
    },
  },
  // SMQ.16: regenerate one dataset (confirm dialog), schema changes (drift), and the compare view of a regenerated version.
  { name: 'semantic-model-regenerate', path: '/semantic-models/m-1/datasets?dataset=orders', viewports: ['desktop', 'phone'], modes: ['light', 'dark'], settle: 1200, action: async (p) => { await p.getByRole('button', { name: 'Regenerate this table' }).click(); await p.waitForTimeout(500); } },
  {
    name: 'semantic-model-drift', path: '/semantic-models/m-1', viewports: ['desktop', 'phone'], modes: ['light', 'dark'], settle: 1200,
    action: async (p, vp) => {
      if (vp === 'phone') { await p.getByRole('button', { name: 'More', exact: true }).click(); await p.getByRole('menuitem', { name: 'Schema changes', exact: true }).click(); }
      else await p.getByRole('button', { name: 'Schema changes', exact: true }).click();
      await p.waitForTimeout(800);
    },
  },
  // #647: a model on several connections: its schema changes per connection, the connection of a dataset, of a table to add, and of an imported document
  {
    name: 'semantic-model-drift-connections', path: '/semantic-models/m-1', viewports: ['desktop', 'phone'], modes: ['light', 'dark'], tall: true, settle: 1200, respond: sm647Respond,
    action: async (p, vp) => { await headerAction(p, vp, 'Schema changes'); await p.getByRole('region', { name: 'Finanzas' }).waitFor(); await p.waitForTimeout(500); },
  },
  { name: 'semantic-model-dataset-connection', path: '/semantic-models/m-1/datasets?dataset=orders', viewports: ['desktop', 'phone'], modes: ['light', 'dark'], tall: true, maxHeight: { desktop: 1400 }, settle: 1200, respond: sm647Respond },
  {
    name: 'semantic-model-add-dataset-connection', path: '/semantic-models/m-1/datasets?dataset=orders&addDataset=1', viewports: ['desktop', 'phone'], modes: ['light', 'dark'], settle: 1200, respond: sm647Respond,
    action: async (p) => {
      await p.getByRole('button', { name: 'Continue' }).click();
      await p.getByRole('radio', { name: /Another connection/ }).check();
      await sma6Pick(p, 'Connection', /Lago de datos/);
      await p.getByRole('combobox', { name: 'Database' }).waitFor();
      await p.waitForTimeout(500);
    },
  },
  smFileShot('semantic-model-import-connections', smFileJob('check', 'd-m', SM647_UNMAPPED), {
    respond: sm647File('d-m', SM647_UNMAPPED),
    action: async (p) => {
      const step = p.getByRole('region', { name: 'Which connection is each source?' });
      for (const [name, option] of [['dwh_ventas', /Ventas Warehouse/], ['contabilidad', /Finanzas/]]) {
        await step.getByRole('combobox', { name: new RegExp(name) }).click();
        await p.getByRole('option', { name: option }).click();
      }
      await step.evaluate((el) => el.scrollIntoView({ block: 'start' }));
      await p.waitForTimeout(500);
    },
  }),
  smFileShot('semantic-model-import-connections-checked', smFileJob('check', 'd-n', SM647_CHECKED), {
    respond: sm647File('d-n', SM647_CHECKED),
    action: async (p) => { await p.getByTestId('import-source-check').evaluate((el) => el.scrollIntoView({ block: 'center' })); await p.waitForTimeout(400); },
  }),
  { name: 'semantic-model-proposal', path: '/semantic-models/m-1/datasets?dataset=orders&field=orders.status', viewports: ['desktop', 'phone'], modes: ['light', 'dark'], settle: 1200, action: async (p) => { await p.getByRole('button', { name: 'Compare' }).click(); await p.waitForTimeout(800); } },
  // OD.16 (#584): change the source column of a field from its row: the row action, the preview, then what is left after Apply
  { name: 'semantic-model-remap-row', path: '/semantic-models/m-1/datasets?dataset=orders', viewports: ['desktop', 'phone'], modes: ['light', 'dark'], tall: true, settle: 1200 },
  { name: 'semantic-model-remap', path: '/semantic-models/m-1/datasets?dataset=orders', viewports: ['desktop', 'phone'], modes: ['light', 'dark'], settle: 1200, respond: od16Respond, action: od16Open },
  { name: 'semantic-model-remap-applied', path: '/semantic-models/m-1/datasets?dataset=orders', viewports: ['desktop', 'phone'], modes: ['light', 'dark'], settle: 1200, respond: od16Respond, action: async (p) => { await od16Open(p); await p.getByRole('button', { name: 'Apply', exact: true }).click(); await p.getByText('Source column changed').waitFor(); await p.waitForTimeout(500); } },
  {
    name: 'semantic-model-remap-stale', path: '/semantic-models/m-1/datasets?dataset=orders', viewports: ['desktop', 'phone'], modes: ['light', 'dark'], settle: 1200, respond: od16Respond,
    mock: (method, p) => (method === 'POST' && /\/remap$/.test(p) ? { status: 409, json: { code: 'MODEL_VERSION_STALE', message: 'The semantic model changed since you loaded it; reload and try again' } } : undefined),
    action: async (p) => { await od16Choose(p); await p.getByRole('button', { name: 'Reload' }).waitFor(); await p.waitForTimeout(500); },
  },
  // SMA.5 (#623): add a dataset. The choice, the tables, the editor's form, its YAML with a problem, its relationships
  ...[
    { name: 'choice', action: (p) => p.getByRole('dialog', { name: 'Add table' }).waitFor() },
    { name: 'tables', action: async (p) => { await sma5Picker(p); await p.getByRole('radio', { name: /returns/ }).check(); await p.waitForTimeout(300); } },
    { name: 'form', tall: true, action: async (p) => { await sma5Picker(p); await sma5Editor(p); } },
    {
      name: 'yaml', check: () => ({ valid: false, problems: [{ pointer: '/owner', message: 'A dataset has no property owner in Ossie 0.1.1.', code: 'additionalProperties' }], documentProblems: [], warnings: [], check: null }),
      action: async (p) => {
        await sma5Picker(p);
        await sma5Editor(p);
        await p.getByRole('tab', { name: 'YAML' }).click();
        await p.locator('.cm-line', { hasText: /^description:/ }).first().click({ position: { x: 4, y: 8 } });
        await p.keyboard.press('Home');
        await p.keyboard.type('owner: support-team\n');
        await p.getByText(/Fix the problem on line/).waitFor();
        await p.waitForTimeout(500);
      },
    },
    {
      name: 'relationships', check: () => SMA5_CHECKS[sma5Checked++ % SMA5_CHECKS.length],
      action: async (p, vp) => {
        await sma5Picker(p);
        await sma5Editor(p);
        await p.getByRole('button', { name: 'Discover with AI' }).click();
        await p.getByRole('checkbox', { name: 'Save returns to products with the table' }).check();
        // By hand, in the relationship editor
        await p.getByRole('button', { name: 'Add relationship' }).click();
        await sma6Pick(p, /To dataset/, 'order_items');
        await sma6Pick(p, /Column of returns/, 'order_item_id');
        await sma6Pick(p, /Column of order_items/, 'order_item_id');
        await p.getByRole('button', { name: 'Add to the table' }).click();
        sma5Checked = 0;
        await p.getByRole('button', { name: 'Check', exact: true }).click();
        await p.getByText('1,204 rows without a match').waitFor();
        // A phone shows part of the list: the row that failed
        await (vp === 'phone' ? p.getByText('By hand') : p.getByRole('region', { name: 'Relationships' })).evaluate((el, phone) => el.scrollIntoView({ block: phone ? 'center' : 'nearest' }), vp === 'phone');
        await p.waitForTimeout(500);
      },
    },
  ].map(({ name, check = () => SMA5_CHECKS[0], ...shot }) => ({
    name: `semantic-model-add-dataset-${name}`, path: '/semantic-models/m-1/datasets?dataset=orders&addDataset=1', viewports: ['desktop', 'phone'], modes: ['dark'], settle: 1200, respond: sma5Respond(check), ...shot,
  })),
  // QDS.6 (#672) and #677: a dataset from a query. The choice with its three ways, the empty query step, Ask AI, a
  // passed test with its three tabs, an engine without a read-only session, a refused query, one that fails on a
  // line, and the dataset step.
  ...[
    { name: 'choice', action: async (p) => { await p.getByRole('radio', { name: /From a query/ }).check(); await p.waitForTimeout(300); } },
    { name: 'empty', action: async (p) => { await qdsQueryStep(p); await p.waitForTimeout(400); } },
    { name: 'ask-ai', action: async (p) => { await qdsQueryStep(p); await qdsAskAi(p); await p.waitForTimeout(500); } },
    { name: 'tested', tall: true, action: async (p) => { await qdsQueryStep(p); await qdsWrite(p, QDS_SQL); await qdsTest(p, 'Test passed'); await p.waitForTimeout(500); } },
    { name: 'tested-checks', tall: true, action: async (p) => { await qdsQueryStep(p); await qdsWrite(p, QDS_SQL); await qdsTest(p, 'Test passed'); await qdsTab(p, 'Checks'); await qdsResult(p); } },
    { name: 'tested-columns', tall: true, action: async (p) => { await qdsQueryStep(p); await qdsWrite(p, QDS_SQL); await qdsTest(p, 'Test passed'); await qdsTab(p, 'Columns'); await qdsResult(p); } },
    {
      name: 'tested-no-session', tall: true, respond: qdsRespond(QD_TESTS.noSession),
      action: async (p) => { await qdsQueryStep(p); await qdsWrite(p, QDS_SQL); await qdsTest(p, 'Test passed'); await qdsTab(p, 'Checks'); await qdsLayers(p); },
    },
    {
      name: 'blocked', tall: true, respond: qdsRespond(QDS_BLOCKED),
      action: async (p) => { await qdsQueryStep(p); await qdsWrite(p, QDS_BLOCKED_SQL); await qdsTest(p, 'This query was not sent to the database'); await p.waitForTimeout(500); },
    },
    {
      name: 'failed', tall: true, respond: qdsRespond(QD_TESTS.failed),
      action: async (p) => { await qdsQueryStep(p); await qdsWrite(p, QD_FAILING_SQL); await qdsTest(p, 'The query did not pass the test'); await p.waitForTimeout(500); },
    },
    { name: 'dataset', tall: true, action: async (p) => { await qdsQueryStep(p); await qdsWrite(p, QDS_SQL); await qdsTest(p, 'Test passed'); await qdsToDataset(p, 'customers_360'); } },
  ].map(({ name, ...shot }) => ({
    name: `semantic-model-query-dataset-${name}`, path: '/semantic-models/m-1/datasets?dataset=orders&addDataset=1', viewports: ['desktop', 'phone'], modes: ['light', 'dark'], settle: 1200, respond: qdsRespond(), ...shot,
  })),
  // QSC.2 (#1324): the connection a query reads: the choice, the query on a connection the model lacks, and after a change of it
  ...[
    { name: 'source', action: async (p) => { await qscSourceStep(p); await p.waitForTimeout(500); } },
    { name: 'new-connection', tall: true, action: qscTested },
    {
      name: 'connection-changed', tall: true,
      action: async (p) => {
        await qscTested(p);
        await p.getByRole('button', { name: 'Back', exact: true }).click();
        await p.getByRole('heading', { name: 'Which connection does the query read?' }).waitFor();
        await qscChoose(p, /Shipping archive/);
        await p.getByRole('button', { name: 'Continue', exact: true }).click();
        await p.getByText('You changed the connection.').waitFor();
        await p.waitForTimeout(500);
      },
    },
  ].map(({ name, ...shot }) => ({
    name: `semantic-model-query-dataset-${name}`, path: '/semantic-models/m-1/datasets?dataset=orders&addDataset=1', viewports: ['desktop', 'phone'], modes: ['dark'], settle: 1200, respond: qscRespond, ...shot,
  })),
  // #676, #677: the same on a model with two connections. The query reads both, so it runs in Knecta: the chips, the
  // note, each table with its source in front, the rows read per connection, a table over the row cap, and the dataset step.
  ...[
    { name: 'connections', tall: true, action: async (p) => { await qdsCrossStep(p); await qdsWrite(p, QD_CROSS_SQL); await qdsTest(p, 'Test passed'); await p.waitForTimeout(500); } },
    { name: 'connections-result', tall: true, action: async (p) => { await qdsCrossStep(p); await qdsWrite(p, QD_CROSS_SQL); await qdsTest(p, 'Test passed'); await qdsResult(p); } },
    {
      name: 'connections-too-large', tall: true, respond: QDF.cross(QD_TESTS.tooLarge),
      action: async (p) => { await qdsCrossStep(p); await qdsWrite(p, QD_CROSS_SQL); await qdsTest(p, 'Could not be tested'); await p.waitForTimeout(500); },
    },
    // A column of a table has a type that cannot be carried between connections: named, with what to do; nothing is joined
    {
      name: 'connections-type-not-supported', tall: true, respond: QDF.cross(QD_TESTS.typeNotCarried),
      action: async (p) => { await qdsCrossStep(p); await qdsWrite(p, QD_CROSS_SQL); await qdsTest(p, 'Could not be tested'); await p.waitForTimeout(500); },
    },
    { name: 'connections-dataset', tall: true, action: async (p) => { await qdsCrossStep(p); await qdsWrite(p, QD_CROSS_SQL); await qdsTest(p, 'Test passed'); await qdsToDataset(p, 'customer_support'); } },
  ].map(({ name, ...shot }) => ({
    name: `semantic-model-query-dataset-${name}`, path: '/semantic-models/m-1/datasets?dataset=orders&addDataset=1', viewports: ['desktop', 'phone'], modes: ['light', 'dark'], settle: 1200, respond: QDF.cross(), ...shot,
  })),
  // #673, #677: stored query datasets. Their card on the Datasets tab (one connection, then "Warehouse + Operations"),
  // the editor with the query as the source, and the schema changes with the group of queries over several connections.
  ...[
    { name: 'card', path: '/semantic-models/m-1/datasets?dataset=customers_360', tall: true, maxHeight: { desktop: 1400 } },
    { name: 'card-connections', path: '/semantic-models/m-1/datasets?dataset=customer_support', tall: true, maxHeight: { desktop: 1400 } },
    { name: 'stored', path: '/semantic-models/m-1/datasets?dataset=customers_360&edit=1', tall: true, action: async (p) => { await p.getByRole('heading', { name: 'Edit customers_360' }).waitFor(); await p.waitForTimeout(500); } },
    {
      name: 'drift', path: '/semantic-models/m-1', tall: true,
      action: async (p, vp) => { await headerAction(p, vp, 'Schema changes'); await p.getByRole('region', { name: 'Queries over several connections' }).waitFor(); await p.waitForTimeout(500); },
    },
  ].map(({ name, ...shot }) => ({ name: `semantic-model-query-dataset-${name}`, viewports: ['desktop', 'phone'], modes: ['light', 'dark'], settle: 1200, respond: QDF.stored, ...shot })),
  // A stored dataset in the editor, one of its fields with a new name, and what a rename changes
  ...[
    { name: 'edit-dataset', tall: true, action: sma5OpenStored },
    { name: 'edit-dataset-field', action: sma5OpenStoredField },
    // #626: columns of the table that the dataset lacks, and a save refused because the model changed meanwhile
    {
      name: 'edit-dataset-columns', respond: (method, path) => od16Respond(method, path) ?? sma5Stored(method, path),
      action: async (p) => {
        await sma5OpenStored(p);
        await p.getByRole('button', { name: 'Add from columns' }).click();
        await p.getByRole('checkbox', { name: /^shipped_at/ }).check();
        await p.waitForTimeout(500);
      },
    },
    {
      name: 'editor-stale', mock: smaStale('PUT'),
      action: async (p) => {
        await sma5OpenStoredField(p);
        await p.getByRole('button', { name: 'Save', exact: true }).click();
        await p.getByRole('button', { name: 'Keep my draft' }).waitFor();
        await p.waitForTimeout(500);
      },
    },
    {
      name: 'edit-dataset-rename',
      action: async (p) => {
        await sma5OpenStoredField(p);
        await p.getByRole('button', { name: 'Save', exact: true }).click();
        await p.getByRole('dialog', { name: 'Rename order_date to ordered_on?' }).waitFor();
        await p.waitForTimeout(500);
      },
    },
  ].map(({ name, ...shot }) => ({ name: `semantic-model-${name}`, path: '/semantic-models/m-1/datasets?dataset=orders', viewports: ['desktop', 'phone'], modes: ['dark'], settle: 1200, respond: sma5Stored, ...shot })),
  // #466 (mocks 08-10 of docs/ux/mocks/semantic-model-suggestions/): Accept all, for every dataset and for one
  { name: 'semantic-model-accept-all', path: '/semantic-models/m-1/datasets?dataset=orders', phonePath: '/semantic-models/m-1/datasets', viewports: ['desktop', 'phone'], modes: ['light', 'dark'], settle: 1200, respond: smAcceptAll(SM466_ALL), action: async (p) => { await p.getByRole('button', { name: /^Accept all \(/ }).click(); await p.waitForTimeout(800); } },
  { name: 'semantic-model-accept-all-dataset', path: '/semantic-models/m-1/datasets?dataset=orders', viewports: ['desktop', 'phone'], modes: ['light', 'dark'], settle: 1200, respond: smAcceptAll(SM466_ORDERS), action: async (p) => { await p.getByRole('button', { name: /^Accept all in this table/ }).click(); await p.waitForTimeout(800); } },
  // SMS.7 (#494): an accepted field (orders.customer_id) with Reopen next to its decision; on a phone the panel scrolls to it.
  { name: 'semantic-model-reopen', path: '/semantic-models/m-1/datasets?dataset=orders&field=orders.customer_id', viewports: ['desktop', 'phone'], modes: ['light', 'dark'], tall: true, maxHeight: { phone: 844 }, settle: 1200, action: async (p) => { await p.getByRole('button', { name: 'Reopen' }).last().scrollIntoViewIfNeeded(); await p.waitForTimeout(400); } },
  // SMS.4 (#463, mocks 06a/06b): the "fields without synonyms" banner and the bulk suggestion dialog
  { name: 'semantic-model-synonyms-banner', path: '/semantic-models/m-1/datasets?dataset=orders', phonePath: '/semantic-models/m-1/datasets', viewports: ['desktop', 'phone'], modes: ['light', 'dark'], settle: 1200 },
  { name: 'semantic-model-bulk-synonyms', path: '/semantic-models/m-1/datasets?dataset=orders', phonePath: '/semantic-models/m-1/datasets', viewports: ['desktop', 'phone'], modes: ['light', 'dark'], settle: 1200, respond: smBulkSynonyms(), action: async (p) => { await p.getByRole('button', { name: 'Suggest synonyms' }).click(); await p.getByRole('region', { name: 'Table orders' }).waitFor(); await p.getByRole('button', { name: 'Creative' }).click(); await p.getByRole('region', { name: 'Table orders' }).waitFor(); await p.waitForTimeout(600); } },
  // #827: the job behind it, running (mock 07 of docs/ux/mocks/long-running-work/), cut off, stopped half way, and what the banner says
  smSynonymShot('semantic-model-bulk-synonyms-running', SM827_RUNNING, 'See progress'),
  SM827_CONNECTION_LOST,
  smSynonymShot('semantic-model-bulk-synonyms-stopped', SM827_STOPPED, 'Review suggestions'),
  smSynonymShot('semantic-model-synonyms-banner-running', SM827_RUNNING),
  smSynonymShot('semantic-model-synonyms-banner-waiting', smSynonymsDone('grounded')),
  // SMS.3 (#462): Suggest synonyms and a description on a field, the Context modal (read, and edit for this request),
  // and the regenerate dialog with its context line, then an override for the run.
  {
    name: 'semantic-model-suggest-synonyms', path: '/semantic-models/m-1/datasets?dataset=orders&field=orders.order_date', viewports: ['desktop', 'phone'], modes: ['light', 'dark'], tall: true, maxHeight: { phone: 844 }, settle: 1200, respond: smsSuggest(SMS_SYNONYMS),
    action: async (p) => {
      await smsOpenField(p, 'synonyms');
      for (const t of ['order day', 'placed on', 'booking date']) await p.getByRole('checkbox', { name: t }).click();
      await p.waitForTimeout(300);
    },
  },
  { name: 'semantic-model-suggest-description', path: '/semantic-models/m-1/datasets?dataset=orders&field=orders.order_date', viewports: ['desktop', 'phone'], modes: ['light', 'dark'], tall: true, maxHeight: { phone: 844 }, settle: 1200, respond: smsSuggest(SMS_DESCRIPTIONS), action: (p) => smsOpenField(p, 'description') },
  { name: 'semantic-model-context', path: '/semantic-models/m-1', viewports: ['desktop', 'phone'], modes: ['light', 'dark'], settle: 1200, action: async (p) => { await p.getByRole('button', { name: 'Context', exact: true }).first().click(); await p.waitForTimeout(800); } },
  {
    // #643: the model's context in the shared editor, with a file a colleague added
    name: 'semantic-model-context-editor', path: '/semantic-models/m-1', viewports: ['desktop', 'phone'], modes: ['light', 'dark'], settle: 1200,
    respond: (_method, path) => (/\/semantic-models\/m-1\/context$/.test(path) ? {
      ...SMS_CONTEXT,
      parts: [
        { id: 'cp-1', kind: 'text', title: '', text: SMS_CONTEXT.context, addedBy: SMS_CONTEXT.createdBy, addedAt: ago(60 * 24 * 9) },
        { id: 'cp-2', kind: 'file', title: 'Glosario de ventas.md', text: contextWords(18_400), addedBy: SMS_CONTEXT.updatedBy, addedAt: ago(60 * 24 * 3) },
      ],
    } : undefined),
    action: async (p) => {
      await p.getByRole('button', { name: 'Context', exact: true }).first().click();
      await p.getByRole('dialog', { name: /Generation context/ }).getByRole('button', { name: 'Edit' }).click();
      await p.waitForTimeout(900);
      // The text is measured when it opens; on a phone its size is below the fold
      await p.getByRole('region', { name: 'Size of the context' }).evaluate((el) => el.scrollIntoView({ block: 'end' }));
      await p.waitForTimeout(300);
    },
  },
  {
    // #1339: the same context with a model that reads less: each step reads parts of it
    name: 'semantic-model-context-editor-selected', contextWindow: 65_000, path: '/semantic-models/m-1', viewports: ['desktop', 'phone'], modes: ['light', 'dark'], settle: 1200,
    respond: (_method, path) => (/\/semantic-models\/m-1\/context$/.test(path) ? {
      ...SMS_CONTEXT,
      parts: [
        { id: 'cp-1', kind: 'text', title: '', text: SMS_CONTEXT.context, addedBy: SMS_CONTEXT.createdBy, addedAt: ago(60 * 24 * 9) },
        { id: 'cp-2', kind: 'file', title: 'Glosario de ventas.md', text: contextWords(18_400), addedBy: SMS_CONTEXT.updatedBy, addedAt: ago(60 * 24 * 3) },
      ],
    } : undefined),
    action: async (p) => {
      await p.getByRole('button', { name: 'Context', exact: true }).first().click();
      await p.getByRole('dialog', { name: /Generation context/ }).getByRole('button', { name: 'Edit' }).click();
      await p.waitForTimeout(900);
      // The text is measured when it opens; on a phone its size is below the fold
      await p.getByRole('region', { name: 'Size of the context' }).evaluate((el) => el.scrollIntoView({ block: 'end' }));
      await p.waitForTimeout(300);
    },
  },
  {
    // #1337 (mock 02 of docs/ux/mocks/semantic-model-context-and-evidence/): files read by the API, one of each state
    name: 'semantic-model-context-files', path: '/semantic-models/m-1', viewports: ['desktop', 'phone'], modes: ['light', 'dark'], settle: 1200, dialog: true,
    sizes: { desktop: { width: 1440, height: 1300 }, phone: { width: 390, height: 1200 } },
    respond: contextFilesRespond,
    action: async (p, vp) => {
      await p.getByRole('button', { name: 'Context', exact: true }).first().click();
      await p.getByRole('dialog', { name: /Generation context/ }).getByRole('button', { name: 'Edit' }).click();
      await p.getByLabel('Files to add').setInputFiles({ name: 'Política de devoluciones.pdf', mimeType: 'application/pdf', buffer: Buffer.from('%PDF-1.7') });
      await p.getByText('Reading page 31 of 58').waitFor();
      await p.getByLabel('Files to add').setInputFiles({ name: 'Política de precios.pdf', mimeType: 'application/pdf', buffer: Buffer.from('%PDF-1.7') });
      await p.getByText('New', { exact: true }).waitFor();
      if (vp === 'phone') await p.getByRole('region', { name: 'Your files' }).evaluate((el) => el.scrollIntoView({ block: 'start' }));
      await p.waitForTimeout(1200);
    },
  },
  {
    name: 'semantic-model-context-edit', path: '/semantic-models/m-1/datasets?dataset=orders&field=orders.order_date', viewports: ['desktop', 'phone'], modes: ['light', 'dark'], settle: 1200, respond: smsSuggest(SMS_SYNONYMS),
    action: async (p) => {
      await smsOpenField(p, 'synonyms');
      await p.getByRole('region', { name: 'Suggested synonyms' }).or(p.locator('.MuiDrawer-paperAnchorBottom')).first().getByRole('button', { name: 'Context', exact: true }).click();
      await p.waitForTimeout(700);
      await p.getByRole('dialog', { name: /Generation context/ }).getByRole('button', { name: 'Edit' }).click();
      await p.getByRole('textbox', { name: 'Context' }).press('Control+End');
      await p.getByRole('textbox', { name: 'Context' }).pressSequentially('\nUK stores say turnover for revenue.');
      await p.waitForTimeout(1500);
    },
  },
  // #1341 (mocks 07 to 12): the Context card with and without a context, the editor, what a change affects, the update and its version
  cardShot('card', { tall: true, respond: contextCard() }),
  cardShot('card-empty', { tall: true, respond: contextCard({ context: CARD_EMPTY }) }),
  cardShot('card-many', {
    modes: ['dark'], tall: true,
    respond: contextCard({ context: cardContext([{ ...CARD_BEFORE.parts[0], text: Array.from({ length: 12 }, () => CARD_NOTES).join('\n') }, ...Array.from({ length: 50 }, (_, i) => contextFile(`cm-${i}`, `Manual de ventas ${i + 1}.pdf`, i === 1 ? { pages: 40, pagesWithoutText: 6, readStatus: 'partial', readCode: 'NO_TEXT' } : { pages: 20 + i }))]) }),
  }),
  cardShot('card-edit', { dialog: true, sizes: { desktop: { width: 1440, height: 1200 }, phone: { width: 390, height: 1200 } }, respond: contextCard(), action: cardEdit }),
  cardShot('impact', { dialog: true, sizes: { desktop: { width: 1440, height: 1200 }, phone: { width: 390, height: 1100 } }, respond: contextCard(), action: cardImpact }),
  cardShot('impact-everything', { modes: ['dark'], dialog: true, sizes: { desktop: { width: 1440, height: 1200 }, phone: { width: 390, height: 1100 } }, respond: contextCard({ impact: CARD_IMPACT_ALL }), action: cardImpactOf(cardEdit) }),
  cardShot('updated', {
    tall: true, respond: contextCard(),
    action: async (p) => {
      await cardSave(p);
      const close = p.getByRole('dialog').getByRole('button', { name: /^(Close|Done)/ });
      await close.first().click();
      await p.getByRole('button', { name: 'Compare the 4 items' }).waitFor();
      await p.waitForTimeout(800);
    },
  }),
  cardShot('not-started', {
    modes: ['dark'], respond: contextCard({ runRefused: true }),
    mock: (method, path) => (method === 'POST' && /\/m-1\/runs$/.test(path) ? { status: 429, json: { code: 'TOKEN_BUDGET_EXCEEDED', message: 'You reached your daily token limit. It starts again at midnight UTC.' } } : undefined),
    action: async (p) => { await cardSave(p); await p.getByRole('button', { name: 'Start the update' }).waitFor(); await p.waitForTimeout(500); },
  }),
  { name: 'semantic-model-history-context', path: '/semantic-models/m-1/history', viewports: ['desktop', 'phone'], modes: ['light', 'dark'], tall: true, settle: 1200, respond: contextHistory },
  { name: 'semantic-model-regenerate-context', path: '/semantic-models/m-1/datasets?dataset=orders', viewports: ['desktop', 'phone'], modes: ['light', 'dark'], settle: 1200, action: async (p) => { await p.getByRole('button', { name: 'Regenerate this table' }).click(); await p.waitForTimeout(800); } },
  {
    name: 'semantic-model-regenerate-context-override', path: '/semantic-models/m-1/datasets?dataset=orders', viewports: ['desktop', 'phone'], modes: ['light', 'dark'], settle: 1200,
    action: async (p) => {
      await p.getByRole('button', { name: 'Regenerate this table' }).click();
      await p.waitForTimeout(800);
      await p.getByRole('dialog', { name: /^Regenerate/ }).getByRole('button', { name: 'Context', exact: true }).click();
      await p.waitForTimeout(600);
      await p.getByRole('dialog', { name: /Generation context/ }).getByRole('button', { name: 'Edit' }).click();
      await p.getByRole('textbox', { name: 'Context' }).fill('Amounts are in cents in this source. Status codes follow the order lifecycle.');
      await p.getByRole('button', { name: 'Use for this request' }).click();
      await p.waitForTimeout(800);
    },
  },
  { name: 'semantic-model-datasets-field', path: '/semantic-models/m-1/datasets?dataset=orders&field=orders.order_date', viewports: ['phone'], modes: ['light', 'dark'], tall: true, maxHeight: { phone: 844 }, settle: 1200 },
  { name: 'ontologies', path: '/ontologies', viewports: ['desktop', 'phone'], modes: ['light', 'dark'] },
  // Deleting an ontology: the confirmation (#750), the progress and the end (#751; mocks in docs/ux/mocks/ontology-delete).
  { name: 'ontologies-empty', path: '/ontologies', viewports: ['desktop', 'phone'], modes: ['light', 'dark'], respond: (method, path) => (method === 'GET' && /\/ontologies(\?|$)/.test(path) ? page([]) : undefined) },
  { name: 'ontology-delete-confirm', path: '/ontologies', viewports: ['desktop', 'phone'], modes: ['light', 'dark'], respond: deletionRespond(), action: askToDelete },
  {
    name: 'ontology-delete-confirm-no-counts', path: '/ontologies', viewports: ['desktop', 'phone'], modes: ['light', 'dark'], respond: deletionRespond(), action: askToDelete,
    mock: (method, p) => (/\/deletion\/preview$/.test(p) ? { status: 503, json: { message: 'Service unavailable' } } : undefined),
  },
  { name: 'ontologies-deleting', path: '/ontologies', viewports: ['desktop', 'phone'], modes: ['light', 'dark'], respond: deletionRespond({ status: 'deleting', deletion: DELETIONS.listed }) },
  { name: 'ontology-delete-running', path: '/ontologies/o-d1', viewports: ['desktop', 'phone'], modes: ['light', 'dark'], tall: true, respond: deletionRespond({ status: 'deleting', deletion: DELETIONS.running }) },
  { name: 'ontology-delete-connection-lost', path: '/ontologies/o-d1', viewports: ['desktop', 'phone'], modes: ['light', 'dark'], tall: true, ...connectionLost(/\/ontologies\/o-d1$/, { respond: deletionRespond({ status: 'deleting', deletion: DELETIONS.running }) }) },
  { name: 'ontology-delete-stopped', path: '/ontologies/o-d1', viewports: ['desktop', 'phone'], modes: ['light', 'dark'], tall: true, respond: deletionRespond({ status: 'deleting', deletion: DELETIONS.stopped }) },
  { name: 'ontologies-deleted', path: '/ontologies', viewports: ['desktop', 'phone'], modes: ['light', 'dark'], ...DELETED },
  // Deleting a semantic model (#826): the progress and the end
  // #1350: what to review first, the review tabs in review order, and the three blocks of the run report
  { name: 'semantic-model-review-first', path: '/semantic-models/m-1', viewports: ['desktop', 'phone'], modes: ['light', 'dark'], tall: true, settle: 1200, respond: sm1350Respond },
  { name: 'semantic-model-review-first-empty', path: '/semantic-models/m-1', viewports: ['phone'], modes: ['light'], tall: true, settle: 1200, respond: (method, path) => (/\/m-1\/elements\?.*sort=review/.test(path) ? { items: [], total: 0, page: 1, pageSize: 5, totalPages: 0, modelVersion: 7 } : sm1350Respond(method, path)) },
  { name: 'semantic-model-review-order-relationships', path: '/semantic-models/m-1/relationships', viewports: ['desktop', 'phone'], modes: ['light', 'dark'], tall: true, settle: 1200, respond: sm1350Respond },
  { name: 'semantic-model-review-order-metrics', path: '/semantic-models/m-1/metrics?source=names_only', viewports: ['desktop', 'phone'], modes: ['light', 'dark'], tall: true, settle: 1200, respond: sm1350Respond },
  { name: 'semantic-model-review-order-datasets', path: '/semantic-models/m-1/datasets', viewports: ['desktop', 'phone'], modes: ['light', 'dark'], tall: true, settle: 1200, respond: sm1350Respond },
  { name: 'semantic-model-review-order-fields', path: '/semantic-models/m-1/datasets?dataset=orders', viewports: ['phone'], modes: ['light'], tall: true, settle: 1200, respond: sm1350Respond },
  { name: 'semantic-model-run-report-blocks', path: '/semantic-models/m-1/run-report', viewports: ['desktop', 'phone'], modes: ['light', 'dark'], tall: true, settle: 1500, respond: sm1350RunRespond },
  // Mock 14: the YAML tab, which holds neither the context nor what was learned from the SQL
  { name: 'semantic-model-yaml', path: '/semantic-models/m-1/yaml', viewports: ['desktop', 'phone'], modes: ['light', 'dark'], tall: true, settle: 1500 },
  // #1348: where an element comes from, in the panels, in the run report, and the passage a line opens
  { name: 'semantic-model-relationship-source', path: '/semantic-models/m-1/relationships', sizes: { desktop: { width: 1440, height: 1300 }, phone: { width: 390, height: 844 } }, viewports: ['desktop', 'phone'], modes: ['dark'], settle: 1200, respond: provenanceRespond, action: async (p) => { await p.getByText('orders.store_code → stores.code', { exact: true }).first().click(); await toWhereFrom(p); } },
  { name: 'semantic-model-metric-source', path: '/semantic-models/m-1/metrics', sizes: { desktop: { width: 1440, height: 1300 }, phone: { width: 390, height: 844 } }, viewports: ['desktop', 'phone'], modes: ['dark'], settle: 1200, respond: provenanceRespond, action: async (p) => { await p.getByText('total_revenue', { exact: true }).first().click(); await toWhereFrom(p); } },
  { name: 'semantic-model-field-source', path: '/semantic-models/m-1/datasets?dataset=orders&field=orders.order_date', sizes: { desktop: { width: 1440, height: 1300 }, phone: { width: 390, height: 844 } }, viewports: ['desktop', 'phone'], modes: ['dark'], settle: 1200, respond: provenanceRespond, action: toWhereFrom },
  { name: 'semantic-model-dataset-source', path: '/semantic-models/m-1/datasets?dataset=orders', sizes: { desktop: { width: 1440, height: 1300 }, phone: { width: 390, height: 844 } }, viewports: ['desktop', 'phone'], modes: ['dark'], settle: 1200, respond: provenanceRespond, action: toWhereFrom },
  { name: 'semantic-model-run-report-source', path: '/semantic-models/m-1/run-report', viewports: ['desktop', 'phone'], modes: ['dark'], settle: 1200, respond: provenanceRespond, action: async (p) => { await p.getByRole('region', { name: 'Review these first' }).evaluate((el) => el.scrollIntoView({ block: 'center' })); await p.waitForTimeout(300); } },
  {
    name: 'semantic-model-context-section', path: '/semantic-models/m-1/datasets?dataset=orders&field=orders.order_date', viewports: ['desktop', 'phone'], modes: ['dark'], settle: 1200, respond: provenanceRespond, dialog: true,
    action: async (p) => {
      await toWhereFrom(p);
      await p.getByRole('button', { name: 'Diccionario de datos ERP.pdf, pages 12 to 14' }).last().click();
      await p.getByText('3.2 Pedidos de venta').waitFor();
      await p.waitForTimeout(400);
    },
  },
  { name: 'semantic-models-deleting', path: '/semantic-models', viewports: ['desktop', 'phone'], modes: ['light', 'dark'], respond: modelDeletionRespond(MODEL_DELETIONS.running) },
  { name: 'semantic-model-delete-running', path: '/semantic-models/m-d1', viewports: ['desktop', 'phone'], modes: ['light', 'dark'], tall: true, respond: modelDeletionRespond(MODEL_DELETIONS.running) },
  { name: 'semantic-model-delete-connection-lost', path: '/semantic-models/m-d1', viewports: ['desktop', 'phone'], modes: ['light', 'dark'], tall: true, ...connectionLost(/\/semantic-models\/m-d1$/, { respond: modelDeletionRespond(MODEL_DELETIONS.running) }) },
  { name: 'semantic-model-delete-stopped', path: '/semantic-models/m-d1', viewports: ['desktop', 'phone'], modes: ['light', 'dark'], tall: true, respond: modelDeletionRespond(MODEL_DELETIONS.stopped) },
  { name: 'semantic-models-deleted', path: '/semantic-models', viewports: ['desktop', 'phone'], modes: ['light', 'dark'], ...MODEL_DELETED },
  // A semantic model with ontologies is not deleted (#746)
  {
    name: 'semantic-model-in-use', path: '/semantic-models/m-1', viewports: ['desktop', 'phone'], modes: ['light', 'dark'], settle: 1200,
    mock: (method, p) => (method === 'DELETE' && /\/semantic-models\/m-1$/.test(p)
      ? { status: 409, json: { code: 'SEMANTIC_MODEL_IN_USE', message: 'The semantic model is used by 2 ontologies', details: { ontologies: [{ id: 'o-7', name: 'Ventas de Bogotá' }, { id: 'o-1', name: 'Sales knowledge graph' }] } } } : undefined),
    action: async (p) => {
      await p.getByRole('button', { name: 'More', exact: true }).first().click();
      await p.getByRole('menuitem', { name: 'Delete', exact: true }).first().click();
      await p.getByRole('dialog').getByRole('button', { name: 'Delete', exact: true }).click();
      await p.getByText('Delete them first.').waitFor();
      await p.waitForTimeout(500);
    },
  },
  // The progress and outcome of an ontology build (#695; mocks in docs/ux/mocks/ontology-build).
  { name: 'ontologies-building', path: '/ontologies', viewports: ['desktop', 'phone'], modes: ['light', 'dark'], tall: true, respond: buildRespond() },
  { name: 'ontology-build-running', path: '/ontologies/o-b1', viewports: ['desktop', 'phone'], modes: ['light', 'dark'], tall: true, respond: buildRespond('o-b1') },
  { name: 'ontology-build-connection-lost', path: '/ontologies/o-b1', viewports: ['desktop', 'phone'], modes: ['light', 'dark'], tall: true, ...connectionLost(/\/ontologies\/o-b1$/, { respond: buildRespond('o-b1') }) },
  { name: 'ontology-build-rebuilding', path: '/ontologies/o-b2', viewports: ['desktop', 'phone'], modes: ['light', 'dark'], tall: true, settle: 2000, respond: buildRespond('o-b2') },
  { name: 'ontology-build-partial', path: '/ontologies/o-b3', viewports: ['desktop', 'phone'], modes: ['light', 'dark'], tall: true, settle: 2000, respond: buildRespond('o-b3') },
  { name: 'ontology-build-retrying', path: '/ontologies/o-b3', viewports: ['desktop', 'phone'], modes: ['light', 'dark'], tall: true, settle: 2000, respond: buildRespond('o-b3', { build: BUILDS.retrying }) },
  { name: 'ontology-build-report', path: '/ontologies/o-b2', viewports: ['desktop', 'phone'], modes: ['light', 'dark'], settle: 2000, respond: buildRespond('o-b2', { status: 'ready', build: BUILDS.rebuilt }) },
  // Failed before builds were recorded: no card, so the Graph tab offers "Try again".
  { name: 'ontology-build-failed-old', path: '/ontologies/o-b5', viewports: ['desktop', 'phone'], modes: ['light', 'dark'], respond: buildRespond('o-b5', { build: null, errorMessage: 'Creation was interrupted by an API restart. Try the build again.' }) },
  { name: 'ontology-build-no-search', path: '/ontologies/o-b2', viewports: ['desktop', 'phone'], modes: ['light', 'dark'], settle: 2000, respond: buildRespond('o-b2', { status: 'ready', build: BUILDS.noSearch }) },
  { name: 'ontology-build-failed', path: '/ontologies/o-b5', viewports: ['desktop', 'phone'], modes: ['light', 'dark'], tall: true, respond: buildRespond('o-b5') },
  // #825: the refresh of the value index in the page's header.
  { name: 'ontology-values-running', path: '/ontologies/o-1', viewports: ['desktop', 'phone'], modes: ['light', 'dark'], settle: 2500, respond: valuesRespond(VALUE_REFRESHES.running) },
  { name: 'ontology-values-connection-lost', path: '/ontologies/o-1', viewports: ['desktop', 'phone'], modes: ['light', 'dark'], settle: 2500, ...connectionLost(/\/ontologies\/o-1\/values$/, { respond: valuesRespond(VALUE_REFRESHES.running) }) },
  { name: 'ontology-values-failed', path: '/ontologies/o-1', viewports: ['desktop', 'phone'], modes: ['light', 'dark'], settle: 2500, respond: valuesRespond(VALUE_REFRESHES.failed) },
  { name: 'ontology-values-done', path: '/ontologies/o-1', viewports: ['desktop', 'phone'], modes: ['light', 'dark'], settle: 2500, respond: valuesRespond(VALUE_REFRESHES.done) },
  // The Graph tab: Business (Explore) on a desktop; a phone opens on Browse (BO.15), so its Business shot asks for Explore.
  // #1229: start from the business, and what waits for data.
  { name: 'ontologies-business-only', path: '/ontologies', viewports: ['desktop', 'phone'], modes: ['dark'], respond: BUSINESS_FIRST.respond },
  { name: 'ontology-new', path: '/ontologies', viewports: ['desktop', 'phone'], modes: ['dark'], respond: BUSINESS_FIRST.respond, action: openNewOntology },
  { name: 'ontology-new-business', path: '/ontologies', viewports: ['desktop', 'phone'], modes: ['dark'], respond: BUSINESS_FIRST.respond, action: async (p) => {
    await openNewOntology(p);
    await p.getByRole('radio', { name: /From the business/ }).click();
    await p.getByLabel('Name', { exact: false }).first().fill('Supplier management');
    await p.getByLabel('Description').fill('How we choose, contract and pay the companies we buy from');
    await p.waitForTimeout(400);
  } },
  // #1295: a new ontology from a file, an Excel workbook chosen and the YAML or JSON side.
  { name: 'ontology-new-file', path: '/ontologies', viewports: ['desktop', 'phone'], modes: ['dark'], respond: BUSINESS_FIRST.respond, action: async (p) => {
    await openNewOntology(p);
    await p.getByRole('radio', { name: /From a file/ }).click();
    await p.locator('input[type="file"]').setInputFiles({ name: 'workplace-safety.xlsx', mimeType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', buffer: Buffer.alloc(31 * 1024) });
    await p.waitForTimeout(400);
  } },
  { name: 'ontology-new-yaml', path: '/ontologies', viewports: ['desktop', 'phone'], modes: ['dark'], respond: BUSINESS_FIRST.respond, action: async (p) => {
    await openNewOntology(p);
    await p.getByRole('radio', { name: /From a file/ }).click();
    await p.getByRole('button', { name: 'YAML or JSON' }).click();
    await p.waitForTimeout(400);
  } },
  { name: 'ontology-business-only', path: '/ontologies/o-supply', viewports: ['desktop', 'phone'], modes: ['dark'], respond: BUSINESS_FIRST.respond, tall: 'phone', settle: 2500 },
  {
    name: 'ontology-business-only-graph', phoneScroll: true, path: '/ontologies/o-supply?entry=explore', viewports: ['desktop', 'phone'], modes: ['dark'], settle: 2500, respond: BUSINESS_FIRST.respond,
    // Full screen on a desktop: large enough to read the descriptions, the long one too.
    action: async (p, vp) => {
      if (vp === 'phone') return;
      await p.getByRole('button', { name: /^Full screen/ }).click();
      await p.waitForTimeout(1500);
    },
  },
  // #1255: no line behind a card, no name behind a card or another name.
  {
    name: 'ontology-readable-links', phoneScroll: true, path: '/ontologies/o-supply?entry=explore', viewports: ['desktop', 'phone'], modes: ['dark'], settle: 2500, respond: BUSINESS_FIRST.buying,
    action: async (p, vp) => {
      if (vp === 'phone') return;
      await p.getByRole('button', { name: /^Full screen/ }).click();
      await p.waitForTimeout(1500);
    },
  },
  { name: 'ontology-business-only-empty', path: '/ontologies/o-new', viewports: ['desktop', 'phone'], modes: ['dark'], respond: BUSINESS_FIRST.respond, tall: 'phone' },
  // #1292: domains of their own (mocks 05-08, 10 and 14 of ontology-start-and-domains).
  { name: 'domains-empty-ontology', path: '/ontologies/o-new', viewports: ['desktop', 'phone'], modes: ['dark'], respond: BUSINESS_FIRST.respond, tall: 'phone' },
  {
    name: 'domains-add', path: '/ontologies/o-new', viewports: ['desktop', 'phone'], modes: ['dark'], respond: BUSINESS_FIRST.respond, dialog: true,
    action: async (p) => {
      await p.getByRole('button', { name: 'Add domain', exact: true }).click();
      await p.getByRole('textbox', { name: 'Name' }).fill('Sites');
      await p.getByRole('textbox', { name: 'What belongs here?' }).fill('The places where we work: offices, warehouses and yards.');
      await p.waitForTimeout(500);
    },
  },
  // The bubbles (the list on a phone) are below the fold, under the header and the data notice: a desktop
  // scrolls down to them (its graph grows with the window, so a taller window never shows all), a phone takes the whole page.
  { name: 'domains-without-concepts', path: '/ontologies/o-areas', viewports: ['desktop', 'phone'], modes: ['dark'], respond: BUSINESS_FIRST.respond, settle: 2500, tall: 'phone',
    action: async (p) => {
      if (p.viewportSize().width < 600) return;
      await p.evaluate(() => window.scrollTo(0, document.documentElement.scrollHeight));
      await p.waitForTimeout(400);
    } },
  {
    name: 'domains-edit', path: '/ontologies/o-areas', viewports: ['desktop', 'phone'], modes: ['dark'], respond: BUSINESS_FIRST.respond, dialog: true, settle: 2500,
    action: async (p, vp) => {
      await graphAction(p, vp, 'Edit domains');
      await p.waitForTimeout(500);
    },
  },
  {
    name: 'domains-list', path: '/ontologies/o-areas', viewports: ['desktop', 'phone'], modes: ['dark'], respond: BUSINESS_FIRST.respond, settle: 2500,
    action: async (p, vp) => {
      await graphAction(p, vp, 'New concept');
      await p.getByRole('combobox', { name: 'Domain' }).click();
      await p.waitForTimeout(500);
    },
  },
  { name: 'ontology-business-only-mapping', path: '/ontologies/o-supply?view=mapping', viewports: ['desktop', 'phone'], modes: ['dark'], respond: BUSINESS_FIRST.respond, tall: 'phone' },
  { name: 'ontology-business-only-verified', path: '/ontologies/o-supply?section=verified', viewports: ['desktop', 'phone'], modes: ['dark'], respond: BUSINESS_FIRST.respond },
  // #1235: what the business needs and the data does not have, and the same in a chat.
  { name: 'ontology-data-gaps', path: '/ontologies/o-supply?section=gaps', viewports: ['desktop', 'phone'], modes: ['dark'], respond: BUSINESS_FIRST.gaps, tall: 'phone' },
  { name: 'ontology-data-gaps-older-answers', path: '/ontologies/o-supply?section=gaps', viewports: ['desktop', 'phone'], modes: ['dark'], respond: BUSINESS_FIRST.gapsOlder, tall: 'phone' },
  { name: 'ontology-data-gaps-not-recorded', path: '/ontologies/o-supply?section=gaps', viewports: ['desktop', 'phone'], modes: ['dark'], respond: BUSINESS_FIRST.gapsNotRecorded, tall: 'phone' },
  { name: 'ontology-data-gaps-with-data', path: '/ontologies/o-1?section=gaps', viewports: ['desktop', 'phone'], modes: ['dark'], respond: BUSINESS_FIRST.gapsWithData, tall: 'phone' },
  { name: 'agent-missing-data', path: '/agent/ch-gaps', viewports: ['desktop', 'phone'], modes: ['dark'], respond: BUSINESS_FIRST.chats, action: (p, vp) => (vp === 'phone' ? scrollAnswerTo : centreOn)(p, 'missing-items') },
  { name: 'agent-partial-answer', path: '/agent/ch-partial', viewports: ['desktop', 'phone'], modes: ['dark'], respond: BUSINESS_FIRST.chats, action: (p) => centreOn(p, 'missing-items') },
  { name: 'shared-missing-data', path: '/share/ch-gaps', viewports: ['desktop', 'phone'], modes: ['dark'], respond: BUSINESS_FIRST.chats, signedOut: true, action: async (p, vp) => {
    // Insights opens over the thread on a phone.
    if (vp === 'phone') await p.keyboard.press('Escape');
    await p.waitForTimeout(400);
    await centreOn(p, 'missing-items');
  } },
  { name: 'ontology-business-only-concept', path: '/ontologies/o-supply?entry=explore&concept=Contract&tab=data', viewports: ['desktop', 'phone'], modes: ['dark'], respond: BUSINESS_FIRST.respond, settle: 2500 },
  { name: 'ontology-detail', phoneScroll: true, path: '/ontologies/o-1', viewports: ['desktop', 'phone'], modes: ['light', 'dark'], settle: 2500 },
  // #1508: the semantic model of an ontology is one the reader may not open.
  // #1509: the panel "How it fits together" closed by the person, and with a model they may not open; the path of a concept; a semantic model with its ontologies.
  { name: 'ontology-detail-flow-hidden', path: '/ontologies/o-1', viewports: ['desktop', 'phone'], modes: ['dark'], settle: 2500, storage: { 'knecta.dataFlow.u-1': 'closed' } },
  { name: 'ontology-detail-flow', path: '/ontologies/o-1', viewports: ['desktop', 'phone'], modes: ['light', 'dark'], settle: 2500, tall: true, storage: { 'knecta.dataFlow.u-1': 'open' },
    // The example concept of the small ontology, with its own definition and table.
    respond: (method, path) => (method === 'GET' && /\/business\/concepts\/Order$/.test(path.split('?')[0]) ? { ...CONCEPT_DETAILS.Customer, name: 'Order', displayName: 'Order', document: { ...CONCEPT_DETAILS.Customer.document, name: 'Order', description: 'A confirmed purchase of one or more products by a customer.' }, sources: [{ dataset: 'orders', via: ['object'], known: true }] } : undefined) },
  { name: 'ontology-concept-data-path', path: '/ontologies/o-1?entry=explore&concept=Customer&tab=data', viewports: ['desktop', 'phone'], modes: ['light', 'dark'], settle: 2500 },
  { name: 'semantic-model-flow', path: '/semantic-models/m-1', viewports: ['desktop', 'phone'], modes: ['light', 'dark'], settle: 1500, respond: (method, path) => (method === 'GET' && /\/semantic-models\/m-1$/.test(path.split('?')[0]) ? { ...smModel(models[0]), sources: FLOW_SOURCES } : undefined) },
  { name: 'ontology-model-hidden', path: '/ontologies/o-1', viewports: ['desktop', 'phone'], modes: ['dark'], settle: 2500, respond: (method, path) => (method === 'GET' && /\/ontologies\/o-1$/.test(path.split('?')[0]) ? { ...ontologies[0], semanticModelId: undefined, semanticModel: { hidden: true } } : undefined) },
  { name: 'ontology-business', phoneScroll: true, path: '/ontologies/o-1?entry=explore', viewports: ['phone'], modes: ['light', 'dark'], settle: 2500 },
  { name: 'ontology-mapping', phoneScroll: true, path: '/ontologies/o-1?view=mapping', phonePath: '/ontologies/o-1?view=mapping&entry=explore', viewports: ['desktop', 'phone'], modes: ['light', 'dark'], settle: 2500 },
  // BO.12: the scale views on the 412-concept ontology, and the Glossary.
  { name: 'ontology-domains', phoneScroll: true, path: '/ontologies/o-2', phonePath: '/ontologies/o-2?entry=domains', viewports: ['desktop', 'phone'], modes: ['light', 'dark'], settle: 2500 },
  { name: 'ontology-overview', phoneScroll: true, path: '/ontologies/o-2?entry=overview', viewports: ['desktop', 'phone'], modes: ['light', 'dark'], settle: 3000 },
  // #512: Show (dots, names, attributes) and Arrange (domain, flow, grid). The small ontology (13 concepts) opens on
  // names; the large one on dots, where pills become blocks with the names that fit and cards wait for 60 or fewer in view.
  { name: 'ontology-overview-names', phoneScroll: true, path: '/ontologies/o-1?entry=overview', viewports: ['desktop', 'phone'], modes: ['light', 'dark'], settle: 3000 },
  { name: 'ontology-overview-attributes', phoneScroll: true, path: '/ontologies/o-1?entry=overview&show=attributes', viewports: ['desktop', 'phone'], modes: ['light', 'dark'], settle: 3500 },
  { name: 'ontology-overview-flow', phoneScroll: true, path: '/ontologies/o-1?entry=overview&arrange=flow', viewports: ['desktop', 'phone'], modes: ['light', 'dark'], settle: 3000 },
  { name: 'ontology-overview-grid', path: '/ontologies/o-1?entry=overview&arrange=grid&show=dots', viewports: ['desktop'], modes: ['light', 'dark'], settle: 3000 },
  { name: 'ontology-overview-scale-names', path: '/ontologies/o-2?entry=overview&show=names', viewports: ['desktop'], modes: ['light', 'dark'], settle: 3500 },
  { name: 'ontology-overview-scale-attributes', path: '/ontologies/o-2?entry=overview&show=attributes', viewports: ['desktop'], modes: ['light', 'dark'], settle: 3500 },
  { name: 'ontology-overview-scale-flow', path: '/ontologies/o-2?entry=overview&arrange=flow', viewports: ['desktop'], modes: ['light', 'dark'], settle: 3500 },
  // After "Zoom in" of the notice: 60 or fewer cards in view, each with its attributes.
  { name: 'ontology-overview-scale-cards', path: '/ontologies/o-2?entry=overview&show=attributes', viewports: ['desktop'], modes: ['light', 'dark'], settle: 3500, action: async (p) => { await p.getByRole('status').getByRole('button', { name: 'Zoom in' }).click(); await p.waitForTimeout(1500); } },
  // #699: a business model above the API's safety limit (invented totals): the notice above the view and the glossary.
  { name: 'ontology-over-limit', phoneScroll: true, path: '/ontologies/o-2?entry=overview', viewports: ['desktop', 'phone'], modes: ['light', 'dark'], settle: 3000, respond: overLimitRespond },
  { name: 'ontology-over-limit-glossary', phoneScroll: true, path: '/ontologies/o-2?section=glossary', viewports: ['desktop', 'phone'], modes: ['light', 'dark'], settle: 2500, respond: overLimitRespond },
  { name: 'ontology-explore-search', phoneScroll: true, path: '/ontologies/o-2?entry=explore&centre=Well&q=what+do+we+produce+from+a+well', viewports: ['desktop', 'phone'], modes: ['light', 'dark'], settle: 3000 },
  { name: 'ontology-browse', phoneScroll: true, path: '/ontologies/o-2?entry=browse', viewports: ['desktop', 'phone'], modes: ['light', 'dark'], settle: 2000, action: async (p) => { const open = p.getByRole('button', { name: 'Open Asset' }); if (await open.isVisible()) { await open.click(); await p.waitForTimeout(400); const well = p.getByRole('button', { name: 'Open Well' }); if (await well.isVisible()) { await well.click(); await p.waitForTimeout(600); } } } },
  // SMQ.21: editing domains in the ontology. A domain's menu (from "Edit domains" beside the bubbles, from the row
  // on a phone), the review of a suggestion before anything is saved, and Browse with a selection and its bar.
  {
    name: 'ontology-domains-menu', phoneScroll: true, path: '/ontologies/o-2?entry=domains', viewports: ['desktop', 'phone'], modes: ['light', 'dark'], settle: 2500,
    action: async (p) => {
      const edit = p.getByRole('button', { name: 'Edit domains' });
      if (await edit.isVisible()) { await edit.click(); await p.waitForTimeout(400); }
      await p.getByRole('button', { name: 'Actions for Wells' }).click();
      await p.waitForTimeout(400);
    },
  },
  {
    name: 'ontology-domains-suggest', path: '/ontologies/o-2?entry=domains', viewports: ['desktop', 'phone'], modes: ['light', 'dark'], settle: 2500,
    action: async (p) => {
      const suggest = p.getByRole('button', { name: 'Suggest domains' });
      if (await suggest.isVisible()) await suggest.click();
      else { await p.getByRole('button', { name: 'More graph tools' }).click(); await p.getByRole('menuitem', { name: 'Suggest domains' }).click(); }
      await p.getByRole('button', { name: 'Suggest', exact: true }).click();
      await p.getByRole('heading', { name: 'Review the suggested domains' }).waitFor();
      await p.waitForTimeout(500);
    },
  },
  {
    name: 'ontology-browse-assign', phoneScroll: true, path: '/ontologies/o-2?entry=browse', viewports: ['desktop', 'phone'], modes: ['light', 'dark'], settle: 2000,
    action: async (p) => {
      const select = p.getByRole('button', { name: 'Select', exact: true });
      if (await select.isVisible()) { await select.click(); await p.waitForTimeout(300); }
      // The first checkbox is "Select all": tick three rows after it.
      const rows = p.getByRole('checkbox', { name: /^Select (?!all$)/ });
      for (const i of [0, 1, 3]) await rows.nth(i).check();
      await p.waitForTimeout(400);
    },
  },
  { name: 'ontology-glossary', path: '/ontologies/o-2?section=glossary', viewports: ['desktop', 'phone'], modes: ['light', 'dark'], settle: 2500 },
  // BO.17: a selected concept (from the URL) lit with its neighbours, the rest faded.
  { name: 'ontology-highlight', path: '/ontologies/o-1?concept=Customer', viewports: ['desktop'], modes: ['light', 'dark'], settle: 2500 },
  { name: 'ontology-physical', phoneScroll: true, path: '/ontologies/o-1?view=physical', viewports: ['desktop', 'phone'], modes: ['light', 'dark'], settle: 2500 },
  // #698: 2,000 tables. Drawn around the most connected one, with what is not drawn said above the canvas; the search
  // asks the API; a dataset's fields and YAML are loaded when it is opened.
  { name: 'ontology-physical-large', phoneScroll: true, path: '/ontologies/o-9?view=physical', viewports: ['desktop', 'phone'], modes: ['light', 'dark'], settle: 3000, respond: largeGraphRespond },
  // #733: with fields the cards grow, and the view is fitted again.
  { name: 'ontology-physical-large-fields', phoneScroll: true, path: '/ontologies/o-9?view=physical', viewports: ['desktop', 'phone'], modes: ['dark'], settle: 2500, respond: largeGraphRespond, action: async (p) => { await p.getByLabel('Show Fields').check(); await p.waitForTimeout(1500); } },
  {
    name: 'ontology-physical-large-search', phoneScroll: true, path: '/ontologies/o-9?view=physical', viewports: ['desktop', 'phone'], modes: ['light', 'dark'], settle: 2500, respond: largeGraphRespond,
    action: async (p) => { await p.getByRole('combobox', { name: 'Find a table, field or metric' }).fill('cost'); await p.getByRole('option').first().waitFor(); await p.waitForTimeout(500); },
  },
  {
    name: 'ontology-physical-large-dataset', phoneScroll: true, path: '/ontologies/o-9?view=physical', viewports: ['desktop', 'phone'], modes: ['light', 'dark'], settle: 2500, respond: largeGraphRespond,
    action: async (p) => {
      await p.getByRole('combobox', { name: 'Find a table, field or metric' }).fill('equipment');
      await p.getByRole('option').first().click();
      await p.getByRole('list', { name: 'Fields' }).waitFor();
      await p.waitForTimeout(1200);
    },
  },
  { name: 'ontology-concept', path: '/ontologies/o-1?concept=Customer', viewports: ['desktop', 'phone'], modes: ['light', 'dark'], settle: 2500 },
  { name: 'ontology-concept-data', path: '/ontologies/o-1?concept=Customer&tab=data', viewports: ['desktop', 'phone'], modes: ['light', 'dark'], settle: 2500 },
  { name: 'ontology-concept-unconnected', path: '/ontologies/o-1?concept=WeatherReading', viewports: ['desktop', 'phone'], modes: ['light', 'dark'], settle: 2500, action: async (p) => { await p.getByRole('button', { name: 'Show full description' }).click(); await p.waitForTimeout(400); } },
  { name: 'ontology-physical-fields', path: '/ontologies/o-1?view=physical', viewports: ['desktop'], modes: ['light', 'dark'], settle: 2000, action: async (p) => { await p.getByLabel('Show Fields').check(); await p.waitForTimeout(1200); } },
  { name: 'ontology-concept-yaml', path: '/ontologies/o-1?concept=Customer&tab=yaml', viewports: ['desktop', 'phone'], modes: ['light', 'dark'], settle: 2500 },
  { name: 'ontology-concept-download', path: '/ontologies/o-1?concept=Customer&tab=yaml', viewports: ['desktop'], modes: ['light', 'dark'], settle: 2500, action: async (p) => { await p.getByRole('button', { name: 'Download', exact: true }).first().click(); await p.waitForTimeout(500); } },
  { name: 'ontology-concept-yaml-edit', path: '/ontologies/o-1?concept=Customer&tab=yaml', viewports: ['desktop', 'phone'], modes: ['light', 'dark'], settle: 2500, action: editYamlWithProblem },
  // BF.10 (#1237): connecting data to an ontology that started from the business.
  { name: 'ontology-connect-data', path: '/ontologies/o-supply', viewports: ['desktop', 'phone'], modes: ['dark'], settle: 2500, respond: CONNECT_DATA.respond('business'), action: async (p, vp) => { await headerAction(p, vp, 'Connect data'); await p.getByRole('radio', { name: /Procurement/ }).check(); await p.waitForTimeout(500); } },
  { name: 'ontology-connect-building', path: '/ontologies/o-supply', viewports: ['desktop', 'phone'], modes: ['dark'], settle: 2500, respond: CONNECT_DATA.respond('building') },
  { name: 'ontology-connect-failed', path: '/ontologies/o-supply', viewports: ['desktop', 'phone'], modes: ['dark'], settle: 2500, respond: CONNECT_DATA.respond('failed') },
  { name: 'ontology-connect-concepts', path: '/ontologies/o-supply/connect', viewports: ['desktop', 'phone'], modes: ['dark'], settle: 1500, tall: 'phone', respond: CONNECT_DATA.respond('ready'), action: confirmThree },
  { name: 'ontology-connect-concept', path: '/ontologies/o-supply/connect?concept=Supplier', viewports: ['phone'], modes: ['dark'], settle: 1500, tall: 'phone', respond: CONNECT_DATA.respond('ready') },
  // OSL.2 (#1505): the table of a concept is chosen in a panel with search, connections and a preview.
  { name: 'ontology-connect-choose-table', path: '/ontologies/o-supply/connect?concept=Supplier', viewports: ['desktop', 'phone'], modes: ['light', 'dark'], settle: 1500, respond: CONNECT_DATA.respond('ready'), action: chooseTable },
  { name: 'ontology-connect-table-preview', path: '/ontologies/o-supply/connect?concept=Supplier', viewports: ['phone'], modes: ['light', 'dark'], settle: 1500, respond: CONNECT_DATA.respond('ready'), action: previewTable },
  { name: 'ontology-connect-query-table', path: '/ontologies/o-supply/connect?concept=Supplier', viewports: ['desktop', 'phone'], modes: ['light', 'dark'], settle: 1500, respond: CONNECT_DATA.respond('ready'), action: previewQueryTable },
  { name: 'ontology-connect-query-table-chosen', path: '/ontologies/o-supply/connect?concept=Supplier', viewports: ['desktop', 'phone'], modes: ['light', 'dark'], settle: 1500, respond: CONNECT_DATA.respond('ready'), action: chooseQueryTable },
  // OSL.3 (#1506): no table fits, the semantic model changed, and the rebuild seen on the same page.
  { name: 'ontology-connect-no-table', path: '/ontologies/o-supply/connect?concept=RiskAssessment', viewports: ['desktop', 'phone'], modes: ['light', 'dark'], settle: 1500, tall: 'phone', respond: CONNECT_DATA.respond('ready') },
  { name: 'ontology-connect-model-changed', path: '/ontologies/o-supply/connect?concept=RiskAssessment', viewports: ['desktop', 'phone'], modes: ['light', 'dark'], settle: 1500, tall: 'phone', respond: CONNECT_DATA.respond('changed') },
  { name: 'ontology-connect-rebuilding', path: '/ontologies/o-supply/connect', viewports: ['desktop', 'phone'], modes: ['dark'], settle: 2000, respond: CONNECT_DATA.respond('building') },
  { name: 'ontology-connect-rebuild-failed', path: '/ontologies/o-supply/connect', viewports: ['desktop', 'phone'], modes: ['dark'], settle: 2000, respond: CONNECT_DATA.respond('failed') },
  ...[
    { name: 'semantic-model-add-for-concept', action: (p) => p.getByText('You need this for the concept Risk assessment').waitFor() },
    { name: 'semantic-model-back-to-concept', action: async (p) => { await sma5Picker(p); await sma5Editor(p); await p.getByRole('button', { name: /^Save( table|$)/ }).click(); await p.getByRole('link', { name: 'Go back to Risk assessment' }).waitFor(); await p.waitForTimeout(800); } },
  ].map((scene) => ({ ...scene, saved: { done: false } })).map((shot) => ({
    path: '/semantic-models/m-1?addDataset=1&forOntology=o-supply&forConcept=RiskAssessment', viewports: ['desktop', 'phone'], modes: ['dark'], settle: 1200, ...shot,
    respond: (method, path) => {
      const p = path.split('?')[0];
      if (/\/ontologies\/o-supply$/.test(p)) return { ...ontologies[0], id: 'o-supply', name: 'Supplier management', semanticModelId: 'm-1' };
      if (/\/ontologies\/o-supply\/business\/concepts\/RiskAssessment$/.test(p)) return { name: 'RiskAssessment', displayName: 'Risk assessment' };
      if (method === 'POST' && /\/semantic-models\/m-1\/elements$/.test(p)) {
        shot.saved.done = true;
        return { modelVersion: 9, element: { id: 'el-returns', kind: 'dataset', key: 'returns', name: 'returns', datasetName: 'returns', reviewStatus: 'needs_review', checkStatus: 'passed', inModel: true } };
      }
      // Once saved, the model holds the new table.
      if (method === 'GET' && /\/semantic-models\/m-1$/.test(p) && shot.saved?.done) {
        const model = sma5Model();
        model.model.semantic_model[0].datasets.push(SMA5_DATASET);
        return model;
      }
      return sma5Respond(() => SMA5_CHECKS[0])(method, path);
    },
  })),
  { name: 'ontology-connect-field', path: '/ontologies/o-supply/connect?concept=Supplier', viewports: ['desktop', 'phone'], modes: ['dark'], settle: 1500, respond: CONNECT_DATA.respond('ready'), action: async (p) => { await p.getByRole('combobox', { name: 'Field for Country' }).click(); await p.waitForTimeout(700); } },
  {
    name: 'ontology-connect-changed', path: '/ontologies/o-supply/connect', viewports: ['desktop', 'phone'], modes: ['dark'], settle: 1500, respond: CONNECT_DATA.respond('ready'), action: connectAll,
    mock: (method, p) => (method === 'POST' && /mappings\/apply$/.test(p) ? { status: 409, json: { code: 'CONFLICT', message: 'The business model changed', details: { reason: 'stale' } } } : undefined),
  },
  { name: 'ontology-connected', path: '/ontologies/o-supply/connect', viewports: ['desktop', 'phone'], modes: ['dark'], settle: 1500, respond: CONNECT_DATA.respond('ready'), action: connectAll },
  {
    name: 'ontology-connected-graph', path: '/ontologies/o-supply?entry=explore', viewports: ['desktop'], modes: ['dark'], settle: 2500, respond: CONNECT_DATA.respond('connected'),
    action: async (p) => {
      await p.getByRole('button', { name: /^Full screen/ }).click();
      await p.waitForTimeout(1500);
    },
  },
  { name: 'ontology-connected-gaps', path: '/ontologies/o-supply?section=gaps', viewports: ['desktop', 'phone'], modes: ['dark'], tall: 'phone', respond: (m, path, body) => BUSINESS_FIRST.gapsConnected(m, path) ?? CONNECT_DATA.respond('connected')(m, path, body) },
  // Who described the business, who connected the data, and when.
  { name: 'ontology-connected-history', path: '/ontologies/o-supply?section=history', viewports: ['desktop', 'phone'], modes: ['dark'], tall: true, settle: 1200, respond: businessFirstHistoryFixtures({ ago, rest: CONNECT_DATA.respond('connected') }) },
  // BF.4 (#1231): the concept form, opened from the toolbar and from the drawer.
  { name: 'ontology-concept-form', path: '/ontologies/o-supply?entry=explore&centre=Contract', phonePath: '/ontologies/o-supply', viewports: ['desktop', 'phone'], modes: ['dark'], settle: 2500, respond: CONCEPT_FORM.respond(false), action: async (p, vp) => { await writeSupplier(p, vp); } },
  {
    name: 'ontology-concept-form-relationships', path: '/ontologies/o-supply?entry=explore&centre=Contract', phonePath: '/ontologies/o-supply', viewports: ['desktop', 'phone'], modes: ['dark'], settle: 2500, respond: CONCEPT_FORM.respond(false),
    action: async (p, vp) => {
      const form = await writeSupplier(p, vp);
      await form.getByRole('button', { name: 'Add relationship' }).click();
      await form.getByRole('textbox', { name: 'How they connect' }).last().fill('has a');
      const target = form.getByRole('combobox', { name: 'Connected concept' }).last();
      await target.scrollIntoViewIfNeeded();
      await target.fill('Contact person');
      await p.getByRole('option', { name: 'Create "Contact person"' }).waitFor();
      await p.waitForTimeout(500);
    },
  },
  { name: 'ontology-concept-form-edit', path: '/ontologies/o-supply?concept=Supplier&centre=Supplier', viewports: ['desktop', 'phone'], modes: ['dark'], settle: 2500, respond: CONCEPT_FORM.respond(true), action: editSupplier },
  {
    name: 'ontology-concept-form-problems', path: '/ontologies/o-supply?concept=Supplier&centre=Supplier', viewports: ['desktop', 'phone'], modes: ['dark'], settle: 2500, respond: CONCEPT_FORM.respond(true),
    mock: (method, p) => (method === 'PUT' && /compose$/.test(p) ? { status: 422, json: { code: 'UNPROCESSABLE_ENTITY', message: 'The concept is not valid', details: { problems: [{ path: 'attributes[1].displayName', message: 'Another attribute is already called "Name".' }] } } } : undefined),
    action: async (p) => {
      const form = await editSupplier(p);
      await form.getByRole('button', { name: 'Save concept' }).click();
      await form.getByText('Another attribute is already called').waitFor();
      await p.waitForTimeout(500);
    },
  },
  { name: 'ontology-concept-form-saved', path: '/ontologies/o-supply?concept=Supplier&centre=Supplier', viewports: ['desktop', 'phone'], modes: ['dark'], settle: 2500, respond: CONCEPT_FORM.respond(true), action: async (p) => { const form = await editSupplier(p); await form.getByRole('button', { name: 'Save concept' }).click(); await p.getByText('Supplier is saved').waitFor(); await p.waitForTimeout(700); } },
  {
    name: 'ontology-concept-form-remove', path: '/ontologies/o-supply?concept=Supplier&centre=Supplier', viewports: ['desktop', 'phone'], modes: ['dark'], settle: 2500, respond: CONCEPT_FORM.respond(true, true),
    mock: (method, p) => {
      const data = method !== 'GET' ? undefined : /concepts\/Supplier\/compose$/.test(p) ? SUPPLIER_WITH_DATA : /concepts\/Supplier$/.test(p) ? SUPPLIER_WITH_DATA_DETAIL : undefined;
      return data && { status: 200, json: { data } };
    },
    action: async (p) => {
      const form = await editSupplier(p);
      await form.getByRole('button', { name: 'Remove Risk level' }).click();
      await form.getByText('Removed when you save').scrollIntoViewIfNeeded();
      await p.waitForTimeout(500);
    },
  },
  // #467: the graph in full screen (only the canvas and its tools).
  { name: 'ontology-fullscreen-domains', path: '/ontologies/o-2', phonePath: '/ontologies/o-2?entry=explore&centre=Well', viewports: ['desktop', 'phone'], modes: ['light', 'dark'], settle: 2500, action: enterFullscreen },
  { name: 'ontology-fullscreen-drawer', path: '/ontologies/o-1?entry=explore&concept=Customer', viewports: ['desktop', 'phone'], modes: ['light', 'dark'], settle: 2500, action: enterFullscreen },
  { name: 'ontology-fullscreen-search', path: '/ontologies/o-2?entry=explore&centre=Well&q=what+do+we+produce+from+a+well', viewports: ['desktop'], modes: ['light', 'dark'], settle: 3000, action: enterFullscreen },
  { name: 'ontology-fullscreen-physical', path: '/ontologies/o-1?view=physical', viewports: ['desktop'], modes: ['light', 'dark'], settle: 2500, action: enterFullscreen },
  { name: 'ontology-fullscreen-view-menu', path: '/ontologies/o-2?entry=explore&centre=Well', viewports: ['phone'], modes: ['light', 'dark'], settle: 2500, action: async (p) => { await enterFullscreen(p); await p.getByRole('button', { name: /^View menu/ }).click(); await p.waitForTimeout(500); } },
  // #537: the "Download PNG" dialog, and on the large ontology what it says before the download (at 4K).
  { name: 'ontology-download-png', phoneScroll: true, path: '/ontologies/o-1?entry=explore', viewports: ['desktop', 'phone'], modes: ['light', 'dark'], settle: 2500, action: openDownloadPng },
  { name: 'ontology-download-png-large', path: '/ontologies/o-2?entry=overview&show=attributes', viewports: ['desktop'], modes: ['light', 'dark'], settle: 3500, action: async (p, vp) => { await openDownloadPng(p, vp); await p.getByRole('radio', { name: '4K (3840 px)' }).check(); await p.waitForTimeout(500); } },
  // HOME.8 (#405, mock 6): `/agent` with no chat open is the Chats history page on every
  // width (it replaces HOME.7's `agent-chats` shot of the rail and "Pick a chat").
  { name: 'chats', path: '/agent', viewports: ['desktop', 'phone'], modes: ['light', 'dark'], tall: true },
  { name: 'agent', path: '/agent/ch-1', viewports: ['desktop', 'w360', 'phone'], modes: ['light', 'dark'] },
  // #998: near the daily AI budget, and at it
  { name: 'chat-budget-warning', path: '/agent/ch-2', viewports: ['desktop', 'phone'], modes: ['light', 'dark'], respond: budgetRespond('warning') },
  { name: 'chat-budget-reached', path: '/agent/ch-2', viewports: ['desktop', 'phone'], modes: ['light', 'dark'], respond: budgetRespond('reached') },
  // #501: the chat list beside the chat hidden (the choice is kept per browser; desktop only, phones have no list beside a chat).
  { name: 'agent-list-hidden', path: '/agent/ch-1', chatListHidden: true, viewports: ['desktop'], modes: ['light', 'dark'] },
  { name: 'agent-more-menu', path: '/agent/ch-1', viewports: ['desktop', 'phone'], modes: ['dark'], action: async (p) => { await p.getByRole('button', { name: 'More actions', exact: true }).click(); await p.waitForTimeout(400); } },
  // DIAG.6 (#520): "Download chat diagnostics" in the More menu, and the format and level menu of one answer.
  { name: 'agent-chat-diagnostics-menu', path: '/agent/ch-1', viewports: ['desktop', 'phone'], modes: ['dark'], action: async (p) => { await p.getByRole('button', { name: 'More actions', exact: true }).click(); await p.getByRole('menuitem', { name: 'Download chat diagnostics' }).click(); await p.waitForTimeout(400); } },
  { name: 'agent-diagnostics-menu', path: '/agent/ch-6', settle: 1500, viewports: ['desktop', 'phone'], modes: ['dark'], action: openDiagnosticsMenu },
  { name: 'agent-verified', path: '/agent/ch-3', viewports: ['desktop', 'phone'], modes: ['light', 'dark'] },
  // DA4.5: limitations under the answer and the "How this was answered" receipt, opened.
  { name: 'agent-evidence', path: '/agent/ch-4', viewports: ['desktop', 'phone'], modes: ['light', 'dark'], action: openEvidenceReceipt },
  // DA4.21: a data answer as a card (headline, how the question was read, chart), then its table and actions.
  { name: 'agent-answer-card', path: '/agent/ch-5', viewports: ['desktop', 'phone'], modes: ['light', 'dark'], action: (p) => scrollAnswerTo(p, 'answer-card') },
  { name: 'agent-answer-numbers', path: '/agent/ch-years', viewports: ['desktop', 'phone'], modes: ['dark'], action: (p) => scrollAnswerTo(p, 'result-table') },
  { name: 'agent-chart-line', path: '/agent/ch-charts', viewports: ['desktop', 'phone'], modes: ['dark'], action: (p, vp) => showChart(p, 0, vp === 'desktop' ? '.MuiMarkElement-root' : null) },
  { name: 'agent-chart-bar', path: '/agent/ch-charts', viewports: ['desktop', 'phone'], modes: ['dark'], action: (p, vp) => showChart(p, 1, vp === 'desktop' ? 'rect.MuiBarElement-root' : null) },
  { name: 'agent-chart-bar-horizontal', path: '/agent/ch-charts', viewports: ['desktop', 'phone'], modes: ['dark'], action: (p) => showChart(p, 2) },
  { name: 'agent-chart-bar-percent', path: '/agent/ch-charts', viewports: ['desktop', 'phone'], modes: ['dark'], action: (p) => showChart(p, 3) },
  { name: 'agent-chart-pie', path: '/agent/ch-charts', viewports: ['desktop', 'phone'], modes: ['dark'], action: (p, vp) => showChart(p, 4, vp === 'desktop' ? '.MuiPieArc-root' : null) },
  { name: 'agent-chart-scatter', path: '/agent/ch-charts', viewports: ['desktop', 'phone'], modes: ['dark'], action: (p, vp) => showChart(p, 5, vp === 'desktop' ? 'circle' : null) },
  { name: 'agent-chart-table', path: '/agent/ch-charts', viewports: ['desktop', 'phone'], modes: ['dark'], action: async (p) => {
    // In view first: a click on a button under the question box would land on the box
    await showChart(p, 0);
    await p.getByTestId('answer-chart').first().getByRole('button', { name: 'Table' }).click();
    // A click inside an answer also selects it and opens Insights
    await p.getByRole('button', { name: 'Close insights' }).click();
    await showChart(p, 0);
  } },
  { name: 'agent-answer-card-table', path: '/agent/ch-5', viewports: ['desktop', 'phone'], modes: ['light', 'dark'], action: (p) => scrollAnswerTo(p, 'result-table') },
  // #649: an answer over two connections, its evidence and its queries, a refusal, and the suite that measures it.
  { name: 'agent-cross-connection', path: '/agent/ch-649', viewports: ['desktop', 'phone'], modes: ['light', 'dark'], respond: crossSourceRespond, action: (p, vp) => (vp === 'phone' ? centreOn(p, 'connections-read') : scrollAnswerTo(p, 'answer-card')) },
  { name: 'agent-cross-connection-evidence', path: '/agent/ch-649', viewports: ['desktop', 'phone'], modes: ['light', 'dark'], respond: crossSourceRespond, action: async (p, vp) => {
    // Open by default from `sm`, collapsed on a phone
    if (vp === 'phone') await p.getByRole('button', { name: /how i read your question/i }).click();
    await p.waitForTimeout(400);
    await p.getByRole('button', { name: /^details/i }).click();
    await p.waitForTimeout(600);
    await p.getByRole('button', { name: /how i read your question/i }).evaluate((el) => el.scrollIntoView({ block: 'start' }));
    await p.waitForTimeout(400);
  } },
  { name: 'agent-cross-connection-queries', path: '/agent/ch-649', viewports: ['desktop', 'phone'], modes: ['light', 'dark'], respond: crossSourceRespond, action: async (p, vp) => {
    await openInsights(p, vp);
    await p.getByTestId('sql-queries-section').evaluate((el) => el.scrollIntoView({ block: 'start' }));
    await centreOn(p, vp === 'phone' ? 'query-joined-on' : 'query-connection');
  } },
  { name: 'agent-connection-refusal', path: '/agent/ch-649-no', viewports: ['desktop', 'phone'], modes: ['light', 'dark'], respond: crossSourceRespond, action: (p) => centreOn(p, 'source-refusal') },
  // #674, #677: an answer over a dataset from a query. The receipt and the Insights panel say that the statement reads
  // a query dataset, never its query; and the refusal when that query can no longer be read.
  { name: 'agent-query-dataset', path: '/agent/ch-677', viewports: ['desktop', 'phone'], modes: ['light', 'dark'], respond: QDF.agent, action: async (p, vp) => {
    // Open by default from `sm`, collapsed on a phone
    if (vp === 'phone') await p.getByRole('button', { name: /how i read your question/i }).click();
    await p.waitForTimeout(400);
    await p.getByRole('button', { name: /^details/i }).click();
    await p.waitForTimeout(600);
    await centreOn(p, 'query-datasets-note');
  } },
  { name: 'agent-query-dataset-queries', path: '/agent/ch-677', viewports: ['desktop', 'phone'], modes: ['light', 'dark'], respond: QDF.agent, action: async (p, vp) => {
    await openInsights(p, vp);
    await p.getByTestId('sql-queries-section').evaluate((el) => el.scrollIntoView({ block: 'start' }));
    await centreOn(p, 'query-datasets-note');
  } },
  { name: 'agent-query-dataset-refusal', path: '/agent/ch-677-no', viewports: ['desktop', 'phone'], modes: ['light', 'dark'], respond: QDF.agent, action: (p) => centreOn(p, 'source-refusal') },
  { name: 'benchmark-suite-two-sources', path: '/admin/settings/benchmarks/suites/knecta-two-sources', viewports: ['desktop', 'phone'], modes: ['light', 'dark'], settle: 1500, respond: crossSourceRespond },
  { name: 'ontology-verified-queries', path: '/ontologies/o-1', viewports: ['desktop', 'phone'], modes: ['light', 'dark'], settle: 1500, action: async (p) => { await p.getByRole('tab', { name: 'Verified queries' }).click(); await p.waitForTimeout(600); } },
  // #648: a model over two connections: the stored one in the list, and the choice when the SQL does not tell.
  { name: 'ontology-verified-queries-sources', path: '/ontologies/o-1?section=verified', viewports: ['desktop', 'phone'], modes: ['dark'], settle: 1500, respond: twoSourcesRespond },
  {
    name: 'verified-query-source-needed', path: '/ontologies/o-1?section=verified', viewports: ['desktop', 'phone'], modes: ['dark'], settle: 1500, respond: twoSourcesRespond,
    mock: (m, p) => (m === 'PATCH' && /\/verified-queries\/vq-1$/.test(p)
      ? { status: 422, json: { code: 'VERIFIED_QUERY_SOURCE_AMBIGUOUS', message: 'Choose the connection', details: { sourceKeys: ['analytics', 'finance'] } } } : undefined),
    action: async (p) => {
      await p.getByRole('button', { name: /^edit net revenue/i }).first().click();
      const dialog = p.getByRole('dialog');
      await dialog.getByRole('button', { name: 'Save' }).click();
      await dialog.getByText(/does not tell which connection/).waitFor();
      await p.waitForTimeout(500);
    },
  },
  {
    name: 'verified-query-source-choice', path: '/ontologies/o-1?section=verified', viewports: ['desktop', 'phone'], modes: ['dark'], settle: 1500, respond: twoSourcesRespond,
    mock: (m, p) => (m === 'PATCH' && /\/verified-queries\/vq-1$/.test(p)
      ? { status: 422, json: { code: 'VERIFIED_QUERY_SOURCE_AMBIGUOUS', message: 'Choose the connection', details: { sourceKeys: ['analytics', 'finance'] } } } : undefined),
    action: async (p) => {
      await p.getByRole('button', { name: /^edit net revenue/i }).first().click();
      const dialog = p.getByRole('dialog');
      await dialog.getByRole('button', { name: 'Save' }).click();
      await dialog.getByText(/does not tell which connection/).waitFor();
      await dialog.getByRole('combobox', { name: /connection/i }).click();
      await p.getByRole('option', { name: /Finance SQL Server/ }).waitFor();
      await p.waitForTimeout(500);
    },
  },
  { name: 'verified-query-dialog', path: '/agent/ch-3', viewports: ['desktop'], modes: ['light', 'dark'], action: async (p) => { await p.getByRole('button', { name: /save as verified query/i }).first().click(); await p.waitForTimeout(500); } },
  // DA4.20 (#353): the SQL queries at the top of the Insights panel, with Copy and Copy all.
  { name: 'agent-insights', path: '/agent/ch-6', settle: 1500, viewports: ['desktop', 'phone'], modes: ['light', 'dark'], action: openInsights },
  { name: 'agent-insights-research', path: '/agent/ch-7', settle: 1500, viewports: ['desktop', 'phone'], modes: ['light', 'dark'], action: async (p) => { await openInsights(p); await p.getByText('Finding 3', { exact: true }).click(); await p.waitForTimeout(500); await p.getByText(/^This step ran on combined results/).scrollIntoViewIfNeeded(); await p.waitForTimeout(400); } },
  // DA4.18: the feedback row on an answer, the "Not right" form and the ontology's Review tab.
  // DA4.16 (#349): Deep research, always available (#540).
  { name: 'agent-research-toggle', path: '/agent/ch-6', settle: 1200, viewports: ['desktop', 'phone'], modes: ['light', 'dark'], action: chooseDeepResearch },
  { name: 'agent-research-running', path: '/agent/ch-8', stream: 'research', settle: 1200, viewports: ['desktop', 'phone'], modes: ['light', 'dark'], action: askResearchQuestion },
  { name: 'agent-research-report', path: '/agent/ch-9', settle: 1500, viewports: ['desktop', 'phone'], modes: ['light', 'dark'], action: (p) => scrollAnswerTo(p, 'research-report-card') },
  { name: 'agent-research-findings', path: '/agent/ch-9', settle: 1500, viewports: ['desktop', 'phone'], modes: ['light', 'dark'], action: (p) => scrollAnswerTo(p, 'report-findings') },
  // DA6.16 (#860): the investigation loop, while it runs and in the report.
  { name: 'agent-research-steps', path: '/agent/ch-8', stream: 'research-steps', settle: 1200, viewports: ['desktop'], modes: ['light', 'dark'], action: askResearchSteps },
  { name: 'agent-research-exploration', path: '/agent/ch-860', settle: 1500, viewports: ['desktop', 'phone', 'w360'], modes: ['light', 'dark'], action: openExploration },
  { name: 'agent-research-queries', path: '/agent/ch-9', settle: 1500, viewports: ['desktop'], modes: ['light', 'dark'], action: viewFindingQueries },
  { name: 'agent-feedback', path: '/agent/ch-2', viewports: ['desktop', 'phone'], modes: ['light', 'dark'], action: scrollToFeedback },
  { name: 'agent-feedback-form', path: '/agent/ch-2', viewports: ['desktop', 'phone'], modes: ['light', 'dark'], action: fillFeedbackForm },
  { name: 'ontology-review', path: '/ontologies/o-2?section=review', viewports: ['desktop', 'phone'], modes: ['light', 'dark'], settle: 1500 },
  // DIAG2.3 (#545): a queue item with a recorded review; the form (its end on the second shot); the list of causes.
  { name: 'ontology-review-recorded', path: '/ontologies/o-2?section=review', viewports: ['desktop', 'phone'], modes: ['dark'], settle: 1500, respond: reviewRespond(answerReview), action: async (p, vp) => { if (vp === 'phone') { await p.getByRole('group', { name: 'Recorded review' }).evaluate((el) => el.scrollIntoView({ block: 'center' })); await p.waitForTimeout(400); } } },
  { name: 'ontology-review-form', path: '/ontologies/o-2?section=review', viewports: ['desktop', 'phone'], modes: ['dark'], settle: 1500, respond: reviewRespond(answerReview), action: (p) => openReviewForm(p) },
  { name: 'ontology-review-form-end', path: '/ontologies/o-2?section=review', viewports: ['desktop', 'phone'], modes: ['dark'], settle: 1500, respond: reviewRespond(answerReview), action: async (p) => { await openReviewForm(p); await p.getByLabel('Keep the AI traces of this answer').evaluate((el) => el.closest('.MuiDialogContent-root').scrollTo({ top: 99999 })); await p.waitForTimeout(400); } },
  { name: 'ontology-review-causes', path: '/ontologies/o-2?section=review', viewports: ['desktop', 'phone'], modes: ['dark'], settle: 1500, respond: reviewRespond(answerReview), action: async (p) => { await openReviewForm(p); await p.getByRole('combobox', { name: /what went wrong/i }).click(); await p.waitForTimeout(500); } },
  // OD.8 (#576, mocks 01 and 04 of docs/ux/mocks/ontology-doctor/): the Doctor tab with findings and in its other
  // states.
  { name: 'ontology-doctor', path: '/ontologies/o-1?section=doctor', viewports: ['desktop', 'phone'], modes: ['light', 'dark'], tall: true, settle: 1200, respond: DOCTOR.diagnosis },
  // OD.9 (#577, mock 02): one finding with its impact and treatment steps: a rename, a removed table with a long list
  // of fields, a table that could not be read, and an address whose finding is gone.
  { name: 'ontology-doctor-finding', path: '/ontologies/o-1?section=doctor&finding=f-1', viewports: ['desktop', 'phone'], modes: ['light', 'dark'], tall: true, settle: 1200, respond: DOCTOR.diagnosis },
  // OD.16 (#584): step 1 of that finding opens the remap dialog on the suggested column.
  { name: 'ontology-doctor-remap', path: '/ontologies/o-1?section=doctor&finding=f-1', viewports: ['desktop', 'phone'], modes: ['dark'], settle: 1200, respond: (m, p) => od16DoctorRespond(m, p) ?? DOCTOR.diagnosis(m, p), action: async (p) => { await p.getByRole('button', { name: 'Review and apply remap' }).click(); await p.getByRole('region', { name: 'Still to edit by hand' }).waitFor(); await p.waitForTimeout(500); } },
  { name: 'ontology-doctor-finding-table', path: '/ontologies/o-1?section=doctor&finding=f-3', viewports: ['desktop', 'phone'], modes: ['dark'], tall: true, settle: 1200, respond: DOCTOR.diagnosis },
  { name: 'ontology-doctor-finding-unreadable', path: '/ontologies/o-1?section=doctor&finding=f-6', viewports: ['desktop', 'phone'], modes: ['dark'], tall: true, settle: 1200, respond: DOCTOR.diagnosis },
  { name: 'ontology-doctor-finding-connection', path: '/ontologies/o-1?section=doctor&finding=f-6', viewports: ['desktop', 'phone'], modes: ['dark'], tall: true, settle: 1200, respond: twoSourcesRespond },
  { name: 'ontology-doctor-finding-missing', path: '/ontologies/o-1?section=doctor&finding=f-99', viewports: ['desktop', 'phone'], modes: ['dark'], settle: 1200, respond: DOCTOR.diagnosis, mock: (m, p) => (/\/findings\/f-99$/.test(p) ? { status: 404, json: { message: 'Finding not found' } } : undefined) },
  // OD.12 (#580): the export menu of the diagnosis, and the Export section with its sample open.
  { name: 'ontology-doctor-export-menu', path: '/ontologies/o-1?section=doctor', viewports: ['desktop', 'phone'], modes: ['dark'], settle: 1200, respond: DOCTOR.diagnosis, action: async (p) => { const b = p.getByRole('button', { name: 'Export report' }); await b.evaluate((el) => el.scrollIntoView({ block: 'center' })); await b.click(); await p.waitForTimeout(400); } },
  { name: 'ontology-doctor-export', path: '/ontologies/o-1?section=doctor&view=export', viewports: ['desktop', 'phone'], modes: ['light', 'dark'], tall: true, settle: 1200, respond: DOCTOR.diagnosis, action: async (p) => { await p.getByRole('button', { name: 'Sample of the JSON' }).click(); await p.waitForTimeout(400); } },
  // #675, #677: the findings about datasets from a query: a table its query reads is gone (with the connection), the
  // query no longer runs, and its primary key repeats; each with its treatment.
  { name: 'ontology-doctor-query-datasets', path: '/ontologies/o-1?section=doctor', viewports: ['desktop', 'phone'], modes: ['light', 'dark'], tall: true, settle: 1200, respond: QDF.doctor },
  ...[['table-removed', 'q-1'], ['dry-run-failed', 'q-2'], ['key-not-unique', 'q-3']].map(([name, id]) => ({
    name: `ontology-doctor-query-dataset-${name}`, path: `/ontologies/o-1?section=doctor&finding=${id}`, viewports: ['desktop', 'phone'], modes: ['light', 'dark'], tall: true, settle: 1200, respond: QDF.doctor,
  })),
  // #676, #677: a query over two connections that could not be checked for the type of a column, with what to do about the column
  { name: 'ontology-doctor-query-dataset-input-type', path: '/ontologies/o-1?section=doctor&finding=q-4', viewports: ['desktop', 'phone'], modes: ['light', 'dark'], tall: true, settle: 1200, respond: QDF.doctorInput },
  { name: 'ontology-doctor-healthy', path: '/ontologies/o-1?section=doctor', viewports: ['desktop', 'phone'], modes: ['light', 'dark'], tall: true, settle: 1200, respond: DOCTOR.healthy },
  { name: 'ontology-doctor-partial', path: '/ontologies/o-1?section=doctor', viewports: ['desktop', 'phone'], modes: ['dark'], tall: true, settle: 1200, respond: DOCTOR.partial },
  { name: 'ontology-doctor-first-run', path: '/ontologies/o-1?section=doctor', viewports: ['desktop', 'phone'], modes: ['dark'], settle: 1200, respond: DOCTOR.respondNever },
  { name: 'ontology-doctor-running', path: '/ontologies/o-1?section=doctor', viewports: ['desktop', 'phone'], modes: ['light', 'dark'], tall: true, settle: 1200, respond: DOCTOR.running },
  // OD.10 (#578): the full examination under way, and the question before it starts.
  { name: 'ontology-doctor-running-full', path: '/ontologies/o-1?section=doctor', viewports: ['desktop', 'phone'], modes: ['light', 'dark'], tall: true, settle: 1200, respond: DOCTOR.runningFull },
  { name: 'ontology-doctor-connection-lost', path: '/ontologies/o-1?section=doctor', viewports: ['desktop', 'phone'], modes: ['light', 'dark'], tall: true, settle: 1200, ...connectionLost(/\/ontologies\/o-1\/doctor$/, { respond: DOCTOR.runningFull }) },
  // #824: the question before a check-up is stopped, the header of another tab while one runs, and the step one failed at.
  { name: 'ontology-doctor-stop-confirm', path: '/ontologies/o-1?section=doctor', viewports: ['desktop', 'phone'], modes: ['dark'], settle: 1200, respond: DOCTOR.runningFull, action: async (p) => { await p.getByRole('button', { name: 'Stop the check-up' }).click(); await p.getByRole('dialog').waitFor(); await p.waitForTimeout(500); } },
  { name: 'ontology-doctor-running-header', path: '/ontologies/o-1?section=verified', viewports: ['desktop', 'phone'], modes: ['light', 'dark'], settle: 1200, respond: DOCTOR.runningFull },
  { name: 'ontology-doctor-run-failed', path: '/ontologies/o-1?section=doctor&run=dr-failed', viewports: ['desktop', 'phone'], modes: ['light', 'dark'], tall: true, settle: 1200, respond: DOCTOR.diagnosis },
  { name: 'ontology-doctor-run-cancelled', path: '/ontologies/o-1?section=doctor&run=dr-h7', viewports: ['desktop', 'phone'], modes: ['light', 'dark'], tall: true, settle: 1200, respond: DOCTOR.diagnosis },
  { name: 'ontology-doctor-full-confirm', path: '/ontologies/o-1?section=doctor', viewports: ['desktop', 'phone'], modes: ['dark'], settle: 1200, respond: DOCTOR.diagnosis, action: async (p) => { await p.getByRole('button', { name: 'Full examination' }).click(); await p.getByRole('dialog').waitFor(); await p.waitForTimeout(500); } },
  { name: 'ontology-doctor-failed', path: '/ontologies/o-1?section=doctor', viewports: ['desktop', 'phone'], modes: ['light', 'dark'], settle: 1200, respond: DOCTOR.failed },
  // OD.11 (#579, mock 3): the check-ups kept, one of them opened, and acknowledged findings.
  // #1176: the history of the business ontology (mock 07): the list, a deleted concept, an edited one, what restoring brings back, and after it
  historyShot('ontology-history'),
  historyShot('ontology-history-deleted', { path: '/ontologies/o-1?section=history&version=112' }),
  historyShot('ontology-history-changed', { path: '/ontologies/o-1?section=history&version=109', tall: false }),
  historyShot('ontology-history-restore', { path: '/ontologies/o-1?section=history&version=112', action: openConceptRestore }),
  historyShot('ontology-history-restored', { path: '/ontologies/o-1?section=history&version=112', action: async (p) => { await openConceptRestore(p); await p.getByRole('button', { name: 'Restore as version 113' }).click(); await p.getByRole('region', { name: 'Restored' }).waitFor(); await p.waitForTimeout(500); } }),
  historyShot('ontology-history-version', { path: '/ontologies/o-1/history/109' }),
  historyShot('ontology-history-concept', { path: '/ontologies/o-1/history/elements/l-tier' }),
  { name: 'ontology-doctor-history', path: '/ontologies/o-1?section=doctor&view=history', viewports: ['desktop', 'phone'], modes: ['light', 'dark'], tall: true, settle: 1200, respond: DOCTOR.diagnosis },
  { name: 'ontology-doctor-past-run', path: '/ontologies/o-1?section=doctor&run=dr-past', viewports: ['desktop', 'phone'], modes: ['light', 'dark'], tall: true, settle: 1200, respond: DOCTOR.diagnosis },
  { name: 'ontology-doctor-acknowledged', path: '/ontologies/o-1?section=doctor', viewports: ['desktop', 'phone'], modes: ['light', 'dark'], tall: true, settle: 1200, respond: DOCTOR.acknowledged, action: async (p) => { await p.getByRole('button', { name: /^Acknowledged/ }).click(); await p.waitForTimeout(500); } },
  { name: 'ontology-doctor-acknowledge', path: '/ontologies/o-1?section=doctor&finding=f-1', viewports: ['desktop', 'phone'], modes: ['light', 'dark'], settle: 1200, respond: DOCTOR.diagnosis, action: async (p) => { await p.getByRole('button', { name: 'Acknowledge and snooze' }).click(); await p.waitForTimeout(500); } },
  { name: 'ontology-doctor-finding-acknowledged', path: '/ontologies/o-1?section=doctor&finding=f-2', viewports: ['desktop', 'phone'], modes: ['dark'], tall: true, settle: 1200, respond: DOCTOR.acknowledged },
  { name: 'ontology-doctor-disabled', path: '/ontologies/o-1?section=doctor', viewports: ['desktop'], modes: ['dark'], settle: 1200, respond: DOCTOR.disabled },
  // OD.13 (#581, mock 03): the schedule in a time zone behind UTC; read-only for a reader; the Doctor switched off.
  { name: 'ontology-doctor-schedule', path: '/ontologies/o-1?section=doctor&view=schedule', viewports: ['desktop', 'phone'], modes: ['light', 'dark'], tall: true, settle: 1200, timezoneId: 'America/Mexico_City', respond: DOCTOR.diagnosis },
  {
    name: 'ontology-doctor-schedule-readonly', path: '/ontologies/o-1?section=doctor&view=schedule', viewports: ['desktop', 'phone'], modes: ['dark'], tall: true, settle: 1200, timezoneId: 'America/Mexico_City',
    respond: (m, p) => (/\/auth\/me$/.test(p) ? { ...me, id: 'u-8', email: 'lucia.fernandez@example.com', displayName: 'Lucía Fernández', roles: [{ name: 'viewer' }], permissions: ['ontologies:read', 'user_settings:read'], isSuperAdmin: false } : DOCTOR.disabled(m, p)),
  },
  { name: 'agent-streaming', path: '/agent/ch-1', viewports: ['w360', 'phone', 'tablet', 'w900', 'w1024', 'desktop'], modes: ['light', 'dark'], action: askStreamingQuestion },
  // DA5.2 (#472): the activity line while the agent works, its log open, a slow model call
  // with Stop, the summary after the answer, and a Deep research run on the same line.
  { name: 'agent-activity-line', path: '/agent/ch-1', stream: 'activity', viewports: ['desktop', 'phone'], modes: ['light', 'dark'], action: askForActivity('14 lines so far') },
  { name: 'agent-activity-log', path: '/agent/ch-1', stream: 'activity', viewports: ['desktop', 'phone'], modes: ['light', 'dark'], action: askForActivity('14 lines so far', { open: true }) },
  { name: 'agent-activity-slow', path: '/agent/ch-1', stream: 'activity-slow', viewports: ['desktop', 'phone'], modes: ['light', 'dark'], action: askForActivity('attempt 2 of 2', { open: true }) },
  { name: 'agent-activity-done', path: '/agent/ch-1', stream: 'activity-done', viewports: ['desktop', 'phone'], modes: ['light', 'dark'], action: askForActivity('Answered in') },
  { name: 'agent-activity-research', path: '/agent/ch-8', stream: 'research-activity', settle: 1200, viewports: ['desktop', 'phone'], modes: ['light', 'dark'], action: askResearchActivity },
  // #817: an answer whose stream dropped, and one that was being written when its chat was opened.
  { name: 'agent-connection-lost', path: '/agent/ch-8', stream: 'research-dropped', settle: 1200, viewports: ['desktop', 'phone'], modes: ['light', 'dark'], ...ANSWER_CONNECTION_LOST },
  { name: 'agent-answer-in-progress', path: '/agent/ch-8', settle: 1200, viewports: ['desktop', 'phone'], modes: ['light', 'dark'], respond: (method, path) => (method === 'GET' && /\/chats\/ch-8$/.test(path) ? answerBeingWritten : undefined), action: showStoredActivity },
  { name: 'agent-answer-stopped', path: '/agent/ch-8', settle: 1200, viewports: ['desktop', 'phone'], modes: ['light', 'dark'], respond: (method, path) => (method === 'GET' && /\/chats\/ch-8$/.test(path) ? answerStopped : undefined) },
  // DA4.23 (#357): the answered message with its folded progress feed, and a result table that scrolls in its own box.
  { name: 'agent-answered', path: '/agent/ch-1', stream: 'done', viewports: ['w360', 'phone', 'tablet', 'desktop'], modes: ['light', 'dark'], action: askAndWaitForAnswer },
  // The Insights panel as a full-height sheet on a phone.
  { name: 'agent-insights-sheet', path: '/agent/ch-6', settle: 1500, viewports: ['w360'], modes: ['light', 'dark'], action: openInsights },
  { name: 'data-imports', path: '/data-imports', viewports: ['desktop', 'phone'], modes: ['light', 'dark'] },
  // An import as a background job (#823, mock 05): first import, again over its old tables, and how it ends short.
  { name: 'data-import-running', path: '/data-imports/i-2', viewports: ['desktop', 'phone'], modes: ['light', 'dark'], tall: true },
  { name: 'data-import-running-again', path: '/data-imports/i-2', viewports: ['desktop', 'phone'], modes: ['light', 'dark'], tall: true, respond: importRespond({ liveRun: IMPORT_RUNS.running, outputTables: [sheetTable('north_field', 48_210), sheetTable('south_field', 39_874)], totalRowCount: 88_084, totalSizeBytes: 12_200_000 }) },
  { name: 'data-import-partial', path: '/data-imports/i-2', viewports: ['desktop', 'phone'], modes: ['light', 'dark'], tall: true, respond: importRespond({ status: 'partial', liveRun: null, outputTables: SHEETS.slice(0, 5), totalRowCount: SHEETS.slice(0, 5).reduce((n, t) => n + t.rowCount, 0), totalSizeBytes: 30_500_000 }, IMPORT_RUNS.partial) },
  { name: 'data-import-failed', path: '/data-imports/i-2', viewports: ['desktop', 'phone'], modes: ['light', 'dark'], tall: true, respond: importRespond({ status: 'failed', liveRun: null, errorMessage: IMPORT_RUNS.failed.errorMessage }, IMPORT_RUNS.failed) },
  { name: 'data-import-connection-lost', path: '/data-imports/i-2', viewports: ['desktop', 'phone'], modes: ['light', 'dark'], tall: true, ...connectionLost(/\/data-imports\/runs\/ir-1$/) },
  // Cancelled, and done, while its page followed it.
  { name: 'data-import-cancelled', path: '/data-imports/i-2', viewports: ['desktop', 'phone'], modes: ['light', 'dark'], tall: true, ...importEnds(IMPORT_RUNS.cancelled, { status: 'pending' }, 'The import was cancelled') },
  { name: 'data-import-done', path: '/data-imports/i-2', viewports: ['desktop', 'phone'], modes: ['light', 'dark'], tall: true, ...importEnds(IMPORT_RUNS.done, { status: 'ready', connectionId: 'c-2', connection: imports[0].connection, outputTables: SHEETS, totalRowCount: SHEETS.reduce((n, t) => n + t.rowCount, 0), totalSizeBytes: 42_700_000 }, 'The import is complete') },
  { name: 'settings-hub', path: '/settings', viewports: ['desktop', 'phone'], modes: ['light', 'dark'] },
  // Time zone of the profile (#1153): none saved with a search typed, and a saved one.
  {
    name: 'settings-profile', path: '/settings/profile', viewports: ['desktop', 'phone'], modes: ['light', 'dark'], tall: true, timezoneId: 'America/Mexico_City',
    action: async (p) => { await p.getByRole('combobox', { name: 'Search a city or a zone' }).fill('mex'); await p.waitForTimeout(400); },
  },
  {
    name: 'settings-profile-saved', path: '/settings/profile', viewports: ['desktop', 'phone'], modes: ['light', 'dark'], tall: true, timezoneId: 'America/Mexico_City',
    respond: (method, path) => (method === 'GET' && /\/user-settings$/.test(path) ? { ...userSettings, timeZone: 'America/Bogota' } : undefined),
  },
  { name: 'settings-appearance', path: '/settings/appearance', viewports: ['desktop', 'phone'], modes: ['light', 'dark'] },
  { name: 'admin-hub', path: '/admin/settings', viewports: ['desktop', 'phone'], modes: ['light', 'dark'], tall: true },
  { name: 'admin-users', path: '/admin/settings/users', viewports: ['desktop', 'phone'], modes: ['light', 'dark'] },
  // Time zones (#1162): the exact local and UTC time of a time in a list, on hover.
  {
    name: 'list-time-tooltip', path: '/admin/settings/users', viewports: ['desktop'], modes: ['light', 'dark'], timezoneId: 'America/Bogota',
    respond: (method, path) => (method === 'GET' && /\/auth\/me$/.test(path) ? { ...me, timeZone: 'America/Bogota' } : undefined),
    action: async (p) => { await p.locator('tbody time').nth(1).hover(); await p.getByRole('tooltip').waitFor(); await p.waitForTimeout(500); },
  },
  // Email and password sign-in (epic #381, issue #391; mocks 05 to 10).
  { name: 'settings-security', path: '/settings/security', viewports: ['desktop', 'phone'], modes: ['light', 'dark'], tall: true },
  { name: 'settings-change-password', path: '/settings/security', viewports: ['desktop', 'phone'], modes: ['light', 'dark'], action: async (p) => { await p.getByRole('button', { name: 'Change password' }).click(); await p.waitForTimeout(400); await p.getByLabel('Current password', { exact: true }).fill('old-password-1'); await p.getByLabel('New password', { exact: true }).fill('harbor-Violet-77-compass'); await p.getByLabel('Confirm new password', { exact: true }).fill('harbor-Violet-77-compass'); await p.waitForTimeout(300); } },
  { name: 'admin-add-user-sso', path: '/admin/settings/users', viewports: ['desktop', 'phone'], modes: ['light', 'dark'], action: async (p) => { await p.getByRole('button', { name: 'Add user' }).click(); await p.waitForTimeout(400); await p.getByLabel('Email', { exact: true }).fill('lucas.herrera@example.com'); await p.waitForTimeout(200); } },
  { name: 'admin-add-user-password', path: '/admin/settings/users', viewports: ['desktop', 'phone'], modes: ['light', 'dark'], action: async (p) => { await p.getByRole('button', { name: 'Add user' }).click(); await p.waitForTimeout(400); await p.getByRole('button', { name: 'Email and password' }).click(); await p.getByLabel('Email', { exact: true }).fill('ana.jimenez@example.com'); await p.getByRole('button', { name: 'Generate' }).click(); await p.waitForTimeout(400); } },
  { name: 'admin-set-password', path: '/admin/settings/users', viewports: ['desktop', 'phone'], modes: ['light', 'dark'], action: async (p) => { await p.getByRole('button', { name: 'Actions for paola.vargas@example.com' }).click(); await p.waitForTimeout(300); await p.getByRole('menuitem', { name: 'Set a new password' }).click(); await p.waitForTimeout(400); await p.getByRole('button', { name: 'Generate' }).click(); await p.waitForTimeout(400); } },
  // The cap of one person (#995, mock 04 of docs/ux/mocks/ai-usage).
  { name: 'admin-users-token-cap', path: '/admin/settings/users', viewports: ['desktop', 'phone'], modes: ['dark'], action: async (p) => { await p.getByRole('button', { name: 'Actions for paola.vargas@example.com' }).click(); await p.waitForTimeout(300); await p.getByRole('menuitem', { name: 'Set daily token cap' }).click(); await p.getByText(/^Used today/).waitFor(); await p.waitForTimeout(400); } },
  { name: 'admin-authentication', path: '/admin/settings/authentication', viewports: ['desktop', 'phone'], modes: ['light', 'dark'], tall: true },
  // #477: another administrator sees the switch read-only; the first administrator is asked before turning it off.
  {
    name: 'admin-authentication-readonly', path: '/admin/settings/authentication', viewports: ['desktop', 'phone'], modes: ['light', 'dark'],
    respond: (m, p) => {
      if (m !== 'GET') return undefined;
      if (/\/auth\/me$/.test(p)) return { ...me, id: 'u-8', email: 'lucia.fernandez@example.com', displayName: 'Lucía Fernández', isSuperAdmin: false };
      if (/\/admin\/auth-status$/.test(p)) return { ...AUTH_STATUS, methods: { ...AUTH_STATUS.methods, password: { ...AUTH_STATUS.methods.password, canSwitch: false } } };
      return undefined;
    },
  },
  { name: 'admin-authentication-turn-off', path: '/admin/settings/authentication', viewports: ['desktop', 'phone'], modes: ['light', 'dark'], action: async (p) => { await p.getByRole('switch', { name: 'Allow email and password sign-in' }).click(); await p.waitForTimeout(500); } },
  // MDL.5 (#1391): the providers with their models; mocks 01 to 04 and 16 of docs/ux/mocks/model-selection.
  { name: 'admin-llm-providers', path: '/admin/settings/llm-providers', viewports: ['desktop', 'phone'], modes: ['light', 'dark'], tall: true },
  // #1562, #1563: the way back to Chat Completions, one switch for each of the two provider types that is saved.
  { name: 'admin-llm-openai-api', path: '/admin/settings/llm-providers', viewports: ['desktop', 'phone'], modes: ['light', 'dark'], tall: true, respond: (m, p) => (m === 'GET' && /\/llm\/providers(\?|$)/.test(p) ? { providers: [{ ...adminLlmProviders[1], type: 'openai', name: 'OpenAI', lastTestChecks: allChecksPassed }, adminLlmProviders[1]] } : undefined), action: async (p) => { await p.getByRole('switch', { name: 'Use the Responses API for Azure OpenAI' }).waitFor(); } },
  // DA6.5 (#849): the three checks of a provider's last test, opened from its card.
  { name: 'admin-llm-provider-checks', path: '/admin/settings/llm-providers', viewports: ['desktop', 'phone'], modes: ['light', 'dark'], action: async (p) => { await p.getByRole('button', { name: /^Last test of Azure/ }).click(); await p.waitForTimeout(500); } },
  { name: 'admin-llm-provider-add', path: '/admin/settings/llm-providers', viewports: ['desktop', 'phone'], modes: ['light', 'dark'], dialog: true, respond: llmAdminReplies, action: async (p) => { await fillOwnServer(p); await p.getByLabel(/^API key/).fill('sample-key-of-the-server'); await p.getByRole('button', { name: 'Test', exact: true }).click(); await p.getByText(/^Test passed/).waitFor(); await p.waitForTimeout(400); } },
  { name: 'admin-llm-provider-advanced', path: '/admin/settings/llm-providers', viewports: ['desktop', 'phone'], modes: ['light', 'dark'], dialog: true, respond: llmAdminReplies, action: async (p) => { await fillOwnServer(p); await p.getByRole('button', { name: /Advanced settings/ }).click(); await p.waitForTimeout(400); await p.getByRole('button', { name: 'Add header' }).click(); await p.getByLabel('Header name').fill('X-Team'); await p.getByLabel('Value', { exact: true }).fill('analytics'); await p.getByLabel('Header name').scrollIntoViewIfNeeded(); await p.waitForTimeout(300); } },
  { name: 'admin-llm-model-add', path: '/admin/settings/llm-providers', viewports: ['desktop', 'phone'], modes: ['light', 'dark'], dialog: true, respond: llmAdminReplies, action: async (p) => { await fillModel(p); await passModelTest(p); } },
  { name: 'admin-llm-model-advanced', path: '/admin/settings/llm-providers', viewports: ['desktop', 'phone'], modes: ['dark'], dialog: true, respond: llmAdminReplies, action: async (p) => { await fillModel(p); await p.getByRole('button', { name: /Advanced settings/ }).click(); await p.waitForTimeout(400); await p.getByLabel('Context window').fill('131072'); await p.getByLabel('Input price', { exact: true }).fill('0.2'); await p.getByLabel('Output price').fill('0.6'); await p.getByLabel('Cached input price').scrollIntoViewIfNeeded(); await p.waitForTimeout(400); } },
  { name: 'admin-llm-model-proposal', path: '/admin/settings/llm-providers', viewports: ['desktop', 'phone'], modes: ['dark'], dialog: true, respond: (m, p) => (m === 'POST' && /\/models\/test$/.test(p) ? { success: true, message: 'Connection successful', checks: { ...allChecksPassed, structuredOutput: { status: 'failed', message: 'HTTP 400. The server did not accept the request. It works with "tool": choose that for structured replies.' } }, structuredOutputProposal: 'tool' } : undefined), action: async (p) => { await fillModel(p); await p.getByRole('button', { name: 'Test', exact: true }).click(); await p.getByRole('button', { name: /^Use Tool call/ }).waitFor(); await p.waitForTimeout(500); } },
  { name: 'admin-llm-model-steps', path: '/admin/settings/llm-providers', viewports: ['desktop', 'phone'], modes: ['light', 'dark'], dialog: true, respond: llmAdminReplies, action: async (p) => { await fillModel(p); await p.getByRole('button', { name: /Step settings/ }).click(); await p.waitForTimeout(400); await p.getByRole('combobox', { name: 'Planner model' }).click(); await p.getByRole('option', { name: 'House large' }).click(); await p.waitForTimeout(400); } },
  { name: 'admin-llm-model-steps-fine', path: '/admin/settings/llm-providers', viewports: ['desktop', 'phone'], modes: ['light', 'dark'], dialog: true, respond: (m, p) => (m === 'GET' && /\/llm\/providers$/.test(p) ? { providers: [adminLlmProviders[0]] } : undefined), action: async (p) => { await p.getByRole('button', { name: 'Edit Claude Sonnet' }).click(); await p.getByRole('button', { name: /Step settings/ }).click(); await p.waitForTimeout(400); await p.getByLabel('Set effort and temperature too').click(); await p.waitForTimeout(400); } },
  { name: 'admin-llm-model-default', path: '/admin/settings/llm-providers', viewports: ['desktop', 'phone'], modes: ['light', 'dark'], action: async (p) => { await p.getByRole('button', { name: 'Make Claude Opus the default' }).click(); await p.waitForTimeout(500); } },
  // Who can use a model (#1392): the Share dialog of the access screens. Mock 05-model-access.png.
  { name: 'admin-llm-model-access', path: '/admin/settings/llm-providers', viewports: ['desktop', 'phone'], modes: ['dark'], dialog: true, respond: modelAccess, action: async (p) => { await p.getByRole('button', { name: 'Who can use Claude Opus', exact: true }).click(); await p.getByText('Everyone else').waitFor(); await p.mouse.move(2, 2); await p.waitForTimeout(500); } },
  { name: 'admin-llm-model-refused', path: '/admin/settings/llm-providers', viewports: ['desktop', 'phone'], modes: ['light', 'dark'], mock: (m, p) => (m === 'PATCH' && /\/models\/lm-6$/.test(p) ? { status: 409, json: { statusCode: 409, code: 'MODEL_NOT_TESTED', message: 'Not tested' } } : undefined), action: async (p) => { await p.getByLabel('House small enabled').click(); await p.getByText(/must pass its test first/).waitFor(); await p.getByText(/must pass its test first/).evaluate((el) => el.scrollIntoView({ block: 'center' })); await p.waitForTimeout(400); } },
  // One picture of the dialog per hosted provider (#1571, docs/guides/AI-PROVIDERS.md).
  { name: 'admin-llm-provider-openai', path: '/admin/settings/llm-providers', viewports: ['desktop'], modes: ['dark'], sizes: { desktop: { width: 1280, height: 900 } }, action: async (p) => { await addProvider(p, 'OpenAI', [[/^API key/, 'sk-sample-not-a-real-key'], [/^Model for semantic models/, 'gpt-6.1-terra']]); } },
  { name: 'admin-llm-provider-anthropic', path: '/admin/settings/llm-providers', viewports: ['desktop'], modes: ['dark'], sizes: { desktop: { width: 1280, height: 900 } }, respond: providerTestPassed, action: async (p) => { await addProvider(p, 'Anthropic', [[/^Name/, 'Claude'], [/^API key/, 'sk-ant-sample-not-a-real-key'], [/^Model for semantic models/, 'claude-sonnet-5-6']]); await p.getByRole('button', { name: 'Test', exact: true }).click(); await p.getByText(/^Test passed/).waitFor(); await p.mouse.move(2, 2); await p.waitForTimeout(500); } },
  { name: 'admin-llm-provider-azure', path: '/admin/settings/llm-providers', viewports: ['desktop'], modes: ['dark'], sizes: { desktop: { width: 1280, height: 1000 } }, action: async (p) => { await addProvider(p, 'Azure OpenAI', [[/^API key/, 'sample-azure-key-not-real'], [/^Endpoint URL/, 'https://sample.openai.azure.com'], [/^Deployment name/, 'gpt-main'], [/^API version/, '2024-02-01'], [/^Model behind the deployment/, 'gpt-4o']]); } },
  // Deep research card and the research phases in Agent configuration (DRD.1, #447).
  { name: 'admin-semantic-models', path: '/admin/settings/semantic-models', viewports: ['desktop', 'phone'], modes: ['light', 'dark'], tall: true },
  {
    name: 'admin-ontology-doctor', path: '/admin/settings/ontology-doctor', viewports: ['desktop', 'phone'], modes: ['light', 'dark'], tall: true, settle: 1200, timezoneId: 'America/Mexico_City',
    respond: (method, path) => (/\/auth\/me$/.test(path) ? { ...me, timeZone: 'America/Mexico_City' } : undefined),
  },
  { name: 'admin-deep-research', path: '/admin/settings/deep-research', viewports: ['desktop', 'phone'], modes: ['light', 'dark'], tall: true },
  { name: 'admin-web-search', path: '/admin/settings/web-search', viewports: ['desktop', 'phone'], modes: ['light', 'dark'], tall: true },
  // DA5.2 (#472): the Live activity section of the Agent configuration page.
  { name: 'admin-agents-live-activity', path: '/admin/settings/agents', viewports: ['desktop', 'phone'], modes: ['light', 'dark'], settle: 1200, action: async (p) => { await p.getByRole('heading', { name: 'Live activity' }).evaluate((el) => { el.style.scrollMarginTop = '88px'; el.scrollIntoView({ block: 'start' }); }); await p.waitForTimeout(400); } },
  // BF.6 (#1233): the three modes for attributes without data, as stored, and "Answer the rest" chosen with its warning
  ...['', '-on'].map((state) => ({ name: `admin-agents-partial-answer${state}`, path: '/admin/settings/agents', viewports: ['desktop', 'phone'], modes: ['light', 'dark'], settle: 1200, action: async (p) => { if (state) await p.getByRole('radio', { name: 'Answer the rest (not measured)' }).check(); await p.getByRole('heading', { name: 'Attributes without data' }).evaluate((el) => { el.style.scrollMarginTop = '88px'; el.scrollIntoView({ block: 'start' }); }); await p.waitForTimeout(400); } })),
  // #1391: the Data Agent part says where its models are chosen
  { name: 'admin-agents-models', path: '/admin/settings/agents', viewports: ['desktop', 'phone'], modes: ['light', 'dark'], settle: 1200, action: async (p) => { await p.getByRole('heading', { name: 'Data Agent Configuration' }).evaluate((el) => { el.style.scrollMarginTop = '88px'; el.scrollIntoView({ block: 'start' }); }); await p.waitForTimeout(400); } },
  { name: 'admin-agents-research-phases', path: '/admin/settings/agents', viewports: ['desktop', 'phone'], modes: ['light', 'dark'], settle: 1200, action: async (p) => { const phases = p.getByRole('button', { name: /Advanced: per phase/ }).first(); await phases.click(); await p.waitForTimeout(500); await p.getByText('Research investigation', { exact: true }).first().evaluate((el) => el.scrollIntoView({ block: 'center' })); await p.waitForTimeout(300); } },
  { name: 'oauth-consent', path: '/oauth/consent?request=req-demo', viewports: ['desktop', 'phone'], modes: ['light', 'dark'] },
  // #1394: the person's own default model.
  { name: 'settings-ai-model', path: '/settings/ai-model', viewports: ['desktop', 'phone'], modes: ['light', 'dark'], settle: 1200 },
  // A person's own AI usage, near their daily cap (#997, mock 06 of docs/ux/mocks/ai-usage).
  { name: 'settings-ai-usage', path: '/settings/ai-usage', viewports: ['desktop', 'phone'], modes: ['light', 'dark'], settle: 1200, tall: true, respond: AI_USAGE.respondMine(1_620_000, 2_000_000) },
  { name: 'settings-connected-apps', path: '/settings/connected-apps', viewports: ['desktop', 'phone'], modes: ['light', 'dark'] },
  { name: 'admin-ai-clients', path: '/admin/settings/ai-clients', viewports: ['desktop', 'phone'], modes: ['light', 'dark'], fullPage: true },
  // AIU.9 (#996): Administration > AI usage, its export menu and the page of one person.
  { name: 'admin-ai-usage', path: '/admin/settings/ai-usage', viewports: ['desktop', 'phone'], modes: ['light', 'dark'], settle: 1200, tall: true },
  { name: 'admin-ai-usage-export', path: '/admin/settings/ai-usage', viewports: ['desktop', 'phone'], modes: ['dark'], settle: 1200, action: async (p) => { const more = p.getByRole('button', { name: 'More', exact: true }); if (await more.isVisible()) { await more.click(); await p.getByRole('menuitem', { name: 'Export' }).click(); } else { await p.getByRole('button', { name: 'Export' }).click(); } await p.getByRole('menuitemradio', { name: /^Daily totals per person/ }).waitFor(); await p.waitForTimeout(400); } },
  { name: 'admin-ai-usage-person', path: '/admin/settings/ai-usage/users/u-6', viewports: ['desktop', 'phone'], modes: ['light', 'dark'], settle: 1200, tall: true },
  // Token budgets (#995, mock 05 of docs/ux/mocks/ai-usage).
  { name: 'admin-token-budgets', path: '/admin/settings/token-budgets', viewports: ['desktop', 'phone'], modes: ['light', 'dark'], tall: true },
  // ANS.5 (#976): Administration > Answers: the list, "To verify", no ontology chosen, and the Download menu.
  { name: 'admin-answers', path: '/admin/settings/answers?ontology=o-1', viewports: ['desktop', 'phone'], modes: ['dark'], settle: 1200, tall: true },
  { name: 'admin-answers-to-verify', path: '/admin/settings/answers?ontology=o-1&outcome=answer&rating=up&verified=no&savable=yes', viewports: ['desktop', 'phone'], modes: ['dark'], settle: 1200, tall: true },
  { name: 'admin-answers-empty', path: '/admin/settings/answers', viewports: ['desktop', 'phone'], modes: ['dark'] },
  { name: 'admin-answers-download', path: '/admin/settings/answers?ontology=o-1', viewports: ['desktop', 'phone'], modes: ['dark'], settle: 1200, action: async (p) => { await p.getByRole('button', { name: 'Download' }).click(); await p.waitForTimeout(400); } },
  // ANS.8 (#979): the Insights tab.
  { name: 'admin-answers-insights', path: '/admin/settings/answers?ontology=o-1&tab=insights', viewports: ['desktop', 'phone'], modes: ['dark'], settle: 1500, tall: true },
  // ANS.6 (#977): one answer, with "Save as verified query" and its warning, and after it was saved.
  // QU.7 (#1058): the Questions tab, and Fields with "Never used".
  { name: 'admin-answers-questions', path: '/admin/settings/answers?ontology=o-1&tab=questions', viewports: ['desktop', 'phone'], modes: ['dark'], settle: 1500, tall: true },
  { name: 'admin-answers-questions-unused', path: '/admin/settings/answers?ontology=o-1&tab=questions&kind=field&used=no', viewports: ['desktop', 'phone'], modes: ['dark'], settle: 1500, tall: true },
  // QU.8 (#1059): the first block of the same tab, with the dismissed list open.
  { name: 'admin-answers-suggestions', path: '/admin/settings/answers?ontology=o-1&tab=questions', viewports: ['desktop', 'phone'], modes: ['dark'], settle: 1500, tall: true, maxHeight: { desktop: 1390, phone: 2420 }, action: async (p) => { await p.getByRole('button', { name: 'Dismissed (1)' }).click(); await p.getByRole('list', { name: 'Dismissed suggestions' }).waitFor(); await p.mouse.move(0, 0); await p.evaluate(() => window.scrollTo(0, 0)); await p.waitForTimeout(400); } },
  { name: 'admin-answer', path: '/admin/settings/answers/o-1/am-1', viewports: ['desktop', 'phone'], modes: ['dark'], settle: 1500, tall: true },
  { name: 'admin-answer-saved', path: '/admin/settings/answers/o-1/am-1-saved', viewports: ['desktop', 'phone'], modes: ['dark'], settle: 1500, tall: true },
  // ANS.9 (#980): the Settings tab, the question before a shorter history, and the other tabs while Answers is off.
  // Since QU.8 (#1059) with a rebuild of the question usage that runs.
  { name: 'admin-answers-settings', path: '/admin/settings/answers?tab=settings&ontology=o-1', viewports: ['desktop', 'phone'], modes: ['dark'], settle: 1200, tall: true, respond: (method, path) => (/\/answers\/usage\/rebuild\//.test(path) ? runningUsageRebuild() : undefined) },
  { name: 'admin-answers-shorten', path: '/admin/settings/answers?tab=settings', viewports: ['desktop', 'phone'], modes: ['dark'], action: async (p) => { await p.getByRole('button', { name: '30 days' }).click(); await p.getByRole('button', { name: 'Save changes' }).click(); await p.getByRole('dialog').waitFor(); await p.waitForTimeout(400); } },
  { name: 'admin-answers-off', path: '/admin/settings/answers?ontology=o-1', viewports: ['desktop', 'phone'], modes: ['dark'], diagnostics: false },
  // ANS.9: feedback switched off: no buttons, and the rating given before stays as text.
  { name: 'agent-feedback-off', path: '/agent/ch-2', viewports: ['desktop', 'phone'], modes: ['dark'], feedback: false, respond: (method, path) => (method === 'GET' && /\/chats\/ch-2$/.test(path) ? { ...feedbackChatDetail, messages: feedbackChatDetail.messages.map((m) => (m.role === 'assistant' ? { ...m, feedback: { rating: 'down', reason: 'wrong_number', reviewRequested: true } } : m)) } : undefined), action: async (p) => { await p.getByTestId('given-feedback').scrollIntoViewIfNeeded(); await p.waitForTimeout(400); } },
  // Change history (#1172, mock 08 of docs/ux/mocks/change-history), and the question before a shorter one.
  { name: 'admin-change-history', path: '/admin/settings/change-history', viewports: ['desktop', 'phone'], modes: ['dark'], tall: true, action: async (p) => { await p.mouse.move(0, 0); await p.waitForTimeout(300); } },
  { name: 'admin-change-history-shorten', path: '/admin/settings/change-history', viewports: ['desktop', 'phone'], modes: ['dark'], action: async (p) => { await p.getByLabel('Keep history for (days)').fill('90'); await p.getByRole('button', { name: 'Save Changes' }).click(); await p.getByRole('dialog').waitFor(); await p.waitForTimeout(400); } },
  // The API reference switch (#808), on and off, and the tokens page that links to the reference.
  { name: 'admin-api-reference', path: '/admin/settings/api-reference', viewports: ['desktop', 'phone'], modes: ['light', 'dark'], tall: true },
  { name: 'admin-api-reference-off', path: '/admin/settings/api-reference', viewports: ['desktop', 'phone'], modes: ['dark'], tall: true, respond: (method, path) => (/\/system-settings$/.test(path) ? { ...systemSettings, apiDocs: { enabled: false } } : undefined) },
  { name: 'settings-access-tokens', path: '/settings/tokens', viewports: ['desktop', 'phone'], modes: ['light', 'dark'], tall: true },
  // The Adventure Works sample (#1007), in every state of its install and removal.
  sampleShot('not-installed', sampleData('not_installed')),
  sampleShot('blocked', sampleData('not_installed', { blocker: { code: 'insufficient_privilege', missing: ['CREATEDB', 'CREATEROLE'], adminSql: SAMPLE_SQL } })),
  sampleShot('installing', sampleData('installing', { progress: sampleJob('install', 'load_data', { done: 5, total: 13 }, { percent: 42 }) })),
  sampleShot('failed', sampleData('failed', { errorCode: 'download_failed', progress: sampleJob('install', 'download', { state: 'failed', done: 5, total: 13, errorCode: 'download_failed' }, { status: 'failed', errorCode: 'download_failed', finishedAt: ago(0), canRetry: true }) })),
  sampleShot('ready', SAMPLE_READY),
  sampleShot('no-embeddings', sampleData('ready', { ...SAMPLE_PARTS, embeddingsAvailable: false })),
  sampleShot('remove', SAMPLE_READY, { tall: false, action: async (p) => { await p.getByRole('button', { name: 'Remove' }).click(); await p.getByRole('dialog').waitFor(); await p.waitForTimeout(400); } }),
  sampleShot('in-use', SAMPLE_READY, {
    mock: (method, path) => (method === 'DELETE' && /\/sample-data$/.test(path)
      ? { status: 409, json: { code: 'SAMPLE_DATA_IN_USE', message: 'In use', details: { semanticModels: [{ id: 'm-7', name: 'Ventas y comisiones' }], ontologies: [{ id: 'o-7', name: 'Ventas por región' }] } } }
      : undefined),
    action: async (p) => {
      await p.getByRole('button', { name: 'Remove' }).click();
      await p.getByRole('dialog').getByRole('button', { name: 'Remove' }).click();
      await p.getByRole('alert').waitFor();
      await p.waitForTimeout(400);
    },
  }),
  { name: 'admin-about', path: '/admin/settings/about', viewports: ['desktop', 'phone'], modes: ['light', 'dark'], fullPage: true },
  { name: 'rail-collapsed', path: '/semantic-models', viewports: ['tablet'], modes: ['light', 'dark'] },
  { name: 'phone-more-sheet', path: '/', viewports: ['phone'], modes: ['light', 'dark'], action: async (p) => { await p.getByRole('button', { name: /more destinations/i }).click(); await p.waitForTimeout(400); } },
  { name: 'user-menu', path: '/connections', viewports: ['desktop'], modes: ['light', 'dark'], action: async (p) => { await p.getByRole('button', { name: 'Account menu' }).click(); await p.waitForTimeout(400); } },
  // #830: the work in progress of the person, in the header; on a phone a sheet
  { name: 'work-in-progress', path: '/', viewports: ['desktop', 'phone'], modes: ['light', 'dark'], respond: respondJobs(MY_JOBS), action: openWorkInProgress },
  { name: 'work-in-progress-button', path: '/', viewports: ['desktop', 'phone', 'w360'], modes: ['light', 'dark'], respond: respondJobs(MY_JOBS) },
  { name: 'work-in-progress-incomplete', path: '/', viewports: ['desktop', 'phone'], modes: ['dark'], respond: respondJobs({ items: MY_LIVE_JOBS.slice(0, 1), unavailable: ['data_import_run'] }), action: openWorkInProgress },
  { name: 'confirm-dialog', path: '/connections', viewports: ['desktop'], modes: ['light', 'dark'], action: async (p) => { await p.getByRole('button', { name: /^delete connection/i }).first().click(); await p.waitForTimeout(400); } },
  // Benchmarks (epic #237, docs/specs/BENCHMARKS.md §11): sample numbers, no real run.
  { name: 'benchmarks-list', path: '/admin/settings/benchmarks', viewports: ['desktop', 'phone'], modes: ['light', 'dark'], tall: true, settle: 1500 },
  {
    name: 'benchmarks-new', path: `/admin/settings/benchmarks/new?from=${BENCH.ids.release}`, viewports: ['desktop', 'phone'], modes: ['light', 'dark'], tall: true, settle: 1500,
    // The "Prefilled from" notice is dismissed: the shot shows the form and its estimate.
    action: async (p) => { await p.getByRole('alert').filter({ hasText: 'Prefilled from' }).getByRole('button', { name: /close/i }).click(); await p.waitForTimeout(400); },
  },
  // MDL.9 (#1395): the registered models an arm can run on, and a model without a price.
  {
    name: 'benchmarks-new-models', path: `/admin/settings/benchmarks/new?from=${BENCH.ids.release}`, viewports: ['desktop', 'phone'], modes: ['dark'], settle: 1500,
    action: async (p) => { const model = p.getByRole('combobox', { name: /^Model\b/ }).first(); await model.scrollIntoViewIfNeeded(); await model.click(); await p.waitForTimeout(500); },
  },
  {
    name: 'benchmarks-new-unknown-price', path: '/admin/settings/benchmarks/new', viewports: ['desktop', 'phone'], modes: ['dark'], tall: true, settle: 1500, respond: BENCH.respondUnpriced,
    action: async (p) => {
      await p.getByRole('textbox', { name: /^Name/ }).fill('House large, first run');
      await p.getByRole('combobox', { name: /^Model\b/ }).click();
      await p.getByRole('option', { name: 'House large' }).click();
      await p.getByRole('button', { name: 'Add arm' }).click();
      await p.getByRole('combobox', { name: /^Mode\b/ }).last().click();
      await p.getByRole('option', { name: /Schema only/ }).click();
      await p.getByText('Unknown', { exact: true }).first().waitFor();
      await p.waitForTimeout(500);
    },
  },
  // The detail page runs on through every trial: the shot stops after the questions that did not always pass begin.
  { name: 'benchmarks-detail', path: `/admin/settings/benchmarks/${BENCH.ids.release}`, viewports: ['desktop', 'phone'], modes: ['light', 'dark'], tall: true, maxHeight: { desktop: 2600, phone: 7200 }, settle: 2000 },
  { name: 'benchmarks-compare', path: `/admin/settings/benchmarks/${BENCH.ids.release}/compare/${BENCH.ids.baseline}`, viewports: ['desktop', 'phone'], modes: ['light', 'dark'], tall: true, settle: 1500 },
  { name: 'benchmarks-trial', path: BENCH_TRIAL, viewports: ['desktop', 'phone'], modes: ['light', 'dark'], tall: true, settle: 1500 },
  { name: 'benchmarks-suite', path: '/admin/settings/benchmarks/suites/knecta-fixture', viewports: ['desktop', 'phone'], modes: ['light', 'dark'], tall: true, settle: 1500 },
  // Its ontology is being rebuilt, and a rebuild that lost a part (#696).
  { name: 'benchmarks-suite-rebuilding', path: '/admin/settings/benchmarks/suites/knecta-fixture', viewports: ['desktop', 'phone'], modes: ['light', 'dark'], tall: true, maxHeight: { desktop: 900, phone: 1500 }, settle: 1500, respond: suiteBuildRespond({ status: 'creating', build: BUILDS.rebuilding }) },
  { name: 'benchmarks-suite-partial', path: '/admin/settings/benchmarks/suites/knecta-fixture', viewports: ['desktop', 'phone'], modes: ['light', 'dark'], tall: true, maxHeight: { desktop: 900, phone: 1500 }, settle: 1500, respond: suiteBuildRespond({ build: BUILDS.partial }) },
  // Steps of the background work on a suite, its generated semantics, a public pack and the checks (#829)
  { name: 'benchmarks-jobs-running', path: '/admin/settings/benchmarks', viewports: ['desktop', 'phone'], modes: ['light', 'dark'], tall: true, maxHeight: { desktop: 3200, phone: 5200 }, settle: 1500, respond: BENCH.respondJobs('installing', 'packInstalling', 'checksRunning') },
  { name: 'benchmarks-jobs-connection-lost', path: '/admin/settings/benchmarks', viewports: ['desktop', 'phone'], modes: ['light', 'dark'], tall: true, maxHeight: { desktop: 3200, phone: 5200 }, settle: 1500, ...connectionLost(/\/benchmarks\/(suites|checks\/latest|public-packs)$/, { respond: BENCH.respondJobs('installing', 'packInstalling', 'checksRunning'), notices: 2 }) },
  { name: 'benchmarks-jobs-failed', path: '/admin/settings/benchmarks', viewports: ['desktop', 'phone'], modes: ['light', 'dark'], tall: true, maxHeight: { desktop: 3200, phone: 5200 }, settle: 1500, respond: BENCH.respondJobs('uninstallFailed', 'packFailed', 'checksFailed') },
  { name: 'benchmarks-suite-installing', path: '/admin/settings/benchmarks/suites/knecta-fixture', viewports: ['desktop', 'phone'], modes: ['light', 'dark'], tall: true, maxHeight: { desktop: 1300, phone: 1900 }, settle: 1500, respond: BENCH.respondJobs('installing') },
  { name: 'benchmarks-suite-connection-lost', path: '/admin/settings/benchmarks/suites/knecta-fixture', viewports: ['desktop', 'phone'], modes: ['light', 'dark'], tall: true, maxHeight: { desktop: 1300, phone: 1900 }, settle: 1500, ...connectionLost(/\/benchmarks\/suites\/knecta-fixture$/, { respond: BENCH.respondJobs('installing') }) },
  { name: 'benchmarks-suite-install-failed', path: '/admin/settings/benchmarks/suites/knecta-fixture', viewports: ['desktop', 'phone'], modes: ['light', 'dark'], tall: true, maxHeight: { desktop: 1300, phone: 1900 }, settle: 1500, respond: BENCH.respondJobs('installFailed') },
  { name: 'benchmarks-suite-uninstalling', path: '/admin/settings/benchmarks/suites/knecta-fixture', viewports: ['desktop', 'phone'], modes: ['light', 'dark'], tall: true, maxHeight: { desktop: 1300, phone: 1900 }, settle: 1500, respond: BENCH.respondJobs('uninstalling') },
  { name: 'benchmarks-suite-not-installed', path: '/admin/settings/benchmarks/suites/knecta-fixture', viewports: ['desktop', 'phone'], modes: ['light', 'dark'], tall: true, maxHeight: { desktop: 1300, phone: 1900 }, settle: 1500, respond: BENCH.respondJobs('notInstalled') },
  { name: 'benchmarks-suite-uninstall-failed', path: '/admin/settings/benchmarks/suites/knecta-fixture', viewports: ['desktop', 'phone'], modes: ['light', 'dark'], tall: true, maxHeight: { desktop: 1300, phone: 1900 }, settle: 1500, respond: BENCH.respondJobs('uninstallFailed') },
  { name: 'benchmarks-suite-generating', path: '/admin/settings/benchmarks/suites/knecta-fixture', viewports: ['desktop', 'phone'], modes: ['light', 'dark'], tall: true, maxHeight: { desktop: 2600, phone: 5200 }, settle: 1500, respond: BENCH.respondJobs('generating') },
  { name: 'benchmarks-suite-generating-connection-lost', path: '/admin/settings/benchmarks/suites/knecta-fixture', viewports: ['desktop', 'phone'], modes: ['light', 'dark'], tall: true, maxHeight: { desktop: 2600, phone: 5200 }, settle: 1500, ...connectionLost(/\/suites\/knecta-fixture\/generated$/, { respond: BENCH.respondJobs('generating') }) },
  { name: 'benchmarks-suite-generation-failed', path: '/admin/settings/benchmarks/suites/knecta-fixture', viewports: ['desktop', 'phone'], modes: ['light', 'dark'], tall: true, maxHeight: { desktop: 2600, phone: 5200 }, settle: 1500, respond: BENCH.respondJobs('generationFailed') },
  { name: 'login', path: '/login', viewports: ['desktop', 'phone'], modes: ['light', 'dark'], signedOut: true },
  // Device authorization (RFC 8628): `app auth login` opens this page; a signed-in user sees the device before approving it.
  {
    name: 'device-activate', path: '/activate?code=KNCT-7Q4M', viewports: ['desktop', 'phone'], modes: ['dark'],
    respond: (method, path) => (method === 'GET' && /\/auth\/device\/activate$/.test(path.split('?')[0])
      // What the CLI sends about itself (tools/app/src/lib/device-flow.ts); the address is a documentation one (RFC 5737).
      ? { userCode: 'KNCT-7Q4M', clientInfo: { deviceName: 'Knecta CLI', userAgent: 'app-cli/1.0.0', ipAddress: '203.0.113.24' }, expiresAt: new Date(Date.now() + 12 * 60_000 + 30_000).toISOString() }
      : undefined),
    action: (p) => p.getByRole('button', { name: /approve|authorize/i }).first().waitFor(),
  },
  // Email and password sign-in (epic #381, issue #390, mocks 01-04 and 11). `mock` answers a request first.
  { name: 'login-password', path: '/login', viewports: ['desktop', 'phone'], modes: ['light', 'dark'], signedOut: true, mock: PASSWORD_ON },
  { name: 'login-password-only', path: '/login', viewports: ['desktop'], modes: ['dark'], signedOut: true, mock: (m, p) => (/\/auth\/providers$/.test(p) ? { status: 200, json: { data: { providers: [], password: { enabled: true } } } } : undefined) },
  { name: 'login-wrong-password', path: '/login', viewports: ['desktop'], modes: ['light', 'dark'], signedOut: true, action: signInAttempt, mock: (m, p) => PASSWORD_ON(m, p) ?? (/\/auth\/login$/.test(p) ? { status: 401, json: { code: 'INVALID_CREDENTIALS', message: 'The email or password is not correct.' } } : undefined) },
  { name: 'login-locked', path: '/login', viewports: ['desktop', 'phone'], modes: ['dark'], signedOut: true, action: signInAttempt, mock: (m, p) => PASSWORD_ON(m, p) ?? (/\/auth\/login$/.test(p) ? { status: 423, json: { code: 'ACCOUNT_LOCKED', message: 'Too many attempts.', details: { retryAfterSeconds: 900 } } } : undefined) },
  { name: 'login-password-changed', path: '/login?passwordChanged=1', viewports: ['desktop'], modes: ['dark'], signedOut: true, mock: PASSWORD_ON },
  // A Google or Microsoft sign-in that was refused (#877): the API sends a fixed code, the page a sentence.
  { name: 'sign-in-cancelled', path: '/auth/callback?error=sign_in_cancelled', viewports: ['desktop', 'phone'], modes: ['light', 'dark'], signedOut: true },
  { name: 'sign-in-expired', path: '/auth/callback?error=sign_in_expired', viewports: ['phone'], modes: ['dark'], signedOut: true },
  { name: 'forgot-password', path: '/forgot-password', viewports: ['desktop', 'phone'], modes: ['light', 'dark'], signedOut: true, mock: PASSWORD_ON },
  {
    name: 'change-password', path: '/change-password', viewports: ['desktop', 'phone'], modes: ['light', 'dark'],
    mock: (m, p) => PASSWORD_ON(m, p) ?? (/\/auth\/me$/.test(p) ? { status: 200, json: { data: { ...me, email: 'ana.jimenez@example.com', displayName: 'Ana Jiménez', passwordChangeRequired: true } } } : undefined),
    action: async (p) => { await p.locator('input[name=new-password]').fill('river-lantern-42'); await p.locator('input[name=confirm-password]').fill('river-lant'); await p.waitForTimeout(300); },
  },
  ...EXCEL_SHOTS,
  ...EXCEL_ONTOLOGY_SHOTS,
  ...PACKAGE_SHOTS,
  ...ONTOLOGY_FILE_SHOTS,
  // ACC.9 (#1383): owner and access in the lists, the Share dialog, and a model without its connection.
  ...accessShots({ ago, page, adminPermissions: ADMIN_PERMISSIONS, smField, smExt, smRow, smCounts, concept, link, answerCard: answerCardChatDetail }),
];
const VIEWPORTS = {
  desktop: DESKTOP, phone: PHONE, tablet: { width: 768, height: 900 },
  // The other widths of docs/UX-DESIGN-SYSTEM.md §1
  w360: { width: 360, height: 780 }, w900: { width: 900, height: 900 }, w1024: { width: 1024, height: 900 },
};

/** An item whose fixture says nothing about access belongs to the signed-in person, and nobody else reaches it. */
const OWN = { level: 'owner', owner: { id: me.id, displayName: me.displayName }, shared: 'private', canReadWarehouse: true, missingSources: [] };
function withAccess(path, body) {
  const [, detail] = /^\/api\/(?:connections|semantic-models|ontologies)(\/[^/?]+)?(?:\?|$)/.exec(path) ?? [null, null];
  if (!body || typeof body !== 'object' || detail === null) return body;
  const own = (item) => (item && item.id && item.name && !item.access ? { ...item, access: OWN } : item);
  return Array.isArray(body.items) ? { ...body, items: body.items.map(own) } : own(body);
}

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
      for (const mode of MODES?.length ? MODES : shot.modes) {
        const context = await browser.newContext({ viewport: shot.sizes?.[vp] ?? VIEWPORTS[vp], deviceScaleFactor: 2, colorScheme: mode, isMobile: vp === 'phone', hasTouch: vp === 'phone', timezoneId: shot.timezoneId });
        // Each shot has its own context, so what is seeded here never reaches another shot.
        await context.addInitScript(([m, chatListHidden]) => {
          localStorage.setItem('theme_mode', m);
          localStorage.setItem('knecta.railCollapsed', 'false');
          if (chatListHidden) localStorage.setItem('knecta.dataAgent.chatListCollapsed', 'true');
        }, [mode, Boolean(shot.chatListHidden)]);
        if (shot.storage) await context.addInitScript((entries) => Object.entries(entries).forEach(([key, value]) => localStorage.setItem(key, value)), shot.storage);
        await context.route('**/api/**', async (route) => {
          const req = route.request();
          const path = new URL(req.url()).pathname + new URL(req.url()).search;
          if (shot.signedOut && /\/auth\/(refresh|me)/.test(path)) return route.fulfill({ status: 401, json: { message: 'Unauthorized' } });
          if (/\/data-agent\/features$/.test(path)) {
            return route.fulfill({ status: 200, json: { data: { webSearch: { enabled: shot.webSearch === true }, suggestions: { enabled: true }, publicLinks: { enabled: true }, diagnostics: { enabled: shot.diagnostics !== false }, feedback: { enabled: shot.feedback !== false }, usage: { enabled: shot.diagnostics !== false } } } });
          }
          const own = shot.mock?.(req.method(), new URL(req.url()).pathname);
          if (own) return route.fulfill(own);
          if (/\/semantic-models\/context\/measure$/.test(path)) return route.fulfill({ status: 200, json: { data: measureAnswer(req.postDataJSON(), shot.contextWindow) } });
          if (/\/catalog\/tables\/resolve$/.test(path)) return route.fulfill({ status: 200, json: { data: resolveTables(req.postDataJSON()) } });
          if (/\/semantic-models\/runs\/[^/]+\/stream$/.test(path)) {
            return route.fulfill({ status: 200, contentType: 'text/event-stream', body: RUN_STREAM_EVENTS.map((e) => `data: ${JSON.stringify(e)}\n\n`).join('') });
          }
          if (/\/data-agent\/chats\/[^/]+\/messages\/[^/]+\/stream$/.test(path)) {
            // Streamed with real pauses by streamServer (#357)
            return route.continue({ url: `http://localhost:${STREAM_PORT}/stream/${shot.stream ?? 'live'}` });
          }
          // A shot can answer some requests itself (e.g. a different home summary).
          let body = shot.respond?.(req.method(), path, req.postData());
          // Nobody asked for bulk synonyms (#827)
          if (body === undefined && /\/suggestions\/synonyms\/latest$/.test(path)) return route.fulfill({ status: 404, json: { code: 'SUGGESTIONS_NOT_FOUND', message: 'No synonym suggestions found' } });
          // Nobody rebuilt the question usage (#1059)
          if (body === undefined && /\/answers\/usage\/rebuild\/latest$/.test(path)) return route.fulfill({ status: 404, json: { code: 'USAGE_REBUILD_NOT_FOUND', message: 'No rebuild found' } });
          // Nobody exported or imported a workbook (#1266)
          if (body === undefined && /\/excel\/jobs\/latest(\?|$)/.test(path)) return route.fulfill({ status: 404, json: { code: 'EXCEL_JOB_NOT_FOUND', message: 'No Excel job found' } });
          // Nobody exported a package (#1513)
          if (body === undefined && /\/package\/jobs\/latest(\?|$)/.test(path)) return route.fulfill({ status: 404, json: { code: 'EXCEL_JOB_NOT_FOUND', message: 'No export job found' } });
          if (body === undefined) body = respond(req.method(), path);
          body = withAccess(path, body);
          // The saved theme wins over localStorage once settings load, so the
          // fixture must report the mode being captured (else dark shots go light).
          if (/\/user-settings/.test(path) && body && typeof body === 'object') body = { ...body, theme: mode };
          await route.fulfill({ status: 200, json: { data: body === undefined ? page([]) : body } });
        });
        const size = shot.sizes?.[vp] ?? VIEWPORTS[vp];
        const p = await context.newPage();
        await p.goto(BASE + ((vp === 'phone' && shot.phonePath) || shot.path), { waitUntil: 'networkidle' });
        await p.waitForTimeout(shot.settle ?? 800);
        if (shot.action) await shot.action(p, vp);
        // A phone shot of the Graph tab starts at the section tabs, so the panel fills the screen.
        if (vp === 'phone' && shot.phoneScroll) {
          await p.evaluate(() => document.querySelector('[aria-label="Ontology sections"]')?.scrollIntoView({ block: 'start' }));
          await p.waitForTimeout(400);
        }
        // The pointer rests where the last click was; on step 1's screens its hover would be in the picture.
        if (shot.sizes) { await p.mouse.move(0, 0); await p.waitForTimeout(300); }
        const file = `web-${shot.name}-${vp}-${mode}.png`;
        // No sideways page scroll below desktop width (docs/UX-DESIGN-SYSTEM.md §1).
        if (size.width < DESKTOP.width) {
          const { scrollWidth, innerWidth } = await p.evaluate(() => ({ scrollWidth: document.documentElement.scrollWidth, innerWidth: window.innerWidth }));
          if (scrollWidth > innerWidth) overflowing.push(`${file}: page is ${scrollWidth}px wide in a ${innerWidth}px window`);
        }
        // #1286: an Excel dialog scrolls inside itself, so the page check above does not see it.
        if (shot.dialog && size.width <= PHONE.width) {
          const boxes = await p.evaluate(() =>
            [...document.querySelectorAll('.MuiDialog-paper, .MuiDialogContent-root, .MuiDialogActions-root')].map((el) => ({ part: el.classList[0], scroll: el.scrollWidth, client: el.clientWidth })),
          );
          const wide = boxes.filter((b) => b.scroll > b.client);
          if (boxes.length === 0) overflowing.push(`${file}: no dialog is open`);
          for (const b of wide) overflowing.push(`${file}: ${b.part} is ${b.scroll}px wide in ${b.client}px`);
          if (boxes.length > 0 && wide.length === 0) console.log(`dialog fits at ${size.width}px: ${file}`);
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
        if (shot.tall === true || shot.tall === vp) {
          // The whole page in one window: grow the window to the page's height, so a
          // fixed bar (the phone's bottom navigation) sits at the bottom, not mid-page.
          const height = await p.evaluate(() => document.documentElement.scrollHeight);
          const cap = shot.maxHeight?.[vp] ?? Infinity;
          await p.setViewportSize({ width: size.width, height: Math.min(cap, Math.max(size.height, height)) });
          await p.waitForTimeout(400);
        }
        await p.screenshot({ path: join(outDir, file), fullPage: shot.fullPage ?? false });
        console.log(`wrote ${process.env.UX_SCREENS_OUT ? join(outDir, file) : `docs/ux/screenshots/${file}`}`);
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
