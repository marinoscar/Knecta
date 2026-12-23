import { dump } from 'js-yaml';
import { buildOsiModel } from '../../benchmarks/packs/knecta-fixture/osi-model';
import {
  builtInFor,
  conceptNameFor,
  fieldExpression,
  findMappingGaps,
  mappedDatasets,
  planMappingRepair,
  seedBusinessModel,
  singularize,
} from './business-seed';
import { validateBusinessModel, isValid } from './business-validator';
import { deriveStatus } from './mapping-status';
import { prepareOssieDocument } from '../../semantic-models/agent/osi/ossie-document';
import type { ConceptDocument, ConceptMapping } from './business.types';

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
      // Every dataset of the fixture declares a primary key (#508: unchanged).
      expect(seed.datasets.every((d) => d.keySource === 'primary_key')).toBe(true);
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

// ---------------------------------------------------------------------------
// #508: keys for datasets without a primary key
// ---------------------------------------------------------------------------

const fields = (...names: string[]) => names.map((name) => ({ name }));
const dataset = (name: string, names: string[], extra: Record<string, unknown> = {}) => ({
  name,
  source: `aw.${name}`,
  primary_key: [],
  fields: fields(...names),
  ...extra,
});
const relationship = (from: string, to: string, fromColumns: string[], toColumns: string[]) => ({
  name: `${from}_to_${to}`,
  from,
  to,
  from_columns: fromColumns,
  to_columns: toColumns,
});

/** Shaped like the reported model: a data lake reports no key constraints. */
const keylessModel = () => ({
  semantic_model: [
    {
      name: 'adventure_works',
      datasets: [
        dataset('product', ['productid', 'NAME'], { unique_keys: [['NAME'], ['productid']] }),
        dataset('address', ['addressid', 'rowguid'], { unique_keys: [['rowguid']] }),
        dataset('salesperson', ['businessentityid', 'bonus']),
        dataset('salesorderdetail', ['salesorderid', 'productid', 'orderqty']),
        dataset('salesterritoryhistory', ['BusinessEntityID', 'startdate']),
        dataset('empty_table', []),
      ],
      relationships: [
        relationship('salesorderdetail', 'product', ['productid'], ['productid']),
        relationship('salesterritoryhistory', 'salesperson', ['BusinessEntityID'], ['BusinessEntityID']),
        relationship('address', 'salesperson', ['addressid'], ['businessentityid']),
      ],
    },
  ],
});

const seedModel = (semanticModel: unknown) => seedBusinessModel({ semanticModel, ontologyName: 'AW' });
const oneDataset = (names: string[], extra: Record<string, unknown>, relationships: unknown[] = []) => ({
  semantic_model: [
    {
      name: 'm',
      datasets: [dataset('things', names, extra), dataset('refs', ['a', 'b', 'c'], { primary_key: ['a'] })],
      relationships,
    },
  ],
});

