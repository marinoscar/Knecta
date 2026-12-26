import { patternLabel } from '../pattern-label';
import type { UsagePattern } from '../usage.types';

const pattern = (values: Partial<UsagePattern> = {}): UsagePattern => ({
  v: 1, metrics: ['revenue'], adaptedMetrics: [], groupBy: [], filters: [], time: null, datasets: ['orders'], relationships: ['order_customer'], ...values,
});
const filter = (field: string, op = '=') => ({ field, op });

describe('patternLabel', () => {
  it.each<[string, Partial<UsagePattern>, string]>([
    ['the example of the spec', {
      metrics: ['net_sales_revenue'], groupBy: ['product.category'],
      time: { field: 'orders.order_date', grain: 'month' }, filters: [filter('customer.region')],
    }, 'net_sales_revenue by product.category, per month, filtered by customer.region'],
    ['a metric alone', {}, 'revenue'],
    ['no key before the grain', { time: { field: 'o.d', grain: 'month' } }, 'revenue per month'],
    ['several names', { metrics: ['a', 'b', 'c'], groupBy: ['x.y', 'x.z'] }, 'a, b and c by x.y and x.z'],
    ['a changed metric', { adaptedMetrics: ['hash'] }, 'revenue and a changed metric'],
    ['several changed metrics', { metrics: [], adaptedMetrics: ['h1', 'h2'] }, '2 changed metrics'],
    ['no metric', { metrics: [], datasets: ['customers', 'orders'] }, 'rows of customers and orders'],
    ['a date grouped as it is', { groupBy: ['x.y'], time: { field: 'o.d', grain: 'raw' } }, 'revenue by x.y and o.d'],
    ['a date without a grain', { time: { field: 'o.d', grain: null } }, 'revenue over o.d'],
    ['a field filtered twice', { filters: [filter('x.y', 'range'), filter('x.y')] }, 'revenue filtered by x.y'],
  ])('%s', (_name, values, label) => {
    expect(patternLabel(pattern(values), new Set())).toBe(label);
  });

  it('never shows the hash of a changed metric', () => {
    expect(patternLabel(pattern({ adaptedMetrics: ['deadbeef'] }), new Set())).not.toContain('deadbeef');
  });

  it('names a relationship only when the model has several between the two datasets', () => {
    const paired = new Set(['order_customer', 'order_bill_to']);
    const of = (relationships: string[]) => patternLabel(pattern({ groupBy: ['c.region'], relationships }), paired);
    expect(of(['items_order', 'order_bill_to'])).toBe('revenue by c.region, through order_bill_to');
    expect(of(['items_order'])).toBe('revenue by c.region');
  });
});
