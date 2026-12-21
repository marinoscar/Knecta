/**
 * SMQ.10 (#318): the scores added to "semantic model against gold": unique
 * keys, time dimensions, datatype accuracy, metric precision with the
 * default-aggregation rule and the structural fallback, and rejected
 * proposals by reason code. Pure functions on hand-built models.
 */
import {
  countRejectedByReason,
  defaultAggregations,
  parseSchemaColumnTypes,
  plainAggregateOf,
  scoreDatatypes,
  scoreMetrics,
  scoreSemanticModel,
  scoreTimeDimensions,
  scoreUniqueKeys,
  structuralMetricKey,
  timeDimensionKeys,
  typeFamily,
  uniqueKeyKeys,
} from '../semantic-model-score';

const ext = (values: Record<string, unknown>) => [{ vendor_name: 'COMMON', data: JSON.stringify({ knecta: values }) }];
const expr = (e: string) => ({ dialects: [{ dialect: 'ANSI_SQL' as const, expression: e }] });
const field = (name: string, opts: { time?: boolean; type?: string; agg?: string; legacyType?: string } = {}) => ({
  name,
  expression: expr(name),
  ...(opts.time !== undefined ? { dimension: { is_time: opts.time } } : {}),
  ...(opts.type || opts.agg ? { custom_extensions: ext({ ...(opts.type ? { data_type: opts.type } : {}), ...(opts.agg ? { default_aggregation: opts.agg } : {}) }) } : {}),
  ...(opts.legacyType ? { ai_context: { data_type: opts.legacyType } } : {}),
});
const metric = (name: string, e: string) => ({ name, expression: expr(e) });
const model = (datasets: any[], relationships: any[] = [], metrics: any[] = []) => ({ semantic_model: [{ name: 'm', datasets, relationships, metrics }] });

const GOLD = model(
  [
    { name: 'orders', source: 'shop.orders', primary_key: ['order_id'], fields: [field('order_id'), field('status'), field('order_date', { time: true }), field('ship_date', { time: true })] },
    { name: 'order_items', source: 'shop.order_items', primary_key: ['item_id'], fields: [field('item_id'), field('order_id'), field('line_total'), field('quantity')] },
    { name: 'promotions', source: 'shop.promotions', primary_key: ['promotion_id'], unique_keys: [['promo_code']], fields: [field('promotion_id'), field('promo_code')] },
  ],
  [{ name: 'i_o', from: 'order_items', to: 'orders', from_columns: ['order_id'], to_columns: ['order_id'] }],
  [
    metric('gross_revenue', 'SUM(order_items.line_total)'),
    metric('units_sold', 'SUM(order_items.quantity)'),
    metric('net_revenue', "SUM(CASE WHEN orders.status <> 'Cancelled' THEN order_items.line_total ELSE 0 END)"),
    metric('order_count', 'COUNT(DISTINCT orders.order_id)'),
  ],
);

describe('unique keys', () => {
  it('match on table and column set; the primary key repeated as a unique key does not count', () => {
    const generated = model([
      { name: 'Promo', source: 'db.shop.PROMOTIONS', primary_key: ['promotion_id'], unique_keys: [['PROMO_CODE'], ['promotion_id']], fields: [] },
      { name: 'o', source: 'shop.orders', unique_keys: [['status', 'order_date'], []], fields: [] },
    ]);
    expect([...uniqueKeyKeys(generated).keys()]).toEqual(['promotions(promo_code)', 'orders(order_date, status)']);
    expect(scoreUniqueKeys(GOLD, generated)).toMatchObject({ gold: 1, generated: 2, matched: 1, precision: 0.5, recall: 1, f1: 0.6667, extra: ['orders(order_date, status)'] });
  });
});

describe('time dimensions', () => {
  it('match on table.field of fields marked is_time', () => {
    const generated = model([
      { name: 'o', source: 'shop.orders', fields: [field('ORDER_DATE', { time: true }), field('ship_date', { time: false }), field('status', { time: true })] },
    ]);
    expect([...timeDimensionKeys(GOLD).keys()]).toEqual(['orders.order_date', 'orders.ship_date']);
    expect(scoreTimeDimensions(GOLD, generated)).toMatchObject({ matched: 1, precision: 0.5, recall: 0.5, missed: ['orders.ship_date'], extra: ['orders.status'] });
  });
});

