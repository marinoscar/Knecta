import type { ConceptDocument, ConceptMapping } from '../business.types';
import { mappingFieldRefs } from '../business-seed';
import { deriveStatus } from '../mapping-status';
import { validateBusinessModel } from '../business-validator';
import { declared, entity, model, PROCUREMENT_MODEL, SUPPLIER_CONCEPTS, table } from '../../../../test/helpers/supplier-mapping.fixture';
import { buildMappings, type MappingItem } from './mapping-builder';

const supplier: MappingItem = {
  concept: 'Supplier',
  dataset: 'vendor_master',
  fields: [
    { attribute: 'supplier_number', field: 'vendor_no' },
    { attribute: 'name', field: 'vendor_name' },
  ],
  relationships: [{ name: 'holds', semanticRelationship: 'contracts_to_vendor_master' }],
};
const contract: MappingItem = { concept: 'Contract', dataset: 'contracts', fields: [{ attribute: 'contract_number', field: 'contract_no' }], relationships: [] };
const build = (items: MappingItem[], mappings: ConceptMapping[] = [], concepts: ConceptDocument[] = SUPPLIER_CONCEPTS, semanticModel: unknown = PROCUREMENT_MODEL) =>
  buildMappings({ semanticModel, concepts, mappings, items });
const codes = (items: MappingItem[], mappings: ConceptMapping[] = []) => build(items, mappings).problems.map((p) => p.code);

const byNumber = (expression: string) => ({ referent_mappings: [{ relationship: 'supplier_number', expression }] });
const contractObjects = { referent_mappings: [{ relationship: 'contract_number', expression: 'contracts.contract_no' }] };

describe('the mapping of a match', () => {
  it('reads each attribute from its field, and a link from the table that has the foreign key', () => {
    const { mappings, problems } = build([supplier, contract]);
    expect(problems).toEqual([]);
    expect(mappings[0]).toEqual({
      concept: 'Supplier',
      object_mappings: [byNumber('vendor_master.vendor_no')],
      link_mappings: [
        {
          object_mapping: byNumber('vendor_master.vendor_no'),
          children: [
            { relationship: 'supplier_number', object_mapping: { concept: 'SupplierSupplierNumber', expression: 'vendor_master.vendor_no' } },
            { relationship: 'name', object_mapping: { concept: 'SupplierName', expression: 'vendor_master.vendor_name' } },
          ],
        },
        // The rows of "holds" are contracts
        { object_mapping: byNumber('contracts.vendor_no'), children: [{ relationship: 'holds', object_mapping: { concept: 'Contract', ...contractObjects } }] },
      ],
    });
  });

  it('a link through the foreign key of the other table makes the concept map to that dataset too', () => {
    const datasets = (items: MappingItem[]) => [...new Set(mappingFieldRefs(build(items).mappings[0]).map((r) => r.dataset))];
    expect(datasets([supplier, contract])).toEqual(['vendor_master', 'contracts']);
    expect(datasets([{ ...supplier, relationships: [] }])).toEqual(['vendor_master']);
  });

  it('a link whose foreign key is in the table of the concept itself', () => {
    const request: MappingItem = { concept: 'PurchaseRequest', dataset: 'PURCHASE_REQUESTS', fields: [{ attribute: 'request_number', field: 'REQUEST_NO' }], relationships: [{ name: 'is_placed_with', semanticRelationship: 'purchase_requests_to_vendor_master' }] };
    const stored = build([supplier, contract]).mappings;
    const { mappings, problems } = build([request], stored);
    expect(problems).toEqual([]);
    expect(mappings[0].link_mappings![0].children![1]).toEqual({
      relationship: 'is_placed_with',
      object_mapping: { concept: 'Supplier', ...byNumber('purchase_requests.vendor_no') },
    });
  });

  it('is valid, and gives the status that is true: mapped with every attribute, partial without', () => {
    const { mappings } = build([supplier, contract]);
    const concepts = new Map(SUPPLIER_CONCEPTS.map((c) => [c.name, c]));
    const { problems } = validateBusinessModel({
      ontology: { version: '0.3.0.dev0', name: 'x', concepts: SUPPLIER_CONCEPTS },
      mapping: { version: '0.3.0.dev0', name: 'x_mapping', ontology_ref: { name: 'x' }, semantic_model_ref: { name: 'procurement' }, concept_mappings: mappings },
      semanticModel: PROCUREMENT_MODEL,
    } as any);
    expect(problems.filter((p) => p.severity === 'error')).toEqual([]);
    expect(deriveStatus(concepts.get('Supplier')!, mappings[0], PROCUREMENT_MODEL, concepts).status).toBe('partial');
    const site = build([{ concept: 'Site', dataset: 'sites', fields: [{ attribute: 'site_code', field: 'site_cd' }, { attribute: 'city', field: 'city' }], relationships: [] }]).mappings[0];
    expect(deriveStatus(concepts.get('Site')!, site, PROCUREMENT_MODEL, concepts).status).toBe('mapped');
  });
});