describe('business seed: keys without a primary key (#508)', () => {
  const keySources = (seed: ReturnType<typeof seedModel>) => Object.fromEntries(seed.datasets.map((d) => [d.dataset, d.keySource]));
  const mappingOf = (seed: ReturnType<typeof seedModel>, name: string) => seed.mapping.concept_mappings.find((m) => m.concept === name);
  const oneToOne = (c: ConceptDocument) => (c.relationships ?? []).filter((r) => r.multiplicity === 'OneToOne').map((r) => r.name);

  it('chooses the key source of each dataset of a keyless model', () => {
    const seed = seedModel(keylessModel());

    expect(keySources(seed)).toEqual({
      product: 'unique_key',
      address: 'unique_key',
      salesperson: 'relationship',
      salesorderdetail: 'row',
      salesterritoryhistory: 'row',
      empty_table: 'none',
    });
    expect(seed.datasets.filter((d) => !d.mapped).map((d) => d.dataset)).toEqual(['empty_table']);
  });

  it('prefers the unique key a relationship points at over an earlier one', () => {
    const seed = seedModel(keylessModel());

    const product = concept(seed.ontology.concepts, 'Product');
    expect(product.identify_by).toEqual(['productid']);
    expect(oneToOne(product)).toEqual(['productid']);
    expect(mappingOf(seed, 'Product')!.object_mappings).toEqual([
      { referent_mappings: [{ relationship: 'productid', expression: 'product.productid' }] },
    ]);
  });

  it('takes the only unique key when no relationship points at the dataset', () => {
    const address = concept(seedModel(keylessModel()).ontology.concepts, 'Address');

    expect(address.identify_by).toEqual(['rowguid']);
    expect(oneToOne(address)).toEqual(['rowguid']);
  });

  it('takes the first usable unique key when none is pointed at, skipping one that names a missing field', () => {
    const seed = seedModel(oneDataset(['x', 'y'], { unique_keys: [['nope'], ['y'], ['x']] }));

    expect(concept(seed.ontology.concepts, 'Thing').identify_by).toEqual(['y']);
    expect(keySources(seed).things).toBe('unique_key');
  });

  it('takes the to_columns of relationships as key, in the field spelling of the dataset', () => {
    const seed = seedModel(keylessModel());

    const salesperson = concept(seed.ontology.concepts, 'Salesperson');
    expect(salesperson.identify_by).toEqual(['businessentityid']);
    expect(oneToOne(salesperson)).toEqual(['businessentityid']);
    // The mixed-case from side is written in its own dataset's spelling, the target in the target's.
    const link = mappingOf(seed, 'Salesterritoryhistory')!.link_mappings![0].children!.find(
      (c) => c.relationship === 'salesterritoryhistory_to_salesperson',
    );
    expect(link!.object_mapping.referent_mappings).toEqual([
      { relationship: 'businessentityid', expression: 'salesterritoryhistory.BusinessEntityID' },
    ]);
  });

  it('takes the column set most relationships name, ties by document order', () => {
    const most = seedModel(
      oneDataset(['x', 'y'], {}, [
        relationship('refs', 'things', ['a'], ['x']),
        { ...relationship('refs', 'things', ['b'], ['y']), name: 'r2' },
        { ...relationship('refs', 'things', ['c'], ['Y']), name: 'r3' },
      ]),
    );
    const tie = seedModel(
      oneDataset(['x', 'y'], {}, [relationship('refs', 'things', ['a'], ['y']), { ...relationship('refs', 'things', ['b'], ['x']), name: 'r2' }]),
    );

    expect(concept(most.ontology.concepts, 'Thing').identify_by).toEqual(['y']);
    expect(concept(tie.ontology.concepts, 'Thing').identify_by).toEqual(['y']);
  });

  it('maps a dataset with no key at all by row identity: every field, no identify_by, no OneToOne', () => {
    const seed = seedModel(keylessModel());

    for (const [name, table, names] of [
      ['Salesorderdetail', 'salesorderdetail', ['salesorderid', 'productid', 'orderqty']],
      ['Salesterritoryhistory', 'salesterritoryhistory', ['BusinessEntityID', 'startdate']],
    ] as const) {
      const doc = concept(seed.ontology.concepts, name);
      expect(doc.identify_by).toBeUndefined();
      expect(oneToOne(doc)).toEqual([]);
      expect(mappingOf(seed, name)!.object_mappings).toEqual([
        { referent_mappings: names.map((f) => ({ relationship: f, expression: `${table}.${f}` })) },
      ]);
    }
  });

  it('leaves only a dataset without fields unmapped', () => {
    const seed = seedModel(keylessModel());

    expect(concept(seed.ontology.concepts, 'EmptyTable').identify_by).toBeUndefined();
    expect(mappingOf(seed, 'EmptyTable')).toBeUndefined();
    expect(seed.mapping.concept_mappings).toHaveLength(5);
  });

  it('validates with no error and gives every mapped concept a status', () => {
    const semanticModel = keylessModel();
    const seed = seedModel(semanticModel);

    const { problems } = validateBusinessModel({ ontology: seed.ontology, mapping: seed.mapping, semanticModel });
    expect(problems.filter((p) => p.severity === 'error')).toEqual([]);

    const statuses = seed.mapping.concept_mappings.map((cm) => [
      cm.concept,
      deriveStatus(concept(seed.ontology.concepts, cm.concept), cm, semanticModel, seed.ontology.concepts).status,
    ]);
    expect(statuses).toEqual(
      ['Product', 'Address', 'Salesperson', 'Salesorderdetail', 'Salesterritoryhistory'].map((n) => [n, 'mapped']),
    );
  });

  it('identifies by every column of a composite unique key, with no OneToOne', () => {
    const semanticModel = oneDataset(['x', 'y', 'z'], { unique_keys: [['X', 'y']] });
    const seed = seedModel(semanticModel);

    const thing = concept(seed.ontology.concepts, 'Thing');
    expect(thing.identify_by).toEqual(['x', 'y']);
    expect(oneToOne(thing)).toEqual([]);
    expect(mappingOf(seed, 'Thing')!.object_mappings![0].referent_mappings!.map((r) => r.relationship)).toEqual(['x', 'y']);
    expect(isValid(validateBusinessModel({ ontology: seed.ontology, mapping: seed.mapping, semanticModel }))).toBe(true);
  });

  it('a primary key wins over unique keys and relationship targets', () => {
    const seed = seedModel(
      oneDataset(['x', 'y', 'z'], { primary_key: ['z'], unique_keys: [['x']] }, [relationship('refs', 'things', ['a'], ['y'])]),
    );

    expect(concept(seed.ontology.concepts, 'Thing').identify_by).toEqual(['z']);
    expect(keySources(seed).things).toBe('primary_key');
  });

  it('add_missing reports a row-mapped dataset as already mapped', () => {
    const semanticModel = keylessModel();
    const full = seedModel(semanticModel);

    const again = seedBusinessModel({
      semanticModel,
      ontologyName: 'AW',
      existing: { concepts: full.ontology.concepts, mappings: full.mapping.concept_mappings },
    });

    expect(again.datasets.find((d) => d.dataset === 'salesorderdetail')).toEqual({
      dataset: 'salesorderdetail',
      mapped: true,
      skipped: 'already_mapped',
    });
    // The concept of the dataset without fields exists and can have no mapping: no second one (#510).
    expect(again.datasets.find((d) => d.dataset === 'empty_table')).toEqual({
      dataset: 'empty_table',
      concept: 'EmptyTable',
      mapped: false,
      skipped: 'unmapped_concept',
    });
    expect(again.ontology.concepts).toEqual([]);
  });
});

