import { dump } from 'js-yaml';
import { buildOsiModel } from '../../benchmarks/packs/knecta-fixture/osi-model';
import {
  builtInFor,
  conceptNameFor,
  fieldExpression,
  findMappingGaps,
  mappedDatasets,
  seedBusinessModel,
  singularize,
} from './business-seed';
import { validateBusinessModel, isValid } from './business-validator';
import { prepareOssieDocument } from '../../semantic-models/agent/osi/ossie-document';
import type { ConceptDocument } from './business.types';

const seedFixture = () =>
  seedBusinessModel({ semanticModel: buildOsiModel(), ontologyName: 'Retail', semanticModelName: 'knecta_benchmark_retail' });

const concept = (docs: ConceptDocument[], name: string) => {
  const c = docs.find((d) => d.name === name);
  if (!c) throw new Error(`no concept ${name}`);
  return c;
};

describe('business seed (pure)', () => {
  describe('the benchmark fixture model', () => {
    it('passes the validator with no problem at all', () => {
      const seed = seedFixture();
      const { problems } = validateBusinessModel({ ontology: seed.ontology, mapping: seed.mapping, semanticModel: buildOsiModel() });
      expect(problems.filter((p) => p.severity === 'error')).toEqual([]);
      expect(problems).toEqual([]);
    });

    it('is deterministic: two runs serialise byte for byte the same', () => {
      const a = seedFixture();
      const b = seedFixture();
      expect(dump(a.ontology)).toBe(dump(b.ontology));
      expect(dump(a.mapping)).toBe(dump(b.mapping));
      expect(JSON.stringify(a)).toBe(JSON.stringify(b));
    });

    it('gives one entity type per dataset, in dataset order, and no concept per metric', () => {
      const seed = seedFixture();
      const entities = seed.ontology.concepts.filter((c) => c.type === 'EntityType').map((c) => c.name);
      expect(entities).toEqual([
        'Region', 'State', 'Category', 'Product', 'Promotion', 'ProductPromotion', 'DimDate',
        'Store', 'Employee', 'Customer', 'Order', 'OrderItem', 'Inventory',
      ]);
      const names = seed.ontology.concepts.map((c) => c.name.toLowerCase());
      expect(names.some((n) => n.includes('revenue') || n.includes('margin'))).toBe(false);
      expect(seed.datasets.every((d) => d.mapped && d.concept)).toBe(true);
    });

    it('maps dataset metadata to the concept: description, display name, synonyms, draft-ready shape', () => {
      const product = concept(seedFixture().ontology.concepts, 'Product');
      expect(product.description).toBe('Products sold by the stores.');
      expect(product.annotations).toEqual({ 'knecta:display_name': 'products', 'knecta:synonyms': ['items', 'merchandise'] });
      expect(product.identify_by).toEqual(['product_id']);
    });

    it('gives each field a value type and an attribute; the single key attribute is OneToOne', () => {
      const docs = seedFixture().ontology.concepts;
      const order = concept(docs, 'Order');
      const orderId = order.relationships!.find((r) => r.name === 'order_id')!;
      expect(orderId).toEqual({ name: 'order_id', roles: [{ concept: 'OrderId' }], multiplicity: 'OneToOne', verbalizes: ['{Order} has {OrderId}'] });
      const status = order.relationships!.find((r) => r.name === 'status')!;
      expect(status).toEqual({ name: 'status', roles: [{ concept: 'OrderStatus' }], multiplicity: 'ManyToOne', verbalizes: ['{Order} has {OrderStatus}'] });
      expect(concept(docs, 'OrderStatus')).toEqual({
        name: 'OrderStatus',
        type: 'ValueType',
        description: 'Order status: Completed, Shipped or Cancelled.',
        extends: ['String'],
        annotations: { 'knecta:display_name': 'status', 'knecta:synonyms': ['state of order'] },
      });
    });

    it('turns a relationship into a link on the many side that invents no verb', () => {
      const order = concept(seedFixture().ontology.concepts, 'Order');
      const link = order.relationships!.find((r) => r.name === 'orders_to_customers')!;
      expect(link).toEqual({ name: 'orders_to_customers', roles: [{ concept: 'Customer' }], multiplicity: 'ManyToOne', verbalizes: ['{Order} relates to {Customer}'] });
      const shipDate = order.relationships!.find((r) => r.name === 'orders_to_ship_date')!;
      expect(shipDate.description).toBe('Joins the ship date to the calendar. Null for cancelled orders.');
      expect(shipDate.roles).toEqual([{ concept: 'DimDate' }]);
    });

    it('maps each keyed dataset: object mapping from the key, a link child per field and per relationship', () => {
      const cm = seedFixture().mapping.concept_mappings.find((m) => m.concept === 'OrderItem')!;
      expect(cm.object_mappings).toEqual([{ referent_mappings: [{ relationship: 'order_item_id', expression: 'order_items.order_item_id' }] }]);
      const children = cm.link_mappings![0].children!;
      expect(children.find((c) => c.relationship === 'quantity')).toEqual({
        relationship: 'quantity',
        object_mapping: { concept: 'OrderItemQuantity', expression: 'order_items.quantity' },
      });
      expect(children.find((c) => c.relationship === 'order_items_to_orders')).toEqual({
        relationship: 'order_items_to_orders',
        object_mapping: { concept: 'Order', referent_mappings: [{ relationship: 'order_id', expression: 'order_items.order_id' }] },
      });
    });

    it('identifies a composite key by every key attribute', () => {
      const seed = seedFixture();
      const pp = concept(seed.ontology.concepts, 'ProductPromotion');
      expect(pp.identify_by).toEqual(['product_id', 'promotion_id']);
      expect(pp.relationships!.filter((r) => r.multiplicity === 'OneToOne')).toEqual([]);
      const cm = seed.mapping.concept_mappings.find((m) => m.concept === 'ProductPromotion')!;
      expect(cm.object_mappings![0].referent_mappings).toHaveLength(2);
    });
  });

  describe('Knecta values in the extension (SMQ.4)', () => {
    it('seeds the same business model from the normalized gold model (dataset label moved)', () => {
      const normalized = prepareOssieDocument(buildOsiModel()).document as any;
      expect(normalized.semantic_model[0].datasets[0].label).toBeUndefined();
      const fromNormalized = seedBusinessModel({ semanticModel: normalized, ontologyName: 'Retail', semanticModelName: 'knecta_benchmark_retail' });
      expect(dump(fromNormalized.ontology)).toBe(dump(seedFixture().ontology));
      expect(dump(fromNormalized.mapping)).toBe(dump(seedFixture().mapping));
    });

    it('reads data_type from the extension, and from ai_context for older models', () => {
      const legacy = { semantic_model: [{ name: 'm', datasets: [{ name: 't', source: 's.t', primary_key: ['n'], fields: [{ name: 'n', ai_context: { data_type: 'integer' } }] }] }] };
      const moved = prepareOssieDocument(legacy).document as any;
      expect(moved.semantic_model[0].datasets[0].fields[0].ai_context).toEqual({});
      for (const semanticModel of [legacy, moved]) {
        const seed = seedBusinessModel({ semanticModel, ontologyName: 'X' });
        expect(concept(seed.ontology.concepts, 'TN').extends).toEqual(['Integer']);
      }
    });
  });

  describe('edge cases', () => {
    const model = (datasets: unknown[], relationships: unknown[] = []) => ({ semantic_model: [{ name: 'm', datasets, relationships }] });

    it('a dataset without any key is mapped by row identity, with no identify_by (#508)', () => {
      const semanticModel = model([{ name: 'events', fields: [{ name: 'kind' }] }]);
      const seed = seedBusinessModel({ semanticModel, ontologyName: 'X' });
      const event = concept(seed.ontology.concepts, 'Event');
      expect(event.identify_by).toBeUndefined();
      expect(event.relationships?.map((r) => r.multiplicity)).toEqual(['ManyToOne']);
      const identity = { referent_mappings: [{ relationship: 'kind', expression: 'events.kind' }] };
      expect(seed.mapping.concept_mappings).toEqual([
        {
          concept: 'Event',
          object_mappings: [identity],
          link_mappings: [{ object_mapping: identity, children: [{ relationship: 'kind', object_mapping: { concept: 'EventKind', expression: 'events.kind' } }] }],
        },
      ]);
      expect(seed.datasets).toEqual([{ dataset: 'events', concept: 'Event', mapped: true, keySource: 'row' }]);
      expect(validateBusinessModel({ ontology: seed.ontology, mapping: seed.mapping, semanticModel }).problems).toEqual([]);
    });

    it('a dataset without fields gets a concept and no mapping', () => {
      const seed = seedBusinessModel({ semanticModel: model([{ name: 'events', primary_key: ['id'] }]), ontologyName: 'X' });
      expect(concept(seed.ontology.concepts, 'Event').identify_by).toBeUndefined();
      expect(seed.mapping.concept_mappings).toEqual([]);
      expect(seed.datasets).toEqual([{ dataset: 'events', concept: 'Event', mapped: false, keySource: 'none' }]);
      expect(isValid(validateBusinessModel({ ontology: seed.ontology, mapping: seed.mapping }))).toBe(true);
    });

    it('a self-relationship gets a role name and validates', () => {
      const seed = seedBusinessModel({
        semanticModel: model(
          [{ name: 'employees', primary_key: ['id'], fields: [{ name: 'id' }, { name: 'manager_id' }] }],
          [{ name: 'employees_to_manager', from: 'employees', to: 'employees', from_columns: ['manager_id'], to_columns: ['id'] }],
        ),
        ontologyName: 'X',
      });
      const link = concept(seed.ontology.concepts, 'Employee').relationships!.find((r) => r.name === 'employees_to_manager')!;
      expect(link.roles).toEqual([{ concept: 'Employee', name: 'manager' }]);
      expect(link.verbalizes).toEqual(['{Employee} relates to {Employee:manager}']);
      expect(validateBusinessModel({ ontology: seed.ontology, mapping: seed.mapping }).problems).toEqual([]);
    });

    it('uses ai_context.data_type for the built-in, String by default', () => {
      expect(builtInFor(undefined)).toBe('String');
      expect(builtInFor('BIGINT')).toBe('Integer');
      expect(builtInFor('numeric(10,2)')).toBe('Decimal');
      expect(builtInFor('double precision')).toBe('Float');
      expect(builtInFor('timestamp with time zone')).toBe('DateTime');
      expect(builtInFor('date')).toBe('Date');
      expect(builtInFor('boolean')).toBe('Boolean');
      expect(builtInFor('varchar(20)')).toBe('String');
      const seed = seedBusinessModel({
        semanticModel: model([{ name: 't', primary_key: ['n'], fields: [{ name: 'n', ai_context: { data_type: 'integer' } }] }]),
        ontologyName: 'X',
      });
      expect(concept(seed.ontology.concepts, 'TN').extends).toEqual(['Integer']);
    });

    it('never takes a built-in or a duplicate name', () => {
      expect(conceptNameFor('dates')).toBe('Date');
      const seed = seedBusinessModel({
        semanticModel: model([
          { name: 'dates', primary_key: ['d'], fields: [{ name: 'd' }] },
          { name: 'order', primary_key: ['id'], fields: [{ name: 'id' }] },
          { name: 'orders', primary_key: ['id'], fields: [{ name: 'id' }] },
        ]),
        ontologyName: 'X',
      });
      const names = seed.ontology.concepts.filter((c) => c.type === 'EntityType').map((c) => c.name);
      expect(names).toEqual(['Dates', 'Order', 'Orders']);
      expect(isValid(validateBusinessModel({ ontology: seed.ontology, mapping: seed.mapping }))).toBe(true);
    });

    it('singularizes by suffix rules only', () => {
      expect(singularize('Categories')).toBe('Category');
      expect(singularize('Addresses')).toBe('Address');
      expect(singularize('Status')).toBe('Status');
      expect(singularize('Inventory')).toBe('Inventory');
      expect(singularize('Items')).toBe('Item');
    });

    it('quotes identifiers that are not plain in expressions', () => {
      expect(fieldExpression('order items', 'Line "A"')).toBe('"order items"."Line ""A"""');
      expect(fieldExpression('orders', 'id')).toBe('orders.id');
    });
  });

  describe('add_missing', () => {
    it('seeds only datasets no stored mapping references and links to stored concepts by their names', () => {
      const full = seedFixture();
      // A person renamed Customer to Client; orders is mapped, customers too.
      const stored = full.ontology.concepts
        .filter((c) => ['Customer', 'CustomerId', 'Order', 'OrderId'].includes(c.name))
        .map((c) => (c.name === 'Customer' ? { ...c, name: 'Client' } : c));
      const storedMappings = full.mapping.concept_mappings
        .filter((m) => m.concept === 'Customer' || m.concept === 'Order')
        .map((m) => (m.concept === 'Customer' ? { ...m, concept: 'Client' } : m));
      expect([...mappedDatasets(storedMappings)].sort()).toEqual(expect.arrayContaining(['customers', 'orders']));

      const seed = seedBusinessModel({
        semanticModel: buildOsiModel(),
        ontologyName: 'Retail',
        existing: { concepts: stored, mappings: storedMappings },
      });
      const names = seed.ontology.concepts.map((c) => c.name);
      expect(names).not.toContain('Customer');
      expect(names).not.toContain('Order');
      expect(seed.datasets.filter((d) => d.skipped === 'already_mapped').map((d) => d.dataset).sort()).toEqual(['customers', 'orders']);
      expect(seed.ontology.description).toBeUndefined();

      // order_items links to the stored Order concept.
      const item = concept(seed.ontology.concepts, 'OrderItem');
      expect(item.relationships!.find((r) => r.name === 'order_items_to_orders')!.roles).toEqual([{ concept: 'Order' }]);
      // Nothing seeded adds a relationship to a stored concept.
      expect(names.filter((n) => stored.some((s) => s.name === n))).toEqual([]);
    });
  });

  describe('findMappingGaps', () => {
    it('reports concepts whose dataset or field disappeared', () => {
      const seed = seedFixture();
      // buildOsiModel shares its dataset objects between calls: copy before editing.
      const model = JSON.parse(JSON.stringify(buildOsiModel())) as ReturnType<typeof buildOsiModel>;
      const def = model.semantic_model[0];
      def.datasets = def.datasets.filter((d) => d.name !== 'inventory');
      const promotions = def.datasets.find((d) => d.name === 'promotions')!;
      promotions.fields = promotions.fields!.filter((f) => f.name !== 'promo_code');
      const gaps = findMappingGaps(seed.mapping.concept_mappings, model);
      expect(gaps).toEqual([
        { concept: 'Promotion', missingDatasets: [], missingFields: ['promotions.promo_code'] },
        { concept: 'Inventory', missingDatasets: ['inventory'], missingFields: [] },
      ]);
      expect(findMappingGaps(seed.mapping.concept_mappings, buildOsiModel())).toEqual([]);
    });
  });
});
