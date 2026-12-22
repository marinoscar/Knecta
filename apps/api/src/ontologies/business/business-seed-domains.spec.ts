import { buildOsiModel } from '../../benchmarks/packs/knecta-fixture/osi-model';
import { readDomains, writeDomains } from '../../semantic-models/domains/domain-document';
import { datasetDomains, mappedDatasetDomain, planDomainFill, seedBusinessModel } from './business-seed';
import { validateBusinessModel } from './business-validator';
import type { ConceptDocument, ConceptMapping } from './business.types';

/** The fixture model with domains on some datasets (Knecta extension data, SMQ.19). */
function modelWithDomains(assign: Record<string, string>) {
  const base = buildOsiModel() as any;
  const names: string[] = base.semantic_model[0].datasets.map((d: any) => d.name);
  const domains = [...new Set(Object.values(assign))].map((name) => ({ name, description: '', origin: 'user' as const, status: 'accepted' as const }));
  return {
    names,
    model: writeDomains(base, domains, Object.fromEntries(Object.entries(assign).map(([dataset, domain]) => [dataset, { domain }]))) as any,
  };
}

const seed = (semanticModel: unknown, extra: Record<string, unknown> = {}) =>
  seedBusinessModel({ semanticModel, ontologyName: 'Retail', semanticModelName: 'retail', ...extra } as any);
const domainOf = (c: ConceptDocument) => c.annotations?.['knecta:domain'];

describe('seed carries dataset domains into entity concepts (SMQ.20)', () => {
  it('an entity concept gets knecta:domain from its dataset; a dataset without one gets none', () => {
    const { names, model } = modelWithDomains({ orders: 'Sales', customers: 'Sales', products: 'Catalog' });
    expect(names).toEqual(expect.arrayContaining(['orders', 'customers', 'products']));
    const result = seed(model);
    const byDataset = new Map(result.datasets.map((d) => [d.dataset, d.concept]));
    const get = (dataset: string) => result.ontology.concepts.find((c) => c.name === byDataset.get(dataset))!;
    expect(domainOf(get('orders'))).toBe('Sales');
    expect(domainOf(get('customers'))).toBe('Sales');
    expect(domainOf(get('products'))).toBe('Catalog');
    const without = names.find((n) => !['orders', 'customers', 'products'].includes(n))!;
    expect(get(without).annotations).not.toHaveProperty('knecta:domain');
  });

  it('value types never carry a domain', () => {
    const { model } = modelWithDomains({ orders: 'Sales', customers: 'Sales', products: 'Catalog' });
    const values = seed(model).ontology.concepts.filter((c) => c.type === 'ValueType');
    expect(values.length).toBeGreaterThan(0);
    expect(values.filter((c) => domainOf(c) !== undefined)).toEqual([]);
  });

  it('a model without domains seeds no domain at all', () => {
    const concepts = seed(buildOsiModel()).ontology.concepts;
    expect(concepts.filter((c) => domainOf(c) !== undefined)).toEqual([]);
  });

  it('the seeded document with domains still validates with no error', () => {
    const { model } = modelWithDomains({ orders: 'Sales', products: 'Catalog' });
    const s = seed(model);
    const { problems } = validateBusinessModel({ ontology: s.ontology, mapping: s.mapping, semanticModel: model });
    expect(problems.filter((p) => p.severity === 'error')).toEqual([]);
  });

  it('is deterministic and the domain assignments of the model are unchanged by the seed', () => {
    const { model } = modelWithDomains({ orders: 'Sales', products: 'Catalog' });
    const before = JSON.stringify(readDomains(model));
    expect(JSON.stringify(seed(model))).toBe(JSON.stringify(seed(model)));
    expect(JSON.stringify(readDomains(model))).toBe(before);
  });

  it('add_missing gives the domain to the concepts it adds and never changes an existing one', () => {
    const { model } = modelWithDomains({ orders: 'Sales', customers: 'Sales', products: 'Catalog' });
    const full = seed(model);
    const keep = new Set(['Customer']);
    const existingConcepts = full.ontology.concepts
      .filter((c) => c.type === 'EntityType' && keep.has(c.name))
      // an existing concept a person left without a domain
      .map((c) => ({ ...c, annotations: Object.fromEntries(Object.entries(c.annotations ?? {}).filter(([k]) => k !== 'knecta:domain')) }));
    const existingMappings = full.mapping.concept_mappings.filter((m: any) => keep.has(m.concept));
    const result = seed(model, { existing: { concepts: existingConcepts, mappings: existingMappings } });
    const added = result.ontology.concepts;
    expect(added.some((c) => c.name === 'Customer')).toBe(false); // existing concept is not re-emitted or changed
    const orderConcept = added.find((c) => c.name === 'Order');
    expect(orderConcept && domainOf(orderConcept)).toBe('Sales');
  });
});

