import { classifyFanOut, worseFanOut } from '../fan-out';
import type { GroundedJoinTree } from '../../types';
import type { JoinTreeEdge } from '../../../../ontologies/join-paths/join-path-resolver';

const edge = (name: string, many: string, one: string): JoinTreeEdge => ({
  relationshipName: name,
  fromDataset: many,
  toDataset: one,
  fromColumns: [`${one}_id`],
  toColumns: [`${one}_id`],
});

const tree = (datasets: string[], edges: JoinTreeEdge[]): GroundedJoinTree => ({
  datasets,
  bridgeDatasets: [],
  edges,
});

describe('classifyFanOut', () => {
  // orders (fact) -> customers, stores (dimensions)
  const star = tree(['orders', 'customers', 'stores'], [
    edge('orders_customer', 'orders', 'customers'),
    edge('orders_store', 'orders', 'stores'),
  ]);

  it('star schema with the fact as measure is safe', () => {
    const r = classifyFanOut(star, ['orders']);
    expect(r.classification).toBe('safe');
  });

  it('a snowflake chain outward many-to-one is safe', () => {
    const t = tree(['order_items', 'products', 'categories'], [
      edge('items_product', 'order_items', 'products'),
      edge('product_category', 'products', 'categories'),
    ]);
    expect(classifyFanOut(t, ['order_items']).classification).toBe('safe');
  });

  it('measure on the one side joined to the many side is fan_out', () => {
    // SUM(orders.shipping_cost) after joining order_items
    const t = tree(['orders', 'order_items'], [edge('items_order', 'order_items', 'orders')]);
    const r = classifyFanOut(t, ['orders']);
    expect(r.classification).toBe('fan_out');
    expect(r.reasons.join(' ')).toContain('one-to-many');
    expect(r.reasons.join(' ')).toContain('items_order');
  });

  it('two facts sharing a dimension are multi_fact', () => {
    // order_items -> products <- inventory
    const t = tree(['order_items', 'inventory', 'products'], [
      edge('items_product', 'order_items', 'products'),
      edge('inventory_product', 'inventory', 'products'),
    ]);
    const r = classifyFanOut(t, ['order_items', 'inventory']);
    expect(r.classification).toBe('multi_fact');
    expect(r.reasons[0]).toContain('not on a single many-to-one chain');
  });

  it('two measure datasets on one many-to-one chain are not multi_fact; the one side fans out', () => {
    // order_items -> orders, measures from both (revenue and shipping)
    const t = tree(['order_items', 'orders'], [edge('items_order', 'order_items', 'orders')]);
    expect(classifyFanOut(t, ['order_items', 'orders']).classification).toBe('fan_out');
  });

  it('a single dataset or no tree is safe', () => {
    expect(classifyFanOut(tree(['orders'], []), ['orders']).classification).toBe('safe');
    expect(classifyFanOut(null, ['orders']).classification).toBe('safe');
  });

  it('no measure dataset is safe, and measures outside the tree are reported', () => {
    expect(classifyFanOut(star, []).classification).toBe('safe');
    const r = classifyFanOut(star, ['payments']);
    expect(r.classification).toBe('safe');
    expect(r.reasons[0]).toContain('payments');
  });

  it('uses the injected resolver', () => {
    const resolver = { labelDirections: jest.fn().mockReturnValue({ measureDataset: 'orders', edges: [], fanOutRisk: false }) };
    classifyFanOut(star, ['orders'], resolver);
    expect(resolver.labelDirections).toHaveBeenCalledWith(star, 'orders');
  });

  it('worseFanOut orders safe < fan_out < multi_fact', () => {
    expect(worseFanOut('safe', 'fan_out')).toBe('fan_out');
    expect(worseFanOut('multi_fact', 'fan_out')).toBe('multi_fact');
    expect(worseFanOut('safe', 'safe')).toBe('safe');
  });
});
