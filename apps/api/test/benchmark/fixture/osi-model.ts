/**
 * Hand-written OSI semantic model for the benchmark fixture warehouse.
 *
 * Relationship direction follows the OSI rule used by the product: `from` is
 * the many (foreign key) side, `to` is the one (primary key) side.
 */
import type {
  OSISemanticModel,
  OSIDataset,
  OSIField,
  OSIMetric,
  OSIRelationship,
} from '../../../src/semantic-models/agent/osi/types';
import { FIXTURE_SCHEMA } from './data';

const field = (
  name: string,
  description: string,
  synonyms: string[] = [],
  opts: { isTime?: boolean; label?: string; instructions?: string } = {},
): OSIField => ({
  name,
  label: opts.label ?? name.replace(/_/g, ' '),
  description,
  expression: { dialects: [{ dialect: 'ANSI_SQL', expression: name }] },
  ...(opts.isTime ? { dimension: { is_time: true } } : {}),
  ai_context: {
    synonyms,
    ...(opts.instructions ? { instructions: opts.instructions } : {}),
  },
});

const dataset = (
  name: string,
  description: string,
  primaryKey: string[],
  fields: OSIField[],
  synonyms: string[] = [],
  uniqueKeys?: string[][],
): OSIDataset => ({
  name,
  source: `${FIXTURE_SCHEMA}.${name}`,
  label: name.replace(/_/g, ' '),
  description,
  primary_key: primaryKey,
  ...(uniqueKeys ? { unique_keys: uniqueKeys } : {}),
  fields,
  ai_context: { synonyms },
});

const rel = (
  name: string,
  from: string,
  to: string,
  fromColumn: string,
  toColumn: string,
  note?: string,
): OSIRelationship => ({
  name,
  from,
  to,
  from_columns: [fromColumn],
  to_columns: [toColumn],
  ...(note ? { ai_context: note } : {}),
});

const metric = (name: string, expression: string, description: string, synonyms: string[]): OSIMetric => ({
  name,
  expression: { dialects: [{ dialect: 'ANSI_SQL', expression }] },
  description,
  ai_context: { synonyms },
});