describe('datatypes', () => {
  it('maps engine spellings of one type to one family', () => {
    expect(['INTEGER', 'int4', 'bigint'].map(typeFamily)).toEqual(['integer', 'integer', 'integer']);
    expect(['NUMERIC(10, 2)', 'decimal(5,2)', 'number'].map(typeFamily)).toEqual(['decimal', 'decimal', 'decimal']);
    expect(['VARCHAR', 'character varying', 'text'].map(typeFamily)).toEqual(['text', 'text', 'text']);
    expect(['timestamp without time zone', 'TIMESTAMPTZ', 'date', 'bool', 'double precision'].map(typeFamily)).toEqual(['timestamp', 'timestamp', 'date', 'boolean', 'float']);
    expect(typeFamily('')).toBeNull();
  });

  it('parses column types from CREATE TABLE statements, skipping constraint lines', () => {
    const types = parseSchemaColumnTypes(`
      -- a comment (with, commas)
      CREATE TABLE shop.orders (
        order_id INTEGER PRIMARY KEY,
        amount   NUMERIC(10, 2) NOT NULL,
        status   VARCHAR,
        placed   TIMESTAMP WITH TIME ZONE DEFAULT now(),
        customer_id INTEGER NOT NULL REFERENCES shop.customers (customer_id),
        PRIMARY KEY (order_id),
        UNIQUE (status)
      );`);
    expect(Object.fromEntries(types)).toEqual({
      'orders.order_id': 'integer',
      'orders.amount': 'numeric(10, 2)',
      'orders.status': 'varchar',
      'orders.placed': 'timestamp with time zone',
      'orders.customer_id': 'integer',
    });
  });

  const schema = new Map([
    ['orders.order_id', 'integer'],
    ['orders.status', 'varchar'],
    ['orders.order_date', 'date'],
  ]);

  it('scores the share of generated fields whose type is in the reference family', () => {
    const generated = model([
      {
        name: 'o',
        source: 'shop.orders',
        fields: [field('order_id', { type: 'int4' }), field('status', { legacyType: 'character varying' }), field('order_date', { type: 'timestamp' }), field('extra', { type: 'text' })],
      },
      { name: 'p', source: 'shop.promotions', fields: [field('promo_code')] },
    ]);
    expect(scoreDatatypes(GOLD, generated, schema)).toEqual({
      status: 'scored',
      reference: 'schema',
      compared: 3,
      correct: 2,
      accuracy: 0.6667,
      mismatches: ['orders.order_date: timestamp → date'],
      missingType: [],
      unreferenced: 2,
    });
  });

  it('prefers the gold model own types, and counts a field without a type as wrong', () => {
    const typedGold = model([{ name: 'orders', source: 's.orders', fields: [field('order_id', { type: 'bigint' }), field('status', { type: 'text' })] }]);
    const generated = model([{ name: 'orders', source: 's.orders', fields: [field('order_id', { type: 'integer' }), field('status')] }]);
    expect(scoreDatatypes(typedGold, generated, schema)).toMatchObject({ reference: 'gold', compared: 2, correct: 1, accuracy: 0.5, missingType: ['orders.status'] });
  });

  it('is inconclusive, never a pass, without a reference or without recorded types', () => {
    const generated = model([{ name: 'orders', source: 's.orders', fields: [field('order_id', { type: 'integer' })] }]);
    expect(scoreDatatypes(GOLD, generated, null)).toMatchObject({ status: 'inconclusive', reason: 'no_reference_types', accuracy: null });
    expect(scoreDatatypes(GOLD, GOLD, schema)).toMatchObject({ status: 'inconclusive', reason: 'generated_model_has_no_data_types', accuracy: null });
  });
});