describe('mappedDatasetDomain / planDomainFill (SMQ.20)', () => {
  const entity = (name: string, domain?: string): ConceptDocument =>
    ({ name, type: 'EntityType', ...(domain ? { annotations: { 'knecta:domain': domain } } : {}) }) as ConceptDocument;
  const mappingTo = (concept: string, ...datasets: string[]): ConceptMapping => ({
    concept,
    object_mappings: datasets.map((d) => ({ expression: `${d}.id` })),
  });
  const model = () => ({
    semantic_model: [
      {
        name: 'm',
        datasets: [
          { name: 'orders', source: 's.orders', fields: [{ name: 'id', expression: { dialects: [{ dialect: 'ANSI_SQL', expression: 'id' }] } }], primary_key: ['id'], custom_extensions: [] },
        ],
      },
    ],
  });
  const domains = new Map([['orders', 'Sales'], ['invoices', 'Finance']]);

  it('mappedDatasetDomain: one dataset with a domain only', () => {
    expect(mappedDatasetDomain(mappingTo('A', 'orders'), domains)).toBe('Sales');
    expect(mappedDatasetDomain(mappingTo('A', 'ORDERS'), domains)).toBe('Sales');
    expect(mappedDatasetDomain(mappingTo('A', 'orders', 'invoices'), domains)).toBeUndefined();
    expect(mappedDatasetDomain(mappingTo('A', 'customers'), domains)).toBeUndefined();
    expect(mappedDatasetDomain(null, domains)).toBeUndefined();
    expect(mappedDatasetDomain(undefined, domains)).toBeUndefined();
  });

  it('datasetDomains reads the domain of each dataset of the model, keyed in lower case', () => {
    const { model: m } = modelWithDomains({ orders: 'Sales' });
    expect([...datasetDomains(m)]).toEqual([['orders', 'Sales']]);
    expect(datasetDomains(model()).size).toBe(0);
  });

  it('fills only entity concepts without a domain that read exactly one dataset with a domain, and counts the rest', () => {
    const { model: m } = modelWithDomains({ orders: 'Sales', customers: 'Sales' });
    const plan = planDomainFill(
      [
        { document: entity('Order'), mapping: mappingTo('Order', 'orders') }, // fill
        { document: entity('Customer'), mapping: mappingTo('Customer', 'customers') }, // fill
        { document: entity('Done', 'Ops'), mapping: mappingTo('Done', 'orders') }, // already
        { document: entity('Two'), mapping: mappingTo('Two', 'orders', 'customers') }, // several datasets
        { document: entity('NoMap'), mapping: null }, // no mapping
        { document: entity('NoDomain'), mapping: mappingTo('NoDomain', 'products') }, // dataset has no domain
        { document: { name: 'Money', type: 'ValueType' } as ConceptDocument, mapping: null }, // ignored
      ],
      m,
    );
    expect(plan.assign).toEqual({ Order: 'Sales', Customer: 'Sales' });
    expect(plan.alreadyAssigned).toBe(1);
    expect(plan.noDatasetDomain).toBe(3);
    expect(plan.notSeededDraft).toBe(0);
  });

  it('never plans a concept that has a domain, even a different one', () => {
    const { model: m } = modelWithDomains({ orders: 'Sales' });
    const plan = planDomainFill([{ document: entity('Order', 'Operations'), mapping: mappingTo('Order', 'orders') }], m);
    expect(plan.assign).toEqual({});
    expect(plan.alreadyAssigned).toBe(1);
  });

  it('takes the layer spelling of a domain that differs only by letter case', () => {
    const { model: m } = modelWithDomains({ orders: 'sales' });
    const plan = planDomainFill(
      [
        { document: entity('Order'), mapping: mappingTo('Order', 'orders') },
        { document: entity('Other', 'Sales'), mapping: null },
      ],
      m,
    );
    expect(plan.assign).toEqual({ Order: 'Sales' });
  });

  it('onlySeededDrafts leaves alone edited and imported concepts and counts them', () => {
    const { model: m } = modelWithDomains({ orders: 'Sales' });
    const rows = [
      { document: entity('A'), mapping: mappingTo('A', 'orders'), origin: 'seeded', reviewStatus: 'draft' },
      { document: entity('B'), mapping: mappingTo('B', 'orders'), origin: 'user', reviewStatus: 'draft' },
      { document: entity('C'), mapping: mappingTo('C', 'orders'), origin: 'seeded', reviewStatus: 'reviewed' },
      { document: entity('D'), mapping: mappingTo('D', 'orders'), origin: 'import', reviewStatus: 'draft' },
    ];
    const strict = planDomainFill(rows, m, { onlySeededDrafts: true });
    expect(strict.assign).toEqual({ A: 'Sales' });
    expect(strict.notSeededDraft).toBe(3);
    const loose = planDomainFill(rows, m);
    expect(Object.keys(loose.assign).sort()).toEqual(['A', 'B', 'C', 'D']);
    expect(loose.notSeededDraft).toBe(0);
  });

  it('is deterministic', () => {
    const { model: m } = modelWithDomains({ orders: 'Sales' });
    const rows = [{ document: entity('Order'), mapping: mappingTo('Order', 'orders') }];
    expect(JSON.stringify(planDomainFill(rows, m))).toBe(JSON.stringify(planDomainFill(rows, m)));
  });
});
