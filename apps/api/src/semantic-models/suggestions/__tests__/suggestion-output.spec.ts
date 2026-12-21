import { ModelTermIndex } from '../suggestion-input';
import { finalizeDescriptionSuggestions, finalizeSynonymSuggestions, splitCount } from '../suggestion-output';

const g = (text: string, reason = 'From the name') => ({ text, kind: 'grounded' as const, reason });
const c = (text: string, reason = 'Plausible term, not shown by the evidence') => ({ text, kind: 'creative' as const, reason });

function doc() {
  return {
    semantic_model: [
      {
        name: 'shop',
        datasets: [
          {
            name: 'orders',
            label: 'Orders',
            ai_context: { synonyms: ['purchases'] },
            fields: [
              { name: 'ord_dt', label: 'Order Date', ai_context: { synonyms: ['order date'] } },
              { name: 'ship_dt', label: 'Ship Date', ai_context: { synonyms: ['dispatch date'] } },
              { name: 'cust_id', label: 'Customer ID', ai_context: { synonyms: [] } },
            ],
          },
          {
            name: 'customers',
            label: 'Customers',
            ai_context: { synonyms: ['clients'] },
            fields: [{ name: 'region', label: 'Region', ai_context: { synonyms: ['sales territory'] } }],
          },
        ],
      },
    ],
  };
}

describe('splitCount', () => {
  it('grounded mode keeps grounded only, capped', () => {
    expect(splitCount('grounded', 8, 10, 5)).toEqual({ grounded: 8, creative: 0 });
    expect(splitCount('grounded', 8, 3, 5)).toEqual({ grounded: 3, creative: 0 });
  });

  it('creative mode adds creative ones and never replaces all grounded ones', () => {
    expect(splitCount('creative', 8, 3, 10)).toEqual({ grounded: 3, creative: 5 });
    expect(splitCount('creative', 8, 10, 10)).toEqual({ grounded: 4, creative: 4 });
    expect(splitCount('creative', 8, 10, 1)).toEqual({ grounded: 7, creative: 1 });
    expect(splitCount('creative', 3, 3, 3)).toEqual({ grounded: 2, creative: 1 });
    expect(splitCount('creative', 1, 2, 2)).toEqual({ grounded: 1, creative: 0 });
    expect(splitCount('creative', 8, 0, 3)).toEqual({ grounded: 0, creative: 3 });
  });
});

describe('finalizeSynonymSuggestions', () => {
  const index = new ModelTermIndex(doc());
  const own = { kind: 'field' as const, key: 'orders.ship_dt' };

  it('drops the raw name, existing synonyms and repeats (case, spaces, underscores ignored)', () => {
    const out = finalizeSynonymSuggestions(
      [g('SHIP DT'), g('Dispatch  Date'), g('shipping date'), g('Shipping_Date'), g('  '), g('delivery date')],
      { mode: 'grounded', count: 8, rawName: 'ship_dt', existing: ['dispatch date'], index, own },
    );
    expect(out.map((s) => s.text)).toEqual(['shipping date', 'delivery date']);
    expect(out.every((s) => s.kind === 'grounded' && s.reason === 'From the name')).toBe(true);
  });

  it('grounded mode drops creative items; creative mode keeps them after the grounded ones', () => {
    const items = [c('fulfilment date'), g('shipping date'), c('send date'), g('shipped on')];
    const base = { count: 8, rawName: 'ship_dt', existing: [], index, own };
    expect(finalizeSynonymSuggestions(items, { ...base, mode: 'grounded' }).map((s) => s.text)).toEqual(['shipping date', 'shipped on']);
    const creative = finalizeSynonymSuggestions(items, { ...base, mode: 'creative' });
    expect(creative.map((s) => [s.text, s.kind])).toEqual([
      ['shipping date', 'grounded'],
      ['shipped on', 'grounded'],
      ['fulfilment date', 'creative'],
      ['send date', 'creative'],
    ]);
  });

  it('caps at count', () => {
    const items = Array.from({ length: 12 }, (_, i) => g(`term ${i}`));
    const out = finalizeSynonymSuggestions(items, { mode: 'grounded', count: 8, rawName: 'x', existing: [], index, own });
    expect(out).toHaveLength(8);
    expect(finalizeSynonymSuggestions(items, { mode: 'grounded', count: 3, rawName: 'x', existing: [], index, own })).toHaveLength(3);
  });

  it('flags a synonym another field uses as name, label or synonym, in any dataset; not the field itself', () => {
    const out = finalizeSynonymSuggestions(
      [g('order date'), g('ORD_DT'), g('Customer ID'), g('sales territory'), g('Ship Date'), g('shipping date'), g('orders')],
      { mode: 'grounded', count: 8, rawName: 'ship_dt', existing: [], index, own },
    );
    const byText = Object.fromEntries(out.map((s) => [s.text, s.conflict]));
    expect(byText['order date']).toEqual({ kind: 'field', name: 'orders.ord_dt', matchedOn: 'label' });
    expect(byText['ORD_DT']).toEqual({ kind: 'field', name: 'orders.ord_dt', matchedOn: 'name' });
    expect(byText['Customer ID']).toEqual({ kind: 'field', name: 'orders.cust_id', matchedOn: 'label' });
    expect(byText['sales territory']).toEqual({ kind: 'field', name: 'customers.region', matchedOn: 'synonym' });
    // Its own label is a valid synonym (SMS.5), not a conflict
    expect(byText['Ship Date']).toBeUndefined();
    expect(byText['shipping date']).toBeUndefined();
    // A dataset name is not a field's conflict
    expect(byText['orders']).toBeUndefined();
  });

  it('for a dataset, flags other datasets only', () => {
    const out = finalizeSynonymSuggestions([g('clients'), g('Order Date'), g('sales')], {
      mode: 'grounded',
      count: 8,
      rawName: 'orders',
      existing: ['purchases'],
      index,
      own: { kind: 'dataset', key: 'orders' },
    });
    expect(out.find((s) => s.text === 'clients')?.conflict).toEqual({ kind: 'dataset', name: 'customers', matchedOn: 'synonym' });
    expect(out.find((s) => s.text === 'Order Date')?.conflict).toBeUndefined();
  });

  it('fills an empty reason by kind', () => {
    const out = finalizeSynonymSuggestions([g('a b', ''), c('c d', '')], { mode: 'creative', count: 8, rawName: 'x', existing: [], own });
    expect(out[0].reason).toMatch(/Supported/);
    expect(out[1].reason).toMatch(/plausible/i);
  });
});

describe('finalizeDescriptionSuggestions', () => {
  it('drops the current description and repeats, caps at count, grounded first', () => {
    const out = finalizeDescriptionSuggestions(
      [
        g('Date the order was shipped.'),
        g('date the order was shipped'),
        c('Date the parcel left the warehouse.'),
        g('Ship date of the order.'),
        g('Day the order was dispatched.'),
        g('The current one.'),
      ],
      { mode: 'creative', count: 3, existing: 'The current one' },
    );
    expect(out.map((s) => [s.text, s.kind])).toEqual([
      ['Date the order was shipped.', 'grounded'],
      ['Ship date of the order.', 'grounded'],
      ['Date the parcel left the warehouse.', 'creative'],
    ]);
  });

  it('grounded mode returns grounded alternatives only', () => {
    const out = finalizeDescriptionSuggestions([c('Creative one.'), g('Grounded one.')], { mode: 'grounded', count: 3 });
    expect(out.map((s) => s.text)).toEqual(['Grounded one.']);
  });
});
