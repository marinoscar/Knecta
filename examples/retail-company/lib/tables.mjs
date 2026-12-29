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

const SHOP_OR_WEB = { null: true, comment: 'Empty for the online shop and for the whole company' };

export const TABLES = [
  table('core.regions', 'Sales regions in the United States.', [id('region_id'), text('region_name'), col('sales_tax_rate', 'numeric(6,4)')]),
  table('core.shops', 'Coffee shops. The online shop is not one of them.', [
    id('shop_id'), text('shop_name'), text('city'), text('state_code'), to('region_id', 'core.regions'), text('time_zone'), text('shop_format', { comment: 'flagship, standard or kiosk' }),
    whole('seats'), date('opened_on'), date('closed_on', { null: true, comment: 'Empty while the shop is open' }),
  ]),
  table('core.calendar', 'One row for each day, to the end of the current year. The fiscal year is the coffee year: it starts on October 1.', [
    date('calendar_date'), text('weekday_name'), bool('is_weekend'), date('month_start'), whole('calendar_year'), whole('calendar_quarter'), whole('calendar_month'),
    whole('fiscal_year', { comment: 'Fiscal year 2026 runs from October 2025 to September 2026' }), whole('fiscal_month', { comment: '1 is October' }),
  ]),

  table('hr.departments', 'Departments of the company.', [id('department_id'), text('department_name')]),
  table('hr.jobs', 'Job titles.', [id('job_id'), text('job_title'), to('department_id', 'hr.departments')]),
  table('hr.employees', 'Everyone who works or worked at the company.', [
    id('employee_id'), text('first_name'), text('last_name'), text('work_email'), to('job_id', 'hr.jobs'),
    to('shop_id', 'core.shops', { null: true, comment: 'Empty for people who do not work in a shop' }), text('work_location', { comment: 'Name of the shop, roastery or office' }),
    to('manager_id', 'hr.employees', { null: true, comment: 'The manager at the time of hiring' }),
    date('hired_on'), date('terminated_on', { null: true, comment: 'Empty while employed' }), text('termination_reason', { null: true, comment: 'resigned, dismissed or shop_closed' }),
  ]),
  table('hr.salary_history', 'Yearly salary of an employee from a date on. The current one is the latest.', [
    to('employee_id', 'hr.employees'), date('effective_on'), usd('yearly_salary'), text('change_reason', { comment: 'hired or annual_review' }),
  ], ['employee_id', 'effective_on']),
  table('hr.payroll', 'Gross pay of each employee for each closed month.', [
    to('employee_id', 'hr.employees'), date('pay_month', { comment: 'First day of the month' }), whole('days_employed'), usd('gross_pay'),
  ], ['employee_id', 'pay_month']),
  table('hr.absences', 'Absences that have ended.', [id('absence_id'), to('employee_id', 'hr.employees'), date('started_on'), whole('days_absent'), text('absence_reason', { comment: 'vacation, illness, family or training' })]),

  table('product.categories', 'Product categories, each in one group.', [id('category_id'), text('category_name'), text('category_group', { comment: 'Beverages, Food, Coffee at Home or Merchandise' })]),
  table('product.products', 'What the company sells, in the shops, online or both.', [
    id('product_id'), text('sku'), text('product_name'), to('category_id', 'product.categories'), text('product_size', { null: true, comment: 'small, medium or large for drinks; 340 g or 1 kg for coffee' }),
    col('standard_cost', 'numeric(12,4)', { comment: 'Cost of the recipe of one unit, in US dollars; it does not change' }), bool('sold_in_shops'), bool('sold_online'), date('introduced_on'),
  ]),
  table('product.price_history', 'List price of a product between two dates, before tax and discounts. It is the same in all shops and online.', [
    to('product_id', 'product.products'), date('valid_from'), date('valid_to', { null: true, comment: 'Last day of this price; empty for the current one' }), usd('list_price'),
  ], ['product_id', 'valid_from']),

  table('crm.customers', 'People with an account. It is used in the shops, in the app and online.', [
    id('customer_id'), text('first_name'), text('last_name'), text('email'), text('phone'), to('region_id', 'core.regions'), text('state_code'),
    to('home_shop_id', 'core.shops', { null: true, comment: 'Shop where the person usually goes; empty for people who only buy online' }), whole('birth_year'), date('signed_up_on'),
    text('signup_channel', { comment: 'shop, web or mobile_app' }), bool('marketing_opt_in'), date('loyalty_joined_on', { null: true, comment: 'Start in the loyalty program; empty for people who are not members' }),
    text('current_tier', { null: true, comment: 'Loyalty tier now: sprout, bloom or harvest; empty for people who are not members' }),
  ]),
  table('crm.tier_history', 'Loyalty tier of a member from a date on. Tiers are set every January 1 from the spending of the year before.', [
    to('customer_id', 'crm.customers'), date('effective_on'), text('tier', { comment: 'sprout, bloom (from $200 a year) or harvest (from $600 a year)' }),
  ], ['customer_id', 'effective_on']),

  table('marketing.channels', 'How people reach the online shop.', [id('channel_id'), text('channel_name'), bool('is_paid')]),
  table('marketing.campaigns', 'One campaign for each paid channel and quarter.', [
    id('campaign_id'), text('campaign_name'), to('channel_id', 'marketing.channels'), date('started_on'), date('planned_end_on', { comment: 'Can be in the future' }),
  ]),
  table('marketing.campaign_daily', 'Spend and response of a campaign on each closed day. Its orders are in web.orders.', [
    to('campaign_id', 'marketing.campaigns'), date('activity_date'), usd('spend_amount'), whole('impressions'), whole('clicks'),
  ], ['campaign_id', 'activity_date']),
  table('marketing.promotions', 'Discount periods, in the shops and online.', [
    id('promotion_id'), text('promotion_name'), date('started_on'), date('planned_end_on', { comment: 'Can be in the future' }), col('discount_rate', 'numeric(4,2)'),
  ]),

  table('supply.roasteries', 'Roasteries. Each one also is the warehouse of its regions: of their shops and their online orders.', [id('roastery_id'), text('roastery_name'), text('city'), text('state_code'), date('opened_on')]),
  table('supply.roastery_regions', 'Which roastery serves a region.', [to('region_id', 'core.regions'), to('roastery_id', 'supply.roasteries')]),
  table('supply.origins', 'Coffee regions of Costa Rica.', [id('origin_id'), text('origin_name')]),
  table('supply.farms', 'Farms, micromills and cooperatives in Costa Rica that sell green coffee to the company.', [
    id('farm_id'), text('farm_name'), to('origin_id', 'supply.origins'), whole('altitude_m'), whole('hectares'), text('process', { comment: 'washed, honey or natural' }), whole('partner_since_year'),
  ]),
  table('supply.items', 'What is bought, roasted and kept in stock. Products are made of items: see supply.recipes.', [
    id('item_id'), text('item_name'), text('item_type', { comment: 'green_coffee, roasted_coffee, dairy, dairy_alternative, packaging, pantry, food or merchandise' }), text('unit', { comment: 'g, ml or each' }),
    col('standard_cost', 'numeric(12,4)', { comment: 'Cost of one unit (one gram, millilitre or piece) in US dollars; it does not change' }),
    to('origin_id', 'supply.origins', { null: true, comment: 'For coffee' }), text('roast_level', { null: true, comment: 'For roasted coffee: light, medium, medium_dark or dark' }),
  ]),
  table('supply.recipes', 'Items that one unit of a product uses.', [to('product_id', 'product.products'), to('item_id', 'supply.items'), whole('quantity', { comment: 'In the unit of the item' })], ['product_id', 'item_id']),
  table('supply.green_shipments', 'Containers of green coffee from Costa Rica to a roastery.', [
    id('green_shipment_id'), to('origin_id', 'supply.origins'), to('roastery_id', 'supply.roasteries'), text('arrival_port'), date('contracted_on'), date('departed_on', { null: true, comment: 'Empty until the ship leaves Limon' }),
    date('expected_on', { comment: 'Planned arrival at the roastery; can be in the future' }), date('received_on', { null: true, comment: 'Empty until it is at the roastery' }), usd('ocean_freight_cost'),
  ]),
  table('supply.green_lots', 'Lots of green coffee, each from one farm.', [
    id('green_lot_id'), text('lot_code'), to('green_shipment_id', 'supply.green_shipments'), to('farm_id', 'supply.farms'), to('item_id', 'supply.items'), whole('harvest_year'),
    col('quantity_kg', 'numeric(12,3)'), usd('price_per_kg', { comment: 'What the farm is paid, in US dollars. The standard cost of the item can differ' }), col('cupping_score', 'numeric(5,2)', { comment: 'Quality from 0 to 100; specialty coffee has 80 or more' }),
  ]),
  table('supply.roast_batches', 'Roasting of a part of a lot.', [
    id('roast_batch_id'), to('roastery_id', 'supply.roasteries'), to('item_id', 'supply.items', { comment: 'The roasted coffee' }), to('green_lot_id', 'supply.green_lots', { null: true, comment: 'Empty for coffee that was in stock at the start of the history' }),
    date('roasted_on'), col('green_kg', 'numeric(12,3)'), col('roasted_kg', 'numeric(12,3)', { comment: 'Coffee loses about 15% of its weight in the roaster' }), col('cupping_score', 'numeric(5,2)'),
  ]),
  table('supply.inventory_snapshots', 'Stock of each roastery at the end of every Sunday and of every last day of a month. Never add up two dates.', [
    date('snapshot_date'), to('roastery_id', 'supply.roasteries'), to('item_id', 'supply.items'), col('quantity_on_hand', 'bigint', { comment: 'In the unit of the item' }), col('quantity_on_order', 'bigint'),
  ], ['snapshot_date', 'roastery_id', 'item_id']),

  table('pos.sales', 'Tickets of the coffee shops. Amounts are in US dollars.', [
    id('sale_id'), to('shop_id', 'core.shops'), date('business_date', { comment: 'Date in the shop' }), whole('business_hour', { comment: 'Hour in the shop, 6 to 19' }), at('sold_at'),
    text('order_mode', { comment: 'counter, order_ahead (in the app) or delivery' }), to('customer_id', 'crm.customers', { null: true, comment: 'Empty when the buyer did not show an account' }), to('employee_id', 'hr.employees', { null: true, comment: 'Who took the order' }),
    text('payment_method', { comment: 'card, cash, wallet or gift_card' }), whole('wait_seconds', { comment: 'From paying to getting the order' }), usd('net_amount', { comment: 'Sum of the net amounts of the lines: after discounts and rewards, before tax' }), usd('tax_amount'), usd('total_amount'),
  ]),
  table('pos.sale_lines', 'Products of a ticket.', [
    id('sale_line_id'), to('sale_id', 'pos.sales'), to('product_id', 'product.products'), to('promotion_id', 'marketing.promotions', NULL), whole('quantity'), usd('unit_price', { comment: 'List price on the day' }),
    usd('discount_amount', { comment: 'Promotion, for the whole line' }), usd('reward_amount', { comment: 'Paid with loyalty points' }), usd('net_amount', { comment: 'quantity * unit_price - discount_amount - reward_amount' }), col('unit_cost', 'numeric(12,4)', { comment: 'Standard cost of one unit' }),
  ]),

  table('web.subscriptions', 'Coffee that is sent again every two or four weeks, with 10% discount.', [
    id('subscription_id'), to('customer_id', 'crm.customers'), to('product_id', 'product.products'), whole('quantity'), whole('interval_days', { comment: '14 or 28' }), date('started_on'),
    date('cancelled_on', { null: true, comment: 'Empty while it is active' }), text('cancel_reason', { null: true, comment: 'too_much_coffee, price, taste, delivery or moved' }),
  ]),
  table('web.orders', 'Orders of the online shop. Amounts are in US dollars.', [
    id('web_order_id'), date('order_date', { comment: 'Business day, which changes at 08:00 UTC' }), at('ordered_at'), text('device', { comment: 'mobile_app, mobile_web or desktop' }), to('customer_id', 'crm.customers'), to('region_id', 'core.regions'), text('ship_state_code'),
    to('campaign_id', 'marketing.campaigns', { null: true, comment: 'Paid campaign that brought the order' }), to('subscription_id', 'web.subscriptions', { null: true, comment: 'Empty for a single order' }),
    text('order_status', { comment: 'processing, shipped, delivered or cancelled. A cancelled order is not a sale' }), text('payment_method', { comment: 'card, wallet or gift_card' }),
    usd('net_amount', { comment: 'Sum of the net amounts of the lines: after discounts, before tax and shipping' }), usd('shipping_amount'), usd('tax_amount'), usd('total_amount', { comment: 'What the customer pays' }),
  ]),
  table('web.order_lines', 'Products of an online order.', [
    id('web_order_line_id'), to('web_order_id', 'web.orders'), to('product_id', 'product.products'), to('promotion_id', 'marketing.promotions', NULL), to('roast_batch_id', 'supply.roast_batches', { null: true, comment: 'For coffee: the batch it comes from' }),
    whole('quantity'), usd('unit_price', { comment: 'List price on the day' }), usd('discount_amount', { comment: 'Promotion or subscription, for the whole line' }), usd('net_amount', { comment: 'quantity * unit_price - discount_amount' }), col('unit_cost', 'numeric(12,4)', { comment: 'Standard cost of one unit' }),
  ]),
  table('web.refunds', 'Refunds of lines of online orders. Nothing is sent back or sold again.', [
    id('refund_id'), to('web_order_line_id', 'web.order_lines'), date('refunded_on'), text('refund_reason', { comment: 'taste, damaged, wrong_item, late_delivery or changed_mind' }), usd('refund_net_amount', { comment: 'Refund without tax' }), usd('refund_tax_amount'),
  ]),
  table('web.traffic_daily', 'Visits to the online shop by channel on each closed day.', [
    date('traffic_date'), to('channel_id', 'marketing.channels'), whole('sessions'), whole('product_views'), whole('carts_created'),
  ], ['traffic_date', 'channel_id']),

  table('crm.points_ledger', 'Points that members earn and spend. The balance of a member is the sum.', [
    id('points_entry_id'), to('customer_id', 'crm.customers'), at('entered_at'), text('entry_type', { comment: 'earned or redeemed' }), whole('points', { comment: 'Below zero when redeemed. A dollar earns 10; 1,200 pay $6 of a ticket' }),
    to('sale_id', 'pos.sales', { null: true, comment: 'Ticket of a coffee shop, or empty' }), to('web_order_id', 'web.orders', { null: true, comment: 'Online order, or empty' }),
  ]),
  table('crm.product_reviews', 'Reviews of products bought online.', [
    id('review_id'), to('web_order_line_id', 'web.order_lines'), to('product_id', 'product.products'), to('customer_id', 'crm.customers'), date('reviewed_on'), whole('rating', { comment: '1 (worst) to 5 (best)' }),
  ]),
  table('crm.visit_ratings', 'Ratings of a visit to a coffee shop, given in the app.', [to('sale_id', 'pos.sales'), to('customer_id', 'crm.customers'), date('rated_on'), whole('rating', { comment: '1 (worst) to 5 (best)' })]),

  table('supply.carriers', 'Companies that deliver the online orders.', [id('carrier_id'), text('carrier_name')]),
  table('supply.parcels', 'Parcels of the online orders, one for each order.', [
    id('parcel_id'), to('web_order_id', 'web.orders'), to('carrier_id', 'supply.carriers'), to('roastery_id', 'supply.roasteries'), at('shipped_at'), date('promised_on', { comment: 'Delivery date promised to the customer; can be in the future' }),
    at('delivered_at', { null: true, comment: 'Empty until it is delivered' }), usd('freight_cost'),
  ]),

  table('service.tickets', 'Questions and complaints of customers.', [
    id('ticket_id'), to('customer_id', 'crm.customers'), to('web_order_id', 'web.orders', { null: true, comment: 'Empty when it is not about an online order' }), to('agent_employee_id', 'hr.employees', NULL),
    at('opened_at'), at('first_response_at', NULL), at('resolved_at', { null: true, comment: 'Empty while the ticket is open' }), text('contact_channel', { comment: 'phone, email or chat' }),
    text('topic', { comment: 'delivery, product, refund, subscription, loyalty or shop' }), text('priority', { comment: 'low, normal or high' }),
  ]),
  table('service.satisfaction_surveys', 'Answers after a ticket was resolved.', [to('ticket_id', 'service.tickets'), at('answered_at'), whole('satisfaction_score', { comment: '1 (very unhappy) to 5 (very happy)' })]),

  table('erp.exchange_rates', 'Rate of each day.', [date('rate_date'), text('currency_code'), col('units_per_usd', 'numeric(14,6)')], ['rate_date', 'currency_code']),
  table('erp.suppliers', 'Suppliers of everything but green coffee, which comes from supply.farms.', [
    id('supplier_id'), text('supplier_name'), text('country'), text('currency_code'), whole('agreed_lead_time_days', { comment: 'Days from order to receipt in the contract' }),
  ]),
  table('erp.purchase_orders', 'Orders of the company to its suppliers.', [
    id('purchase_order_id'), to('supplier_id', 'erp.suppliers'), to('roastery_id', 'supply.roasteries', { comment: 'Where it is delivered' }), date('ordered_on'), date('expected_on', { comment: 'Agreed date; can be in the future' }),
    date('received_on', { null: true, comment: 'Empty until it arrives' }), text('purchase_status', { comment: 'open or received' }), text('currency_code'), col('usd_exchange_rate', 'numeric(14,6)', { comment: 'Units of the currency for one US dollar on the order day' }),
  ]),
  table('erp.purchase_order_lines', 'Items of a purchase order.', [
    id('purchase_order_line_id'), to('purchase_order_id', 'erp.purchase_orders'), to('item_id', 'supply.items'), col('quantity_ordered', 'bigint', { comment: 'In the unit of the item' }),
    usd('line_amount_usd'), col('line_amount_currency', 'numeric(16,2)', { comment: 'In the currency of the purchase order' }),
  ]),
  table('erp.accounts', 'Chart of accounts.', [id('account_number'), text('account_name'), text('account_type', { comment: 'asset, liability, equity, revenue, contra_revenue, expense or contra_expense' })]),
  table('erp.journal_entries', 'Ledger entries, posted at the end of each closed month.', [
    id('journal_entry_id'), date('posted_on'), text('entry_type', { comment: 'opening, sales, refunds, cost_of_sales, purchases, green_coffee, roasting, payroll, rent, marketing, freight, supplier_payments or sales_tax' }), text('description'),
  ]),
  table('erp.journal_lines', 'Lines of an entry. Its debits equal its credits.', [
    id('journal_line_id'), to('journal_entry_id', 'erp.journal_entries'), to('account_number', 'erp.accounts'), to('shop_id', 'core.shops', SHOP_OR_WEB), usd('debit_amount'), usd('credit_amount'),
  ]),
  table('erp.budgets', 'Budget of the whole calendar year by month, set on January 1.', [
    id('budget_id'), date('budget_month', { comment: 'First day of the month' }), to('account_number', 'erp.accounts'), to('shop_id', 'core.shops', SHOP_OR_WEB), usd('budget_amount'),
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
