import type { ConceptDocument } from '../business.types';
import { declared, entity, model, PROCUREMENT_MODEL, SUPPLIER_CONCEPTS, table } from '../../../../test/helpers/supplier-mapping.fixture';
import { MappingMatcher, matchConcepts, type MatchInput, type Similarities } from './mapping-matcher';

const run = (concepts: ConceptDocument[], semanticModel: unknown, more: Partial<MatchInput> = {}, similarities?: Similarities) => {
  const names = concepts.filter((c) => c.type === 'EntityType').map((c) => c.name);
  const items = matchConcepts({ concepts, semanticModel, mappings: [], names, ...more }, similarities);
  return Object.fromEntries(items.map((i) => [i.concept, i]));
};
/** `field strength reasons` per attribute. */
const fieldsOf = (item: ReturnType<typeof matchConcepts>[number]) =>
  Object.fromEntries((item.suggestion?.attributes ?? []).map((a) => [a.attribute, `${a.field} ${a.strength} ${a.reasons.join('+')}`]));

describe('the supplier example of the design', () => {
  const found = run(SUPPLIER_CONCEPTS, PROCUREMENT_MODEL);

  it('finds the table of a supplier by its other name, and three of its four fields', () => {
    expect(found.Supplier.suggestion).toMatchObject({ dataset: 'vendor_master', strength: 'strong', reasons: ['other_name', 'fields_fit'] });
    expect(fieldsOf(found.Supplier)).toEqual({
      supplier_number: 'vendor_no strong key+same_name',
      name: 'vendor_name strong same_name',
      country: 'ctry_cd check description+similar_name',
      risk_level: 'null none no_field',
    });
  });

  it('joins "holds" through the declared relationship and leaves "is rated by" without data', () => {
    expect(found.Supplier.suggestion!.relationships).toEqual([
      { name: 'holds', verb: 'holds', concept: 'Contract', semanticRelationship: 'contracts_to_vendor_master', strength: 'strong', reasons: ['declared'] },
      { name: 'is_rated_by', verb: 'is rated by', concept: 'RiskAssessment', semanticRelationship: null, strength: 'none', reasons: ['target_has_no_table'] },
    ]);
  });

  it.each([
    ['Contract', 'contracts', 4],
    ['PurchaseRequest', 'purchase_requests', 4],
    ['Site', 'sites', 2],
  ])('%s comes from %s with every attribute', (concept, dataset, attributes) => {
    expect(found[concept].suggestion).toMatchObject({ dataset, strength: 'strong' });
    expect(found[concept].suggestion!.attributes.filter((a) => a.strength === 'strong')).toHaveLength(attributes);
  });

  it.each(['RiskAssessment', 'Invoice'])('%s has no table', (concept) => {
    expect(found[concept]).toMatchObject({ suggestion: null, alternatives: [] });
  });
});