const datasets: OSIDataset[] = [
  dataset('regions', 'Sales regions that group states.', ['region_id'], [
    field('region_id', 'Region identifier.'),
    field('region_name', 'Region name: West, East, Central or South.', ['area']),
  ]),
  dataset('states', 'US states with their region. state_code is the two-letter code used by customers and stores.', ['state_code'], [
    field('state_code', 'Two-letter state code, for example CA.', ['state abbreviation']),
    field('state_name', 'Full state name, for example California.', ['state']),
    field('region_id', 'Region the state belongs to.'),
  ]),
  dataset('categories', 'Product categories.', ['category_id'], [
    field('category_id', 'Category identifier.'),
    field('category_name', 'Category name, for example Home & Kitchen.', ['department', 'product group']),
  ]),
  dataset('products', 'Products sold by the stores.', ['product_id'], [
    field('product_id', 'Product identifier.'),
    field('product_name', 'Product name.', ['item', 'sku name']),
    field('category_id', 'Category of the product.'),
    field('unit_price', 'Current list price of one unit.', ['list price', 'price']),
    field('unit_cost', 'Cost to the company of one unit.', ['cost']),
    field('is_active', 'True while the product is sold; false when discontinued.', ['discontinued', 'active']),
  ], ['items', 'merchandise']),
  dataset('promotions', 'Marketing promotions with a discount and a date window.', ['promotion_id'], [
    field('promotion_id', 'Promotion identifier.'),
    field('promotion_name', 'Promotion name, for example Summer Sale.', ['campaign', 'sale']),
    field('promo_code', 'Code customers enter at checkout to get the promotion.', ['promotion code', 'coupon code']),
    field('discount_pct', 'Advertised discount in percent.'),
    field('start_date', 'First day of the promotion.', [], { isTime: true }),
    field('end_date', 'Last day of the promotion.', [], { isTime: true }),
  ], ['campaigns'], [['promo_code']]),
  dataset('product_promotions', 'Bridge table: which products are part of which promotion (many to many).', ['product_id', 'promotion_id'], [
    field('product_id', 'Product in the promotion.'),
    field('promotion_id', 'Promotion the product is part of.'),
  ]),
  dataset('dim_date', 'Calendar dimension, one row per day. Orders reference it twice: by order date and by ship date.', ['date_key'], [
    field('date_key', 'The calendar day.', ['date'], { isTime: true }),
    field('calendar_year', 'Four-digit year.', ['year']),
    field('calendar_quarter', 'Quarter of the year, 1 to 4.', ['quarter']),
    field('month_number', 'Month of the year, 1 to 12.', ['month']),
    field('month_name', 'Month name, for example March.'),
    field('day_name', 'Day of week name, for example Monday.', ['weekday']),
    field('is_weekend', 'True for Saturday and Sunday.', ['weekend']),
  ], ['calendar', 'dates']),
  dataset('stores', 'Retail stores. manager_id is the employee who manages the store.', ['store_id'], [
    field('store_id', 'Store identifier.'),
    field('store_name', 'Store name.', ['shop', 'location']),
    field('state_code', 'State where the store is located.'),
    field('opened_date', 'Date the store opened.', [], { isTime: true }),
    field('manager_id', 'Employee who manages this store (employees.employee_id).', ['store manager']),
  ], ['shops', 'locations']),
  dataset('employees', 'Store employees. store_id is the store where the employee works.', ['employee_id'], [
    field('employee_id', 'Employee identifier.'),
    field('employee_name', 'Full name of the employee.', ['staff member', 'associate']),
    field('store_id', 'Store where the employee works.', ['works at']),
    field('job_title', 'Job title: Store Manager, Sales Associate or Cashier.', ['role', 'position']),
    field('hire_date', 'Date the employee was hired.', [], { isTime: true }),
  ], ['staff']),
  dataset('customers', 'Customers who place orders.', ['customer_id'], [
    field('customer_id', 'Customer identifier.'),
    field('customer_name', 'Full name of the customer.', ['client', 'buyer']),
    field('email', 'Email address.'),
    field('state_code', 'Two-letter code of the customer\'s state (for example CA, NY). Join states for the full name.', ['state']),
    field('city', 'City of the customer.'),
    field('postal_code', 'Postal (ZIP) code of the customer.', ['zip code', 'zip']),
    field('segment', 'Customer segment: Consumer, Corporate or Home Office.', ['customer type']),
    field('signup_date', 'Date the customer registered.', ['joined'], { isTime: true }),
  ], ['clients', 'buyers']),
  dataset('orders', 'One row per customer order (header). Has two date relationships to dim_date: order_date and ship_date. Cancelled orders have no ship date.', ['order_id'], [
    field('order_id', 'Order identifier.'),
    field('customer_id', 'Customer who placed the order.'),
    field('store_id', 'Store that sold the order.'),
    field('employee_id', 'Employee who handled the order.', ['sold by']),
    field('order_date', 'Date the order was placed.', ['purchase date', 'ordered on'], { isTime: true }),
    field('ship_date', 'Date the order was shipped; null for cancelled orders.', ['shipped on', 'delivery date'], { isTime: true }),
    field('status', 'Order status: Completed, Shipped or Cancelled.', ['state of order']),
    field('shipping_cost', 'Shipping charge for the whole order (one value per order, not per line).', ['freight', 'delivery fee'], {
      instructions: 'Order-level amount. Do not sum it after joining to order_items without de-duplicating orders.',
    }),
  ], ['sales orders', 'purchases']),
  dataset('order_items', 'Fact table: one row per product line in an order. line_total is quantity x unit_price after discount.', ['order_item_id'], [
    field('order_item_id', 'Order line identifier.'),
    field('order_id', 'Order the line belongs to.'),
    field('product_id', 'Product sold on the line.'),
    field('quantity', 'Units sold on the line.', ['units', 'qty']),
    field('unit_price', 'Price per unit at the time of sale.'),
    field('discount_pct', 'Discount applied to the line, in percent.'),
    field('line_total', 'Line amount after discount.', ['sales amount', 'line amount']),
  ], ['order lines', 'sales', 'line items']),
  dataset('inventory', 'Fact table: stock on hand per product and store at two snapshot dates.', ['inventory_id'], [
    field('inventory_id', 'Inventory row identifier.'),
    field('product_id', 'Product in stock.'),
    field('store_id', 'Store holding the stock.'),
    field('snapshot_date', 'Date of the stock count (2024-06-30 or 2024-12-31).', ['as of'], { isTime: true }),
    field('units_on_hand', 'Units in stock at the snapshot date.', ['stock', 'on hand']),
  ], ['stock', 'stock levels']),
];

