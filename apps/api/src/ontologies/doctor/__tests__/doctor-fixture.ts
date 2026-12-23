/**
 * The ontology of the Doctor mocks, for the tests of epic #565 (not a spec).
 *
 * Five datasets (customers, orders, sales_regions, shipments_legacy,
 * invoices), a relationship on customers.region_code, two metrics that name
 * it, the concepts Customer, Order and Shipment, and two verified queries that
 * use it. `region_code` of `customers` therefore has exactly 1 field,
 * 1 relationship, 2 metrics, 1 concept and 2 verified queries.
 *
 * Vary it by passing a mutator, which receives a fresh copy every time:
 *
 *   doctorFixture((input) => {
 *     datasetIn(input, 'customers').fields!.push(plainField('segment'));
 *     input.model.semantic_model[0].metrics!.push(metric('Spend', 'SUM(orders.amount)'));
 *   });
 */
import type { OSIDataset, OSIField, OSIMetric, OSIRelationship } from '../../../semantic-models/agent/osi/types';
import type { DependencyConceptMapping, DependencyInput } from '../dependency-index';

/** The database part of every dataset's `source` (`warehouse.schema.table`). */
export const DATABASE = 'warehouse';

export const VERIFIED_QUERY_IDS = {
  customersByRegion: '11111111-1111-4111-8111-111111111111',
  revenueByRegion: '22222222-2222-4222-8222-222222222222',
} as const;

const expressionOf = (expression: string) => ({ dialects: [{ dialect: 'ANSI_SQL' as const, expression }] });

const knecta = (dataType: string) => [{ vendor_name: 'COMMON', data: JSON.stringify({ knecta: { data_type: dataType } }) }];

/** A field that reads the column of its own name, or `column` when given. */
export function plainField(name: string, column: string = name, dataType = 'text'): OSIField {
  return { name, expression: expressionOf(column), custom_extensions: knecta(dataType) };
}

export function computedField(name: string, expression: string, dataType = 'text'): OSIField {
  return { name, expression: expressionOf(expression), custom_extensions: knecta(dataType) };
}

export function dataset(name: string, schema: string, fields: OSIField[], extra: Partial<OSIDataset> = {}): OSIDataset {
  return { name, source: `${DATABASE}.${schema}.${name}`, fields, ...extra };
}

export function relationship(name: string, from: string, fromColumns: string[], to: string, toColumns: string[]): OSIRelationship {
  return { name, from, from_columns: fromColumns, to, to_columns: toColumns };
}

export function metric(name: string, expression: string): OSIMetric {
  return { name, expression: expressionOf(expression) };
}

export function conceptMapping(
  concept: string,
  datasetName: string,
  fields: string[],
  domain: string | null = null,
): DependencyConceptMapping {
  return { concept, domain, datasets: [datasetName], fields: fields.map((field) => ({ dataset: datasetName, field })) };
}

function baseInput(): DependencyInput {
  return {
    dialect: 'postgresql',
    model: {
      version: '0.1.1',
      semantic_model: [
        {
          name: 'retail',
          datasets: [
            dataset(
              'customers',
              'crm',
              [plainField('customer_id', 'customer_id', 'integer'), plainField('name'), plainField('email'), plainField('region_code')],
              { primary_key: ['customer_id'] },
            ),
            dataset(
              'orders',
              'sales',
              [
                plainField('order_id', 'order_id', 'integer'),
                plainField('customer_id', 'customer_id', 'integer'),
                plainField('amount', 'amount', 'numeric'),
                plainField('order_date', 'order_date', 'date'),
              ],
              { primary_key: ['order_id'] },
            ),
            dataset('sales_regions', 'sales', [plainField('region_code'), plainField('region_name'), plainField('manager')], {
              primary_key: ['region_code'],
            }),
            dataset(
              'shipments_legacy',
              'ops',
              [plainField('shipment_id', 'shipment_id', 'integer'), plainField('order_id', 'order_id', 'integer'), plainField('carrier')],
              { primary_key: ['shipment_id'] },
            ),
            dataset(
              'invoices',
              'finance',
              [
                plainField('invoice_id', 'invoice_id', 'integer'),
                plainField('order_id', 'order_id', 'integer'),
                plainField('total', 'total', 'numeric'),
              ],
              { primary_key: ['invoice_id'] },
            ),
          ],
          relationships: [
            relationship('customers_to_sales_regions', 'customers', ['region_code'], 'sales_regions', ['region_code']),
            relationship('orders_to_customers', 'orders', ['customer_id'], 'customers', ['customer_id']),
            relationship('shipments_to_orders', 'shipments_legacy', ['order_id'], 'orders', ['order_id']),
            relationship('invoices_to_orders', 'invoices', ['order_id'], 'orders', ['order_id']),
          ],
          metrics: [
            metric('Revenue by region', 'SUM(CASE WHEN customers.region_code IS NOT NULL THEN orders.amount ELSE 0 END)'),
            metric('Customers per region', 'COUNT(DISTINCT customers.customer_id) / NULLIF(COUNT(DISTINCT customers.region_code), 0)'),
          ],
        },
      ],
    },
    conceptMappings: [
      conceptMapping('Customer', 'customers', ['customer_id', 'name', 'region_code'], 'Sales'),
      conceptMapping('Order', 'orders', ['order_id', 'amount', 'order_date'], 'Sales'),
      conceptMapping('Shipment', 'shipments_legacy', ['shipment_id', 'carrier'], 'Operations'),
    ],
    verifiedQueries: [
      {
        id: VERIFIED_QUERY_IDS.customersByRegion,
        status: 'active',
        sql: 'SELECT region_code, COUNT(*) AS customer_count FROM crm.customers GROUP BY region_code ORDER BY customer_count DESC',
      },
      {
        id: VERIFIED_QUERY_IDS.revenueByRegion,
        status: 'active',
        sql: [
          'SELECT r.region_name, SUM(o.amount) AS revenue',
          'FROM sales.orders o',
          'JOIN crm.customers c ON o.customer_id = c.customer_id',
          'JOIN sales.sales_regions r ON c.region_code = r.region_code',
          'GROUP BY r.region_name',
          'ORDER BY revenue DESC',
        ].join('\n'),
      },
    ],
    valueIndexFields: [
      { dataset: 'sales_regions', field: 'region_name' },
      { dataset: 'shipments_legacy', field: 'carrier' },
    ],
  };
}

/** A fresh input every call; `vary` changes it before it is returned. */
export function doctorFixture(vary?: (input: DependencyInput) => void): DependencyInput {
  const input = baseInput();
  vary?.(input);
  return input;
}

/** A stored dataset may declare metrics of its own, which `OSIDataset` does not type. */
export type FixtureDataset = OSIDataset & { metrics?: OSIMetric[] };

/** The dataset of an input, to add or change fields; throws on an unknown name. */
export function datasetIn(input: DependencyInput, name: string): FixtureDataset {
  const found: FixtureDataset | undefined = input.model.semantic_model[0].datasets.find((d) => d.name === name);
  if (!found) throw new Error(`No dataset ${name} in the fixture`);
  return found;
}

/** Replace the verified queries with these statements (ids `q1`, `q2`, ...). */
export function withQueries(input: DependencyInput, ...statements: string[]): void {
  input.verifiedQueries = statements.map((sql, i) => ({ id: `q${i + 1}`, sql, status: 'active' }));
}