describe('nothing doubtful is strong', () => {
  const supplier = entity('Supplier', { synonyms: ['Vendor'], key: 'Supplier number', attributes: { 'Supplier number': 'String', Name: 'String', 'Signed on': 'Date' } });
  const columns = { vendor_no: 'varchar', name: 'varchar', signed_on: 'date' };
  const cases: Array<[title: string, concepts: ConceptDocument[], model: object, concept: string, reason: string]> = [
    ['two tables with the same name', supplier, model([table('vendor_master', columns, { key: ['vendor_no'] }), table('vendor_list', columns, { key: ['vendor_no'] })]), 'Supplier', 'similar_table'],
    ['a copy with a longer name and the same fields', supplier, model([table('vendors', columns, { key: ['vendor_no'] }), table('vendors_archive', columns, { key: ['vendor_no'] })]), 'Supplier', 'similar_table'],
    ['a name that means something else', entity('Order', { key: 'Order number', attributes: { 'Order number': 'String', Customer: 'String', Total: 'Decimal' } }), model([table('orders', { step: 'int', priority: 'int', display_rank: 'int' }, { key: ['step'] })]), 'Order', 'few_fields'],
    ['a wrong value kind', supplier, model([table('vendors', { ...columns, signed_on: 'boolean' }, { key: ['vendor_no'] })]), 'Supplier', 'value_kind_differs'],
    ['a missing key', supplier, model([table('vendors', columns)]), 'Supplier', 'no_key'],
    ['a key that is not what identifies the concept', supplier, model([table('vendors', { row_id: 'int', ...columns }, { key: ['row_id'] })]), 'Supplier', 'identifier_not_found'],
    ['a concept without attributes', entity('Supplier'), model([table('suppliers', columns, { key: ['vendor_no'] })]), 'Supplier', 'few_fields'],
    ['another concept with the same other name', [...supplier, ...entity('Seller', { synonyms: ['Vendor'], attributes: { Name: 'String' } })], model([table('vendors', columns, { key: ['vendor_no'] })]), 'Supplier', 'wanted_by_another'],
    ['only the fields fit', supplier, model([table('t_0042', { supplier_number: 'varchar', signed_on: 'date', supplier_name: 'varchar' }, { key: ['supplier_number'] })]), 'Supplier', 'fields_fit'],
    ['a longer name of a table', supplier, model([table('vendor_ratings', columns, { key: ['vendor_no'] })]), 'Supplier', 'similar_name'],
  ];
  it.each(cases)('%s', (_title, concepts, semanticModel, concept, reason) => {
    const { suggestion, alternatives } = run(concepts, semanticModel)[concept];
    expect(suggestion?.strength).toBe('check');
    expect(suggestion?.reasons).toContain(reason);
    expect(alternatives.map((a) => a.strength)).not.toContain('strong');
  });

  it.each<[string, string, Record<string, string | [string, string]>, string]>([
    ['two fields of the same name', 'Phone', { phone: 'varchar', tel: 'varchar' }, 'phone check same_name+similar_field'],
    ['the same word with another value kind', 'Balance', { balance: 'date' }, 'balance check same_name+value_kind_differs'],
    ['a similar word with another value kind', 'Balance', { opening_balance: 'date' }, 'null none no_field'],
    ['a common word in a description', 'Type', { cat: ['varchar', 'type of the vendor'] }, 'null none no_field'],
    ['a common word in a longer name', 'Status', { status_date: 'date' }, 'null none no_field'],
  ])('a field: %s', (_title, attribute, fields, expected) => {
    const concepts = entity('Supplier', { attributes: { [attribute]: attribute === 'Balance' ? 'Decimal' : 'String' } });
    const found = run(concepts, model([table('suppliers', { supplier_id: 'int', ...fields }, { key: ['supplier_id'] })])).Supplier;
    expect(Object.values(fieldsOf(found))).toEqual([expected]);
  });

  it('gives a field to one attribute only', () => {
    const concepts = entity('Supplier', { attributes: { Name: 'String', 'Legal name': 'String' } });
    const found = run(concepts, model([table('suppliers', { supplier_id: 'int', legal_name: 'varchar' }, { key: ['supplier_id'] })])).Supplier;
    expect(fieldsOf(found)).toEqual({ name: 'null none no_field', legal_name: 'legal_name strong same_name' });
  });
});

