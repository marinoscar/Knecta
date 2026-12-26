/**
 * BM.19 (#256): the three matchers of "semantic model against gold", on
 * hand-built models. Metric results come from a fake runner keyed on the
 * evaluated SELECT, so no database is needed.
 */
import {
  buildMetricSql,
  normaliseMetricValue,
  prf,
  primaryKeyKeys,
  relationshipKeys,
  rewriteReferences,
  scoreMetrics,
  scorePrimaryKeys,
  scoreRelationships,
  scoreSemanticModel,
  tableOf,
} from '../semantic-model-score';

const expr = (e: string) => ({ dialects: [{ dialect: 'ANSI_SQL' as const, expression: e }] });
const f = (name: string) => ({ name, expression: expr(name) });
const ds = (name: string, source: string, pk: string[] | undefined, fields: string[]) => ({
  name,
  source,
  ...(pk ? { primary_key: pk } : {}),
  fields: fields.map(f),
});
const rel = (name: string, from: string, to: string, fc: string[], tc: string[]) => ({ name, from, to, from_columns: fc, to_columns: tc });
const metric = (name: string, e: string) => ({ name, expression: expr(e) });
const model = (datasets: any[], relationships: any[] = [], metrics: any[] = []) => ({
  semantic_model: [{ name: 'm', datasets, relationships, metrics }],
});

const GOLD = model(
  [
    ds('customers', 'shop.customers', ['customer_id'], ['customer_id', 'state_code']),
    ds('orders', 'shop.orders', ['order_id'], ['order_id', 'customer_id', 'status', 'ship_date']),
    ds('order_items', 'shop.order_items', ['order_id', 'line_no'], ['order_id', 'line_no', 'line_total', 'quantity']),
    ds('dim_date', 'shop.dim_date', ['date_key'], ['date_key']),
  ],
  [
    rel('orders_to_customers', 'orders', 'customers', ['customer_id'], ['customer_id']),
    rel('items_to_orders', 'order_items', 'orders', ['order_id'], ['order_id']),
    rel('orders_to_ship_date', 'orders', 'dim_date', ['ship_date'], ['date_key']),
  ],
  [
    metric('gross_revenue', 'SUM(order_items.line_total)'),
    metric('net_revenue', "SUM(CASE WHEN orders.status <> 'Cancelled' THEN order_items.line_total ELSE 0 END)"),
    metric('order_count', 'COUNT(DISTINCT orders.order_id)'),
  ],
);

describe('prf', () => {
  it('computes precision, recall and F1, and treats two empty sides as perfect', () => {
    expect(prf(4, 2, 2)).toEqual({ precision: 1, recall: 0.5, f1: 0.6667 });
    expect(prf(0, 0, 0)).toEqual({ precision: 1, recall: 1, f1: 1 });
    expect(prf(3, 0, 0)).toEqual({ precision: null, recall: 0, f1: 0 });
    expect(prf(0, 2, 0)).toEqual({ precision: 0, recall: null, f1: 0 });
  });
});

describe('tableOf', () => {
  it('takes the last part of the source, unquoted and lower case', () => {
    expect(tableOf({ name: 'x', source: 'db.Shop."Orders"' })).toBe('orders');
    expect(tableOf({ name: 'Orders', source: '' })).toBe('orders');
  });
});