describe('planMappingRepair (#508)', () => {
  type Stored = { document: ConceptDocument; mapping: ConceptMapping | null };

  /** The layer as the old seed left a keyless model: concepts and links, no identify_by, no mapping. */
  const unmappedLayer = (): Stored[] =>
    seedModel(keylessModel()).ontology.concepts.map((c) => {
      const { identify_by: _key, ...document } = JSON.parse(JSON.stringify(c)) as ConceptDocument;
      for (const r of document.relationships ?? []) r.multiplicity = 'ManyToOne';
      return { document, mapping: null };
    });
  const plan = (concepts: Stored[], semanticModel: unknown = keylessModel()) =>
    planMappingRepair({ semanticModel, ontologyName: 'AW', concepts });
  const stored = (layer: Stored[], name: string) => layer.find((c) => c.document.name === name)!;
  const without = (layer: Stored[], name: string, rel: string) => {
    const doc = stored(layer, name).document;
    doc.relationships = doc.relationships!.filter((r) => r.name !== rel);
  };
  const SALES = ['Product', 'Address', 'Salesperson', 'Salesorderdetail', 'Salesterritoryhistory'];

  it('plans the seeded mapping and identify_by for every unmapped entity concept', () => {
    const result = plan(unmappedLayer());
    const seed = seedModel(keylessModel());

    expect(result.repairs.map((r) => [r.concept, r.dataset, r.keySource, r.identifyBy])).toEqual([
      ['Product', 'product', 'unique_key', ['productid']],
      ['Address', 'address', 'unique_key', ['rowguid']],
      ['Salesperson', 'salesperson', 'relationship', ['businessentityid']],
      ['Salesorderdetail', 'salesorderdetail', 'row', undefined],
      ['Salesterritoryhistory', 'salesterritoryhistory', 'row', undefined],
    ]);
    expect(result.repairs.map((r) => r.mapping)).toEqual(seed.mapping.concept_mappings);
    // The concept of the dataset without fields has no seeded mapping.
    expect(result.skipped).toEqual([{ concept: 'EmptyTable', reason: 'no_matching_dataset' }]);
  });

  it('is deterministic and does not change the stored concepts', () => {
    const layer = unmappedLayer();
    const before = JSON.stringify(layer);

    expect(JSON.stringify(plan(layer))).toBe(JSON.stringify(plan(layer)));
    expect(JSON.stringify(layer)).toBe(before);
  });

  it('leaves a concept that has a mapping out of both lists', () => {
    const layer = unmappedLayer();
    stored(layer, 'Product').mapping = { concept: 'Product', object_mappings: [{ expression: 'product.NAME' }] };

    const result = plan(layer);

    expect(result.repairs.map((r) => r.concept)).toEqual(SALES.filter((n) => n !== 'Product'));
    expect(result.skipped.map((s) => s.concept)).not.toContain('Product');
  });

  it('skips a concept the seed has no counterpart for with no_matching_dataset', () => {
    const layer = unmappedLayer();
    layer.push({ document: { name: 'Campaign', type: 'EntityType' }, mapping: null });

    const result = plan(layer);

    expect(result.skipped).toContainEqual({ concept: 'Campaign', reason: 'no_matching_dataset' });
    expect(result.repairs.map((r) => r.concept)).not.toContain('Campaign');
  });

  it.each([
    ['an attribute the mapping names', 'Product', 'NAME', ['Product']],
    ['a link the mapping names', 'Salesorderdetail', 'salesorderdetail_to_product', ['Salesorderdetail']],
    ['the target attribute a link refers to', 'Product', 'productid', ['Product', 'Salesorderdetail']],
  ])('skips with relationships_changed when the stored layer lost %s', (_what, owner, rel, skipped) => {
    const layer = unmappedLayer();
    without(layer, owner, rel);

    const result = plan(layer);

    expect(result.skipped.filter((s) => s.reason === 'relationships_changed').map((s) => s.concept)).toEqual(skipped);
    expect(result.repairs.map((r) => r.concept)).toEqual(SALES.filter((n) => !skipped.includes(n)));
  });

  it('maps a link and an attribute to the concept the stored relationship leads to (renamed value type)', () => {
    const layer = unmappedLayer();
    stored(layer, 'ProductName').document.name = 'Title';
    stored(layer, 'Product').document.relationships!.find((r) => r.name === 'NAME')!.roles = [{ concept: 'Title' }];

    const product = plan(layer).repairs.find((r) => r.concept === 'Product')!;

    expect(product.mapping.link_mappings![0].children!.find((c) => c.relationship === 'NAME')!.object_mapping.concept).toBe('Title');
  });

  it('plans identify_by only for a concept that has none', () => {
    const layer = unmappedLayer();
    stored(layer, 'Product').document.identify_by = ['NAME'];

    const result = plan(layer);

    expect(result.repairs.find((r) => r.concept === 'Product')).not.toHaveProperty('identifyBy');
    expect(result.repairs.find((r) => r.concept === 'Address')!.identifyBy).toEqual(['rowguid']);
  });

  it('ignores value types and calculated concepts', () => {
    const layer = unmappedLayer();
    stored(layer, 'Address').document.derived_by = ['Address is a Product'];
    layer.push({ document: { name: 'Money', type: 'ValueType', extends: ['Decimal'] }, mapping: null });

    const result = plan(layer);
    const names = [...result.repairs.map((r) => r.concept), ...result.skipped.map((s) => s.concept)];

    expect(names).not.toContain('Address');
    expect(names).not.toContain('Money');
    expect(names).not.toContain('ProductName');
    expect(names).toHaveLength(5);
  });

  it('maps an attribute whose stored role is a built-in value type', () => {
    const semanticModel = { semantic_model: [{ name: 'm', datasets: [{ name: 'things', primary_key: ['id'], fields: [{ name: 'id' }, { name: 'label' }] }] }] };
    const seed = seedBusinessModel({ semanticModel, ontologyName: 'X' });
    const layer: Stored[] = seed.ontology.concepts
      .filter((c) => c.name !== 'ThingLabel')
      .map((c) => ({ document: JSON.parse(JSON.stringify(c)) as ConceptDocument, mapping: null }));
    const label = stored(layer, 'Thing').document.relationships!.find((r) => r.name === 'label')!;
    label.roles = [{ concept: 'String' }];
    label.verbalizes = ['{Thing} has {String}'];

    const result = plan(layer, semanticModel);
    expect(result.skipped).toEqual([]);
    expect(result.repairs.map((r) => [r.concept, r.dataset, r.keySource])).toEqual([['Thing', 'things', 'primary_key']]);
    const children = result.repairs[0].mapping.link_mappings![0].children!;
    expect(children.find((c) => c.relationship === 'label')!.object_mapping).toEqual({ concept: 'String', expression: 'things.label' });
    const { problems } = validateBusinessModel({
      ontology: { name: 'X', concepts: layer.map((c) => c.document) },
      mapping: { ...seed.mapping, concept_mappings: result.repairs.map((r) => r.mapping) },
      semanticModel,
    });
    expect(problems.filter((p) => p.severity === 'error')).toEqual([]);
  });
});

