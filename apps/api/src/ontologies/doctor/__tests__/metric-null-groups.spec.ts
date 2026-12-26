/** #883: which ratios are tested by group, what is run for them, and by which fields. */
import { metricCheckContext } from '../../../semantic-models/elements/metric-recheck';
import { groupTestOf, MAX_DIMENSIONS, readGroupCounts, testDimensions } from '../checks/full/metric-null-groups';
import type { ValueIndexFieldStat } from '../checks/ontology-checks';
import { computedField, dataset, plainField, relationship } from './doctor-fixture';

const COND = "CASE WHEN orders.status = 'returned' THEN orders.amount END";
const ROWS = "COUNT(CASE WHEN orders.status = 'returned' THEN 1 END)";
const SUM = `SUM(${COND})`;
const ZEROED = `(CASE WHEN ${ROWS} = 0 THEN 0 ELSE ${SUM} END)`;
const MIXED = `CASE WHEN ${ROWS} > 0 AND ${ROWS} < COUNT(*) THEN 1 ELSE 0 END`;

describe('groupTestOf', () => {
  it('gives the formula, the formula with 0 for the empty sum, and the mixed flag', () => {
    const formula = `${SUM} / NULLIF(SUM(orders.amount), 0)`;
    expect(groupTestOf(formula)).toEqual({
      expression: formula,
      expressions: [
        `${SUM} / NULLIF(NULLIF(SUM(orders.amount), 0), 0)`,
        `${ZEROED} / NULLIF(NULLIF(SUM(orders.amount), 0), 0)`,
        MIXED,
      ],
    });
  });

  it('keeps a divisor of 0 without NULLIF from stopping the statement', () => {
    expect(groupTestOf(`${SUM} / SUM(orders.cost)`)!.expressions[0]).toBe(`${SUM} / NULLIF(SUM(orders.cost), 0)`);
  });

  it.each([
    ['ELSE NULL', `SUM(CASE WHEN orders.status = 'returned' THEN orders.amount ELSE NULL END) / COUNT(*)`],
    ['a simple CASE', `SUM(CASE orders.status WHEN 'returned' THEN orders.amount END) / COUNT(*)`],
    ['a factor in front', `100.0 * ${SUM} / COUNT(*)`],
    ['a cast after the sum', `${SUM}::float / COUNT(*)`],
    ['CAST around the sum', `CAST(${SUM} AS float) / COUNT(*)`],
    ['a cast around the CASE', `SUM((${COND})::numeric) / COUNT(*)`],
    ['brackets around the sum', `(${SUM}) / COUNT(*)`],
    ['a function around the ratio', `ROUND(${SUM} / COUNT(*), 2)`],
    ['a division inside a longer formula', `(1 - ${SUM} / COUNT(*)) / 2`],
    ['the portable form of FILTER', `SUM(orders.amount) FILTER (WHERE orders.status = 'returned') / COUNT(*)`],
    ['a dimension of its own inside a division', `(${SUM} / COUNT(*)) / COUNT(DISTINCT orders.order_id)`],
  ])('reads %s', (_what, formula) => {
    const test = groupTestOf(formula)!;
    expect(test).not.toBeNull();
    expect(test.expressions[1]).toContain('THEN 0 ELSE ');
    expect(test.expressions[2]).toMatch(/^CASE WHEN COUNT\(.*THEN 1 .*\) > 0 AND .* < COUNT\(\*\) THEN 1 ELSE 0 END$/);
  });

  it('wraps every divisor of nested divisions', () => {
    const [plain] = groupTestOf(`${SUM} / (SUM(orders.a) / SUM(orders.b)) / COUNT(*)`)!.expressions;
    expect(plain).toBe(`${SUM} / NULLIF((SUM(orders.a) / NULLIF(SUM(orders.b), 0)), 0) / NULLIF(COUNT(*), 0)`);
  });

  it('wraps a signed or cast divisor', () => {
    expect(groupTestOf(`${SUM} / -SUM(orders.a)`)!.expressions[0]).toBe(`${SUM} / NULLIF(-SUM(orders.a), 0)`);
    expect(groupTestOf(`${SUM} / COUNT(*)::float`)!.expressions[0]).toBe(`${SUM} / NULLIF(COUNT(*)::float, 0)`);
  });

  it('zeroes every conditional sum of the numerator and asks that each one varies', () => {
    const other = 'CASE WHEN orders.kind = 2 THEN orders.fee END';
    const [, zeros, mixed] = groupTestOf(`(${SUM} + SUM(${other})) / SUM(orders.amount)`)!.expressions;
    expect(zeros).toBe(
      `(${ZEROED} + (CASE WHEN COUNT(CASE WHEN orders.kind = 2 THEN 1 END) = 0 THEN 0 ELSE SUM(${other}) END)) / NULLIF(SUM(orders.amount), 0)`,
    );
    expect(mixed).toContain('COUNT(CASE WHEN orders.kind = 2 THEN 1 END) < COUNT(*)');
    expect(mixed).toContain(`${ROWS} < COUNT(*)`);
  });

  it('counts the rows of every WHEN of one sum', () => {
    const test = groupTestOf(`SUM(CASE WHEN orders.kind = 1 THEN orders.amount WHEN orders.kind = 2 THEN -orders.amount END) / COUNT(*)`)!;
    expect(test.expressions[2]).toContain('COUNT(CASE WHEN orders.kind = 1 THEN 1 WHEN orders.kind = 2 THEN 1 END)');
  });

  it.each([
    ['AVG', `AVG(${COND}) / COUNT(*)`],
    ['MIN', `MIN(${COND}) / COUNT(*)`],
    ['MAX', `MAX(${COND}) / COUNT(*)`],
    ['COUNT', `COUNT(${COND}) / COUNT(*)`],
    ['ELSE 0', `SUM(CASE WHEN orders.status = 'returned' THEN orders.amount ELSE 0 END) / COUNT(*)`],
    ['a sum without a condition', 'SUM(orders.amount) / COUNT(*)'],
    ['COALESCE around the sum', `COALESCE(${SUM}, 0) / COUNT(*)`],
    ['COALESCE around the ratio', `COALESCE(${SUM} / COUNT(*), 0)`],
    ['IFNULL around the sum', `IFNULL(${SUM}, 0) / COUNT(*)`],
    ['no division', SUM],
    ['a product only', `${SUM} * 100`],
    ['a sum only in the denominator', `SUM(orders.amount) / ${SUM}`],
    ['a sum only in the denominator of an inner division', `COUNT(*) / (SUM(orders.amount) / ${SUM})`],
    ['a remainder', `${SUM} % 2`],
    ['a formula that does not parse', `${SUM} / (`],
    ['no aggregate', 'orders.amount / 2'],
    ['an empty formula', '  '],
  ])('returns null for %s', (_what, formula) => {
    expect(groupTestOf(formula)).toBeNull();
  });
});