describe('relationships matcher', () => {
  it('matches on the unordered endpoint pair, whatever the direction, names or dataset names', () => {
    const generated = model(
      [
        ds('Customer', 'knecta_benchmark.shop.customers', undefined, ['customer_id']),
        ds('Order', 'shop.orders', undefined, ['order_id', 'customer_id']),
        ds('Item', 'shop.order_items', undefined, ['order_id']),
        ds('Date', 'shop.dim_date', undefined, ['date_key']),
      ],
      [
        // reversed direction and another name: still the same join
        rel('customer_orders', 'Customer', 'Order', ['CUSTOMER_ID'], ['customer_id']),
        rel('items', 'Item', 'Order', ['order_id'], ['order_id']),
        // wrong column: extra, and the gold ship-date join is missed
        rel('order_date', 'Order', 'Date', ['order_date'], ['date_key']),
      ],
    );
    const s = scoreRelationships(GOLD, generated);
    expect(s).toMatchObject({ gold: 3, generated: 3, matched: 2, precision: 0.6667, recall: 0.6667, f1: 0.6667 });
    expect(s.missed).toEqual(['dim_date.date_key = orders.ship_date']);
    expect(s.extra).toEqual(['dim_date.date_key = orders.order_date']);
  });

  it('keys a composite relationship as the set of its column pairs', () => {
    const a = model([ds('a', 's.a', undefined, []), ds('b', 's.b', undefined, [])], [rel('r', 'a', 'b', ['x', 'y'], ['x2', 'y2'])]);
    const b = model([ds('a', 's.a', undefined, []), ds('b', 's.b', undefined, [])], [rel('r', 'b', 'a', ['y2', 'x2'], ['y', 'x'])]);
    expect([...relationshipKeys(a).keys()]).toEqual(['a.x = b.x2 & a.y = b.y2']);
    expect(scoreRelationships(a, b).f1).toBe(1);
  });

  it('counts a duplicated relationship once and ignores malformed ones', () => {
    const g = model(
      [ds('a', 's.a', undefined, []), ds('b', 's.b', undefined, [])],
      [rel('r1', 'a', 'b', ['x'], ['x']), rel('r2', 'b', 'a', ['x'], ['x']), rel('bad', 'a', 'b', ['x'], [])],
    );
    expect(relationshipKeys(g).size).toBe(1);
  });

  it('an empty generated model has recall 0', () => {
    expect(scoreRelationships(GOLD, model([]))).toMatchObject({ matched: 0, precision: null, recall: 0, f1: 0 });
    expect(scoreRelationships(GOLD, model([])).missed).toHaveLength(3);
  });
});

describe('primary keys matcher', () => {
  it('matches the table and the set of key columns, case and order insensitive', () => {
    const generated = model([
      ds('Customer', 'shop.customers', ['Customer_ID'], []),
      ds('Order', 'shop.orders', undefined, []), // missing primary key
      ds('Item', 'shop.order_items', ['line_no', 'order_id'], []),
      ds('Date', 'shop.dim_date', ['date_key', 'day'], []), // wrong key
    ]);
    const s = scorePrimaryKeys(GOLD, generated);
    expect(s).toMatchObject({ gold: 4, generated: 3, matched: 2, precision: 0.6667, recall: 0.5, f1: 0.5714 });
    expect(s.missed).toEqual(['dim_date(date_key)', 'orders(order_id)']);
    expect(s.extra).toEqual(['dim_date(date_key, day)']);
    expect([...primaryKeyKeys(GOLD).keys()]).toContain('order_items(line_no, order_id)');
  });
});