// ---------------------------------------------------------------------------
// #510: add_missing never adds a second concept beside one that has no mapping
// ---------------------------------------------------------------------------

describe('add_missing with stored concepts that have no mapping (#510)', () => {
  /** The layer as the seed before #508 left a keyless model: concepts and links, no identify_by, no mapping. */
  const unmappedConcepts = (): ConceptDocument[] =>
    seedModel(keylessModel()).ontology.concepts.map((c) => {
      const { identify_by: _key, ...document } = JSON.parse(JSON.stringify(c)) as ConceptDocument;
      for (const r of document.relationships ?? []) r.multiplicity = 'ManyToOne';
      return document;
    });
  const addMissing = (concepts: ConceptDocument[], mappings: ConceptMapping[], semanticModel: unknown = keylessModel()) =>
    seedBusinessModel({ semanticModel, ontologyName: 'AW', existing: { concepts, mappings } });
  const belongsTo = (entity: string, fresh: ReturnType<typeof seedModel>) => {
    const doc = concept(fresh.ontology.concepts, entity);
    return new Set([entity, ...(doc.relationships ?? []).flatMap((r) => (r.roles ?? []).map((role) => role.concept))]);
  };

  it('adds nothing when every dataset has its concept, mapped or not, and names each stored concept', () => {
    const seed = addMissing(unmappedConcepts(), []);

    expect(seed.ontology.concepts).toEqual([]);
    expect(seed.mapping.concept_mappings).toEqual([]);
    expect(seed.datasets).toEqual([
      { dataset: 'product', concept: 'Product', mapped: false, skipped: 'unmapped_concept' },
      { dataset: 'address', concept: 'Address', mapped: false, skipped: 'unmapped_concept' },
      { dataset: 'salesperson', concept: 'Salesperson', mapped: false, skipped: 'unmapped_concept' },
      { dataset: 'salesorderdetail', concept: 'Salesorderdetail', mapped: false, skipped: 'unmapped_concept' },
      { dataset: 'salesterritoryhistory', concept: 'Salesterritoryhistory', mapped: false, skipped: 'unmapped_concept' },
      { dataset: 'empty_table', concept: 'EmptyTable', mapped: false, skipped: 'unmapped_concept' },
    ]);
  });

  it('tells a mapped dataset, an unmapped concept and a missing dataset apart, and seeds only the last', () => {
    const fresh = seedModel(keylessModel());
    // Stored: Product with its mapping, Address without one, nothing for salesorderdetail.
    const gone = belongsTo('Salesorderdetail', fresh);
    gone.delete('Product');
    const stored = unmappedConcepts().filter((c) => !gone.has(c.name));
    const mappings = fresh.mapping.concept_mappings.filter((m) => m.concept === 'Product');

    const seed = addMissing(stored, mappings);

    const outcome = (name: string) => seed.datasets.find((d) => d.dataset === name);
    expect(outcome('product')).toEqual({ dataset: 'product', mapped: true, skipped: 'already_mapped' });
    expect(outcome('address')).toEqual({ dataset: 'address', concept: 'Address', mapped: false, skipped: 'unmapped_concept' });
    expect(outcome('salesorderdetail')).toEqual({ dataset: 'salesorderdetail', concept: 'Salesorderdetail', mapped: true, keySource: 'row' });

    // Only the missing dataset's concept and value types, under the names of a first seed.
    const names = seed.ontology.concepts.map((c) => c.name);
    expect(names).toEqual(['Salesorderdetail', 'SalesorderdetailSalesorderid', 'SalesorderdetailProductid', 'SalesorderdetailOrderqty']);
    expect(names.some((n) => /\d$/.test(n))).toBe(false);
    expect(seed.mapping.concept_mappings.map((m) => m.concept)).toEqual(['Salesorderdetail']);
    expect(seed.mapping.concept_mappings[0]).toEqual(fresh.mapping.concept_mappings.find((m) => m.concept === 'Salesorderdetail'));

    // The stored layer with the additions is valid.
    const { problems } = validateBusinessModel({
      ontology: { name: 'AW', concepts: [...stored, ...seed.ontology.concepts] },
      mapping: { ...seed.mapping, concept_mappings: [...mappings, ...seed.mapping.concept_mappings] },
      semanticModel: keylessModel(),
    });
    expect(problems.filter((p) => p.severity === 'error')).toEqual([]);
  });

  it('links a seeded concept to the stored concept without a mapping, by its stored name', () => {
    const fresh = seedModel(keylessModel());
    const gone = belongsTo('Salesorderdetail', fresh);
    gone.delete('Product');
    const stored = unmappedConcepts().filter((c) => !gone.has(c.name));

    const seed = addMissing(stored, []);

    expect(seed.datasets.find((d) => d.dataset === 'product')!.skipped).toBe('unmapped_concept');
    const detail = concept(seed.ontology.concepts, 'Salesorderdetail');
    expect(detail.relationships!.find((r) => r.name === 'salesorderdetail_to_product')!.roles).toEqual([{ concept: 'Product' }]);
    expect(seed.ontology.concepts.map((c) => c.name)).not.toContain('Product');
    expect(seed.ontology.concepts.map((c) => c.name)).not.toContain('Product2');
    const { problems } = validateBusinessModel({
      ontology: { name: 'AW', concepts: [...stored, ...seed.ontology.concepts] },
      mapping: seed.mapping,
      semanticModel: keylessModel(),
    });
    expect(problems.filter((p) => p.severity === 'error')).toEqual([]);
  });

  it('pairs by the name of a first seed: a renamed unmapped concept does not stand for its dataset', () => {
    const stored = unmappedConcepts().map((c) => (c.name === 'Address' ? { ...c, name: 'Location' } : c));

    const seed = addMissing(stored, []);

    expect(seed.datasets.find((d) => d.dataset === 'address')).toMatchObject({ concept: 'Address', mapped: true, keySource: 'unique_key' });
    expect(seed.ontology.concepts.filter((c) => c.type === 'EntityType').map((c) => c.name)).toEqual(['Address']);
  });

  it('a value type or a mapped concept of the same name does not stand for the dataset', () => {
    const semanticModel = { semantic_model: [{ name: 'm', datasets: [dataset('things', ['id'], { primary_key: ['id'] })] }] };
    const valueType: ConceptDocument = { name: 'Thing', type: 'ValueType', extends: ['String'] };

    const seed = addMissing([valueType], [], semanticModel);

    expect(seed.datasets).toEqual([{ dataset: 'things', concept: 'Things', mapped: true, keySource: 'primary_key' }]);
  });

  it('is deterministic', () => {
    const run = () => JSON.stringify(addMissing(unmappedConcepts().filter((c) => !c.name.startsWith('Address')), []));
    expect(run()).toBe(run());
  });
});