describe('readGroupCounts', () => {
  it('reads numbers and the strings of a bigint', () => {
    expect(readGroupCounts(['3', '1', '2'])).toEqual({ groups: 3, emptyGroups: 1, comparable: true });
    expect(readGroupCounts([3, 1, 0])).toEqual({ groups: 3, emptyGroups: 1, comparable: false });
  });

  it('takes null, a missing value and anything else for 0', () => {
    expect(readGroupCounts([0, null, null])).toEqual({ groups: 0, emptyGroups: 0, comparable: false });
    expect(readGroupCounts([])).toEqual({ groups: 0, emptyGroups: 0, comparable: false });
    expect(readGroupCounts(['x', NaN, Infinity])).toEqual({ groups: 0, emptyGroups: 0, comparable: false });
  });
});

// ─── testDimensions ──────────────────────────────────────────────────────────

const FORMULA = `${SUM} / NULLIF(SUM(orders.amount), 0)`;

const stat = (field: string, distinctCount: number | null, over: Partial<ValueIndexFieldStat> = {}): ValueIndexFieldStat => {
  const [ds, name] = field.split('.');
  return { dataset: ds, field: name, indexed: true, reasonSkipped: null, distinctCount, ...over };
};

interface Options {
  fields?: ReturnType<typeof plainField>[];
  expression?: string;
  dataset?: string;
  reachable?: (name: string) => boolean;
}

function dimensions(stats: ValueIndexFieldStat[], options: Options = {}) {
  const orders = dataset(
    'orders',
    'sales',
    [
      plainField('order_id', 'order_id', 'integer'),
      plainField('customer_id', 'customer_id', 'integer'),
      plainField('code'),
      plainField('status'),
      plainField('amount', 'amount', 'numeric'),
      ...(options.fields ?? []),
    ],
    { primary_key: ['order_id'], unique_keys: [['code']] },
  );
  const customers = dataset('customers', 'crm', [plainField('customer_id'), plainField('segment'), plainField('region_id')], { primary_key: ['customer_id'] });
  const regions = dataset('regions', 'crm', [plainField('region_id'), plainField('zone')]);
  const model = {
    version: '0.1.1',
    semantic_model: [
      {
        name: 'retail',
        datasets: [orders, customers, regions],
        relationships: [
          relationship('o_c', 'orders', ['customer_id'], 'customers', ['customer_id']),
          relationship('c_r', 'customers', ['region_id'], 'regions', ['region_id']),
        ],
      },
    ],
  };
  return testDimensions({
    model,
    context: metricCheckContext(model, options.dataset),
    expression: options.expression ?? FORMULA,
    fieldStats: stats,
    reachable: options.reachable ?? (() => true),
  }).map((d) => d.name);
}