describe('metrics: default aggregations and the structural fallback', () => {
  it('recognises a plain single-column aggregate in the vocabulary SMQ.8 records', () => {
    const m = (e: string) => plainAggregateOf(GOLD, metric('x', e));
    expect(m('SUM(order_items.line_total)')).toEqual({ field: 'order_items.line_total', aggregation: 'sum' });
    expect(m('avg(shop.order_items.quantity)')).toEqual({ field: 'order_items.quantity', aggregation: 'avg' });
    expect(m('COUNT(DISTINCT orders.status)')).toEqual({ field: 'orders.status', aggregation: 'count_distinct' });
    expect(m('COUNT(orders.status)')).toBeNull();
    expect(m('MAX(order_items.quantity)')).toBeNull();
    expect(m('SUM(order_items.line_total) / COUNT(DISTINCT orders.order_id)')).toBeNull();
    expect(m('SUM(order_items.line_total) FILTER (WHERE orders.status = 1)')).toBeNull();
  });

  // What SMQ.8 produces: plain aggregates rejected and recorded on the field, the rest kept as metrics
  const GENERATED = model(
    [
      { name: 'orders', source: 'shop.orders', fields: [field('order_id'), field('status')] },
      { name: 'order_items', source: 'shop.order_items', fields: [field('order_id'), field('line_total', { agg: 'sum' }), field('quantity', { agg: 'avg' })] },
    ],
    [{ name: 'i_o', from: 'order_items', to: 'orders', from_columns: ['order_id'], to_columns: ['order_id'] }],
    [
      metric('net_sales', "SUM(CASE WHEN orders.status <> 'Cancelled' THEN order_items.line_total ELSE 0 END)"),
      metric('orders', 'COUNT(DISTINCT orders.order_id)'),
      metric('items_per_order', 'COUNT(*) / NULLIF(COUNT(DISTINCT orders.order_id), 0)'),
    ],
  );

  it('reads the default aggregations a model records', () => {
    expect(Object.fromEntries(defaultAggregations(GENERATED))).toEqual({ 'order_items.line_total': 'sum', 'order_items.quantity': 'avg' });
  });

  it('matches a gold plain aggregate by the same default aggregation: recall, never precision', async () => {
    // Values by evaluated SELECT: each metric's own number
    const values: Record<string, number> = { net: 100, distinct: 7, star: 3, line: 120, qty: 40 };
    const run = async (sql: string) => {
      if (sql.includes('CASE')) return values.net;
      if (sql.includes('COUNT(*)')) return values.star;
      if (sql.includes('COUNT(DISTINCT')) return values.distinct;
      if (sql.includes('line_total')) return values.line;
      return values.qty;
    };
    const s = await scoreMetrics(GOLD, GENERATED, run);
    expect(s).toMatchObject({ status: 'scored', basis: 'value', gold: 4, generated: 3 });
    expect(s.pairs).toEqual([
      { gold: 'net_revenue', generated: 'net_sales' },
      { gold: 'order_count', generated: 'orders' },
    ]);
    // gross_revenue: SUM recorded on line_total; units_sold: gold SUM, generated records avg → missed
    expect(s.matchedViaDefaultAggregation).toEqual([{ gold: 'gross_revenue', field: 'order_items.line_total', aggregation: 'sum' }]);
    expect(s.missed).toEqual(['units_sold']);
    expect(s.extra).toEqual(['items_per_order']);
    expect(s).toMatchObject({ matched: 3, precision: 0.6667, recall: 0.75, f1: 0.7059 });
  });

  it('matches structurally on the normalised expression when no runner is given', async () => {
    expect(structuralMetricKey(GOLD, metric('a', 'count(distinct shop.orders.ORDER_ID)'))).toEqual({ key: 'count(distinct orders.order_id)' });
    expect(structuralMetricKey(GOLD, metric('a', 'SUM('))).toMatchObject({ error: expect.stringMatching(/^parse_error/) });
    const s = await scoreMetrics(GOLD, GENERATED, null);
    expect(s).toMatchObject({ status: 'scored', basis: 'structural', precision: 0.6667 });
    expect(s.pairs.map((p) => p.gold)).toEqual(['net_revenue', 'order_count']);
    expect(s.matchedViaDefaultAggregation?.map((m) => m.gold)).toEqual(['gross_revenue']);
  });

  it('keeps an empty pair of models perfect', async () => {
    const s = await scoreMetrics(model([]), model([]), null);
    expect(s).toMatchObject({ precision: 1, recall: 1, f1: 1 });
  });
});

describe('rejected proposals', () => {
  it('counts rows outside the document by kind and reason code', () => {
    expect(
      countRejectedByReason([
        { kind: 'metric', inModel: false, reasonCode: 'plain_aggregate' },
        { kind: 'metric', inModel: false, reasonCode: 'plain_aggregate' },
        { kind: 'metric', inModel: true, reasonCode: null },
        { kind: 'relationship', inModel: false, reasonCode: 'orphans' },
        { kind: 'relationship', inModel: false, reasonCode: null },
      ]),
    ).toEqual({ total: 4, byKind: { metric: { plain_aggregate: 2 }, relationship: { orphans: 1, unspecified: 1 } } });
    expect(countRejectedByReason(null)).toEqual({ total: null, byKind: {} });
  });
});

describe('scoreSemanticModel', () => {
  it('returns every score, with the options passed through', async () => {
    const s = await scoreSemanticModel(GOLD, GOLD, null, { schemaTypes: new Map([['orders.order_id', 'integer']]), elements: [] });
    expect(Object.keys(s)).toEqual(['relationships', 'primaryKeys', 'metrics', 'uniqueKeys', 'timeDimensions', 'datatypes', 'rejected']);
    expect(s.uniqueKeys?.f1).toBe(1);
    expect(s.timeDimensions?.f1).toBe(1);
    expect(s.metrics).toMatchObject({ basis: 'structural', f1: 1 });
    expect(s.datatypes?.status).toBe('inconclusive');
    expect(s.rejected).toEqual({ total: 0, byKind: {} });
  });
});
