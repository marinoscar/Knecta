// #1229: an ontology that starts from the business. `o-supply` has concepts and
// no semantic model, `o-new` is the same with no concept yet. Invented content,
// as in docs/ux/mocks/business-first-ontology. One concept has a long
// description and one is not connected, so a picture shows both without overlap.

/** `modelOntology`: an ontology with a semantic model, shown beside them in the list. */
export function businessFirstFixtures({ ago, modelOntology }) {
  const ontology = (over) => ({
    semanticModelId: null, semanticModel: null, sourceModelVersion: null, status: 'ready', nodeCount: 0, relationshipCount: 0, errorMessage: null,
    dataAgentEnabled: true, build: null, deletion: null, createdByUserId: 'u-1', createdAt: ago(60 * 24), updatedAt: ago(60), ...over,
  });
  const SUPPLY = ontology({ id: 'o-supply', name: 'Supplier management', description: 'How we choose, contract and pay the companies we buy from' });
  const EMPTY = ontology({ id: 'o-new', name: 'Workplace safety', description: 'How we report and follow up incidents at our sites' });

  // #1292: an ontology with domains and no concept yet.
  const AREAS = ontology({ id: 'o-areas', name: 'Site operations', description: 'How we run and look after our sites' });
  const AREA_DOMAINS = [
    { name: 'Equipment', description: null, concepts: 0 },
    { name: 'Sites', description: 'The places where we work: offices, warehouses and yards, and who is responsible for each one', concepts: 0 },
    { name: 'Training', description: 'Courses people must take, and when they expire', concepts: 0 },
    { name: 'Visitors', description: null, concepts: 0 },
  ];

  const concept = (name, displayName, summary, attributes, links) => ({
    name, displayName, domain: 'Purchasing', kindOf: [], summary, linkCount: links, attributeCount: attributes, status: 'none', calculated: false, sources: [],
  });
  const CONCEPTS = [
    concept('PurchaseRequest', 'Purchase request', 'A site asks to buy goods or services', 4, 2),
    concept('Supplier', 'Supplier', 'A company approved to sell to us, after a check of its finances, its insurance and its safety record, which is repeated every year while we buy from it.', 4, 3),
    concept('RiskAssessment', 'Risk assessment', 'Yearly review of a supplier', 3, 1),
    concept('Site', 'Site', 'A place where we work and receive goods', 2, 2),
    concept('Contract', 'Contract', 'Agreed terms with a supplier', 4, 3),
    concept('Invoice', 'Invoice', 'What a supplier charges us', 3, 1),
  ];
  const ALONE = concept('BuyingPolicy', 'Buying policy', 'The rules on who may buy what, for how much and with whose approval, written once for the whole company and kept by the purchasing team.', 2, 0);
  const ALL = [...CONCEPTS, ALONE];
  const link = (from, name, words, to) => ({
    key: `${from}.${name}`, kind: 'link', verbalizes: [`{${from}} ${words} {${to}}`], multiplicity: 'ManyToOne', calculated: false, status: 'none',
    roles: [{ concept: from, roleName: null, position: 0 }, { concept: to, roleName: null, position: 1 }],
  });
  const LINKS = [
    link('PurchaseRequest', 'placed_with', 'is placed with', 'Supplier'),
    link('Supplier', 'rated_by', 'is rated by', 'RiskAssessment'),
    link('PurchaseRequest', 'for_site', 'is for', 'Site'),
    link('Supplier', 'holds', 'holds', 'Contract'),
    link('Contract', 'covers', 'covers', 'Site'),
    link('Invoice', 'billed_under', 'is billed under', 'Contract'),
  ];
  const summary = {
    concepts: ALL.length, valueTypes: 6, attributes: 22, links: LINKS.length, domains: [{ name: 'Purchasing', concepts: ALL.length, attention: { none: ALL.length, partial: 0, conflicting: 0 } }],
    domainLinks: [], status: { mapped: 0, partial: 0, conflicting: 0, none: ALL.length }, notConnected: 1, calculated: 0,
  };
  const NO_CONCEPTS = { concepts: 0, valueTypes: 0, attributes: 0, links: 0, domains: [], domainLinks: [], status: { mapped: 0, partial: 0, conflicting: 0, none: 0 }, notConnected: 0, calculated: 0 };
  const record = (o, counts) => ({ ontologyId: o.id, exists: counts.entityTypes > 0, name: o.name, description: null, specVersion: '0.3.0.dev0', version: counts.entityTypes, counts, updatedAt: null });

  const detail = (c) => {
    const words = { multiplicity: 'ManyToOne', calculated: false, status: 'none', statusReason: 'no_link_mapping' };
    return {
      name: c.name, type: 'EntityType', version: 1, origin: 'user', reviewStatus: 'reviewed', displayName: c.displayName, domain: c.domain, synonyms: [], calculated: false,
      document: { name: c.name, type: 'EntityType', description: c.summary }, attributes: ['name', 'number', 'status', 'opened_on'].slice(0, c.attributeCount).map((name) => ({ key: `${c.name}.${name}`, name, kind: 'attribute', concepts: ['String'], verbalizes: [`{${c.name}} has {String}`], ...words })),
      flags: [], links: LINKS.filter((l) => l.roles[0].concept === c.name).map((l) => ({ ...words, key: l.key, name: l.key.split('.')[1], kind: 'link', concepts: [l.roles[1].concept], verbalizes: l.verbalizes })),
      rules: [], kindOf: [], subtypes: [], inherited: [], referencedBy: [], hasMapping: false, updatedAt: ago(60), status: 'none', statusReason: 'no_object_mapping', statusReasons: ['no_object_mapping'], sources: [],
    };
  };

  // #1235: the Data gaps tab, and what a chat says when data is missing.
  const gap = (kind, name, displayName, questions, people, last, domain = 'Purchasing') => ({
    kind, name, concept: name.split('.')[0], displayName, conceptDisplayName: ALL.find((c) => c.name === name.split('.')[0]).displayName, domain, questions, people, lastAskedAt: last === null ? null : ago(last),
  });
  const GAPS = [
    gap('concept', 'Supplier', 'Supplier', 14, 6, 120),
    gap('attribute', 'Contract.end_date', 'Contract · End date', 9, 5, 120),
    gap('attribute', 'Supplier.risk_level', 'Supplier · Risk level', 8, 4, 120),
    gap('relationship', 'Supplier.holds', 'Supplier holds Contract', 5, 3, 60 * 26),
    gap('concept', 'PurchaseRequest', 'Purchase request', 3, 2, 60 * 24 * 3),
    gap('concept', 'Invoice', 'Invoice', 1, 1, 60 * 24 * 9, 'Finance'),
    gap('concept', 'Site', 'Site', 0, 0, null, 'Operations'),
    gap('attribute', 'RiskAssessment.last_review_date', 'Risk assessment · Date of the last yearly review of the supplier and its insurance', 0, 0, null, null),
  ];
  const gapsPage = (items, total, summary, over = {}) => ({
    items, total, page: 1, pageSize: 25, totalPages: Math.ceil(total / 25), summary: { olderAnswersNotCounted: false, ...summary }, domains: ['Finance', 'Operations', 'Purchasing'],
    countsRecorded: true, countsReason: null, from: ago(60 * 24 * 30), to: ago(0), ...over,
  });
  const isGaps = (method, path) => method === 'GET' && /\/ontologies\/[^/]+\/data-gaps(\?|$)/.test(path);
  const gaps = (method, path) => (isGaps(method, path) ? gapsPage(GAPS, 32, { withoutData: 32, allItems: 32, questions: 18, people: 7 }) : respond(method, path));
  /** Part of the answers of the period are from before gaps were recorded. */
  const gapsOlder = (method, path) => (isGaps(method, path) ? gapsPage(GAPS, 32, { withoutData: 32, allItems: 32, questions: 18, people: 7, olderAnswersNotCounted: true }) : respond(method, path));
  /** Question usage is switched off: the items, without counts. */
  const gapsNotRecorded = (method, path) =>
    isGaps(method, path)
      ? gapsPage(GAPS.map((g) => ({ ...g, questions: null, people: null, lastAskedAt: null })), 32, { withoutData: 32, allItems: 32, questions: null, people: null }, { countsRecorded: false, countsReason: 'usage_off' })
      : respond(method, path);
  /** An ontology with data, where a few items still have none. */
  const gapsWithData = (method, path) => (isGaps(method, path) ? gapsPage([GAPS[2], GAPS[7]], 2, { withoutData: 2, allItems: 32, questions: 8, people: 4 }) : undefined);

  /** Supplier management after its data was connected (connect-data-fixtures.mjs): 19 of 32 items have data (#1237). */
  const notAsked = (kind, name, displayName) => gap(kind, name, displayName, 0, 0, null);
  const LEFT = [
    GAPS[2], GAPS[5], notAsked('concept', 'BuyingPolicy', 'Buying policy'), notAsked('attribute', 'BuyingPolicy.approval_limit', 'Buying policy · Approval limit'), notAsked('attribute', 'BuyingPolicy.approver', 'Buying policy · Approver'),
    notAsked('attribute', 'Invoice.invoice_number', 'Invoice · Invoice number'), notAsked('attribute', 'Invoice.total', 'Invoice · Total'), notAsked('relationship', 'Invoice.billed_under', 'Invoice is billed under Contract'),
    notAsked('attribute', 'PurchaseRequest.needed_by', 'Purchase request · Needed by'), notAsked('concept', 'RiskAssessment', 'Risk assessment'), notAsked('attribute', 'RiskAssessment.reviewed_on', 'Risk assessment · Reviewed on'),
    notAsked('attribute', 'RiskAssessment.result', 'Risk assessment · Result'), notAsked('relationship', 'Supplier.rated_by', 'Supplier is rated by Risk assessment'),
  ];
  const gapsConnected = (method, path) => (isGaps(method, path) ? gapsPage(LEFT, LEFT.length, { withoutData: LEFT.length, allItems: 32, questions: 9, people: 4 }) : undefined);

  const QUESTION = 'Which suppliers have a contract that ends in the next 90 days, and which of them are high risk?';
  const needed = [
    { name: 'Supplier', displayName: 'Supplier', definition: 'A company approved to sell goods or services to us' },
    { name: 'Contract.end_date', displayName: 'Contract · End date', definition: 'The day the agreed terms stop applying' },
    { name: 'Supplier.risk_level', displayName: 'Supplier · Risk level', definition: 'How exposed we are if this supplier fails: low, medium or high' },
  ];
  const refused = {
    businessOnly: true,
    cannotAnswer: { reason: 'no_data_yet', detail: 'The business model defines what the question needs, but no data is mapped to it.', missingConcepts: needed.map((n) => n.displayName), concepts: needed },
    dataGaps: needed.map((n) => ({ ...n, kind: n.name.includes('.') ? 'attribute' : 'concept' })),
    followUps: [{ text: 'What is a Site?', kind: 'detail' }, { text: 'What is an Invoice?', kind: 'detail' }],
    durationMs: 1_900,
  };
  const REFUSAL_TEXT = `The business model defines Supplier, Contract · End date and Supplier · Risk level, but no data is mapped to them. No query was run.\n\n${needed.map((n) => `- **${n.displayName}** (business model): ${n.definition}`).join('\n')}`;
  const ENDING = [['Talleres Quirós', 'CT-2041', '2027-01-29'], ['Grupo Andino Logística', 'CT-1987', '2027-02-12'], ['Suministros del Pacífico', 'CT-2110', '2027-02-28']];
  const partial = {
    plan: { complexity: 'simple', intent: 'Contracts that end soon', steps: [{ id: 1, description: 'Contracts that end in the next 90 days', strategy: 'sql', datasets: ['contracts', 'suppliers'] }] },
    stepResults: [{
      stepId: 1, description: 'Contracts that end in the next 90 days', strategy: 'sql',
      sqlResult: { rowCount: 3, columns: ['supplier', 'contract', 'ends_on'], data: '', truncated: false, rows: ENDING },
      columns: [{ name: 'supplier', label: 'Supplier', type: 'string' }, { name: 'contract', label: 'Contract', type: 'string' }, { name: 'ends_on', label: 'Ends on', type: 'date' }],
    }],
    dataGaps: [{ ...needed[2], kind: 'attribute' }],
    partialGaps: [{ ...needed[2], kind: 'attribute', leftOut: 'filter' }],
    durationMs: 7_400,
  };
  const PARTIAL_TEXT = 'I cannot say which of them are high risk: Supplier has data, but its risk level does not. This list is not filtered by risk.\n\n**3 suppliers have a contract that ends in the next 90 days.** The first is Talleres Quirós, on January 29.';
  const answers = { 'ch-gaps': [REFUSAL_TEXT, refused], 'ch-partial': [PARTIAL_TEXT, partial] };
  const thread = (id) => [
    { id: `${id}-q`, chatId: id, role: 'user', content: QUESTION, status: 'complete', createdAt: ago(13) },
    { id: `${id}-a`, chatId: id, role: 'assistant', content: answers[id][0], status: 'complete', createdAt: ago(12), metadata: answers[id][1], feedback: null },
  ];
  /** The two chats, and the public view of each at `/share/<chat id>`. */
  const chats = (method, path) => {
    const m = method === 'GET' ? /\/data-agent\/(chats|share)\/(ch-gaps|ch-partial)$/.exec(path) : null;
    if (!m) return undefined;
    const name = 'Contracts ending soon';
    if (m[1] === 'share') return { chatName: name, ontologyName: SUPPLY.name, sharedAt: ago(5), messages: thread(m[2]) };
    return {
      id: m[2], name, ontologyId: 'o-supply', ontology: { id: 'o-supply', name: SUPPLY.name, status: 'ready', datasetCount: 0, semanticModelId: null, dataAgentEnabled: true },
      ownerId: 'u-1', createdAt: ago(13), updatedAt: ago(12), messages: thread(m[2]),
    };
  };

  const respond = (method, path) => {
    const [p, query = ''] = path.replace(/^\/api/, '').split('?');
    const q = new URLSearchParams(query);
    if (method !== 'GET') return undefined;
    if (p === '/ontologies') return { items: [SUPPLY, modelOntology], total: 2, page: 1, pageSize: 20, totalPages: 1 };
    const own = /^\/ontologies\/(o-supply|o-new|o-areas)(\/.*)?$/.exec(p);
    if (!own) return undefined;
    const o = own[1] === 'o-supply' ? SUPPLY : own[1] === 'o-areas' ? AREAS : EMPTY;
    const rest = own[2] ?? '';
    if (rest === '') return o;
    if (rest === '/business') return record(o, o === SUPPLY ? { concepts: 13, entityTypes: ALL.length, valueTypes: 6, relationships: 28, mappings: 0, domains: 1 } : { concepts: 0, entityTypes: 0, valueTypes: 0, relationships: 0, mappings: 0, domains: o === AREAS ? AREA_DOMAINS.length : 0 });
    if (rest === '/business/summary') {
      if (o !== AREAS) return o === SUPPLY ? summary : NO_CONCEPTS;
      return { ...NO_CONCEPTS, domains: AREA_DOMAINS.map((d) => ({ name: d.name, concepts: 0, attention: { none: 0, partial: 0, conflicting: 0 } })) };
    }
    if (rest === '/business/domains') {
      if (o === AREAS) return { layerVersion: 4, domains: AREA_DOMAINS, unassigned: 0 };
      return { layerVersion: 7, domains: o === SUPPLY ? [{ name: 'Purchasing', description: 'Buying goods and services, and paying for them', concepts: ALL.length }] : [], unassigned: 0 };
    }
    if (rest === '/business/hierarchy') return [];
    if (rest === '/business/concepts') {
      const rows = (q.get('connected') === 'false' ? [ALONE] : q.get('sort') === 'degree' ? [CONCEPTS[1]] : [...ALL].sort((a, b) => a.displayName.localeCompare(b.displayName)))
        .map((c) => ({ type: 'entity', degree: c.linkCount, statusReason: 'no_object_mapping', ...c }));
      return { items: rows, total: rows.length, page: 1, pageSize: Number(q.get('pageSize') ?? 50), totalPages: 1 };
    }
    const one = /^\/business\/concepts\/([^/]+)(\/neighbourhood|\/mapping)?$/.exec(rest);
    const c = one && ALL.find((x) => x.name === decodeURIComponent(one[1]));
    if (!c) return undefined;
    if (one[2] === '/mapping') return { concept: c.name, version: 1, mapping: null };
    if (one[2] === '/neighbourhood') return { center: c.name, truncated: false, groups: [], ...(c === ALONE ? { concepts: [ALONE], relationships: [] } : { concepts: CONCEPTS, relationships: LINKS }) };
    return detail(c);
  };
  // #1255: few concepts with many links between them, around the one that three others link to.
  const BUYING = [
    concept('Product', 'Product', 'Goods or a service we can buy', 3, 3),
    concept('SupplierOrder', 'Supplier order', 'What we ask a supplier to deliver, and by when', 4, 4),
    concept('SupplierContract', 'Supplier contract', 'The terms and prices agreed with a supplier for a period', 4, 3),
    concept('Supplier', 'Supplier', 'A company approved to sell to us', 4, 4),
    concept('SupplierInvoice', 'Supplier invoice', 'What a supplier charges us', 3, 2),
  ];
  const BUYING_LINKS = [
    link('SupplierOrder', 'asks_for', 'asks for', 'Product'),
    link('SupplierOrder', 'placed_with', 'is placed with', 'Supplier'),
    link('SupplierOrder', 'made_under', 'is made under', 'SupplierContract'),
    link('SupplierContract', 'signed_with', 'is signed with', 'Supplier'),
    link('SupplierContract', 'covers', 'covers', 'Product'),
    link('Supplier', 'supplies', 'supplies', 'Product'),
    link('SupplierInvoice', 'bills', 'bills', 'SupplierOrder'),
    link('SupplierInvoice', 'sent_by', 'is sent by', 'Supplier'),
  ];
  const buying = (method, path) => {
    const p = path.replace(/^\/api/, '').split('?')[0];
    const base = '/ontologies/o-supply/business';
    if (method !== 'GET' || !p.startsWith(base)) return respond(method, path);
    const rest = p.slice(base.length);
    if (rest === '') return record(SUPPLY, { concepts: 11, entityTypes: BUYING.length, valueTypes: 6, relationships: 26, mappings: 0, domains: 1 });
    if (rest === '/summary') {
      const none = { mapped: 0, partial: 0, conflicting: 0, none: BUYING.length };
      return { ...summary, concepts: BUYING.length, attributes: 18, links: BUYING_LINKS.length, domains: [{ name: 'Purchasing', concepts: BUYING.length, attention: { none: BUYING.length, partial: 0, conflicting: 0 } }], status: none, notConnected: 0 };
    }
    if (rest === '/concepts') {
      const rows = path.includes('connected=false') ? [] : path.includes('sort=degree') ? [BUYING[0]] : BUYING;
      return { items: rows.map((c) => ({ type: 'entity', degree: c.linkCount, statusReason: 'no_object_mapping', ...c })), total: rows.length, page: 1, pageSize: 50, totalPages: 1 };
    }
    if (rest.endsWith('/neighbourhood')) return { center: 'Product', truncated: false, groups: [], concepts: BUYING, relationships: BUYING_LINKS };
    return respond(method, path);
  };
  return { respond, buying, gaps, gapsOlder, gapsNotRecorded, gapsWithData, gapsConnected, chats };
}