const relationships: OSIRelationship[] = [
  rel('states_to_regions', 'states', 'regions', 'region_id', 'region_id'),
  rel('products_to_categories', 'products', 'categories', 'category_id', 'category_id'),
  rel('product_promotions_to_products', 'product_promotions', 'products', 'product_id', 'product_id'),
  rel('product_promotions_to_promotions', 'product_promotions', 'promotions', 'promotion_id', 'promotion_id'),
  rel('stores_to_states', 'stores', 'states', 'state_code', 'state_code'),
  rel('stores_to_manager', 'stores', 'employees', 'manager_id', 'employee_id', 'The employee who manages the store.'),
  rel('employees_to_stores', 'employees', 'stores', 'store_id', 'store_id', 'The store where the employee works.'),
  rel('customers_to_states', 'customers', 'states', 'state_code', 'state_code'),
  rel('orders_to_customers', 'orders', 'customers', 'customer_id', 'customer_id'),
  rel('orders_to_stores', 'orders', 'stores', 'store_id', 'store_id'),
  rel('orders_to_employees', 'orders', 'employees', 'employee_id', 'employee_id'),
  rel('orders_to_order_date', 'orders', 'dim_date', 'order_date', 'date_key', 'Joins the order date to the calendar.'),
  rel('orders_to_ship_date', 'orders', 'dim_date', 'ship_date', 'date_key', 'Joins the ship date to the calendar. Null for cancelled orders.'),
  rel('order_items_to_orders', 'order_items', 'orders', 'order_id', 'order_id'),
  rel('order_items_to_products', 'order_items', 'products', 'product_id', 'product_id'),
  rel('inventory_to_products', 'inventory', 'products', 'product_id', 'product_id'),
  rel('inventory_to_stores', 'inventory', 'stores', 'store_id', 'store_id'),
  rel('inventory_to_snapshot_date', 'inventory', 'dim_date', 'snapshot_date', 'date_key'),
];

const NOT_CANCELLED = "orders.status <> 'Cancelled'";

const metrics: OSIMetric[] = [
  metric(
    'gross_revenue',
    'SUM(order_items.line_total)',
    'Gross revenue: sum of all order line totals, including cancelled orders.',
    ['total sales', 'gross sales', 'revenue'],
  ),
  metric(
    'net_revenue',
    `SUM(CASE WHEN ${NOT_CANCELLED} THEN order_items.line_total ELSE 0 END)`,
    'Net revenue: sum of order line totals for orders that are not cancelled.',
    ['net sales'],
  ),
  metric(
    'order_count',
    'COUNT(DISTINCT orders.order_id)',
    'Number of orders, all statuses.',
    ['number of orders', 'orders placed'],
  ),
  metric(
    'units_sold',
    'SUM(order_items.quantity)',
    'Units sold: sum of line quantities, all orders.',
    ['quantity sold', 'items sold'],
  ),
  metric(
    'average_order_value',
    `SUM(CASE WHEN ${NOT_CANCELLED} THEN order_items.line_total ELSE 0 END) / COUNT(DISTINCT CASE WHEN ${NOT_CANCELLED} THEN orders.order_id END)`,
    'Average order value: net revenue divided by the number of non-cancelled orders.',
    ['AOV', 'average basket', 'average order size'],
  ),
  metric(
    'gross_margin',
    `SUM(CASE WHEN ${NOT_CANCELLED} THEN order_items.line_total - order_items.quantity * products.unit_cost ELSE 0 END)`,
    'Gross margin: net revenue minus product cost (quantity x unit_cost) for non-cancelled orders.',
    ['profit', 'margin'],
  ),
  metric(
    'units_on_hand',
    'SUM(inventory.units_on_hand)',
    'Stock units on hand. Always filter to one snapshot_date; summing across snapshots double counts.',
    ['stock level', 'inventory units'],
  ),
];

export function buildOsiModel(): OSISemanticModel {
  return {
    semantic_model: [
      {
        name: 'knecta_benchmark_retail',
        description:
          'Invented retail business used to benchmark the Data Agent: stores, customers, orders, products, promotions and stock.',
        ai_context: {
          instructions:
            'Revenue questions use order_items.line_total. "Net" revenue excludes cancelled orders; "gross" revenue includes them.',
          synonyms: ['retail', 'sales', 'shop'],
        },
        datasets,
        relationships,
        metrics,
      },
    ],
  };
}

/** Stable hash input: used to detect that the stored model matches this file. */
export function osiModelFingerprint(): string {
  const text = JSON.stringify(buildOsiModel());
  let h = 5381;
  for (let i = 0; i < text.length; i++) h = ((h << 5) + h + text.charCodeAt(i)) | 0;
  return (h >>> 0).toString(16);
}
