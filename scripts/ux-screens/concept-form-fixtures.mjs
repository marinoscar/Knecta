// Fixtures of the concept form (BF.4, #1231; docs/ux/mocks/business-first-ontology/02-new-concept-dark.png) for web.mjs.
//
// "Supplier management": a small business ontology. The names are invented. `created`: Supplier is there and can be edited.
const domainOf = { Site: 'Places', Invoice: 'Finance' };
const concept = (name, displayName, summary, linkCount) => ({
  type: 'entity', name, displayName, domain: domainOf[name] ?? 'Purchasing', kindOf: [], summary, linkCount, degree: linkCount, attributeCount: 3, status: 'none', statusReason: null, calculated: false, sources: [],
});
const SUPPLIER = concept('Supplier', 'Supplier', 'A company approved to sell goods or services to us.', 2);
const CONCEPTS = [
  concept('PurchaseRequest', 'Purchase request', 'A site asks to buy goods or services', 2),
  concept('Site', 'Site', 'A place where we work and receive goods', 1),
  concept('Contract', 'Contract', 'Agreed terms with a supplier', 3),
  concept('RiskAssessment', 'Risk assessment', 'Yearly review of a supplier', 1),
  concept('Invoice', 'Invoice', 'What a supplier charges us', 1),
];
const link = (key, sentence, from, to) => ({
  key, kind: 'link', verbalizes: [sentence], multiplicity: null, calculated: false, status: 'none',
  roles: [{ concept: from, roleName: null, position: 0 }, { concept: to, roleName: null, position: 1 }],
});
const LINKS = [
  link('Site.raises', '{Site} raises {PurchaseRequest}', 'Site', 'PurchaseRequest'),
  link('PurchaseRequest.uses', '{PurchaseRequest} uses {Contract}', 'PurchaseRequest', 'Contract'),
  link('Invoice.is_under', '{Invoice} is under {Contract}', 'Invoice', 'Contract'),
];
const SUPPLIER_LINKS = [
  link('Supplier.holds', '{Supplier} holds {Contract}', 'Supplier', 'Contract'),
  link('Supplier.is_rated_by', '{Supplier} is rated by {RiskAssessment}', 'Supplier', 'RiskAssessment'),
];
export const SUPPLIER_MEANING = 'A company approved to sell goods or services to us. A company still being evaluated is not a supplier yet.';
const attribute = (name, displayName, valueKind, identifier = false) => ({ name, displayName, valueKind, description: null, identifier, mapped: false });
const FORM = {
  name: 'Supplier', displayName: 'Supplier', domain: 'Purchasing', description: SUPPLIER_MEANING, synonyms: ['vendor', 'provider', 'contractor'],
  attributes: [attribute('supplier_number', 'Supplier number', 'text', true), attribute('name', 'Name', 'text'), attribute('approved_on', 'Approved on', 'date'), attribute('risk_level', 'Risk level', 'text')],
  relationships: [
    { name: 'holds', verb: 'holds', concept: 'Contract', conceptDisplayName: 'Contract', description: null },
    { name: 'is_rated_by', verb: 'is rated by', concept: 'RiskAssessment', conceptDisplayName: 'Risk assessment', description: null },
  ],
  notShown: ['rules', 'hierarchy', 'attribute_synonyms'], layerVersion: 12,
};
/** The same concept when its attributes have data, so that removing one also removes a link to data. */
export const SUPPLIER_WITH_DATA = { ...FORM, attributes: FORM.attributes.map((a) => ({ ...a, mapped: true })), notShown: ['attribute_synonyms'] };
const member = (name, kind, concepts, sentence) => ({ key: `Supplier.${name}`, name, kind, concepts, verbalizes: [sentence], multiplicity: 'ManyToOne', calculated: false, status: 'none', statusReason: 'no_link_mapping' });
const valueType = (a) => a.displayName.replace(/(?:^| )(\w)/g, (_m, c) => c.toUpperCase());
const DETAIL = {
  name: 'Supplier', type: 'EntityType', version: 3, origin: 'user', reviewStatus: 'reviewed', displayName: 'Supplier', domain: 'Purchasing', synonyms: FORM.synonyms, calculated: false,
  document: { name: 'Supplier', type: 'EntityType', identify_by: ['supplier_number'], description: SUPPLIER_MEANING },
  attributes: FORM.attributes.map((a) => member(a.name, 'attribute', [valueType(a)], `{Supplier} has {${valueType(a)}}`)),
  flags: [], links: [member('holds', 'link', ['Contract'], '{Supplier} holds {Contract}'), member('is_rated_by', 'link', ['RiskAssessment'], '{Supplier} is rated by {RiskAssessment}')],
  rules: ['Supplier.approved_on <= today()'], kindOf: ['Party'], subtypes: [], referencedBy: [], inherited: [], hasMapping: false, status: 'none', statusReason: 'no_mapping', statusReasons: ['no_mapping'], sources: [],
};

export const SUPPLIER_WITH_DATA_DETAIL = { ...DETAIL, hasMapping: true, status: 'mapped', statusReason: null, statusReasons: [] };