describe('testDimensions', () => {
  const abc = [plainField('alpha'), plainField('beta'), plainField('gamma'), plainField('delta')];

  it('ranks by the number of values, then by name, and takes at most three', () => {
    const stats = [stat('orders.alpha', 3), stat('orders.beta', 90), stat('orders.gamma', 3), stat('orders.delta', 2)];
    expect(MAX_DIMENSIONS).toBe(3);
    expect(dimensions(stats, { fields: abc })).toEqual(['orders.beta', 'orders.alpha', 'orders.gamma']);
  });

  it('takes a field of 2 to 100 values only', () => {
    const stats = [stat('orders.alpha', 1), stat('orders.beta', 2), stat('orders.gamma', 100), stat('orders.delta', 101)];
    expect(dimensions(stats, { fields: abc })).toEqual(['orders.gamma', 'orders.beta']);
  });

  it('gives nothing for a field that was not counted', () => {
    expect(dimensions([stat('orders.alpha', null)], { fields: abc })).toEqual([]);
    expect(dimensions([], { fields: abc })).toEqual([]);
  });

  it('takes a yes/no field without a count, and its counted values when there are some', () => {
    const flags = [plainField('is_web', 'is_web', 'boolean'), plainField('is_vip', 'is_vip', 'BOOL')];
    expect(dimensions([], { fields: flags })).toEqual(['orders.is_vip', 'orders.is_web']);
    expect(dimensions([stat('orders.is_web', 1)], { fields: flags })).toEqual(['orders.is_vip']);
  });

  it('never takes a key of either side, a column the formula reads or a computed field', () => {
    const stats = ['order_id', 'code', 'customer_id', 'status', 'amount', 'bucket'].map((n) => stat(`orders.${n}`, 5));
    stats.push(stat('customers.customer_id', 5), stat('customers.region_id', 5));
    expect(dimensions(stats, { fields: [computedField('bucket', 'amount / 10')] })).toEqual([]);
  });

  it('excludes another field that reads a column of the formula', () => {
    expect(dimensions([stat('orders.state_copy', 4)], { fields: [plainField('state_copy', 'status')] })).toEqual([]);
  });

  it('never takes a field kept out of the value index by a deny pattern, also a yes/no one', () => {
    const denied = { indexed: false, reasonSkipped: 'deny_pattern' };
    const fields = [plainField('alpha'), plainField('is_web', 'is_web', 'boolean')];
    expect(dimensions([stat('orders.alpha', 5, denied), stat('orders.is_web', 2, denied)], { fields })).toEqual([]);
  });

  it('takes a field over a column that needs quotes, by the name of the field', () => {
    const names = dimensions([stat('orders.channel', 3)], { fields: [plainField('channel', '"Sales Channel"')] });
    expect(names).toEqual(['orders.channel']);
  });

  it('takes the fields of the formula first, then those one many-to-one step away', () => {
    const stats = [stat('orders.alpha', 2), stat('customers.segment', 50), stat('regions.zone', 60)];
    expect(dimensions(stats, { fields: abc })).toEqual(['orders.alpha', 'customers.segment']);
  });

  it('does not go against the direction of a relationship', () => {
    const expression = "SUM(CASE WHEN customers.segment = 'a' THEN 1 END) / COUNT(*)";
    expect(dimensions([stat('orders.alpha', 3), stat('regions.zone', 3)], { fields: abc, expression })).toEqual(['regions.zone']);
  });

  it('leaves out a dataset the formula cannot be joined to in its warehouse', () => {
    const stats = [stat('customers.segment', 5), stat('orders.alpha', 2)];
    expect(dimensions(stats, { fields: abc, reachable: (d) => d !== 'customers' })).toEqual(['orders.alpha']);
  });

  it('takes no joined dataset when a column of the formula has no dataset in front', () => {
    const stats = [stat('customers.segment', 5), stat('orders.alpha', 2)];
    const expression = "SUM(CASE WHEN status = 'x' THEN amount END) / COUNT(*)";
    // It could be read from the joined table too
    expect(dimensions(stats, { fields: abc, expression, dataset: 'orders' })).toEqual(['orders.alpha']);
    const qualified = "SUM(CASE WHEN orders.status = 'x' THEN orders.amount END) / COUNT(*)";
    expect(dimensions(stats, { fields: abc, expression: qualified, dataset: 'orders' })).toEqual(['orders.alpha', 'customers.segment']);
  });

  it('gives nothing for a formula whose columns cannot be resolved', () => {
    expect(dimensions([stat('orders.alpha', 2)], { fields: abc, expression: 'SUM(orders.nothing) / COUNT(*)' })).toEqual([]);
  });
});
