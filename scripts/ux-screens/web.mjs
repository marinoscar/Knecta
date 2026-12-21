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
import { mkdirSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';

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
const graph = {
  nodes: [
    ...DATASETS.map((name, i) => ({ id: `d${i}`, label: 'Dataset', name, properties: { source: `ANALYTICS.PUBLIC.${name.toUpperCase()}`, description: `${name} table` } })),
    ...['customer_id', 'order_id', 'product_id', 'amount', 'region', 'order_date', 'rep_id', 'sku', 'segment', 'status'].map((name, i) => ({ id: `f${i}`, label: 'Field', name, properties: { datasetName: DATASETS[i % DATASETS.length], expression: name, dataType: 'varchar' } })),
  ],
  edges: [
    ...['d1:d0', 'd2:d1', 'd2:d3', 'd0:d4', 'd5:d4', 'd6:d1', 'd1:d5'].map((pair, i) => ({ id: `r${i}`, source: pair.split(':')[0], target: pair.split(':')[1], type: 'RELATES_TO', properties: { name: pair } })),
    ...Array.from({ length: 10 }, (_, i) => ({ id: `h${i}`, source: `d${i % DATASETS.length}`, target: `f${i}`, type: 'HAS_FIELD', properties: {} })),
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
      metadata: { datasetsUsed: ['customers', 'orders', 'territories'], durationMs: 8400, tokensUsed: { prompt: 5120, completion: 640, total: 5760 } },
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
const verifiedQueries = [
  { id: 'vq-1', ontologyId: 'o-1', question: 'Net revenue by region for a quarter', sql: revenueSql, notes: 'Net = after discounts and returns. Quarters are calendar quarters.', status: 'active', sourceMessageId: 'msg-x', lastValidatedAt: ago(80), lastValidationError: null, createdByUserId: 'u-1', createdByUser: { id: 'u-1', email: me.email, displayName: me.displayName }, createdAt: ago(60 * 24 * 6), updatedAt: ago(80) },
  { id: 'vq-2', ontologyId: 'o-1', question: 'Average order value per customer segment', sql: 'SELECT c.segment, AVG(o.net_amount) AS aov\nFROM sales.orders o\nJOIN sales.customers c ON c.id = o.customer_id\nGROUP BY c.segment', notes: null, status: 'active', sourceMessageId: null, lastValidatedAt: ago(80), lastValidationError: null, createdByUserId: 'u-1', createdByUser: { id: 'u-1', email: me.email, displayName: me.displayName }, createdAt: ago(60 * 24 * 4), updatedAt: ago(80) },
  { id: 'vq-3', ontologyId: 'o-1', question: 'Open returns by product line', sql: 'SELECT p.line, COUNT(*) AS open_returns\nFROM sales.returns r\nJOIN sales.products p ON p.id = r.product_id\nWHERE r.status = \'open\'\nGROUP BY p.line', notes: null, status: 'disabled', sourceMessageId: null, lastValidatedAt: ago(80), lastValidationError: 'relation "sales.returns" does not exist', createdByUserId: 'u-1', createdByUser: { id: 'u-1', email: me.email, displayName: me.displayName }, createdAt: ago(60 * 24 * 9), updatedAt: ago(80) },
];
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
// The stream ends here (no message_complete), so the page stays in that state.
const STREAMING_QUESTION = 'Which regions had the most overdue work orders this month?';
const STREAMING_EVENTS = [
  { type: 'message_start', startedAt: now },
  { type: 'phase_start', phase: 'planner', description: 'Planning the analysis' },
  { type: 'phase_complete', phase: 'planner' },
  { type: 'phase_start', phase: 'navigator', description: 'Finding datasets and joins' },
  { type: 'phase_complete', phase: 'navigator' },
  { type: 'phase_start', phase: 'sql_builder', description: 'Writing SQL' },
  { type: 'phase_complete', phase: 'sql_builder' },
  { type: 'phase_start', phase: 'executor', description: 'Executing queries and analysis' },
  {
    type: 'step_result', stepId: 1, columns: ['region', 'overdue_orders', 'avg_days_overdue'], rowCount: 6, truncated: false,
    rows: [['Permian', 128, 9.4], ['Eagle Ford', 97, 7.1], ['Bakken', 64, 12.8], ['Marcellus', 41, 5.2], ['Haynesville', 33, 6.0], ['Gulf Coast', 18, 3.7]],
  },
  { type: 'phase_complete', phase: 'executor' },
  { type: 'phase_start', phase: 'explainer', description: 'Synthesizing answer' },
  ...['The **Permian** region has the most overdue work orders this month: ', '128, about a third of the total. ', 'Eagle Ford follows with 97, ', 'while Bakken has fewer orders but the longest delays'].map((content) => ({ type: 'message_chunk', content })),
];

// Sends the question from the composer and waits for the early table.
const askStreamingQuestion = async (p) => {
  const input = p.getByPlaceholder('Ask a question about your data...');
  await input.fill(STREAMING_QUESTION);
  await input.press('Enter');
  await p.getByTestId('step-result-preview').waitFor();
  await p.waitForTimeout(600);
};

// Benchmarks (epic #237): sample figures, computed from seeded sample trials.
const BENCH = benchmarkFixtures({ root, ago, now });
const BENCH_TRIAL = `/admin/settings/benchmarks/${BENCH.ids.release}/trials/${BENCH.ids.trial}`;

/** The response for one request, or `undefined` for the generic fallback. */
function respond(method, path) {
  const bench = BENCH.respond(method, path);
  if (bench !== undefined) return bench;
  const p = path.replace(/^\/api/, '').split('?')[0];
  if (method !== 'GET') {
    if (p === '/auth/refresh') return { accessToken: 'demo-token', expiresIn: 900 };
    if (/^\/data-agent\/chats\/[^/]+\/messages$/.test(p)) return { userMessage: { id: 'msg-s1' }, assistantMessage: { id: 'msg-s2' } };
    return {};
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
    [/^\/ontologies$/, () => page(ontologies)],
    [/^\/ontologies\/([^/]+)\/graph$/, () => graph],
    [/^\/ontologies\/([^/]+)\/verified-queries(\?.*)?$/, () => ({ items: verifiedQueries, total: verifiedQueries.length })],
    [/^\/ontologies\/([^/]+)$/, (m) => ontologies.find((x) => x.id === m[1]) ?? ontologies[0]],
    [/^\/data-imports$/, () => page(imports)],
    [/^\/data-imports\/runs$/, () => page([])],
    [/^\/data-imports\/([^/]+)\/runs$/, () => page([])],
    [/^\/data-imports\/([^/]+)$/, (m) => imports.find((x) => x.id === m[1]) ?? imports[0]],
    [/^\/data-agent\/chats$/, () => page(chats)],
    [/^\/data-agent\/chats\/([^/]+)\/share$/, () => null],
    [/^\/data-agent\/chats\/[^/]+\/messages\/[^/]+\/traces$/, () => []],
    [/^\/data-agent\/chats\/([^/]+)$/, (m) => (m[1] === 'ch-3' ? verifiedChatDetail : chatDetail)],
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
const SHOTS = [
  { name: 'home', path: '/', viewports: ['desktop', 'phone'], modes: ['light', 'dark'] },
  { name: 'connections', path: '/connections', viewports: ['desktop', 'phone'], modes: ['light'] },
  { name: 'semantic-models', path: '/semantic-models', viewports: ['desktop'], modes: ['light', 'dark'] },
  { name: 'semantic-model-detail', path: '/semantic-models/m-1', viewports: ['desktop'], modes: ['light'] },
  { name: 'ontologies', path: '/ontologies', viewports: ['desktop', 'phone'], modes: ['light'] },
  { name: 'ontology-detail', path: '/ontologies/o-1', viewports: ['desktop'], modes: ['light', 'dark'], settle: 2500 },
  { name: 'agent', path: '/agent/ch-1', viewports: ['desktop', 'phone'], modes: ['light', 'dark'] },
  { name: 'agent-verified', path: '/agent/ch-3', viewports: ['desktop', 'phone'], modes: ['light', 'dark'] },
  { name: 'ontology-verified-queries', path: '/ontologies/o-1', viewports: ['desktop', 'phone'], modes: ['light', 'dark'], settle: 1500, action: async (p) => { await p.getByRole('tab', { name: 'Verified queries' }).click(); await p.waitForTimeout(600); } },
  { name: 'verified-query-dialog', path: '/agent/ch-3', viewports: ['desktop'], modes: ['light'], action: async (p) => { await p.getByRole('button', { name: /mark as verified/i }).first().click(); await p.waitForTimeout(500); } },
  { name: 'agent-streaming', path: '/agent/ch-1', viewports: ['w360', 'phone', 'tablet', 'w900', 'w1024', 'desktop'], modes: ['light'], action: askStreamingQuestion },
  { name: 'agent-streaming', path: '/agent/ch-1', viewports: ['desktop', 'phone'], modes: ['dark'], action: askStreamingQuestion },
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
// Never photograph someone else's build: refuse a port that already answers.
try {
  await fetch(BASE);
  throw new Error(`port ${PORT} is already serving; set UX_SCREENS_PORT to a free port`);
} catch (err) {
  if (err instanceof Error && err.message.startsWith('port ')) throw err;
}
// Its own process group, so the stop below also ends vite (killing npx alone leaves vite serving).
const server = spawn('npx', ['vite', 'preview', '--port', String(PORT), '--strictPort'], { cwd: webDir, stdio: 'ignore', detached: true });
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
          if (/\/data-agent\/chats\/[^/]+\/messages\/[^/]+\/stream$/.test(path)) {
            return route.fulfill({ status: 200, contentType: 'text/event-stream', body: STREAMING_EVENTS.map((e) => `data: ${JSON.stringify(e)}\n\n`).join('') });
          }
          let body = respond(req.method(), path);
          // The saved theme wins over localStorage once settings load, so the
          // fixture must report the mode being captured (else dark shots go light).
          if (/\/user-settings/.test(path) && body && typeof body === 'object') body = { ...body, theme: mode };
          await route.fulfill({ status: 200, json: { data: body === undefined ? page([]) : body } });
        });
        const p = await context.newPage();
        await p.goto(BASE + shot.path, { waitUntil: 'networkidle' });
        await p.waitForTimeout(shot.settle ?? 800);
        if (shot.action) await shot.action(p);
        const file = `web-${shot.name}-${vp}-${mode}.png`;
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
} finally {
  try { process.kill(-server.pid); } catch { server.kill(); }
}
