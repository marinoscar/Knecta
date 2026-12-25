import { requirementsInText } from './question-requirements';
import { resultGroupColumns, statementFanOut } from './statement-fan-out';

const dataset = (name: string, fields: string[]) => ({
  name,
  source: `shop.public.${name}`,
  yaml: `name: ${name}\nfields:\n${fields.map((f) => `  - name: ${f}\n`).join('')}`,
});
const DATASETS = [
  dataset('orders', ['id', 'customer_id', 'total']),
  dataset('order_items', ['id', 'order_id', 'product_id', 'quantity']),
  dataset('customers', ['id', 'region']),
  dataset('products', ['id', 'price']),
  dataset('returns', ['id', 'order_id', 'refund']),
];
const edge = (fromDataset: string, fromColumn: string, toDataset: string) => ({
  relationshipName: `${fromDataset}_${toDataset}`, fromDataset, fromColumns: [fromColumn], toDataset, toColumns: ['id'],
});
const EDGES = [
  edge('orders', 'customer_id', 'customers'),
  edge('order_items', 'order_id', 'orders'),
  edge('order_items', 'product_id', 'products'),
  edge('returns', 'order_id', 'orders'),
];
const read = (sql: string, declaredMeasures: string[] = []) => statementFanOut({ sql, dialect: 'postgresql', datasets: DATASETS, edges: EDGES, declaredMeasures });

const ITEMS = 'public.orders o JOIN public.order_items i ON i.order_id = o.id';

describe('statementFanOut (#859)', () => {
  it.each([
    ['a measure of the many side', `SELECT c.region, SUM(o.total) FROM public.orders o JOIN public.customers c ON c.id = o.customer_id GROUP BY 1`],
    ['a value of the row times a value of what it points to', `SELECT SUM(i.quantity * p.price) FROM public.order_items i JOIN public.products p ON p.id = i.product_id`],
    ['one dataset', 'SELECT SUM(total) FROM public.orders'],
    ['distinct counts, minimum and maximum', `SELECT COUNT(DISTINCT o.id), MAX(o.total) FROM ${ITEMS}`],
    ['a condition on the one side', `SELECT SUM(CASE WHEN o.total > 5 THEN i.quantity END) FROM ${ITEMS}`],
    [
      'each fact aggregated in its own CTE',
      `WITH a AS (SELECT customer_id, SUM(total) AS t FROM public.orders GROUP BY 1),
            b AS (SELECT o.customer_id, SUM(r.refund) AS r FROM public.returns r JOIN public.orders o ON o.id = r.order_id GROUP BY 1)
       SELECT SUM(a.t), SUM(b.r) FROM a JOIN b ON b.customer_id = a.customer_id`,
    ],
    ['the outer one of two nested aggregates', `SELECT c.region, SUM(MAX(o.total)) OVER () FROM ${ITEMS} JOIN public.customers c ON c.id = o.customer_id GROUP BY 1`],
  ])('%s is safe', (_name, sql) => {
    expect(read(sql)).toMatchObject({ classification: 'safe', checked: true });
  });

  it.each([
    ['a measure of the one side', `SELECT SUM(o.total) FROM ${ITEMS}`, 'fan_out', ['orders']],
    ['one hidden behind a CTE that only passes rows on', `WITH j AS (SELECT o.total AS t, i.quantity FROM ${ITEMS}) SELECT SUM(t) FROM j`, 'fan_out', ['orders']],
    ['one in a subquery with a star', `SELECT SUM(j.total) FROM (SELECT o.* FROM ${ITEMS}) j`, 'fan_out', ['orders']],
    ['one without a qualifier', `SELECT SUM(total) FROM ${ITEMS}`, 'fan_out', ['orders']],
    ['one inside a CASE', `SELECT SUM(CASE WHEN i.quantity > 1 THEN o.total ELSE 0 END) FROM ${ITEMS}`, 'fan_out', ['orders']],
    ['two facts of one dataset', `SELECT SUM(i.quantity), SUM(r.refund) FROM ${ITEMS} JOIN public.returns r ON r.order_id = o.id`, 'multi_fact', ['order_items', 'returns']],
  ])('%s is repeated by the join', (_name, sql, classification, measureDatasets) => {
    expect(read(sql)).toMatchObject({ classification, measureDatasets });
  });

  it('counts the rows of the dataset the model says it counts', () => {
    const sql = `SELECT COUNT(*) FROM ${ITEMS}`;
    expect(read(sql, ['orders.id']).classification).toBe('fan_out');
    expect(read(sql, ['order_items.id']).classification).toBe('safe');
  });

  it('says when it could not read the statement or a measure', () => {
    expect(read('SELECT FROM WHERE').checked).toBe(false);
    expect(read(`SELECT SUM(unknown_column) FROM ${ITEMS}`).checked).toBe(false);
    expect(statementFanOut({ sql: 'SELECT 1', dialect: null, datasets: [], edges: [] }).checked).toBe(false);
  });
});

describe('requirementsInText (#859)', () => {
  const kinds = (text: string) => requirementsInText(text).requirements.map((r) => [r.kind, r.value]);
  it('reads years and top-N, and no relative period', () => {
    expect(kinds('Top five suppliers by spend in 2024 and 2025')).toEqual([['year', '2024'], ['year', '2025'], ['top_n', '5']]);
    expect(kinds('The 10 largest customers')).toEqual([['top_n', '10']]);
    expect(kinds('Orders of the last 12 months')).toEqual([]);
  });
});

describe('resultGroupColumns (#859)', () => {
  it.each([
    ['SELECT region, COUNT(*) AS n FROM public.customers GROUP BY region', ['region']],
    ['SELECT c.region AS area, COUNT(*) AS n FROM public.customers c GROUP BY c.region', ['area']],
    ['SELECT c.region AS area, COUNT(*) AS n FROM public.customers c GROUP BY 1', ['area']],
    ["SELECT DATE_TRUNC('month', o.day) AS month, SUM(o.total) AS t FROM public.orders o GROUP BY DATE_TRUNC('month', o.day)", ['month']],
    ['WITH a AS (SELECT region, id FROM public.customers GROUP BY region, id) SELECT region, COUNT(*) AS n FROM a GROUP BY region', ['region']],
    ['SELECT COUNT(*) AS n FROM public.customers', []],
    // The group column is not in the result, and a UNION has no one grain
    ['SELECT COUNT(*) AS n FROM public.customers GROUP BY region', []],
    ['SELECT region FROM public.customers GROUP BY region UNION SELECT region FROM public.customers GROUP BY region', []],
    ['SELECT FROM WHERE', []],
  ])('%s', (sql, expected) => {
    expect(resultGroupColumns(sql, 'postgresql')).toEqual(expected);
  });

  it('tells nothing without a dialect', () => {
    expect(resultGroupColumns('SELECT region FROM t GROUP BY region', null)).toEqual([]);
  });
});