describe('names that only look the same', () => {
  /** The first concept with the type of one attribute replaced by a value type that another concept uses too. */
  const sharing = (attribute: string, valueType: string, kind: string): ConceptDocument[] => {
    const concepts = [
      ...entity('Supplier', { key: 'Code', attributes: { Code: 'String', [attribute]: 'String', City: 'String' } }),
      ...entity('Site', { attributes: { Label: 'String' } }),
      { name: valueType, type: 'ValueType', extends: [kind] } as ConceptDocument,
    ];
    for (const c of concepts) for (const rel of c.relationships ?? []) if ([attribute, 'Label'].some((a) => rel.name === a.toLowerCase().replace(' ', '_'))) rel.roles = [{ concept: valueType }];
    return concepts;
  };
  const suppliers = (fields: Record<string, string>) => model([table('suppliers', { code: 'varchar', city: 'varchar', ...fields }, { key: ['code'] })]);

  it('the name of a value type that several attributes share', () => {
    expect(fieldsOf(run(sharing('Contact name', 'Name', 'String'), suppliers({ name: 'varchar' })).Supplier).contact_name).toBe('null none no_field');
    expect(fieldsOf(run(sharing('Discount', 'Amount', 'Decimal'), suppliers({ amount: 'numeric' })).Supplier).discount).toBe('amount check similar_name');
  });

  it('the name of a value type of one attribute is a name of that attribute', () => {
    const concepts = sharing('Discount', 'Amount', 'Decimal').filter((c) => c.name !== 'Site');
    expect(fieldsOf(run(concepts, suppliers({ amount: 'numeric' })).Supplier).discount).toBe('amount strong same_name');
    // Unless it says less than the attribute
    const contact = sharing('Contact name', 'Name', 'String').filter((c) => c.name !== 'Site');
    expect(fieldsOf(run(contact, suppliers({ name: 'varchar' })).Supplier).contact_name).toBe('null none no_field');
  });

  it('a concept that nothing identifies has no sure table', () => {
    const found = run(entity('Supplier', { attributes: { Name: 'String', City: 'String' } }), model([table('supplier', { row_id: 'int', name: 'varchar', city: 'varchar' }, { key: ['row_id'] })])).Supplier;
    expect(found.suggestion).toMatchObject({ strength: 'check', reasons: ['same_name', 'fields_fit', 'identifier_not_found'] });
  });

  it.each([
    ['Invoice', 'inv', 'inv_no'],
    ['Product', 'prod', 'prod_no'],
    ['Employee', 'emp', 'emp_no'],
    ['Supplier', 'supp', 'supp_no'],
  ])('%s is a guess for a table %s', (concept, name, key) => {
    const concepts = entity(concept, { key: 'Number', attributes: { Number: 'String', City: 'String' } });
    const fields = { [key]: 'varchar', city: 'varchar' };
    const guess = run(concepts, model([table(name, fields, { key: [key] })]))[concept];
    expect(guess.suggestion).toMatchObject({ dataset: name, strength: 'check', reasons: ['similar_name', 'fields_fit'] });
    // In a table with the full name, the short form in front of a field is no doubt
    const full = run(concepts, model([table(`${concept}s`, fields, { key: [key] })]))[concept];
    expect(full.suggestion).toMatchObject({ strength: 'strong' });
    expect(fieldsOf(full).number).toBe(`${key} strong key+same_name`);
  });

  it('a field that is a guess', () => {
    const concepts = entity('Order', { key: 'Code', attributes: { Code: 'String', Product: 'String' } });
    expect(fieldsOf(run(concepts, model([table('orders', { code: 'varchar', prod: 'varchar' }, { key: ['code'] })])).Order).product).toBe('prod check similar_name');
  });

  it('a bare id gives way to a field with the name of the attribute', () => {
    const concepts = entity('Product', { key: 'Code', attributes: { Code: 'String', Name: 'String' } });
    const both = run(concepts, model([table('products', { id: 'int', name: 'varchar', product_code: 'varchar' }, { key: ['id'] })])).Product;
    expect(fieldsOf(both).code).toBe('product_code check same_name+similar_field');
    expect(both.suggestion).toMatchObject({ strength: 'check', reasons: ['same_name', 'fields_fit', 'identifier_not_found'] });
    const idOnly = run(concepts, model([table('products', { id: 'int', name: 'varchar' }, { key: ['id'] })])).Product;
    expect(fieldsOf(idOnly).code).toBe('id strong key');
  });
});

