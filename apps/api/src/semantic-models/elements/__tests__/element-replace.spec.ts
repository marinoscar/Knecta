import { knectaValue, setKnectaValues } from '../../agent/osi/knecta-extensions';
import { elementPointer, metricLabel, replaceElement } from '../element-document';
import { planElementReplace, renameInFragment, sameJoin } from '../element-replace';
import { authoringDocument, typed } from './authoring-fixtures';
import { expr } from './fixtures';

const def = (doc: any) => doc.semantic_model[0];
const dataset = (doc: any, name: string) => def(doc).datasets.find((d: any) => d.name === name);
const fieldOf = (doc: any, ds: string, name: string) => dataset(doc, ds).fields.find((f: any) => f.name === name);
const formulas = (doc: any) => Object.fromEntries(def(doc).metrics.map((m: any) => [m.name, m.expression.dialects[0].expression]));
const names = (deps: any[]) => Object.fromEntries(deps.map((d) => [d.key, [d.change, d.needsEdit]]));

describe('replaceElement, elementPointer and metricLabel (#620)', () => {
  it('takes the name and the fields from the fragment and keeps the place', () => {
    const doc = authoringDocument();
    const before = JSON.stringify(doc);
    const next = replaceElement(doc, 'dataset', 'orders', { name: 'purchases', source: 'db.public.orders', fields: [typed('id')] });
    expect(next.semantic_model[0].datasets[1]).toMatchObject({ name: 'purchases', fields: [{ name: 'id' }] });
    expect(JSON.stringify(doc)).toBe(before);
    expect(() => replaceElement(doc, 'metric', 'nope', {})).toThrow(/not in the document/);
  });

  it('keeps the display-only domain of a dataset', () => {
    const doc = authoringDocument();
    setKnectaValues(dataset(doc, 'orders'), { domain: 'Sales' });
    const next = replaceElement(doc, 'dataset', 'orders', { name: 'orders', source: 'db.public.orders', fields: [] });
    expect(knectaValue(dataset(next, 'orders'), 'domain')).toBe('Sales');
  });

  it('points at every kind of element', () => {
    const doc = authoringDocument();
    expect(elementPointer(doc, 'dataset', 'orders')).toBe('/semantic_model/0/datasets/1');
    expect(elementPointer(doc, 'field', 'orders.amount')).toBe('/semantic_model/0/datasets/1/fields/2');
    expect(elementPointer(doc, 'relationship', 'orders_to_customers')).toBe('/semantic_model/0/relationships/0');
    expect(elementPointer(doc, 'metric', 'order_count')).toBe('/semantic_model/0/metrics/1');
    expect(elementPointer(doc, 'metric', 'nope')).toBeNull();
  });

  it('reads the display name of a metric from the extension', () => {
    const m: any = { name: 'm' };
    setKnectaValues(m, { label: 'Revenue' });
    expect(metricLabel(m)).toBe('Revenue');
    // An inline value, as stored before SMQ.4, is read too
    expect(metricLabel({ name: 'm', label: 'Inline' })).toBe('Inline');
    expect(metricLabel({ name: 'm' })).toBeUndefined();
  });
});

describe('planElementReplace: a field (#620)', () => {
  const replace = (key: string, patch: Record<string, unknown>, doc = authoringDocument()) => {
    const [ds, name] = key.split('.');
    return planElementReplace(doc, 'field', key, { ...fieldOf(doc, ds, name), ...patch });
  };

  it('a new name rewrites keys and join columns; formulas on the column stay', () => {
    const doc = authoringDocument();
    dataset(doc, 'customers').unique_keys = [['customer_id', 'name']];
    const before = JSON.stringify(doc);
    const plan = replace('customers.customer_id', { name: 'ck', expression: expr('customer_id') }, doc);
    expect(plan.newKey).toBe('customers.ck');
    expect(plan.renames).toEqual([{ kind: 'field', from: 'customers.customer_id', to: 'customers.ck' }]);
    expect(dataset(plan.document, 'customers')).toMatchObject({ primary_key: ['ck'], unique_keys: [['ck', 'name']] });
    expect(def(plan.document).relationships[0]).toMatchObject({ from_columns: ['customer_id'], to_columns: ['ck'] });
    expect(names(plan.dependents)).toEqual({ customers: ['rewritten', false], orders_to_customers: ['rewritten', false] });
    expect(formulas(plan.document)).toEqual(formulas(doc));
    expect(JSON.stringify(doc)).toBe(before);
  });

  it('another column rewrites every dialect of the formulas and resets their check', () => {
    const doc = authoringDocument();
    def(doc).metrics[0].expression.dialects.push({ dialect: 'SNOWFLAKE', expression: 'SUM(orders.amount)' });
    const plan = replace('orders.amount', { name: 'net', expression: expr('net_amount') }, doc);
    expect(formulas(plan.document)).toMatchObject({
      total_revenue: 'SUM(orders.net_amount)',
      avg_order: 'SUM(orders.net_amount) / COUNT(DISTINCT orders.order_id)',
      order_count: 'COUNT(DISTINCT orders.order_id)',
    });
    expect(def(plan.document).metrics[0].expression.dialects[1].expression).toBe('SUM(orders.net_amount)');
    expect(names(plan.dependents)).toEqual({ total_revenue: ['check_reset', false], avg_order: ['check_reset', false] });
  });

  it('a join column that reads another column resets the relationship', () => {
    const plan = replace('orders.customer_id', { expression: expr('buyer_id') });
    expect(names(plan.dependents)).toEqual({ orders_to_customers: ['check_reset', false] });
  });

  it('an unsure formula is listed and left as it is', () => {
    const doc = authoringDocument();
    const text = 'SUM(orders.amount) / (SELECT COUNT(*) FROM orders)';
    def(doc).metrics[0].expression = expr(text);
    const plan = replace('orders.amount', { expression: expr('net_amount') }, doc);
    expect(formulas(plan.document).total_revenue).toBe(text);
    expect(plan.dependents).toContainEqual(expect.objectContaining({ kind: 'metric', key: 'total_revenue', needsEdit: true }));
  });

  it('changes nothing else when only the description changes', () => {
    const plan = replace('orders.amount', { description: 'Net' });
    expect(plan).toMatchObject({ dependents: [], renames: [], rename: null, newKey: 'orders.amount' });
  });
});

