/**
 * #343: the mapping fields Locate cites, read from the stored concept
 * mappings (expressions parsed, never evaluated).
 */
import { BusinessTermsReader, mappingExpressions, mappingFieldsByDataset } from './business-terms.reader';

const OBJECT_MAPPINGS = [
  { expression: 'orders.order_id', referent_mappings: [{ relationship: 'placed_by', expression: 'orders.customer_id' }] },
  { expression: "CASE WHEN invoices.status = 'x.y' THEN invoices.total END" },
];
const LINK_MAPPINGS = [
  { relationship: 'paid_with', object_mapping: { expression: 'Orders.Amount' }, children: [{ object_mapping: { expression: 'orders.currency' } }] },
];

describe('BusinessTermsReader mapping fields (#343)', () => {
  it('collects every expression of object, link and referent mappings', () => {
    expect(mappingExpressions([OBJECT_MAPPINGS, LINK_MAPPINGS])).toEqual([
      'orders.order_id',
      'orders.customer_id',
      "CASE WHEN invoices.status = 'x.y' THEN invoices.total END",
      'Orders.Amount',
      'orders.currency',
    ]);
  });

  it('groups referenced fields by dataset, case-insensitively, skipping string literals', () => {
    expect(mappingFieldsByDataset(mappingExpressions([OBJECT_MAPPINGS, LINK_MAPPINGS]))).toEqual([
      { dataset: 'orders', fields: ['order_id', 'customer_id', 'Amount', 'currency'] },
      { dataset: 'invoices', fields: ['status', 'total'] },
    ]);
  });

  it('reads the named concepts of one ontology from PostgreSQL; no mapping, no entry', async () => {
    const findMany = jest.fn().mockResolvedValue([
      { name: 'Order', mapping: { objectMappings: OBJECT_MAPPINGS, linkMappings: [] } },
      { name: 'Carrier', mapping: null },
    ]);
    const reader = new BusinessTermsReader({} as any, { ontologyConcept: { findMany } } as any);
    const out = await reader.loadMappingFields('onto-1', ['Order', 'Carrier']);

    expect(findMany).toHaveBeenCalledWith({
      where: { ontologyId: 'onto-1', name: { in: ['Order', 'Carrier'] } },
      select: { name: true, mapping: { select: { objectMappings: true, linkMappings: true } } },
    });
    expect([...out.keys()]).toEqual(['Order']);
    expect(out.get('Order')).toEqual([
      { dataset: 'orders', fields: ['order_id', 'customer_id'] },
      { dataset: 'invoices', fields: ['status', 'total'] },
    ]);
    expect(await reader.loadMappingFields('onto-1', [])).toEqual(new Map());
  });
});