describe('names in other languages and scripts', () => {
  const found = (display: string, tableName: string, synonyms?: string[]) =>
    run(entity('Item', { display, key: 'Id', attributes: { Id: 'Integer', City: 'String' } }), model([table(tableName, { id: 'int', city: 'varchar' }, { key: ['id'], synonyms })])).Item.suggestion;

  it.each([
    ['客户 1', '客户 1', 'strong'],
    ['客户 1', '供应商 1', null],
    ['Клиент', 'клиент', 'strong'],
    ['Клиент', 'Заказ', null],
    ['ガス', 'カス', null],
    ['Año', 'ano', 'strong'],
  ])('%s and %s: %s', (display, synonym, strength) => {
    expect(found(display, 't9', [synonym])?.strength ?? null).toBe(strength);
  });

  it.each([
    ['Proveedor', 'proveedores'],
    ['Orden', 'ordenes'],
    ['Órdenes de compra', 'orden_de_compra'],
    ['Factura', 'facturas'],
    ['Sucursal', 'sucursales'],
    ['Purchase', 'purchases'],
    ['Store', 'stores'],
  ])('%s and its other number %s', (display, name) => {
    expect(found(display, name)?.strength).toBe('strong');
  });
});

describe('relationships', () => {
  const concepts = [
    ...entity('Supplier', { key: 'Code', attributes: { Code: 'String' }, links: [['buys from', 'Supplier'], ['ships to', 'Site']] }),
    ...entity('Site', { key: 'Code', attributes: { Code: 'String' } }),
  ];
  const tables = [table('suppliers', { code: 'varchar', parent_code: 'varchar', site: 'varchar', main_site: 'varchar' }, { key: ['code'] }), table('sites', { code: 'varchar' }, { key: ['code'] })];
  const links = (relationships: object[], more: Partial<MatchInput> = {}) =>
    run(concepts, model(tables, relationships), more).Supplier.suggestion!.relationships.map((r) => `${r.name} ${r.semanticRelationship} ${r.strength} ${r.reasons.join('+')}`);

  it.each<[string, object[], string]>([
    ['none declared', [], 'ships_to null none not_declared'],
    ['one', [declared('at_site', 'suppliers', 'sites', 'site', 'code')], 'ships_to at_site strong declared'],
    ['one the other way round', [declared('site_of', 'sites', 'suppliers', 'code', 'site')], 'ships_to site_of strong declared'],
    ['a column that is no field', [declared('at_site', 'suppliers', 'sites', 'gone', 'code')], 'ships_to null none not_declared'],
    ['two', [declared('a', 'suppliers', 'sites', 'main_site', 'code'), declared('ships_from', 'suppliers', 'sites', 'site', 'code')], 'ships_to ships_from check declared+several_declared'],
  ])('between two tables: %s', (_title, relationships, expected) => {
    expect(links(relationships)[1]).toBe(expected);
  });

  it('a concept with itself, only through a declared relationship of the table with itself', () => {
    expect(links([])[0]).toBe('buys_from null none not_declared');
    expect(links([declared('parent', 'suppliers', 'suppliers', 'parent_code', 'code')])[0]).toBe('buys_from parent check declared+to_itself');
  });

  it('one join is never sure for two relationships', () => {
    const order = [
      ...entity('Order', { key: 'Code', attributes: { Code: 'String' }, links: [['is billed to', 'Customer'], ['is shipped to', 'Customer']] }),
      ...entity('Customer', { key: 'Code', attributes: { Code: 'String' } }),
    ];
    const orders = model(
      [table('orders', { code: 'varchar', bill_to: 'varchar' }, { key: ['code'] }), table('customers', { code: 'varchar' }, { key: ['code'] })],
      [declared('orders_bill_to', 'orders', 'customers', 'bill_to', 'code')],
    );
    const found = run(order, orders).Order.suggestion!.relationships;
    expect(found.map((x) => `${x.name} ${x.semanticRelationship} ${x.strength} ${x.reasons.join('+')}`)).toEqual([
      'is_billed_to orders_bill_to check declared+shared_declared',
      'is_shipped_to orders_bill_to check declared+shared_declared',
    ]);
  });

  it('follows the table a concept has already', () => {
    const mappings = [{ concept: 'Site', object_mappings: [{ referent_mappings: [{ relationship: 'code', expression: 'sites.code' }] }] }];
    expect(links([declared('at_site', 'suppliers', 'sites', 'site', 'code')], { mappings, names: ['Supplier'] })[1]).toBe('ships_to at_site strong declared');
  });
});