export function conceptFormFixtures({ ago, ontology }) {
  // `withData`: the ontology has a semantic model; without it, it is business only.
  const respond = (created, withData = false) => (method, path) => {
    const [p, query] = path.replace(/^\/api/, '').split('?');
    if (!p.startsWith('/ontologies/o-supply')) return undefined;
    const rest = p.slice('/ontologies/o-supply'.length);
    if (rest === '') return { ...ontology, id: 'o-supply', name: 'Supplier management', description: 'How we choose, contract and pay the companies we buy from', ...(withData ? { semanticModel: { name: 'Purchasing', status: 'ready' }, nodeCount: 41, relationshipCount: 52 } : { semanticModelId: null, semanticModel: null, sourceModelVersion: null, nodeCount: 0, relationshipCount: 0 }) };
    if (method !== 'GET') return /compose$/.test(rest) ? { ...FORM, layerVersion: 13 } : undefined;
    const q = new URLSearchParams(query ?? '');
    const concepts = created ? [...CONCEPTS, SUPPLIER] : CONCEPTS;
    if (rest === '/business') return { ontologyId: 'o-supply', exists: true, name: 'Supplier management', description: null, specVersion: '0.3.0.dev0', version: 12, counts: { concepts: concepts.length, entityTypes: concepts.length, valueTypes: 0, relationships: 9, mappings: 0 }, updatedAt: ago(30) };
    if (rest === '/business/summary') return { concepts: concepts.length, valueTypes: 0, attributes: 15, links: 3, domains: [], domainLinks: [], status: { mapped: 0, partial: 0, conflicting: 0, none: concepts.length }, notConnected: 0, calculated: 0 };
    if (rest === '/business/domains') return { layerVersion: 12, domains: [{ name: 'Finance', concepts: 1 }, { name: 'Places', concepts: 1 }, { name: 'Purchasing', concepts: concepts.length - 2 }], unassigned: 0 };
    if (rest === '/business/concepts') {
      const text = (q.get('q') ?? '').toLowerCase();
      const items = q.get('connected') === 'false' ? [] : concepts.filter((c) => c.displayName.toLowerCase().includes(text)).sort((a, b) => a.displayName.localeCompare(b.displayName));
      return { items, total: items.length, page: 1, pageSize: Number(q.get('pageSize') ?? 50), totalPages: 1 };
    }
    if (/\/neighbourhood$/.test(rest)) return { center: created ? 'Supplier' : 'Contract', truncated: false, concepts, relationships: created ? [...LINKS, ...SUPPLIER_LINKS] : LINKS, groups: [] };
    if (/\/concepts\/Supplier\/compose$/.test(rest)) return FORM;
    if (/\/concepts\/Supplier\/mapping$/.test(rest)) return { concept: 'Supplier', version: 3, mapping: null };
    return rest === '/business/concepts/Supplier' ? DETAIL : undefined;
  };
  return { respond };
}

/** Write Supplier as the mock shows it, the way a person does. */
export async function writeSupplier(p, vp) {
  if (vp === 'phone') {
    await p.getByRole('button', { name: 'More graph tools' }).click();
    await p.getByRole('menuitem', { name: 'New concept' }).click();
  } else await p.getByRole('button', { name: 'New concept' }).click();
  const form = p.getByRole('dialog', { name: 'New concept' });
  await form.getByRole('textbox', { name: 'Name', exact: true }).fill('Supplier');
  await form.getByRole('combobox', { name: 'Domain' }).fill('Purchasing');
  await p.getByRole('option', { name: 'Purchasing' }).click();
  await form.getByRole('textbox', { name: 'What does it mean?' }).fill(SUPPLIER_MEANING);
  await form.getByRole('textbox', { name: 'Also called' }).fill('vendor, provider, contractor');
  const attributes = [['Supplier number', 'Text', true], ['Name', 'Text'], ['Approved on', 'Date'], ['Risk level', 'Text']];
  for (const [i, [name, kind, identifier]] of attributes.entries()) {
    if (i > 0) await form.getByRole('button', { name: 'Add attribute' }).click();
    await form.getByRole('textbox', { name: 'Attribute name' }).nth(i).fill(name);
    if (kind !== 'Text') {
      await form.getByRole('combobox', { name: `Kind of value of ${name}` }).click();
      await p.getByRole('option', { name: kind, exact: true }).click();
    }
    if (identifier) await form.getByRole('checkbox', { name: `${name} is an identifier` }).check();
  }
  for (const [i, [verb, target]] of [['holds', 'Contract'], ['is rated by', 'Risk assessment']].entries()) {
    if (i > 0) await form.getByRole('button', { name: 'Add relationship' }).click();
    await form.getByRole('textbox', { name: 'How they connect' }).nth(i).fill(verb);
    await form.getByRole('combobox', { name: 'Connected concept' }).nth(i).fill(target);
    await p.getByRole('option', { name: target, exact: true }).click();
  }
  await form.getByRole('textbox', { name: 'Name', exact: true }).focus();
  await p.waitForTimeout(500);
  return form;
}

/** Edit Supplier from the drawer. */
export async function editSupplier(p) {
  await p.getByTestId('concept-drawer').getByRole('button', { name: 'Edit', exact: true }).click();
  const form = p.getByRole('dialog', { name: 'Edit Supplier' });
  await form.getByRole('textbox', { name: 'Name', exact: true }).waitFor();
  await p.waitForTimeout(600);
  return form;
}
