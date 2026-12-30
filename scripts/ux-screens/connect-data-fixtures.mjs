// Fixtures of "Connect data" (BF.10, #1237; docs/ux/mocks/business-first-ontology/06, 07 and 08) for web.mjs.
//
// "Supplier management" of the business-first pictures, which gets the semantic
// model "Procurement". The names are invented, like all of them.
const ATTR = { supplier_number: 'Supplier number', name: 'Name', country: 'Country', risk_level: 'Risk level', contract_number: 'Contract number', starts_on: 'Starts on', ends_on: 'Ends on', agreed_value: 'Agreed value', request_number: 'Request number', requested_on: 'Requested on', amount: 'Amount', needed_by: 'Needed by', site_code: 'Site code', invoice_number: 'Invoice number', invoiced_on: 'Invoiced on', review_year: 'Review year', score: 'Score' };
/** `[attribute, field | null, strength, reasons]` */
const attributes = (rows) => rows.map(([attribute, field, strength, ...reasons]) => ({ attribute, displayName: ATTR[attribute], field, strength, reasons }));
const table = (dataset, strength, reasons, rows, relationships = []) => ({ dataset, strength, reasons, attributes: attributes(rows), relationships });
const rel = (name, verb, concept, semanticRelationship, strength, ...reasons) => ({ name, verb, concept, semanticRelationship, strength, reasons });
const item = (concept, displayName, suggestion, alternatives = []) => ({ concept, displayName, status: 'none', suggestion, alternatives });

const VENDOR = table('vendor_master', 'strong', ['other_name', 'fields_fit'], [
  ['supplier_number', 'vendor_no', 'strong', 'other_name', 'key'], ['name', 'vendor_name', 'strong', 'other_name'], ['country', 'cntry_cd', 'check', 'description', 'similar_field'], ['risk_level', null, 'none', 'no_field'],
], [rel('holds', 'holds', 'Contract', 'contract_to_vendor', 'strong', 'declared'), rel('is_rated_by', 'is rated by', 'RiskAssessment', null, 'none', 'target_has_no_table')]);
const ITEMS = [
  item('BuyingPolicy', 'Buying policy', null),
  item('Contract', 'Contract', table('contract', 'strong', ['same_name', 'fields_fit'], [
    ['contract_number', 'contract_no', 'strong', 'same_name', 'key'], ['starts_on', 'start_date', 'strong', 'similar_name'], ['ends_on', 'end_date', 'strong', 'similar_name'], ['agreed_value', 'total_amount', 'check', 'similar_name', 'similar_field'],
  ])),
  item('Invoice', 'Invoice', null),
  item('PurchaseRequest', 'Purchase request', table('purchase_requisition', 'check', ['similar_name', 'fields_fit'], [
    ['request_number', 'requisition_no', 'strong', 'similar_name', 'key'], ['requested_on', 'created_on', 'check', 'description'], ['amount', 'amount', 'strong', 'same_name'], ['needed_by', null, 'none', 'no_field'],
  ], [rel('is_placed_with', 'is placed with', 'Supplier', 'requisition_to_vendor', 'strong', 'declared'), rel('is_for', 'is for', 'Site', 'requisition_to_plant', 'check', 'declared', 'table_not_sure')])),
  item('RiskAssessment', 'Risk assessment', null),
  item('Site', 'Site', table('plant', 'check', ['meaning', 'fields_fit', 'no_key'], [['site_code', 'plant_code', 'check', 'similar_name'], ['name', 'plant_name', 'strong', 'similar_name']])),
  item('Supplier', 'Supplier', VENDOR, [{ dataset: 'active_suppliers', strength: 'check', reasons: ['similar_name'] }]),
];
const DATASETS = [['vendor_master', 9], ['contract', 8], ['purchase_requisition', 8], ['plant', 6]];
const JOINS = [['contract_to_vendor', 1, 0], ['requisition_to_vendor', 2, 0], ['requisition_to_plant', 2, 3]];
const FIELDS = { active_suppliers: ['vendor_no', 'vendor_name', 'cntry_cd', 'city', 'contract_count', 'last_contract_on', 'status'], vendor_master: ['vendor_no', 'vendor_name', 'cntry_cd', 'tax_cntry_cd', 'city', 'created_on', 'status', 'phone', 'email'] };