describe('what tells the objects apart', () => {
  const one = (fields: MappingItem['fields'], key: string[] | undefined, identifiedBy?: string) => {
    const concepts = entity('Store', { key: identifiedBy, attributes: { Code: 'String', Name: 'String' } });
    const semanticModel = model([table('stores', { id: 'int', code: 'varchar', region: 'varchar', name: 'varchar' }, { key })]);
    const built = build([{ concept: 'Store', dataset: 'stores', fields, relationships: [] }], [], concepts, semanticModel);
    return { objects: built.mappings[0]?.object_mappings?.[0], identifyBy: built.identifyBy.get('Store'), codes: built.problems.map((p) => p.code) };
  };
  const code = { attribute: 'code', field: 'code' };
  const name = { attribute: 'name', field: 'name' };
  const read = (...attributes: string[]) => ({ referent_mappings: attributes.map((a) => ({ relationship: a, expression: `stores.${a}` })) });

  it.each<[string, ReturnType<typeof one>, unknown]>([
    ['the attributes that identify the concept', one([code, name], ['id'], 'Code'), { objects: read('code'), codes: [] }],
    ['else the key, which then identifies the concept', one([name, code], ['code']), { objects: read('code'), identifyBy: ['code'], codes: [] }],
    ['else a key of one field that no attribute reads', one([name], ['id'], 'Code'), { objects: { expression: 'stores.id' }, codes: [] }],
    ['also without any field', one([], ['id']), { objects: { expression: 'stores.id' }, codes: [] }],
    ['else every field', one([name], ['code', 'region']), { objects: read('name'), codes: [] }],
    ['and nothing, which is refused', one([], undefined), { codes: ['NOTHING_IDENTIFIES'] }],
  ])('%s', (_title, found, expected) => expect(found).toEqual({ objects: undefined, identifyBy: undefined, ...(expected as object) }));
});

describe('what is refused', () => {
  it.each<[string, Partial<MappingItem>, string]>([
    ['a concept the layer lacks', { concept: 'Nobody' }, 'CONCEPT_NOT_FOUND'],
    ['a value type', { concept: 'SupplierName' }, 'CONCEPT_HAS_NO_DATA_OF_ITS_OWN'],
    ['a dataset the model lacks', { dataset: 'nowhere' }, 'DATASET_NOT_FOUND'],
    ['an attribute the concept lacks', { fields: [...supplier.fields, { attribute: 'size', field: 'vendor_no' }] }, 'ATTRIBUTE_NOT_FOUND'],
    ['a relationship given as an attribute', { fields: [...supplier.fields, { attribute: 'holds', field: 'vendor_no' }] }, 'ATTRIBUTE_NOT_FOUND'],
    ['a field the dataset lacks', { fields: [{ attribute: 'name', field: 'contract_no' }] }, 'FIELD_NOT_FOUND'],
    ['a relationship the concept lacks', { relationships: [{ name: 'buys', semanticRelationship: 'contracts_to_sites' }] }, 'RELATIONSHIP_NOT_FOUND'],
    ['a relationship declared between two other tables', { relationships: [{ name: 'holds', semanticRelationship: 'contracts_to_sites' }] }, 'RELATIONSHIP_NOT_DECLARED'],
    ['a relationship nobody declared', { relationships: [{ name: 'holds', semanticRelationship: 'made_up' }] }, 'RELATIONSHIP_NOT_DECLARED'],
    ['a relationship to a concept without a table', { relationships: [{ name: 'is_rated_by', semanticRelationship: 'contracts_to_vendor_master' }] }, 'TARGET_NOT_CONNECTED'],
  ])('%s', (_title, wrong, code) => expect(codes([{ ...supplier, ...wrong }, contract])).toEqual([code]));

  it('names the concepts that have a mapping, and says nothing else of them', () => {
    const stored = build([supplier, contract]).mappings;
    expect(build([supplier, { ...contract, dataset: 'nowhere' }], stored)).toMatchObject({ mappings: [], alreadyConnected: ['Supplier', 'Contract'], problems: [] });
  });

  it('a key of several columns that no attribute of the other concept reads', () => {
    const concepts = [...entity('Line', { key: 'Code', attributes: { Code: 'String' }, links: [['is part of', 'Order']] }), ...entity('Order', { attributes: { Note: 'String' } })];
    const semanticModel = model(
      [table('lines', { code: 'varchar', a: 'int', b: 'int' }, { key: ['code'] }), table('orders', { a: 'int', b: 'int', note: 'varchar' }, { key: ['a', 'b'] })],
      [declared('of_order', 'lines', 'orders', 'a,b')],
    );
    const items: MappingItem[] = [
      { concept: 'Line', dataset: 'lines', fields: [{ attribute: 'code', field: 'code' }], relationships: [{ name: 'is_part_of', semanticRelationship: 'of_order' }] },
      { concept: 'Order', dataset: 'orders', fields: [{ attribute: 'note', field: 'note' }], relationships: [] },
    ];
    expect(build(items, [], concepts, semanticModel).problems.map((p) => p.code)).toEqual(['RELATIONSHIP_NOT_DECLARED']);
  });
});