describe('metric SQL', () => {
  it('joins the datasets the expression uses along the model relationships', () => {
    const built = buildMetricSql(GOLD, GOLD.semantic_model[0].metrics[1] as any);
    expect(built).toEqual({
      sql:
        "SELECT (SUM(CASE WHEN orders.status <> 'Cancelled' THEN order_items.line_total ELSE 0 END)) AS metric_value " +
        'FROM shop.orders AS orders JOIN shop.order_items AS order_items ON order_items.order_id = orders.order_id',
    });
  });

  it('rewrites schema.table.column references (as the agent writes them) to the dataset alias', () => {
    const generated = model(
      [ds('Order', 'db.shop.orders', undefined, ['status']), ds('items', 'db.shop.order_items', undefined, ['order_id'])],
      [rel('r', 'items', 'Order', ['order_id'], ['order_id'])],
    );
    const built = buildMetricSql(
      generated,
      metric('net', "SUM(CASE WHEN shop.orders.status <> 'x.y' THEN db.shop.order_items.line_total END)") as any,
    );
    expect(built).toEqual({
      sql:
        'SELECT (SUM(CASE WHEN "Order".status <> \'x.y\' THEN items.line_total END)) AS metric_value ' +
        'FROM shop.orders AS "Order" JOIN shop.order_items AS items ON items.order_id = "Order".order_id',
    });
    expect(rewriteReferences('pg_catalog.sum(1) + unknown.col', generated.semantic_model[0].datasets as any)).toEqual({
      expression: 'pg_catalog.sum(1) + unknown.col',
      used: [],
    });
  });

  it('finds the dataset of an unqualified expression from its columns', () => {
    const built = buildMetricSql(GOLD, metric('lines', 'SUM(line_total)') as any);
    expect(built).toEqual({ sql: 'SELECT (SUM(line_total)) AS metric_value FROM shop.order_items AS order_items' });
  });

  describe('by group (#883)', () => {
    const byGroup = (dataset: string, column: string) => ({
      dataset,
      column,
      expressions: ['SUM(shop.order_items.line_total)', 'COUNT(*)'],
      select: 'COUNT(*) AS n1',
    });

    it('computes the expressions per value of a column of the metric datasets, rows without one left out', () => {
      expect(buildMetricSql(GOLD, metric('x', 'SUM(order_items.line_total)') as any, {}, byGroup('order_items', 'quantity'))).toEqual({
        sql:
          'SELECT COUNT(*) AS n1 FROM (SELECT (SUM(order_items.line_total)) AS v1, (COUNT(*)) AS v2 ' +
          'FROM shop.order_items AS order_items WHERE order_items.quantity IS NOT NULL GROUP BY order_items.quantity) AS metric_groups',
      });
    });

    it('joins a dataset the metric does not use, and quotes a column that needs it', () => {
      expect(buildMetricSql(GOLD, metric('x', 'SUM(order_items.line_total)') as any, {}, byGroup('customers', 'State Code'))).toEqual({
        sql:
          'SELECT COUNT(*) AS n1 FROM (SELECT (SUM(order_items.line_total)) AS v1, (COUNT(*)) AS v2 ' +
          'FROM shop.order_items AS order_items JOIN shop.orders AS orders ON order_items.order_id = orders.order_id ' +
          'JOIN shop.customers AS customers ON orders.customer_id = customers.customer_id ' +
          'WHERE customers."State Code" IS NOT NULL GROUP BY customers."State Code") AS metric_groups',
      });
    });

    it('refuses a dataset that is unknown or not connected', () => {
      const x = metric('x', 'SUM(order_items.line_total)') as any;
      expect(buildMetricSql(GOLD, x, {}, byGroup('nothing', 'a'))).toEqual({ error: 'unknown_group_dataset' });
      const split = model([ds('a', 's.a', undefined, ['v']), ds('b', 's.b', undefined, ['w'])]);
      expect(buildMetricSql(split, metric('x', 'SUM(a.v)') as any, {}, byGroup('b', 'w'))).toEqual({ error: 'datasets_not_connected: a and b' });
    });
  });

  it('reports why a metric cannot be evaluated', () => {
    expect(buildMetricSql(GOLD, metric('x', 'COUNT(*)') as any)).toEqual({ error: 'no_dataset_reference' });
    expect(buildMetricSql(GOLD, metric('x', 'SUM(order_id)') as any)).toEqual({ error: 'ambiguous_dataset' });
    expect(buildMetricSql(GOLD, { name: 'x', expression: { dialects: [] } } as any)).toEqual({ error: 'no_expression' });
    expect(buildMetricSql(GOLD, metric('x', 'SUM(orders.order_id); DROP TABLE x') as any)).toEqual({ error: 'not_a_single_expression' });
    const split = model([ds('a', 's.a', undefined, ['v']), ds('b', 's.b', undefined, ['w'])]);
    expect(buildMetricSql(split, metric('x', 'SUM(a.v) + SUM(b.w)') as any)).toEqual({ error: 'datasets_not_connected: a and b' });
  });
});

describe('normaliseMetricValue', () => {
  it('compares numbers to six significant digits, whatever their type', () => {
    expect(normaliseMetricValue('12.50')).toBe(normaliseMetricValue(12.5));
    expect(normaliseMetricValue(12.500000001)).toBe('12.5');
    expect(normaliseMetricValue(BigInt(42))).toBe('42');
    expect(normaliseMetricValue(null)).toBe('null');
    expect(normaliseMetricValue('abc')).toBe('abc');
    expect(normaliseMetricValue(1234567)).not.toBe(normaliseMetricValue(1234999));
  });
});

