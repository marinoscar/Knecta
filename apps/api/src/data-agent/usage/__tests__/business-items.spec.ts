/** BF.7 (#1234): the items of a business model, their status and names, and the memory per layer version. */
import { PURCHASING } from '../../agent/business-only/__tests__/purchasing.fixture';
import { itemTitle } from '../../agent/business-only/match';
import { readTerms } from '../../agent/business-only/terms';
import type { ConceptDocument, ConceptMapping } from '../../../ontologies/business/business.types';
import { businessItemTitle } from '../../../ontologies/business/business-item-title';
import { BUSINESS_ITEMS_MAX_ONTOLOGIES, businessItems, BusinessItemsReader } from '../../../ontologies/business/business-items';

const stored = (document: ConceptDocument, mapping: ConceptMapping | null = null) => ({ name: document.name, document, mapping }) as never;
const concept = (name: string, over: Partial<ConceptDocument> = {}) => ({ name, type: 'EntityType', ...over }) as ConceptDocument;
const value = (name: string) => ({ name, type: 'ValueType' }) as ConceptDocument;
const names = (items: ReadonlyArray<{ name: string }>) => items.map((i) => i.name).sort();

describe('businessItems', () => {
  it('names attributes as an answer without data does', async () => {
    const items = await businessItems(PURCHASING.map((d) => stored(d)));
    const reads = { loadStoredConcepts: async (_id: string, wanted: string[]) => PURCHASING.filter((d) => wanted.includes(d.name)).map((d) => stored(d)) };
    const terms = await readTerms(reads as never, 'o', PURCHASING.filter((d) => d.type === 'EntityType').map((d) => d.name));
    const shown = terms.flatMap((c) => [[c.key, itemTitle({ concept: c })], ...c.attributes.map((attribute) => [attribute.key, itemTitle({ concept: c, attribute })])]);
    expect(shown.length).toBeGreaterThan(5);
    for (const [key, title] of shown) expect(items.byName.get(key)).toMatchObject({ name: key, displayName: title });
    expect(items.byName.get('Supplier.risk_level')).toMatchObject({ kind: 'attribute', displayName: 'Supplier · Risk level', concept: 'Supplier', conceptDisplayName: 'Supplier', domain: null });
    expect(items.byName.get('Supplier.signs')).toMatchObject({ kind: 'relationship', displayName: 'Supplier signs Contract' });
  });

  it('has one function for the name a person reads', async () => {
    const documents = new Map(PURCHASING.map((d) => [d.name, d]));
    const items = await businessItems(PURCHASING.map((d) => stored(d)));
    for (const d of PURCHASING.filter((c) => c.type === 'EntityType')) {
      expect(businessItemTitle(d, null, documents)).toBe(items.byName.get(d.name)?.displayName);
      for (const rel of d.relationships ?? []) expect(businessItemTitle(d, rel, documents)).toBe(items.byName.get(`${d.name}.${rel.name}`)?.displayName);
    }
    const holds = { name: 'holds', roles: [{ concept: 'Contract' }] };
    const supplier = concept('Supplier', { relationships: [holds] as never });
    // Of a link without a sentence: the concept, the verb and the other concepts, by their display names
    const others = new Map([['Contract', concept('Contract', { annotations: { 'knecta:display_name': 'Frame contract' } })]]);
    expect(businessItemTitle(supplier, holds as never, others)).toBe('Supplier holds Frame contract');
    expect(businessItemTitle(supplier, { ...holds, verbalizes: ['{Supplier} holds {Contract:c}'] } as never, others)).toBe('Supplier holds Frame contract');
  });

  it('counts what can have data, and lists what has none by the mapping status', async () => {
    const supplier = concept('Supplier', {
      annotations: { 'knecta:domain': 'Buying' },
      relationships: [
        { name: 'risk', roles: [{ concept: 'Risk' }] },
        { name: 'code', roles: [{ concept: 'String' }] },
        { name: 'active' },
        { name: 'sells', roles: [{ concept: 'Product' }] },
        { name: 'score', roles: [{ concept: 'Decimal' }], derived_by: ['Supplier.risk * 2'] },
      ] as never,
    });
    const mapping = { concept: 'Supplier', object_mappings: [{ expression: 'suppliers.id' }], link_mappings: [{ relationship: 'code', expression: 'suppliers.code' }] } as never;
    const items = await businessItems([stored(supplier, mapping), stored(value('Risk')), stored(concept('Product'))]);
    // Not the value type, nor the calculated attribute, which can have no data of its own
    expect(items.total).toBe(6);
    expect(names(items.withoutData)).toEqual(['Product', 'Supplier.active', 'Supplier.risk', 'Supplier.sells']);
    expect(items.byName.get('Supplier.active')).toMatchObject({ kind: 'attribute', domain: 'Buying' });
    expect(items.byName.get('Risk')?.name).toBe('Supplier.risk');
  });

  it('leaves a value type out when two attributes use it', async () => {
    const uses = (name: string) => concept(name, { relationships: [{ name: 'risk', roles: [{ concept: 'Risk' }] }] as never });
    const items = await businessItems([stored(uses('Supplier')), stored(uses('Contract')), stored(value('Risk'))]);
    expect(items.byName.has('Risk')).toBe(false);
  });
});

describe('BusinessItemsReader', () => {
  function setup() {
    let version = 1;
    const layers = {
      getLayerVersion: jest.fn(async () => version),
      loadLayer: jest.fn(async () => ({ model: { version }, concepts: [stored(concept(`Supplier${version}`))] })),
    };
    return { layers, reader: new BusinessItemsReader(layers as never), write: () => void version++, empty: () => void (version = 0) };
  }

  it('reads the layer once per version, also for requests at the same time', async () => {
    const { layers, reader, write } = setup();
    const [a, b] = await Promise.all([reader.itemsOf('o'), reader.itemsOf('o')]);
    expect(a).toBe(b);
    expect(await reader.itemsOf('o')).toBe(a);
    expect(layers.loadLayer).toHaveBeenCalledTimes(1);
    write();
    expect(names((await reader.itemsOf('o')).withoutData)).toEqual(['Supplier2']);
    expect(layers.loadLayer).toHaveBeenCalledTimes(2);
  });

  it('reads no layer before the first concept, and tries again after a failure', async () => {
    const { layers, reader, write, empty } = setup();
    empty();
    expect(await reader.itemsOf('o')).toMatchObject({ withoutData: [], total: 0 });
    expect(layers.loadLayer).not.toHaveBeenCalled();
    write();
    layers.loadLayer.mockRejectedValueOnce(new Error('down'));
    await expect(reader.itemsOf('o')).rejects.toThrow('down');
    expect((await reader.itemsOf('o')).total).toBe(1);
  });

  it('forgets the ontology read longest ago', async () => {
    const { layers, reader } = setup();
    for (let i = 0; i <= BUSINESS_ITEMS_MAX_ONTOLOGIES; i++) await reader.itemsOf(`o${i}`);
    layers.loadLayer.mockClear();
    await reader.itemsOf(`o${BUSINESS_ITEMS_MAX_ONTOLOGIES}`);
    expect(layers.loadLayer).not.toHaveBeenCalled();
    await reader.itemsOf('o0');
    expect(layers.loadLayer).toHaveBeenCalledTimes(1);
  });
});