describe('what a person and earlier work decide', () => {
  const at = (names: string[], more: Partial<MatchInput>) => matchConcepts({ concepts: SUPPLIER_CONCEPTS, semanticModel: PROCUREMENT_MODEL, mappings: [], names, ...more });

  it('answers for the table a person picked, and offers the others', () => {
    const [invoice] = at(['Invoice'], { choices: new Map([['Invoice', 'SITES']]) });
    expect(invoice.suggestion).toMatchObject({ dataset: 'sites', strength: 'none', reasons: ['no_evidence', 'wanted_by_another'] });
    const [supplier] = at(['Supplier'], { choices: new Map([['Supplier', 'contracts']]) });
    expect(supplier.suggestion!.dataset).toBe('contracts');
    expect(supplier.alternatives[0].dataset).toBe('vendor_master');
  });

  it('a table that another concept has is never strong', () => {
    const mappings = [{ concept: 'Invoice', object_mappings: [{ expression: 'vendor_master.vendor_no' }] }];
    expect(at(['Supplier'], { mappings })[0].suggestion).toMatchObject({ dataset: 'vendor_master', strength: 'check', reasons: ['other_name', 'fields_fit', 'already_connected'] });
  });

  it('two concepts on different pages never get the same table as strong', () => {
    const concepts = [...SUPPLIER_CONCEPTS, ...entity('Seller', { synonyms: ['vendor'], key: 'Number', attributes: { Number: 'String', Name: 'String' } })];
    const strengths = ['Supplier', 'Seller'].map((n) => matchConcepts({ concepts, semanticModel: PROCUREMENT_MODEL, mappings: [], names: [n] })[0].suggestion);
    expect(strengths.map((s) => [s!.dataset, s!.strength])).toEqual([['vendor_master', 'check'], ['vendor_master', 'check']]);
  });
});

describe('stored embeddings', () => {
  const concepts = entity('Partner', { key: 'Reference', attributes: { Reference: 'String', Standing: 'String' } });
  const semanticModel = model([table('counterparty', { cp_id: 'varchar', rating: 'varchar' }, { key: ['cp_id'] })]);
  const similarities = (score: number) => ({
    datasets: new Map([['Partner', new Map([['counterparty', score]])]]),
    fields: new Map([['PartnerStanding', new Map([['counterparty.rating', score]])]]),
  });

  it('meaning alone gives check, never strong', () => {
    const { suggestion } = run(concepts, semanticModel, {}, similarities(0.99)).Partner;
    expect(suggestion).toMatchObject({ dataset: 'counterparty', strength: 'check', reasons: expect.arrayContaining(['meaning']) });
    expect(suggestion!.attributes[1]).toMatchObject({ field: 'rating', strength: 'check', reasons: ['meaning'] });
  });

  it('a weak similarity is no evidence, and so is none', () => {
    expect(run(concepts, semanticModel, {}, similarities(0.8)).Partner.suggestion).toBeNull();
    expect(run(concepts, semanticModel).Partner.suggestion).toBeNull();
  });
});

it('answers the same for the same input, and changes none of it', () => {
  const input: MatchInput = { concepts: SUPPLIER_CONCEPTS, semanticModel: PROCUREMENT_MODEL, mappings: [], names: ['Supplier', 'Contract', 'Site'] };
  const before = JSON.stringify(input);
  expect(JSON.stringify(matchConcepts(input))).toBe(JSON.stringify(matchConcepts(input)));
  expect(JSON.stringify(input)).toBe(before);
});