// What "Choose a table" lists: two connections, a table from a query, and names that are alike.
const SOURCES = [
  { key: 'purchasing', connectionName: 'Purchasing warehouse', dbType: 'postgresql', databaseName: 'erp' },
  { key: 'finance', connectionName: 'Finance database', dbType: 'sqlserver', databaseName: 'ledger' },
];
const TABLES = [
  ...['vendor_master', 'contract', 'purchase_requisition', 'plant', 'goods_receipt', 'material_group'].map((name) => ({ name, sourceKey: 'purchasing' })),
  { name: 'active_suppliers', sourceKey: 'purchasing', kind: 'query' },
  ...['vendor_master_archive', 'contract', 'cost_centre', 'payment_run', 'supplier_invoice'].map((name) => ({ name: name === 'contract' ? 'contracts' : name, sourceKey: 'finance' })),
].map((t) => ({ kind: 'table', fieldCount: Object.fromEntries(DATASETS)[t.name] ?? 7, inGraph: true, ...t }));
const DATA_LINK = { semanticModel: { id: 'm-procurement', name: 'Procurement', version: 3, canEdit: true }, graph: 'current', sources: SOURCES, tables: TABLES, notInGraph: 0, truncated: false };
/** One table of the graph, as the preview reads it. */
const graphTable = (name) => {
  const fields = FIELDS[name] ?? [];
  const joined = JOINS.flatMap(([, from, to]) => (DATASETS[from][0] === name ? [DATASETS[to][0]] : DATASETS[to][0] === name ? [DATASETS[from][0]] : []));
  return {
    dataset: { id: name, label: 'Dataset', name, properties: { name, primaryKey: fields.slice(0, 1) } },
    fields: fields.map((f) => ({ id: f, label: 'Field', name: f, properties: { name: f, yaml: `name: ${f}\nai_context:\n  data_type: ${f === 'created_on' ? 'date' : 'text'}\n` } })),
    relationships: [], related: joined.map((other) => ({ id: other, label: 'Dataset', name: other, properties: { name: other } })), metrics: [], metricEdges: [], truncated: false,
  };
};

const CONNECTED = new Set(ITEMS.filter((i) => i.suggestion).map((i) => i.concept));
// One attribute of each has no field.
const PARTLY = new Set(['PurchaseRequest', 'Supplier']);
const LINKED = new Set(['PurchaseRequest.placed_with', 'PurchaseRequest.for_site', 'Supplier.holds']);
/** The same answer when the concepts with a table have data. */
function withData(value) {
  if (Array.isArray(value)) return value.map(withData);
  if (!value || typeof value !== 'object') return value;
  const out = Object.fromEntries(Object.entries(value).map(([k, v]) => [k, withData(v)]));
  if (out.status === 'none' && (CONNECTED.has(out.name) || LINKED.has(out.key))) return { ...out, status: PARTLY.has(out.name) ? 'partial' : 'mapped', statusReason: null };
  if (typeof out.status?.none === 'number') return { ...out, status: { ...out.status, mapped: CONNECTED.size - PARTLY.size, partial: PARTLY.size, none: out.status.none - CONNECTED.size } };
  return out;
}

