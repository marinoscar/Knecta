import { patternLabel } from '../pattern-label';
import type { UsagePattern } from '../usage.types';

const pattern = (values: Partial<UsagePattern> = {}): UsagePattern => ({
  v: 1, metrics: ['revenue'], adaptedMetrics: [], groupBy: [], filters: [], time: null, datasets: ['orders'], ...values,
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
    expect(patternLabel(pattern(values))).toBe(label);
  });

  it('never shows the hash of a changed metric', () => {
    expect(patternLabel(pattern({ adaptedMetrics: ['deadbeef'] }))).not.toContain('deadbeef');
  });
});
