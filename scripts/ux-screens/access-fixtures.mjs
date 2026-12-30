// Sharing (ACC.9, #1383): the lists with owner and access, the Share dialog and the model page without its connection,
// in the shape of docs/specs/ACCESS-CONTROL.md. The content is that of docs/ux/mocks/access-control. Invented sample data only.

const CONTRIBUTOR = [
  'user_settings:read', 'user_settings:write', 'storage:read', 'storage:write', 'connections:read', 'connections:write', 'connections:delete', 'connections:test',
  'semantic_models:read', 'semantic_models:write', 'semantic_models:delete', 'semantic_models:generate', 'ontologies:read', 'ontologies:write', 'ontologies:delete',
  'data_agent:read', 'data_agent:write', 'data_agent:delete', 'data_imports:read', 'data_imports:write', 'data_imports:delete', 'llm_providers:read',
];

const VIEWER = ['user_settings:read', 'user_settings:write', 'connections:read', 'semantic_models:read', 'ontologies:read', 'data_agent:read', 'data_agent:write', 'data_agent:delete', 'data_imports:read', 'llm_providers:read'];

export function accessShots({ ago, page, adminPermissions, smField, smExt, smRow, smCounts, concept, link, answerCard }) {
  const person = (id, email, displayName, role, permissions) => ({
    id, email, displayName, profileImageUrl: null, roles: [{ name: role }], permissions, isActive: true, createdAt: ago(60 * 24 * 90), isSuperAdmin: role === 'admin',
    signInMethods: [{ provider: 'google', email, linkedAt: ago(60 * 24 * 60) }], password: { set: false, changedAt: null, mustChange: false },
    activeSessions: 1, passwordChangeRequired: false, timeZone: null,
  });
  const javier = person('u-javier', 'javier.castillo@example.com', 'Javier Castillo', 'admin', adminPermissions);
  const maria = person('u-maria', 'maria.lopez@example.com', 'María López', 'contributor', CONTRIBUTOR);
  const andres = person('u-andres', 'andres.vega@example.com', 'Andrés Vega', 'contributor', CONTRIBUTOR);
  const sofia = person('u-sofia', 'sofia.ramirez@example.com', 'Sofía Ramírez', 'viewer', VIEWER);
  const lucia = person('u-lucia', 'lucia.herrera@example.com', 'Lucía Herrera', 'viewer', VIEWER);
  const diego = person('u-diego', 'diego.morales@example.com', 'Diego Morales', 'contributor', CONTRIBUTOR);

  /** `access` of an item as `viewer` sees it; `shared` is only for the owner, and administrators own everything. */
  const access = (viewer, owner, shared = 'private', level = 'use', extra = {}) => {
    const own = viewer === owner || viewer.isSuperAdmin;
    return { level: own ? 'owner' : level, owner: { id: owner.id, displayName: owner.displayName }, ...(own ? { shared } : {}), ...extra };
  };

  const connection = (id, name, description, host, databaseName, minutes) => ({
    id, name, description, dbType: 'postgresql', host, port: 5432, databaseName, username: 'knecta_reader', hasCredential: true, useSsl: true, options: null,
    lastTestedAt: ago(minutes), lastTestResult: true, lastTestMessage: 'Connected', createdAt: ago(60 * 24 * 40), updatedAt: ago(minutes), capabilities: { discovery: true },
    access: access(javier, javier, 'some'),
  });
  const connections = [
    connection('c-fin', 'Finance warehouse', 'Invoices, budgets and the general ledger', 'finance-db.example.internal', 'finance', 42),
    connection('c-ops', 'Operations warehouse', 'Work orders, sites and crews', 'operations-db.example.internal', 'operations', 60 * 5),
  ];

  /** What someone who only uses a connection gets: no address, account or settings. */
  const asUsed = ({ id, name, description, dbType, databaseName, capabilities }) => ({ id, name, description, dbType, databaseName, capabilities, access: access(maria, javier) });

  // --- The semantic model "Finance model" -------------------------------------------------------------------------
  const invoiceFields = [
    smField('invoice_id', 'Invoice id', 'integer', 'Identifier of the invoice.', { pk: true }),
    smField('invoice_date', 'Invoice date', 'date', 'Day the supplier issued the invoice.', { time: true, ai: { synonyms: ['billing date'] } }),
    smField('supplier_id', 'Supplier id', 'integer', 'Supplier who sent the invoice.'),
    smField('cost_center_id', 'Cost center id', 'integer', 'Cost center the invoice is charged to.'),
    smField('status', 'Status', 'varchar', 'Stage of the invoice: received, approved or paid.'),
    smField('net_amount', 'Net amount', 'numeric', 'Amount of the invoice before tax.'),
  ];
  const dataset = (name, label, domain, extra = {}) => ({
    name, source: `finance.public.${name}`, primary_key: [`${name.replace(/ies$/, 'y').replace(/s$/, '')}_id`], fields: [], metrics: [], custom_extensions: smExt({ label, domain }), ...extra,
  });
  const datasets = [
    dataset('invoices', 'Invoices', 'Payables', { description: 'One row per supplier invoice, with its status, cost center and amount.', ai_context: { synonyms: ['bills', 'supplier invoices'], instructions: 'Use net amount for costs. Tax is in its own column.' }, fields: invoiceFields }),
    dataset('invoice_lines', 'Invoice lines', 'Payables'), dataset('suppliers', 'Suppliers', 'Payables'),
    dataset('cost_centers', 'Cost centers', 'Budgets'), dataset('budgets', 'Budgets', 'Budgets'), dataset('revenue', 'Revenue', 'Revenue'),
  ];
  const datasetRows = [['invoices', 6, 2], ['invoice_lines', 8, 0], ['suppliers', 7, 0], ['cost_centers', 5, 0], ['budgets', 6, 1], ['revenue', 9, 0]].map(([name, total, open], i) =>
    smRow(`ads-${i}`, 'dataset', name, name, name, {
      status: open ? 'needs_review' : 'accepted', counts: { total, needs_review: open, accepted: total - open, rejected: 0 },
      evidence: name === 'invoices' ? { profileStatus: 'profiled', rowCountEstimate: 38640, sampledRows: 1000 } : {},
    }));
  const fieldRows = invoiceFields.map((f, i) => smRow(`afd-${i}`, 'field', `invoices.${f.name}`, f.name, 'invoices', {
    status: ['invoice_date', 'net_amount'].includes(f.name) ? 'needs_review' : 'accepted',
    summary: { dataType: JSON.parse(f.custom_extensions[0].data).knecta.data_type, description: f.description, ...(f.dimension ? { isTime: true } : {}) },
    evidence: { profileStatus: 'profiled', sampledRows: 1000 },
  }));
  const listOf = (rows, q) => {
    const pageSize = Number(q.get('pageSize') ?? 50);
    return { items: rows.slice(0, pageSize), total: rows.length, page: 1, pageSize, totalPages: Math.max(1, Math.ceil(rows.length / pageSize)), modelVersion: 7 };
  };
  const financeModel = (viewer) => ({
    id: 'am-fin', name: 'Finance model', description: 'Invoices, suppliers, budgets, cost centers and revenue', connectionId: 'c-fin', databaseName: 'finance', status: 'ready',
    model: { version: '0.1.1', semantic_model: [{
      name: 'Finance model', datasets, relationships: [], metrics: [],
      ai_context: { instructions: 'Covers supplier invoices, budgets and revenue since 2023. Amounts are in USD. The fiscal year is the calendar year.', examples: ['Operating costs by quarter', 'Budget and actual cost by cost center'] },
      custom_extensions: smExt({ domains: [{ name: 'Payables', description: 'Invoices and suppliers', origin: 'ai', status: 'accepted' }, { name: 'Budgets', description: 'Budgets and cost centers', origin: 'ai', status: 'accepted' }, { name: 'Revenue', description: 'Income by month', origin: 'ai', status: 'accepted' }] }),
    }] },
    modelVersion: 7, tableCount: 6, fieldCount: 41, relationshipCount: 7, metricCount: 9, createdByUserId: maria.id, createdAt: ago(60 * 24 * 12), updatedAt: ago(90),
    connection: { name: 'Finance warehouse', dbType: 'postgresql' }, sources: [{ key: 'finance', connectionId: 'c-fin', connectionName: 'Finance warehouse', dbType: 'postgresql', databaseName: 'finance' }], specVersion: '0.1.1', specValid: true, specProblems: [], failedTables: [],
    lastRun: { id: 'ar-1', outcome: 'completed', failedTables: [] },
    access: access(viewer, maria, 'some', 'edit', viewer === andres ? { canReadWarehouse: false, missingSources: [{ sourceKey: 'finance', connectionName: 'Finance warehouse', ownerName: 'Javier Castillo' }] } : { canReadWarehouse: true, missingSources: [] }),
  });
  const salesModel = (viewer) => ({
    ...financeModel(viewer), id: 'am-sales', name: 'Sales model', description: 'Customers, orders and products', tableCount: 9, fieldCount: 84, relationshipCount: 11, metricCount: 12, updatedAt: ago(60 * 20),
    access: { ...access(viewer, andres, 'everyone'), canReadWarehouse: false },
  });
  const summary = { modelVersion: 7, ...smCounts(63, 5, 58, 0, 0), byKind: { dataset: smCounts(6, 2, 4, 0, 0), field: smCounts(41, 3, 38, 0, 0), relationship: smCounts(7, 0, 7, 0, 0), metric: smCounts(9, 0, 9, 0, 0) } };

  // --- The ontology "Finance" -------------------------------------------------------------------------------------
  const ontology = (id, name, description, modelName, nodes, rels, minutes, a) => ({
    id, name, description, semanticModelId: id === 'ao-fin' ? 'am-fin' : `am-${id}`, semanticModel: { name: modelName, status: 'ready' }, status: 'ready', nodeCount: nodes, relationshipCount: rels,
    errorMessage: null, createdByUserId: maria.id, createdAt: ago(minutes), updatedAt: ago(minutes), dataAgentEnabled: true, access: a,
  });
  const finance = (viewer, shared, level) => ontology('ao-fin', 'Finance', 'Revenue, costs, invoices and cost centers', 'Finance model', 56, 57, 60 * 24 * 9, access(viewer, maria, shared, level));
  const salesOntology = (viewer) => ontology('ao-sales', 'Sales', 'Customers, orders and products', 'Sales model', 84, 96, 60 * 24 * 6, access(viewer, andres, 'everyone'));

  const fin = (name, label, text, source, extra = {}) => concept(name, label, text, 'mapped', [source], { domain: 'Payables', ...extra });
  const concepts = [
    fin('Invoice', 'Invoice', 'A bill a supplier sends us', 'invoices', { linkCount: 4 }), fin('Supplier', 'Supplier', 'A company we buy from', 'suppliers'),
    fin('InvoiceLine', 'Invoice Line', 'One item of an invoice', 'invoice_lines'), fin('CostCenter', 'Cost Center', 'A team or site that costs are charged to', 'cost_centers', { linkCount: 2, domain: 'Budgets' }),
    fin('Budget', 'Budget', 'What a cost center plans to spend in a quarter', 'budgets', { domain: 'Budgets' }), fin('Payment', 'Payment', 'Money paid for an invoice', 'invoices'),
    fin('Revenue', 'Revenue', 'Income by month and cost center', 'revenue', { domain: 'Revenue' }),
  ];
  const relationships = [
    link('Supplier.sends', '{Supplier} sends {Invoice}', 'Supplier', 'Invoice', 'mapped', null), link('Invoice.has', '{Invoice} has {InvoiceLine}', 'Invoice', 'InvoiceLine', 'mapped', null),
    link('Invoice.charged_to', '{Invoice} is charged to {CostCenter}', 'Invoice', 'CostCenter', 'mapped'), link('CostCenter.has', '{CostCenter} has {Budget}', 'CostCenter', 'Budget', 'mapped', null),
    link('Payment.settles', '{Payment} settles {Invoice}', 'Payment', 'Invoice', 'mapped'), link('CostCenter.earns', '{CostCenter} earns {Revenue}', 'CostCenter', 'Revenue', 'mapped', null),
  ];
  const domains = ['Payables', 'Budgets', 'Revenue'];
  const names = concepts.map((c) => c.name);
  const pairs = relationships.map((r) => r.roles.map((x) => names.indexOf(x.concept)).sort((a, b) => a - b));
  const business = (p, q) => {
    if (/\/business$/.test(p)) return { ontologyId: 'ao-fin', exists: true, name: 'Finance', description: null, specVersion: '0.3.0.dev0', version: 4, counts: { concepts: 7, entityTypes: 7, valueTypes: 0, relationships: 6, mappings: 7 }, updatedAt: ago(80) };
    if (/\/business\/summary$/.test(p)) return { concepts: 7, valueTypes: 0, attributes: 28, links: 6, domains: domains.map((d) => ({ name: d, concepts: concepts.filter((c) => c.domain === d).length, attention: { none: 0, partial: 0, conflicting: 0 } })), domainLinks: [], status: { mapped: 7, partial: 0, conflicting: 0, none: 0 }, notConnected: 0, calculated: 0 };
    if (/\/business\/domains$/.test(p)) return { layerVersion: 4, domains: domains.map((d) => ({ name: d, description: null, concepts: concepts.filter((c) => c.domain === d).length })), unassigned: 0 };
    if (/\/business\/overview$/.test(p)) return { names, domain: concepts.map((c) => domains.indexOf(c.domain)), degree: names.map((_, i) => pairs.filter((l) => l.includes(i)).length), status: names.map(() => 3), domains, links: pairs.flat() };
    if (/\/business\/attributes$/.test(p)) return { layerVersion: 4, items: q.getAll('concept').map((c) => ({ concept: c, total: 3, attributes: [{ name: 'number', valueType: 'Text', identifier: true }, { name: 'name', valueType: 'Text', identifier: false }, { name: 'amount', valueType: 'Money', identifier: false }] })) };
    if (/\/business\/hierarchy$/.test(p)) return [];
    if (/\/neighbourhood$/.test(p)) return { center: 'Invoice', truncated: false, concepts, relationships, groups: [] };
    if (/\/business\/concepts$/.test(p)) {
      const rows = (q.get('connected') === 'false' ? [] : q.get('sort') === 'degree' ? [concepts[0]] : concepts).map((c) => ({ type: 'entity', degree: c.linkCount, statusReason: null, ...c }));
      return { items: rows, total: rows.length, page: 1, pageSize: 50, totalPages: 1 };
    }
    return undefined;
  };
  const graphOverview = {
    ontologyId: 'ao-fin', datasets: datasets.map((d, i) => ({ name: d.name, label: ['Invoices', 'Invoice lines', 'Suppliers', 'Cost centers', 'Budgets', 'Revenue'][i], fieldCount: [6, 8, 7, 5, 6, 9][i] })),
    relationships: [['invoices_to_suppliers', 0, 2], ['invoice_lines_to_invoices', 1, 0], ['invoices_to_cost_centers', 0, 3], ['budgets_to_cost_centers', 4, 3], ['revenue_to_cost_centers', 5, 3]].map(([name, from, to]) => ({ name, from, to })),
    metrics: [{ name: 'operating_cost', label: 'Operating cost', datasets: [0] }], totals: { datasets: 6, fields: 41, relationships: 5, metrics: 1 }, truncated: false,
  };

  // --- Home and chats of people who reach little (ACC.11, #1385) ----------------------------------------------------
  const homeOntology = { id: 'ao-fin', name: 'Finance', description: 'Revenue, costs, invoices and cost centers', conceptCount: 7, datasetCount: 6, verifiedAnswerCount: 8, valuesRefreshedAt: ago(120), outOfDate: false };
  const answered = (verified, caveatCount = 0) => ({ status: 'answered', mode: 'standard', verified, caveatCount });
  const recentChats = [
    { id: 'ach-1', name: 'Operating costs by quarter', ontologyId: 'ao-fin', ontologyName: 'Finance', updatedAt: ago(25), lastAnswer: answered(true) },
    { id: 'ach-2', name: 'Invoices over 30 days old by supplier', ontologyId: 'ao-fin', ontologyName: 'Finance', updatedAt: ago(60 * 3), lastAnswer: answered(false) },
    { id: 'ach-3', name: 'Budget and actual cost by cost center', ontologyId: 'ao-fin', ontologyName: 'Finance', updatedAt: ago(60 * 27), lastAnswer: answered(false) },
  ];
  const starters = ['Operating costs by quarter', 'Unpaid invoices by supplier', 'Budget and actual cost by cost center', 'Revenue by month this year'].map((text, i) => ({ text, source: i < 2 ? 'verified_query' : 'template' }));

  const rows = [['Q1 2026', 412300], ['Q2 2026', 438900], ['Q3 2026', 465200], ['Q4 2026', 431700]];
  const sql = "SELECT CONCAT('Q', EXTRACT(QUARTER FROM i.invoice_date), ' 2026') AS quarter,\n  SUM(i.net_amount) AS operating_cost\nFROM public.invoices i\nWHERE i.invoice_date >= DATE '2026-01-01' AND i.invoice_date < DATE '2027-01-01'\nGROUP BY 1\nORDER BY 1";
  const base = answerCard.messages[1].metadata;
  const costChat = {
    id: 'ach-1', name: 'Operating costs by quarter', ontologyId: 'ao-fin', ontology: { id: 'ao-fin', name: 'Finance', status: 'ready', datasetCount: 6, semanticModelId: 'am-fin' }, ownerId: sofia.id,
    createdAt: ago(60 * 26), updatedAt: ago(60 * 26), ontologyAccess: 'none', lastAnswer: answered(true),
    messages: [
      { id: 'amsg-1', chatId: 'ach-1', role: 'user', content: 'What were operating costs by quarter in 2026?', status: 'complete', createdAt: ago(60 * 26) },
      {
        id: 'amsg-2', chatId: 'ach-1', role: 'assistant', status: 'complete', createdAt: ago(60 * 26 - 1),
        content: `Operating costs were highest in the third quarter: **$465,200**.\n\nThey rose from $412,300 in the first quarter and fell to $431,700 in the fourth.\n\n| Quarter | Operating cost |\n|---|---:|\n${rows.map(([a, b]) => `| ${a} | $${b.toLocaleString('en-US')} |`).join('\n')}`,
        metadata: {
          ...base, datasetsUsed: ['invoices'], toolCalls: [{ phase: 'executor', name: 'query_database', args: { sql }, result: '4 rows' }], verifiedQueryUsed: { id: 'avq-1', question: 'Operating costs by quarter' }, caveats: [],
          dataLineage: { datasets: ['invoices'], joins: [], grain: 'quarter', rowCount: 4, timeWindow: '1 January to 31 December 2026' },
          evidence: {
            ...base.evidence, concepts: [{ name: 'Invoice', definition: 'A bill a supplier sends us.', rulesApplied: [] }], path: [], mappings: [{ concept: 'Invoice', dataset: 'invoices', fields: ['invoice_date', 'net_amount'] }],
            metrics: [{ name: 'operating_cost', expression: 'SUM(net_amount)', fingerprint: 'f1', usage: 'verbatim' }], datasets: ['invoices'], columns: ['invoices.invoice_date', 'invoices.net_amount'], joins: [],
            filters: [], timeWindow: '1 January to 31 December 2026', grain: 'quarter', queries: [{ queryId: 'step-1', sql, engine: 'warehouse', rowCount: 4, truncated: false, executedAt: ago(60 * 26 - 1) }],
            verifiedQuery: { id: 'avq-1', question: 'Operating costs by quarter', verifiedBy: 'María López', verifiedAt: ago(60 * 24 * 12) }, checks: [{ name: 'row_count', outcome: 'ok', detail: '4 rows' }], caveats: [],
          },
          stepResults: [{
            stepId: 1, description: 'Operating costs by quarter', strategy: 'sql', sqlResult: { rowCount: 4, columns: ['quarter', 'operating_cost'], data: '', truncated: false, rows },
            columns: [{ name: 'quarter', label: 'Quarter', type: 'string' }, { name: 'operating_cost', label: 'Operating cost', type: 'number' }],
            chartSpec: { type: 'bar', title: 'Operating costs by quarter', xAxisLabel: 'Quarter', yAxisLabel: 'Operating cost', layout: 'vertical', categories: rows.map((r) => r[0]), series: [{ label: 'Operating cost', data: rows.map((r) => r[1]) }], alternatives: ['bar', 'line'] },
          }],
        },
      },
    ],
  };
  const chatList = [costChat, ...recentChats.slice(1).map((c) => ({ ...c, ontology: { id: c.ontologyId, name: c.ontologyName }, createdAt: c.updatedAt, ownerId: sofia.id, ontologyAccess: 'none' }))];
  /** Of someone who reaches this many of each and may not create a connection. */
  const home = (state, counts, extra = {}) => ({
    state, defaultOntologyId: null, ontologies: [], recentChats: [], attention: [], counts: { connections: 0, semanticModels: 0, ontologies: 0, dataImports: 0, ...counts }, canCreateConnections: false, setup: null, sectionErrors: [], ...extra,
  });
  const viewerHome = home('ready', { ontologies: 1 }, { defaultOntologyId: 'ao-fin', ontologies: [homeOntology], recentChats });

  // --- Who has access ---------------------------------------------------------------------------------------------
  const user = (p) => ({ kind: 'user', id: p.id, name: p.displayName, detail: p.email });
  const FINANCE_ANALYSTS = { kind: 'group', id: 'g-finance', name: 'Finance analysts', detail: 2 };
  const sharing = (owner, ...grants) => ({
    owner: { id: owner.id, displayName: owner.displayName }, myLevel: 'owner', canShare: true, everyone: null, everyoneGrantId: null,
    grants: grants.map(([subject, level], i) => ({ id: `ag-${i}`, subject, level })),
  });
  const SHARING = {
    '/connections/c-fin/access': sharing(javier, [user(maria), 'use']),
    '/semantic-models/am-fin/access': sharing(maria, [user(andres), 'edit']),
    '/ontologies/ao-fin/access': sharing(maria, [FINANCE_ANALYSTS, 'use']),
  };
  const SUBJECTS = [user(andres), { kind: 'group', id: 'g-andes', name: 'Andes region', detail: 5 }];

  /** Answers of one signed-in person; `own` comes first. */
  const as = (user, own = () => undefined) => (method, path) => {
    if (method !== 'GET') return undefined;
    const p = path.replace(/^\/api/, '').split('?')[0];
    const q = new URLSearchParams(path.split('?')[1] ?? '');
    const mine = own(p, q);
    if (mine !== undefined) return mine;
    if (p === '/auth/me') return user;
    if (p === '/user-settings') return { theme: 'dark', profile: { displayName: user.displayName, useProviderImage: true, customImageUrl: null }, defaultProvider: 'p-1', updatedAt: ago(60), version: 3 };
    if (/\/starter-questions$/.test(p)) return { ontologyId: 'ao-fin', questions: starters };
    if (p === '/connections') return page(connections.map((c) => (user === javier ? c : asUsed(c))));
    if (SHARING[p]) return SHARING[p];
    if (p === '/access/subjects') return SUBJECTS;
    if (p === '/ontologies') return page([finance(user, 'some'), salesOntology(user)]);
    if (p === '/semantic-models') return page([financeModel(user), salesModel(user)]);
    if (p.startsWith('/ontologies/ao-fin/business')) return business(p, q);
    if (/^\/ontologies\/ao-fin\/graph\/overview$/.test(p)) return graphOverview;
    if (/^\/ontologies\/ao-fin\/(verified-queries|answer-feedback)$/.test(p)) return { items: [], total: 0, page: 1, pageSize: 20, totalPages: 1 };
    if (/^\/semantic-models\/am-fin\/elements\/summary$/.test(p)) return summary;
    if (/^\/semantic-models\/am-fin\/elements$/.test(p)) {
      const kind = q.get('kind');
      let rows = kind === 'dataset' ? datasetRows : kind === 'field' ? fieldRows : [];
      const ds = q.get('dataset');
      if (ds) rows = rows.filter((r) => r.dataset === ds);
      return listOf(rows, q);
    }
    const el = p.match(/^\/semantic-models\/am-fin\/elements\/([^/]+)$/);
    if (el) {
      const row = [...fieldRows, ...datasetRows].find((r) => r.id === el[1]) ?? fieldRows[0];
      return { ...row, fragment: invoiceFields.find((f) => `invoices.${f.name}` === row.key) ?? null, regeneratedProposal: null, modelVersion: 7 };
    }
    if (/^\/semantic-models\/am-fin\/runs$/.test(p)) return [];
    if (/^\/semantic-models\/am-fin$/.test(p)) return financeModel(user);
    return undefined;
  };
  const DESKTOP_AND_PHONE = ['desktop', 'phone'];
  const BOTH_MODES = ['light', 'dark'];
  /** Nothing has the pointer in the picture. */
  const rest = async (p) => { await p.mouse.move(2, 2); await p.waitForTimeout(500); };
  const openShare = async (p, vp) => {
    if (vp === 'phone') { await p.locator('main').getByRole('button', { name: 'More', exact: true }).first().click(); await p.getByRole('menuitem', { name: 'Share', exact: true }).click(); }
    else await p.getByRole('button', { name: 'Share', exact: true }).click();
    await p.getByText('Everyone else').waitFor();
    await rest(p);
  };
  const shot = (name, path, user, extra = {}) => ({ name, path, viewports: DESKTOP_AND_PHONE, modes: BOTH_MODES, settle: 1200, respond: as(user), action: rest, ...extra });
  const privateFinance = as(maria, (p) => (p === '/ontologies' ? page([finance(maria, 'private'), salesOntology(maria)]) : undefined));
  const financePage = (viewer, level) => as(viewer, (p) => (p === '/ontologies/ao-fin' ? finance(viewer, 'some', level) : undefined));

  // --- Administration: Groups and Access review (ACC.10, #1384) ----------------------------------------------------
  const named = ({ id, displayName }) => ({ id, displayName });
  const group = (id, name, description, members, grantCount) => ({ id, name, description, memberCount: members.length, members: members.map(named), grantCount });
  const GROUPS = [
    group('g-modelers', 'Data modelers', 'Build semantic models and ontologies', [maria, andres], 2),
    group('g-finance', 'Finance analysts', 'Ask about revenue, costs and invoices', [sofia, lucia], 1),
    group('g-operations', 'Operations', 'Work orders, sites and crews', [diego], 1),
  ];
  const toGroup = (i) => ({ kind: 'group', id: GROUPS[i].id, name: GROUPS[i].name, detail: GROUPS[i].memberCount });
  const reviewed = (type, id, name, owner, peopleCount, grants = [], everyone = null) => ({
    type, id, name, owner: owner && named(owner), everyone, grants: grants.map(([subject, level]) => ({ id: `${id}-grant`, subject, level })), grantCount: grants.length, peopleCount,
  });
  const REVIEW = [
    reviewed('ontology', 'ao-fin', 'Finance', maria, 3, [[toGroup(1), 'use']]),
    reviewed('ontology', 'ao-ops', 'Operations', diego, 1),
    reviewed('ontology', 'ao-sales', 'Sales', andres, 6, [], 'use'),
    reviewed('semantic_model', 'am-fin', 'Finance model', maria, 2, [[user(andres), 'edit']]),
    reviewed('semantic_model', 'am-ops', 'Operations model', diego, 1),
    reviewed('semantic_model', 'am-sales', 'Sales model', andres, 2, [[toGroup(0), 'edit']]),
    reviewed('connection', 'c-fin', 'Finance warehouse', javier, 1, [[user(maria), 'use']]),
    reviewed('connection', 'c-ops', 'Operations warehouse', javier, 1, [[toGroup(2), 'use']]),
    // AI models (#1392) have no owner. Claude Sonnet is the default, so everyone can use it; the names are those of the LLM providers page
    reviewed('ai_model', 'lm-3', 'Claude Haiku', null, 0),
    reviewed('ai_model', 'lm-2', 'Claude Opus', null, 2, [[toGroup(0), 'use']]),
    reviewed('ai_model', 'lm-1', 'Claude Sonnet', null, 6, [], 'use'),
  ];
  const listed = (items) => ({ items, total: items.length, page: 1, pageSize: 20, totalPages: 1 });
  const administration = as(javier, (p, q) => {
    if (p === '/groups') return listed(GROUPS);
    if (p === '/access/review') return listed(REVIEW);
    if (p === '/users') return listed([maria, andres, sofia, lucia, diego].filter((u) => u.displayName.toLowerCase().includes((q.get('search') ?? '').toLowerCase())));
    return undefined;
  });
  const pick = async (p, field, text) => {
    await p.getByRole('combobox', { name: field }).fill(text);
    await p.getByRole('option').first().click();
  };
  const adminShot = (name, path, extra) => shot(name, `/admin/settings/${path}`, javier, { respond: administration, ...extra });
  const homeOf = (user, summary) => as(user, (p) => (p === '/home/summary' ? summary : undefined));

  return [
    shot('access-home-viewer', '/', sofia, { respond: homeOf(sofia, viewerHome) }),
    shot('access-nothing-shared', '/', lucia, { respond: homeOf(lucia, home('nothing_shared', {})) }),
    shot('access-not-found', '/ontologies/ao-fin', diego, { mock: (_method, p) => (/^\/api\/ontologies\/ao-fin/.test(p) ? { status: 404, json: { code: 'NOT_FOUND', message: 'Ontology with ID ao-fin not found' } } : undefined) }),
    // The chat has no public link, which the API answers with 404: nothing is offered to share.
    shot('access-chat-removed', '/agent/ach-1', sofia, { settle: 2000, mock: (_method, p) => (/\/data-agent\/chats\/ach-1\/share$/.test(p) ? { status: 404, json: { code: 'NOT_FOUND', message: 'No active share found' } } : undefined), respond: as(sofia, (p) => {
      if (p === '/home/summary') return home('nothing_shared', {}, { recentChats: recentChats.map((c) => ({ ...c, ontologyAccess: 'none' })) });
      if (p === '/data-agent/chats') return page(chatList);
      if (p === '/data-agent/chats/ach-1') return costChat;
      return undefined;
    }) }),
    shot('access-connections', '/connections', javier),
    shot('access-connections-used', '/connections', maria),
    shot('access-ontologies', '/ontologies', maria, { respond: privateFinance }),
    shot('access-semantic-models', '/semantic-models', andres),
    shot('access-share-connection', '/connections', javier, { dialog: true, action: async (p) => {
      await p.getByRole('button', { name: 'Share connection Finance warehouse' }).click();
      await p.getByText('Everyone else').waitFor();
      await rest(p);
    } }),
    shot('access-share-ontology', '/ontologies/ao-fin', maria, { settle: 2500, dialog: true, respond: financePage(maria), action: openShare }),
    shot('access-share-search', '/ontologies/ao-fin', maria, { settle: 2500, dialog: true, modes: ['dark'], respond: financePage(maria), action: async (p, vp) => {
      await openShare(p, vp);
      await p.getByRole('combobox', { name: 'Person or group' }).fill('and');
      await p.getByRole('option').first().waitFor();
      await rest(p);
    } }),
    shot('access-share-everyone', '/ontologies/ao-fin', maria, { settle: 2500, dialog: true, modes: ['dark'], respond: financePage(maria), action: async (p, vp) => {
      await openShare(p, vp);
      await p.getByRole('combobox', { name: 'Access of everyone else' }).click();
      await p.getByRole('option', { name: 'Can use' }).click();
      await p.getByText('Share with everyone?').waitFor();
      await rest(p);
    } }),
    shot('access-share-semantic-model', '/semantic-models/am-fin', maria, { settle: 1500, dialog: true, action: openShare }),
    shot('access-ontology-can-use', '/ontologies/ao-fin', andres, { settle: 2500, modes: ['dark'], respond: financePage(andres, 'use') }),
    shot('access-model-without-connection', '/semantic-models/am-fin/datasets?dataset=invoices', andres, { settle: 1500 }),
    shot('access-overview-without-connection', '/semantic-models/am-fin', andres, { settle: 1500, modes: ['dark'], tall: true }),
    adminShot('access-groups', 'groups'),
    adminShot('access-new-group', 'groups', { dialog: true, action: async (p) => {
      await p.getByRole('button', { name: 'New group' }).click();
      await p.getByLabel(/^Name/).fill('Finance analysts');
      await p.getByLabel('Description (optional)').fill('Ask about revenue, costs and invoices');
      await pick(p, 'Members', 'sof');
      await pick(p, 'Members', 'luc');
      await p.getByLabel(/^Name/).focus();
      await rest(p);
    } }),
    adminShot('access-delete-group', 'groups', { dialog: true, modes: ['dark'], action: async (p) => { await p.getByRole('button', { name: 'Delete Finance analysts' }).click(); await rest(p); } }),
    adminShot('access-review', 'access-review', { tall: true }),
    adminShot('access-review-manage', 'access-review', { modes: ['dark'], action: async (p) => { await p.getByRole('button', { name: 'Manage Finance', exact: true }).click(); await rest(p); } }),
    adminShot('access-change-owner', 'access-review', { dialog: true, action: async (p) => {
      await p.getByRole('button', { name: 'Manage Finance', exact: true }).click();
      await p.getByRole('menuitem', { name: 'Change owner' }).click();
      await pick(p, 'New owner', 'andr');
      await rest(p);
    } }),
    adminShot('access-connections-switch', 'access-review', { dialog: true, modes: ['dark'], action: async (p) => { await p.getByLabel('Contributors can create connections').click(); await p.getByText('Let Contributors create connections?').waitFor(); await rest(p); } }),
  ];
}
