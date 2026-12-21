/**
 * The `retail_sales` model of mock 1 (docs/semantic-models/mocks/01-metrics-review.html)
 * and the ten metrics it shows: five kept, five rejected (SMQ.8, #316).
 * Shared by the unit, node and PostgreSQL dry-run specs.
 */
import type { OSIDataset, OSIRelationship } from '../../osi/types';
import type { TableProfile, ColumnProfile } from '../../profile/table-profile';
import type { ProposedMetric } from '../metric-checks';

const ext = (dataType: string) => [{ vendor_name: 'COMMON', data: JSON.stringify({ knecta: { data_type: dataType } }) }];
const field = (name: string, dataType: string) => ({
  name,
  expression: { dialects: [{ dialect: 'ANSI_SQL' as const, expression: name }] },
  custom_extensions: ext(dataType),
});

export const RETAIL_SCHEMA = 'retail';

export const RETAIL_DATASETS: OSIDataset[] = [
  {
    name: 'orders',
    source: `smq.${RETAIL_SCHEMA}.orders`,
    primary_key: ['order_id'],
    fields: [
      field('order_id', 'integer'),
      field('customer_id', 'integer'),
      field('store_id', 'integer'),
      field('status', 'character varying'),
      field('tax_amount', 'numeric'),
    ],
  },
  {
    name: 'order_lines',
    source: `smq.${RETAIL_SCHEMA}.order_lines`,
    primary_key: ['line_id'],
    fields: [field('line_id', 'integer'), field('order_id', 'integer'), field('quantity', 'integer'), field('unit_price', 'numeric')],
  },
  {
    name: 'customers',
    source: `smq.${RETAIL_SCHEMA}.customers`,
    primary_key: ['customer_id'],
    fields: [field('customer_id', 'integer'), field('postal_code', 'character varying')],
  },
  {
    name: 'stores',
    source: `smq.${RETAIL_SCHEMA}.stores`,
    primary_key: ['store_id'],
    fields: [field('store_id', 'integer'), field('name', 'character varying')],
  },
];

export const RETAIL_RELATIONSHIPS: OSIRelationship[] = [
  { name: 'order_lines_orders', from: 'order_lines', to: 'orders', from_columns: ['order_id'], to_columns: ['order_id'] },
  { name: 'orders_customers', from: 'orders', to: 'customers', from_columns: ['customer_id'], to_columns: ['customer_id'] },
  { name: 'orders_stores', from: 'orders', to: 'stores', from_columns: ['store_id'], to_columns: ['store_id'] },
];

function column(name: string, dataType: string, extra: Partial<ColumnProfile> = {}): ColumnProfile {
  return {
    name,
    dataType,
    kind: /int|numeric/.test(dataType) ? 'numeric' : 'text',
    isPrimaryKey: false,
    isNullable: true,
    comment: null,
    status: 'profiled',
    distinctCount: 10,
    emptyCount: 0,
    emptyShare: 0,
    isUnique: false,
    allEmpty: false,
    min: null,
    max: null,
    dateFormat: null,
    sampleValues: [],
    ...extra,
  };
}

function profile(name: string, columns: ColumnProfile[]): TableProfile {
  return {
    table: `${RETAIL_SCHEMA}.${name}`,
    schema: RETAIL_SCHEMA,
    name,
    status: 'profiled',
    comment: null,
    rowCountEstimate: 10,
    sampledRows: 10,
    sampleRowsLimit: 1000,
    columns,
    foreignKeys: [],
    declaredUniqueKeys: [],
    uniqueKeyCandidates: [],
    warehouseQueries: 1,
  };
}

export const RETAIL_PROFILES: TableProfile[] = [
  profile('orders', [
    column('order_id', 'integer', { isPrimaryKey: true, isUnique: true }),
    column('customer_id', 'integer'),
    column('store_id', 'integer'),
    column('status', 'character varying'),
    // Amounts are often all distinct on a sample: that does not make them keys
    column('tax_amount', 'numeric', { isUnique: true }),
  ]),
  profile('order_lines', [
    column('line_id', 'integer', { isPrimaryKey: true, isUnique: true }),
    column('order_id', 'integer'),
    column('quantity', 'integer'),
    column('unit_price', 'numeric'),
  ]),
  profile('customers', [column('customer_id', 'integer', { isPrimaryKey: true, isUnique: true }), column('postal_code', 'character varying')]),
  profile('stores', [column('store_id', 'integer', { isPrimaryKey: true, isUnique: true }), column('name', 'character varying')]),
];

const m = (name: string, expression: string, question: string, datasets: string[]): ProposedMetric => ({
  name,
  expression,
  description: `${name} description`,
  question,
  datasets,
  synonyms: [],
});

const REVENUE = 'SUM(order_lines.quantity * order_lines.unit_price)';

/** The ten metrics of mock 1, in its order. */
export const MOCK1_METRICS: ProposedMetric[] = [
  m('total_revenue', REVENUE, 'What was revenue last quarter?', ['order_lines']),
  m('average_order_value', `${REVENUE} / NULLIF(COUNT(DISTINCT orders.order_id), 0)`, 'How much does a customer spend per order?', ['order_lines', 'orders']),
  m('active_customers', 'COUNT(DISTINCT orders.customer_id)', 'How many customers bought in the period?', ['orders']),
  m(
    'return_rate',
    "COUNT(DISTINCT orders.order_id) FILTER (WHERE orders.status = 'returned') * 1.0 / NULLIF(COUNT(DISTINCT orders.order_id), 0)",
    'What share of orders is returned?',
    ['orders'],
  ),
  m('order_count', 'COUNT(DISTINCT orders.order_id)', 'How many orders were placed?', ['orders']),
  m('gross_margin', 'SUM(order_lines.quantity * (order_lines.unit_price - order_lines.unit_cost))', 'How much margin did we make?', ['order_lines']),
  m('sum_store_id', 'SUM(orders.store_id)', 'No business question given', ['orders']),
  m('avg_postal_code', 'AVG(customers.postal_code)', 'No business question given', ['customers']),
  m('count_distinct_order_id', `count( distinct ${RETAIL_SCHEMA}.orders.order_id )`, 'How many orders were placed?', ['orders']),
  m('total_tax', 'SUM(orders.tax_amount)', 'How much tax was charged?', ['orders']),
];

export const MOCK1_KEPT = ['total_revenue', 'average_order_value', 'active_customers', 'return_rate', 'order_count'];
export const MOCK1_REJECTED: Record<string, string> = {
  gross_margin: 'column_missing',
  sum_store_id: 'aggregates_key',
  avg_postal_code: 'aggregates_code',
  count_distinct_order_id: 'duplicate',
  total_tax: 'plain_aggregate',
};