it('matches 100 concepts over 300 tables in well under a request', () => {
  const words = Array.from({ length: 300 }, (_, i) => `thing ${String.fromCharCode(97 + (i % 26))}${String.fromCharCode(97 + Math.floor(i / 26))}x`);
  const pascal = (s: string) => s.split(' ').map((w) => w[0].toUpperCase() + w.slice(1)).join('');
  const attributes = Object.fromEntries(['Number', 'Name', 'City', 'Opened on', 'Amount', 'Owner', 'Region', 'Status', 'Note', 'Currency'].map((a) => [a, a === 'Amount' ? 'Decimal' : a === 'Opened on' ? 'Date' : 'String'] as const));
  const concepts = words.slice(0, 100).flatMap((w) => entity(pascal(w), { key: 'Number', attributes }));
  const fields = { no: 'varchar', name: 'varchar', city: 'varchar', opened_on: 'date', amount: 'numeric', owner: 'varchar', region: 'varchar', status: 'varchar', note: 'varchar', currency: 'varchar' };
  const wide = Object.fromEntries(Array.from({ length: 20 }, (_, i) => [`extra_${i}`, 'varchar']));
  const semanticModel = model(words.map((w) => table(w.replace(' ', '_'), { ...fields, ...wide }, { key: ['no'] })));
  const names = concepts.filter((c) => c.type === 'EntityType').map((c) => c.name);

  const started = performance.now();
  const items = matchConcepts({ concepts, semanticModel, mappings: [], names });
  const ms = performance.now() - started;
  if (process.env.SHOW_TIMES) process.stdout.write(`100 concepts over 300 tables of 30 fields: ${Math.round(ms)} ms\n`);
  expect(items.map((i) => i.suggestion?.dataset)).toEqual(words.slice(0, 100).map((w) => w.replace(' ', '_')));
  expect(ms).toBeLessThan(10_000);
});

describe('a model where every table shares a word with every concept', () => {
  const roots = ['sales', 'store', 'region', 'budget', 'plan', 'cost', 'ledger', 'stock', 'item', 'route'];
  const nameOf = (i: number) => `${roots[i % 10]}_${roots[Math.floor(i / 10) % 10]}_x${i}`;
  const attributes = Object.fromEntries(Array.from({ length: 15 }, (_, i) => [`Attr ${i}`, 'String' as const]));
  const concepts = Array.from({ length: 1000 }, (_, i) =>
    entity(`C${i}`, { display: nameOf(i).replace(/_/g, ' '), synonyms: ['store sales', 'budget plan'], key: 'Attr 0', attributes, links: [['has', `C${(i + 7) % 1000}`], ['uses', `C${(i + 31) % 1000}`]] }),
  ).flat();
  const fields = Object.fromEntries(Array.from({ length: 60 }, (_, i) => [`attr_${i}`, 'varchar']));
  const semanticModel = model(
    Array.from({ length: 500 }, (_, i) => table(nameOf(i), fields, { key: ['attr_0'], synonyms: ['sales', 'store plan'] })),
    Array.from({ length: 2000 }, (_, i) => declared(`r${i}`, nameOf(i % 500), nameOf((i * 7 + 3) % 500), 'attr_1', 'attr_0')),
  );
  const names = Array.from({ length: 100 }, (_, i) => `C${i}`);

  it('ends well within a request, finds the tables, and lets other work run', async () => {
    const started = performance.now();
    const matcher = new MappingMatcher({ concepts, semanticModel, mappings: [], names });
    let longest = 0;
    let last = performance.now();
    const steps = matcher.match();
    let step = steps.next();
    for (; !step.done; step = steps.next()) {
      longest = Math.max(longest, performance.now() - last);
      last = performance.now();
    }
    const ms = performance.now() - started;
    if (process.env.SHOW_TIMES) process.stdout.write(`every name shares a word: ${Math.round(ms)} ms, longest step ${Math.round(longest)} ms\n`);
    expect(step.value.map((i) => i.suggestion?.dataset)).toEqual(names.map((_, i) => nameOf(i)));
    expect(ms).toBeLessThan(20_000);
    expect(longest).toBeLessThan(500);
  });

  it('keeps the table with the same name among the few it compares', () => {
    const many = model([...Array.from({ length: 200 }, (_, i) => table(`supplier_x${i}`, { number: 'varchar', city: 'varchar' }, { key: ['number'] })), table('suppliers', { no: 'varchar', town: 'varchar' }, { key: ['no'] })]);
    const { suggestion } = run(entity('Supplier', { key: 'Number', attributes: { Number: 'String', City: 'String' } }), many).Supplier;
    expect(suggestion).toMatchObject({ dataset: 'suppliers', strength: 'check' });
  });
});