describe('metrics matcher', () => {
  /** A fake warehouse: the value of each evaluated SELECT, by the expression it holds. */
  const values: Array<[RegExp, unknown]> = [
    [/CASE WHEN orders\.status <> 'Cancelled' THEN order_items\.line_total/, '900.00'],
    [/CASE WHEN o\.status <> 'Cancelled' THEN i\.line_total/, 900],
    [/SUM\(order_items\.line_total\)|SUM\(i\.line_total\)/, 1000],
    [/COUNT\(DISTINCT orders\.order_id\)/, 12],
    [/COUNT\(\*\)/, 15],
    [/AVG/, 3.3],
  ];
  const run = jest.fn(async (sql: string) => {
    const hit = values.find(([re]) => re.test(sql));
    if (!hit) throw new Error('relation does not exist');
    return hit[1];
  });

  const generated = model(
    [ds('o', 'shop.orders', ['order_id'], ['order_id', 'status']), ds('i', 'shop.order_items', undefined, ['order_id', 'line_total'])],
    [rel('i_o', 'i', 'o', ['order_id'], ['order_id'])],
    [
      metric('revenue', 'SUM(i.line_total)'), // same result as gross_revenue, other text
      metric('net_sales', "SUM(CASE WHEN o.status <> 'Cancelled' THEN i.line_total ELSE 0 END)"), // matches net_revenue
      metric('orders', 'COUNT(*)'), // no dataset reference: unevaluable
      metric('avg_line', 'AVG(i.line_total)'), // evaluates, matches nothing
    ],
  );

  it('matches on the evaluated result, not the text, and lists missed and extra', async () => {
    const s = await scoreMetrics(GOLD, generated, run);
    expect(s.status).toBe('scored');
    expect(s.pairs).toEqual([
      { gold: 'gross_revenue', generated: 'revenue' },
      { gold: 'net_revenue', generated: 'net_sales' },
    ]);
    expect(s).toMatchObject({ gold: 3, generated: 4, matched: 2, precision: 0.5, recall: 0.6667, f1: 0.5714 });
    expect(s.missed).toEqual(['order_count']);
    expect(s.extra).toEqual(['avg_line', 'orders']);
    expect(s.unevaluated).toEqual([{ side: 'generated', name: 'orders', reason: 'no_dataset_reference' }]);
    // the result holds names and counts only, never a metric value
    expect(JSON.stringify(s)).not.toMatch(/900|1000/);
  });

  it('prefers the same-name candidate when two generated metrics share a result', async () => {
    const twins = model(
      GOLD.semantic_model[0].datasets,
      GOLD.semantic_model[0].relationships,
      [metric('total', 'SUM(order_items.line_total)'), metric('gross_revenue', 'SUM(order_items.line_total)')],
    );
    const s = await scoreMetrics(GOLD, twins, run);
    expect(s.pairs).toContainEqual({ gold: 'gross_revenue', generated: 'gross_revenue' });
    expect(s.extra).toEqual(['total']);
  });

  it('is inconclusive when a gold metric cannot be evaluated', async () => {
    const failing = jest.fn(async (sql: string) => {
      if (sql.includes('COUNT(DISTINCT')) throw new Error('connection refused');
      return 1;
    });
    const s = await scoreMetrics(GOLD, generated, failing);
    expect(s.status).toBe('inconclusive');
    expect(s.reason).toBe('gold_metric_not_evaluated: order_count');
    expect(s.f1).toBeNull();
    expect(s.unevaluated).toContainEqual({ side: 'gold', name: 'order_count', reason: 'query_failed: connection refused' });
  });

  it('scoreSemanticModel returns all three scores; the gold model scores perfectly against itself', async () => {
    const s = await scoreSemanticModel(GOLD, GOLD, run);
    expect(s.relationships.f1).toBe(1);
    expect(s.primaryKeys.f1).toBe(1);
    expect(s.metrics).toMatchObject({ status: 'scored', f1: 1, missed: [], extra: [] });
  });
});