describe('planElementReplace: a dataset (#620)', () => {
  const replace = (patch: Record<string, unknown>, doc = authoringDocument()) =>
    planElementReplace(doc, 'dataset', 'orders', { ...dataset(doc, 'orders'), ...patch });

  it('a new name is followed in relationships and formulas, and renames the field rows', () => {
    const doc = authoringDocument();
    const plan = replace({ name: 'purchases' }, doc);
    expect(plan.renames).toEqual([
      { kind: 'dataset', from: 'orders', to: 'purchases' },
      ...['order_id', 'customer_id', 'amount', 'order_date'].map((f) => ({ kind: 'field', from: `orders.${f}`, to: `purchases.${f}` })),
    ]);
    expect(def(plan.document).relationships[0].from).toBe('purchases');
    expect(formulas(plan.document).avg_order).toBe('SUM(purchases.amount) / COUNT(DISTINCT purchases.order_id)');
    expect(formulas(plan.document).customer_count).toBe(formulas(doc).customer_count);
    expect(names(plan.dependents)).toEqual({
      orders_to_customers: ['rewritten', false],
      total_revenue: ['check_reset', false],
      order_count: ['check_reset', false],
      avg_order: ['check_reset', false],
    });
  });

  it('a name with a space is quoted in formulas', () => {
    const plan = replace({ name: 'sales orders' });
    expect(formulas(plan.document).total_revenue).toBe('SUM("sales orders".amount)');
  });

  it('a new name together with another table resets the join and lists formulas that used it', () => {
    const plan = replace({ name: 'purchases', source: 'db.public.purchases' });
    expect(plan.dependents.find((d) => d.key === 'orders_to_customers')).toMatchObject({ change: 'check_reset' });
    expect(plan.dependents.filter((d) => d.kind === 'metric').map((d) => d.change)).toEqual(['check_reset', 'check_reset', 'check_reset']);
  });

  it('two fields that trade columns: the formula is listed, not rewritten twice', () => {
    const doc = authoringDocument();
    const orders = dataset(doc, 'orders');
    const fields = orders.fields.map((f: any) =>
      f.name === 'amount' ? { ...f, expression: expr('order_id') } : f.name === 'order_id' ? { ...f, expression: expr('amount') } : f,
    );
    const plan = replace({ fields }, doc);
    expect(formulas(plan.document)).toEqual(formulas(doc));
    expect(plan.dependents.filter((d) => d.kind === 'metric').every((d) => d.needsEdit)).toBe(true);
    expect(plan.dependents.filter((d) => d.kind === 'metric')).toHaveLength(3);
  });

  it('names the stored fields the fragment lacks', () => {
    const plan = replace({ fields: [typed('order_id')] });
    expect(plan.removedFields).toEqual(['customer_id', 'amount', 'order_date']);
  });
});

describe('renameInFragment and sameJoin (#620)', () => {
  const rename = { dataset: { from: 'orders', to: 'orders' }, fields: new Map([['customer_id', 'buyer']]) };

  it('rewrites the columns and the stored column types of the renamed end only', () => {
    const r: any = { from: 'orders', to: 'customers', from_columns: ['customer_id'], to_columns: ['customer_id'] };
    setKnectaValues(r, { column_types: { from_columns: { customer_id: 'text' }, to_columns: { customer_id: 'text' } } });
    expect(renameInFragment('relationship', r, rename)).toBe(true);
    expect(r).toMatchObject({ from_columns: ['buyer'], to_columns: ['customer_id'] });
    expect(knectaValue(r, 'column_types')).toEqual({ from_columns: { buyer: 'text' }, to_columns: { customer_id: 'text' } });
    expect(renameInFragment('relationship', { from: 'x', to: 'y' }, rename)).toBe(false);
  });

  it('two joins are the same whatever the name, note or letter case', () => {
    const a: any = { name: 'a', from: 'orders', to: 'customers', from_columns: ['Customer_ID'], to_columns: ['id'], ai_context: { instructions: 'x' } };
    const b: any = { name: 'b', from: 'orders', to: 'customers', from_columns: ['customer_id'], to_columns: ['id'] };
    expect(sameJoin(a, b)).toBe(true);
    expect(sameJoin(a, { ...b, to_columns: ['other'] })).toBe(false);
    const c = JSON.parse(JSON.stringify(b));
    setKnectaValues(c, { cardinality: 'one_to_one' });
    expect(sameJoin(a, c)).toBe(false);
  });
});
