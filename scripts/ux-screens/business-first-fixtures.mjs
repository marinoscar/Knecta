// #1229: an ontology that starts from the business. `o-supply` has concepts and
// no semantic model, `o-new` is the same with no concept yet. Invented content,
// as in docs/ux/mocks/business-first-ontology. One concept has a long
// description and one is not connected, so a picture shows both without overlap.

/** `modelOntology`: an ontology with a semantic model, shown beside them in the list. */
export function businessFirstFixtures({ ago, modelOntology }) {
  const ontology = (over) => ({
    semanticModelId: null, semanticModel: null, sourceModelVersion: null, status: 'ready', nodeCount: 0, relationshipCount: 0, errorMessage: null,
    dataAgentEnabled: false, build: null, deletion: null, createdByUserId: 'u-1', createdAt: ago(60 * 24), updatedAt: ago(60), ...over,
  });
  const SUPPLY = ontology({ id: 'o-supply', name: 'Supplier management', description: 'How we choose, contract and pay the companies we buy from' });
  const EMPTY = ontology({ id: 'o-new', name: 'Workplace safety', description: 'How we report and follow up incidents at our sites' });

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

  const respond = (method, path) => {
    const [p, query = ''] = path.replace(/^\/api/, '').split('?');
    const q = new URLSearchParams(query);
    if (method !== 'GET') return undefined;
    if (p === '/ontologies') return { items: [SUPPLY, modelOntology], total: 2, page: 1, pageSize: 20, totalPages: 1 };
    const own = /^\/ontologies\/(o-supply|o-new)(\/.*)?$/.exec(p);
    if (!own) return undefined;
    const o = own[1] === 'o-supply' ? SUPPLY : EMPTY;
    const rest = own[2] ?? '';
    if (rest === '') return o;
    if (rest === '/business') return record(o, o === SUPPLY ? { concepts: 13, entityTypes: ALL.length, valueTypes: 6, relationships: 28, mappings: 0 } : { concepts: 0, entityTypes: 0, valueTypes: 0, relationships: 0, mappings: 0 });
    if (rest === '/business/summary') return o === SUPPLY ? summary : NO_CONCEPTS;
    if (rest === '/business/domains') return { layerVersion: 7, domains: [{ name: 'Purchasing', concepts: ALL.length }], unassigned: 0 };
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
  return { respond };
}
