// The tables, one PostgreSQL schema for each domain, in the order they are loaded:
// a table comes after the ones it refers to.

const money = 'numeric(14,2)';
/** A column: name, type, then a comment and `ref: 'schema.table'` (its first column). NOT NULL unless `null`. */
const col = (name, type, extra = {}) => ({ name, type, ...extra });
const id = (name) => col(name, 'integer');
const to = (name, ref, extra) => col(name, 'integer', { ref, ...extra });
const text = (name, extra) => col(name, 'text', extra);
const date = (name, extra) => col(name, 'date', extra);
const at = (name, extra) => col(name, 'timestamptz', extra);
const whole = (name, extra) => col(name, 'integer', extra);
const usd = (name, extra) => col(name, money, extra);
const bool = (name, extra) => col(name, 'boolean', extra);
const NULL = { null: true };
const table = (name, comment, columns, key = [columns[0].name]) => ({ name, comment, columns, key });

export const TABLES = [
  table('core.regions', 'Sales regions of the company.', [id('region_id'), text('region_name'), text('country'), col('sales_tax_rate', 'numeric(6,4)')]),
  table('core.stores', 'Physical stores. Online sales have no store.', [
    id('store_id'), text('store_name'), text('city'), to('region_id', 'core.regions'), text('store_format', { comment: 'flagship, standard or compact' }),
    whole('area_sqm'), date('opened_on'), date('closed_on', { null: true, comment: 'Empty while the store is open' }),
  ]),
  table('core.calendar', 'One row for each day, to the end of the current year. The fiscal year starts on February 1.', [
    date('calendar_date'), text('weekday_name'), bool('is_weekend'), date('month_start'), whole('calendar_year'), whole('calendar_quarter'), whole('calendar_month'),
    whole('fiscal_year', { comment: 'Fiscal year 2026 runs from February 2026 to January 2027' }), whole('fiscal_month', { comment: '1 is February' }),
  ]),

  table('hr.departments', 'Departments of the company.', [id('department_id'), text('department_name')]),
  table('hr.jobs', 'Job titles.', [id('job_id'), text('job_title'), to('department_id', 'hr.departments')]),
  table('hr.employees', 'Everyone who works or worked at the company.', [
    id('employee_id'), text('first_name'), text('last_name'), text('work_email'), to('job_id', 'hr.jobs'),
    to('store_id', 'core.stores', { null: true, comment: 'Empty for people who do not work in a store' }), to('manager_id', 'hr.employees', { null: true, comment: 'The manager at the time of hiring' }),
    date('hired_on'), date('terminated_on', { null: true, comment: 'Empty while employed' }), text('termination_reason', { null: true, comment: 'resigned, dismissed or store_closed' }),
  ]),
  table('hr.salary_history', 'Yearly salary of an employee from a date on. The current one is the latest.', [
    to('employee_id', 'hr.employees'), date('effective_on'), usd('yearly_salary'), text('change_reason', { comment: 'hired or annual_review' }),
  ], ['employee_id', 'effective_on']),
  table('hr.payroll', 'Gross pay of each employee for each closed month.', [
    to('employee_id', 'hr.employees'), date('pay_month', { comment: 'First day of the month' }), whole('days_employed'), usd('gross_pay'),
  ], ['employee_id', 'pay_month']),
  table('hr.absences', 'Absences that have ended.', [id('absence_id'), to('employee_id', 'hr.employees'), date('started_on'), whole('days_absent'), text('absence_reason', { comment: 'vacation, illness, family or training' })]),

  table('product.categories', 'Product categories, each in one department.', [id('category_id'), text('category_name'), text('merchandise_department')]),
  table('product.brands', 'Own and partner brands.', [id('brand_id'), text('brand_name')]),
  table('supply.suppliers', 'Companies that make the products.', [
    id('supplier_id'), text('supplier_name'), text('country'), text('currency_code'), whole('agreed_lead_time_days', { comment: 'Days from order to receipt in the contract' }),
  ]),
  table('product.products', 'Products, also the discontinued ones.', [
    id('product_id'), text('sku'), text('product_name'), to('category_id', 'product.categories'), to('brand_id', 'product.brands'), to('supplier_id', 'supply.suppliers'),
    text('colour'), usd('standard_cost', { comment: 'What one unit costs the company, in US dollars; it does not change' }), date('introduced_on'), date('discontinued_on', NULL),
  ]),
  table('product.price_history', 'List price of a product between two dates, before tax and discounts.', [
    to('product_id', 'product.products'), date('valid_from'), date('valid_to', { null: true, comment: 'Last day of this price; empty for the current one' }), usd('list_price'),
  ], ['product_id', 'valid_from']),

  table('crm.customers', 'People with a customer account.', [
    id('customer_id'), text('first_name'), text('last_name'), text('email'), text('phone'), to('region_id', 'core.regions'), whole('birth_year'),
    date('signed_up_on'), text('signup_channel', { comment: 'store, web or mobile_app' }), text('loyalty_tier', { comment: 'bronze, silver or gold' }), bool('marketing_opt_in'),
  ]),

  table('marketing.channels', 'How people reach the online shop.', [id('channel_id'), text('channel_name'), bool('is_paid')]),
  table('marketing.campaigns', 'One campaign for each paid channel and quarter.', [
    id('campaign_id'), text('campaign_name'), to('channel_id', 'marketing.channels'), date('started_on'), date('planned_end_on', { comment: 'Can be in the future' }),
  ]),
  table('marketing.campaign_daily', 'Spend and response of a campaign on each closed day. Its orders are in sales.orders.', [
    to('campaign_id', 'marketing.campaigns'), date('activity_date'), usd('spend_amount'), whole('impressions'), whole('clicks'),
  ], ['campaign_id', 'activity_date']),
  table('marketing.web_traffic_daily', 'Visits to the online shop by channel on each closed day.', [
    date('traffic_date'), to('channel_id', 'marketing.channels'), whole('sessions'), whole('product_views'), whole('carts_created'),
  ], ['traffic_date', 'channel_id']),

  table('sales.promotions', 'Discount periods.', [
    id('promotion_id'), text('promotion_name'), date('started_on'), date('planned_end_on', { comment: 'Can be in the future' }), col('discount_rate', 'numeric(4,2)'),
  ]),
  table('sales.orders', 'Orders of the stores and of the online shop. Amounts are in US dollars.', [
    id('order_id'), date('order_date', { comment: 'Day of the order, in UTC' }), at('ordered_at'), text('sales_channel', { comment: 'store, web or mobile_app' }),
    to('store_id', 'core.stores', { null: true, comment: 'Empty for online orders' }), to('region_id', 'core.regions', { comment: 'Region of the store, or of the customer for online orders' }),
    to('customer_id', 'crm.customers', { null: true, comment: 'Empty when a store customer has no account' }), to('employee_id', 'hr.employees', { null: true, comment: 'Sales associate; empty for online orders' }),
    to('campaign_id', 'marketing.campaigns', { null: true, comment: 'Paid campaign that brought the order' }),
    text('order_status', { comment: 'completed (store), processing, shipped, delivered or cancelled. A cancelled order is not a sale' }),
    usd('merchandise_amount', { comment: 'Sum of the net amounts of the lines: after discounts, before tax and shipping' }), usd('shipping_amount'), usd('tax_amount'),
    usd('total_amount', { comment: 'What the customer pays: merchandise, shipping and tax' }),
  ]),
  table('sales.order_lines', 'Products of an order.', [
    id('order_line_id'), to('order_id', 'sales.orders'), to('product_id', 'product.products'), to('promotion_id', 'sales.promotions', NULL), whole('quantity'),
    usd('unit_price', { comment: 'List price on the day' }), usd('discount_amount', { comment: 'For the whole line' }), usd('net_amount', { comment: 'quantity * unit_price - discount_amount' }),
    usd('tax_amount'), usd('unit_cost', { comment: 'Standard cost of one unit' }),
  ]),
  table('sales.payments', 'Payments of orders. An order can have two.', [
    id('payment_id'), to('order_id', 'sales.orders'), text('payment_method', { comment: 'card, cash, wallet or gift_card' }), text('payment_status', { comment: 'captured, or voided when the order was cancelled' }), at('paid_at'), usd('payment_amount'),
  ]),
  table('sales.returns', 'Order lines that were returned and refunded. Returned units are not sold again.', [
    id('return_id'), to('order_line_id', 'sales.order_lines'), date('returned_on'), whole('quantity_returned'), text('return_reason', { comment: 'defective, not_as_described, changed_mind, damaged_in_transit or late_delivery' }),
    usd('refund_net_amount', { comment: 'Refund without tax' }), usd('refund_tax_amount'),
  ]),

  table('crm.product_reviews', 'Reviews by customers who bought the product.', [
    id('review_id'), to('order_line_id', 'sales.order_lines'), to('product_id', 'product.products'), to('customer_id', 'crm.customers'), date('reviewed_on'), whole('rating', { comment: '1 (worst) to 5 (best)' }),
  ]),

  table('supply.warehouses', 'Warehouses. They serve the stores and the online orders of their regions.', [id('warehouse_id'), text('warehouse_name'), text('city'), date('opened_on')]),
  table('supply.warehouse_regions', 'Which warehouse serves a region.', [to('region_id', 'core.regions'), to('warehouse_id', 'supply.warehouses')]),
  table('supply.purchase_orders', 'Orders of the company to its suppliers.', [
    id('purchase_order_id'), to('supplier_id', 'supply.suppliers'), to('warehouse_id', 'supply.warehouses'), date('ordered_on'), date('expected_on', { comment: 'Agreed date; can be in the future' }),
    date('received_on', { null: true, comment: 'Empty until it arrives' }), text('purchase_status', { comment: 'open or received' }), text('currency_code'),
    col('usd_exchange_rate', 'numeric(14,6)', { comment: 'Units of the currency for one US dollar on the order day' }),
  ]),
  table('supply.purchase_order_lines', 'Products of a purchase order.', [
    id('purchase_order_line_id'), to('purchase_order_id', 'supply.purchase_orders'), to('product_id', 'product.products'), whole('quantity_ordered'),
    col('unit_cost_currency', 'numeric(16,2)', { comment: 'In the currency of the purchase order' }), usd('unit_cost_usd'),
  ]),
  table('supply.inventory_snapshots', 'Units on hand at the end of every Sunday and of every last day of a month. Never add up two dates.', [
    date('snapshot_date'), to('warehouse_id', 'supply.warehouses'), to('product_id', 'product.products'), whole('units_on_hand'), whole('units_on_order'),
  ], ['snapshot_date', 'warehouse_id', 'product_id']),
  table('supply.carriers', 'Companies that deliver the online orders.', [id('carrier_id'), text('carrier_name')]),
  table('supply.shipments', 'Parcels of the online orders, one for each order.', [
    id('shipment_id'), to('order_id', 'sales.orders'), to('carrier_id', 'supply.carriers'), to('warehouse_id', 'supply.warehouses'), at('shipped_at'), date('promised_on', { comment: 'Delivery date promised to the customer' }),
    at('delivered_at', { null: true, comment: 'Empty until it is delivered' }), usd('freight_cost'),
  ]),

  table('service.tickets', 'Questions and complaints of customers.', [
    id('ticket_id'), to('customer_id', 'crm.customers'), to('order_id', 'sales.orders', { null: true, comment: 'Empty when it is not about an order' }), to('agent_employee_id', 'hr.employees', NULL),
    at('opened_at'), at('first_response_at', NULL), at('resolved_at', { null: true, comment: 'Empty while the ticket is open' }), text('contact_channel', { comment: 'phone, email or chat' }),
    text('topic', { comment: 'delivery, product, return, billing, loyalty or store' }), text('priority', { comment: 'low, normal or high' }),
  ]),
  table('service.satisfaction_surveys', 'Answers after a ticket was resolved.', [to('ticket_id', 'service.tickets'), at('answered_at'), whole('satisfaction_score', { comment: '1 (very unhappy) to 5 (very happy)' })]),

  table('finance.exchange_rates', 'Rate of each day.', [date('rate_date'), text('currency_code'), col('units_per_usd', 'numeric(14,6)')], ['rate_date', 'currency_code']),
  table('finance.accounts', 'Chart of accounts.', [id('account_number'), text('account_name'), text('account_type', { comment: 'asset, liability, equity, revenue, contra_revenue or expense' })]),
  table('finance.journal_entries', 'Ledger entries, posted at the end of each closed month.', [
    id('journal_entry_id'), date('posted_on'), text('entry_type', { comment: 'opening, sales, returns, cost_of_sales, purchases, payroll, rent, marketing, freight, supplier_payments or sales_tax' }), text('description'),
  ]),
  table('finance.journal_lines', 'Lines of an entry. Its debits equal its credits.', [
    id('journal_line_id'), to('journal_entry_id', 'finance.journal_entries'), to('account_number', 'finance.accounts'),
    to('store_id', 'core.stores', { null: true, comment: 'Empty for the online shop and for costs of the whole company' }), usd('debit_amount'), usd('credit_amount'),
  ]),
  table('finance.budgets', 'Budget of the whole calendar year by month, set on January 1.', [
    id('budget_id'), date('budget_month', { comment: 'First day of the month' }), to('account_number', 'finance.accounts'), to('store_id', 'core.stores', { null: true, comment: 'Empty for the online shop and for costs of the whole company' }), usd('budget_amount'),
  ]),
];

/** Read by the scripts of the kit only: the login of Knecta has no right to it. */
export const META = 'sample_meta';
export const META_TABLES = [
  table('sample_meta.data_info', 'One row: what these data are.', [
    text('kit'), whole('kit_version'), text('seed'), col('scale', 'numeric(6,2)'), text('domains'), date('history_start'), at('as_of'),
  ]),
  table('sample_meta.events', 'Answer key: what went wrong, when, and where it shows.', [
    text('code'), date('started_on'), date('planned_end_on'), text('subject'), whole('subject_id'), whole('region_id', NULL), text('cause'), text('effects'),
  ], ['code', 'started_on']),
];

export const DOMAINS = [...new Set(TABLES.map((t) => t.name.split('.')[0]))];