/** `business`: `respond` of the business-first fixtures, which answers everything about the concepts. */
export function connectDataFixtures({ ago, business, build }) {
  const sources = (...names) => names.map((connectionName, i) => ({ key: `s${i + 1}`, connectionId: `c-${i + 1}`, connectionName, dbType: 'postgresql', databaseName: 'main' }));
  const MODELS = [
    { id: 'm-procurement', name: 'Procurement', tableCount: 4, fieldCount: 31, createdAt: ago(200), sources: sources('Purchasing warehouse', 'Finance database') },
    { id: 'm-finance', name: 'Finance', tableCount: 11, fieldCount: 96, createdAt: ago(60 * 24 * 21), sources: sources('Finance database') },
  ].map((m) => ({ description: null, status: 'ready', modelVersion: 3, relationshipCount: 3, metricCount: 0, updatedAt: m.createdAt, ...m }));
  /** `state`: "business" (no model yet), "building", "failed", "ready" or "connected" (the matches are confirmed too), "changed" (the semantic model has two tables the graph does not). */
  const respond = (state) => {
    // After the write the four concepts have data; the matching screen starts over.
    let connected = state === 'connected';
    return (method, path, body) => {
      if (method === 'POST' && /mapping-suggestions$/.test(path)) connected = false;
      if (method === 'POST' && /mappings\/apply$/.test(path)) connected = true;
      if (state === 'changed' && /\/data-link$/.test(path)) return { ...DATA_LINK, graph: 'out_of_date', notInGraph: 2 };
      const answer = one(state === 'connected' || state === 'changed' ? 'ready' : state, method, path, body);
      return connected ? withData(answer) : answer;
    };
  };
  const one = (state, method, path, body) => {
    const [p] = path.replace(/^\/api/, '').split('?');
    if (method === 'GET' && p === '/semantic-models') return { items: MODELS, total: MODELS.length, page: 1, pageSize: 100, totalPages: 1 };
    const summary = /^\/semantic-models\/(m-\w+)\/elements\/summary$/.exec(p);
    if (summary) return { total: 40, needs_review: summary[1] === 'm-procurement' ? 0 : 12, accepted: 28, rejected: 0, checks: {}, modelVersion: 3, byKind: {} };
    const rest = p.startsWith('/ontologies/o-supply') ? p.slice('/ontologies/o-supply'.length) : null;
    if (rest === null) return business(method, path);
    if (rest === '' && method === 'GET' && state !== 'business') {
      const built = { semanticModelId: 'm-procurement', semanticModel: { name: 'Procurement', status: 'ready' }, sourceModelVersion: 3 };
      const now = { building: { status: 'creating', build: build.rebuilding }, failed: { status: 'failed', build: { ...build.failed, kind: 'rebuild' } }, ready: { status: 'ready', nodeCount: 35, relationshipCount: 34 } }[state];
      return { ...business(method, path), ...built, ...now };
    }
    if (rest === '/graph/overview') return { datasets: DATASETS.map(([name, fieldCount]) => ({ name, label: name, fieldCount })), relationships: JOINS.map(([name, from, to]) => ({ name, from, to })), metrics: [], truncated: false, totals: { datasets: 4, relationships: 3, metrics: 0 } };
    const table = /^\/graph\/datasets\/(\w+)$/.exec(rest);
    if (table) return graphTable(table[1]);
    if (rest === '/data-link') return DATA_LINK;
    if (rest === '/business/overview') return { names: ITEMS.map((i) => i.concept), domains: [], domain: [], degree: [], status: ITEMS.map(() => 0), links: [] };
    if (method === 'POST' && rest === '/business/mapping-suggestions') {
      const asked = JSON.parse(body || '{}');
      // The table from a query, once it is chosen, is matched with fields of its own.
      const chosen = (asked.choices ?? []).some((c) => c.concept === 'Supplier' && c.dataset === 'active_suppliers');
      const items = ITEMS.filter((i) => !asked.concepts || asked.concepts.includes(i.concept))
        .map((i) => (chosen && i.concept === 'Supplier' ? { ...i, suggestion: { ...VENDOR, dataset: 'active_suppliers', strength: 'check', reasons: ['similar_name'], relationships: [] } } : i));
      return { items, total: items.length, page: 1, pageSize: 50, totalPages: 1 };
    }
    if (method === 'POST' && rest === '/business/mappings/apply') return { layerVersion: 14, connected: 4, concepts: [] };
    return business(method, path);
  };
  return { respond };
}

/** "Choose a table" of the concept that is shown; on a wide screen with one table highlighted. */
export async function chooseTable(p, vp) {
  await p.getByRole('button', { name: 'Change table' }).click();
  await p.getByRole('dialog').waitFor();
  if (vp === 'desktop') await p.getByRole('option', { name: /^vendor_master(?!_)/ }).click();
  await p.waitForTimeout(700);
}
export async function previewTable(p) {
  await p.getByRole('button', { name: 'Change table' }).click();
  await p.getByRole('option', { name: /^vendor_master(?!_)/ }).click();
  await p.getByRole('button', { name: 'Use this table' }).waitFor();
  await p.waitForTimeout(700);
}

/** The table from a query, highlighted: in the list and its preview on a wide screen, the preview on a phone. */
export async function previewQueryTable(p) {
  await p.getByRole('button', { name: 'Change table' }).click();
  await p.getByRole('option', { name: /^active_suppliers/ }).click();
  await p.getByRole('list', { name: 'Fields of active_suppliers' }).waitFor();
  await p.waitForTimeout(700);
}
export async function chooseQueryTable(p) {
  await previewQueryTable(p);
  await p.getByRole('button', { name: 'Use this table' }).click();
  await p.getByRole('dialog').waitFor({ state: 'hidden' });
  await p.waitForTimeout(700);
}

/** Open a concept, from the list on a phone, and confirm it. */
async function confirm(p, vp, name) {
  await p.getByRole('navigation', { name: 'Concepts without data' }).getByRole('button', { name: new RegExp(`^${name}`) }).click();
  await p.getByRole('button', { name: `Confirm ${name}` }).click();
  await p.getByText(`${name} is confirmed`).waitFor();
  if (vp === 'phone') await p.getByRole('button', { name: /7 concepts/ }).click();
}
export async function confirmThree(p, vp) {
  for (const name of ['Contract', 'Purchase request', 'Site']) await confirm(p, vp, name);
  if (vp === 'desktop') await p.getByRole('navigation', { name: 'Concepts without data' }).getByRole('button', { name: /^Supplier/ }).click();
  await p.waitForTimeout(500);
}
export async function connectAll(p, vp) {
  await confirmThree(p, vp);
  await confirm(p, vp, 'Supplier');
  await p.getByRole('button', { name: 'Connect 4 concepts' }).click();
  await p.waitForTimeout(2500);
}
