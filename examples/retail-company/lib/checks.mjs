// What `check` asks the database. Each query returns one number: how many things
// are wrong. A check runs only when the domains it reads are loaded.
import { tablesOf } from './sql.mjs';

/** Dates that are plans or a calendar, so they can be in the future. */
const PLANS = new Set(['planned_end_on', 'expected_on', 'promised_on']);
const PLAN_TABLES = new Set(['core.calendar', 'finance.budgets']);

/** Months that the ledger has closed. */
const CLOSED = `(SELECT max(posted_on) FROM finance.journal_entries)`;

const CHECKS = [
  ['Every order adds up: lines, shipping and tax', ['sales'], `
    SELECT count(*) FROM sales.orders o
    LEFT JOIN (SELECT order_id, sum(net_amount) net, sum(tax_amount) tax FROM sales.order_lines GROUP BY 1) l USING (order_id)
    WHERE l.net IS DISTINCT FROM o.merchandise_amount OR l.tax IS DISTINCT FROM o.tax_amount
       OR o.total_amount <> o.merchandise_amount + o.shipping_amount + o.tax_amount`],
  ['Every order line adds up', ['sales'], `
    SELECT count(*) FROM sales.order_lines WHERE net_amount <> quantity * unit_price - discount_amount OR net_amount < 0`],
  ['Payments equal the orders', ['sales'], `
    SELECT count(*) FROM sales.orders o
    LEFT JOIN (SELECT order_id, sum(payment_amount) paid, bool_and((payment_status = 'voided')) voided FROM sales.payments GROUP BY 1) p USING (order_id)
    WHERE p.paid IS DISTINCT FROM o.total_amount OR p.voided <> (o.order_status = 'cancelled')`],
  ['Every day of the history has orders', ['sales'], `
    SELECT count(*) FROM (SELECT generate_series(min(order_date), max(order_date), '1 day')::date d FROM sales.orders) s
    WHERE NOT EXISTS (SELECT 1 FROM sales.orders o WHERE o.order_date = s.d)`],
  ['Prices are those of the price list', ['sales', 'product'], `
    SELECT count(*) FROM sales.order_lines l JOIN sales.orders o USING (order_id)
    LEFT JOIN product.price_history p ON p.product_id = l.product_id AND o.order_date BETWEEN p.valid_from AND coalesce(p.valid_to, 'infinity')
    WHERE p.list_price IS DISTINCT FROM l.unit_price`],
  ['Store orders were sold by someone employed in that store on that day', ['sales', 'hr'], `
    SELECT count(*) FROM sales.orders o JOIN hr.employees e USING (employee_id)
    WHERE e.store_id <> o.store_id OR o.order_date < e.hired_on OR o.order_date > coalesce(e.terminated_on, 'infinity')`],
  ['Stock is never below zero', ['supply'], 'SELECT count(*) FROM supply.inventory_snapshots WHERE units_on_hand < 0 OR units_on_order < 0'],
  ['Every journal entry balances', ['finance'], `
    SELECT count(*) FROM (SELECT 1 FROM finance.journal_lines GROUP BY journal_entry_id HAVING sum(debit_amount) <> sum(credit_amount)) x`],
  ['Revenue in the ledger equals sales, by month and store', ['finance', 'sales'], `
    SELECT count(*) FROM (
      SELECT date_trunc('month', order_date) m, coalesce(store_id, 0) s, sum(merchandise_amount) amount FROM sales.orders
      WHERE order_status <> 'cancelled' AND order_date <= ${CLOSED} GROUP BY 1, 2) a
    FULL JOIN (
      SELECT date_trunc('month', posted_on) m, coalesce(store_id, 0) s, sum(credit_amount - debit_amount) amount FROM finance.journal_lines
      JOIN finance.journal_entries USING (journal_entry_id) WHERE account_number = 4000 GROUP BY 1, 2) b USING (m, s)
    WHERE a.amount IS DISTINCT FROM b.amount`],
  ['Refunds in the ledger equal the returns', ['finance', 'sales'], `
    SELECT count(*) FROM (SELECT
      (SELECT sum(debit_amount - credit_amount) FROM finance.journal_lines WHERE account_number = 4900) a,
      (SELECT sum(refund_net_amount) FROM sales.returns WHERE returned_on <= ${CLOSED}) b) x WHERE a IS DISTINCT FROM b`],
  ['Inventory in the ledger equals the stock at cost', ['finance', 'supply', 'product'], `
    SELECT count(*) FROM (SELECT
      (SELECT sum(debit_amount - credit_amount) FROM finance.journal_lines WHERE account_number = 1200) a,
      (SELECT sum(units_on_hand * standard_cost) FROM supply.inventory_snapshots JOIN product.products USING (product_id) WHERE snapshot_date = ${CLOSED}) b) x
    WHERE a IS DISTINCT FROM b`],
  ['Salaries in the ledger equal the payroll', ['finance', 'hr'], `
    SELECT count(*) FROM (SELECT
      (SELECT sum(debit_amount) FROM finance.journal_lines WHERE account_number = 6000) a, (SELECT sum(gross_pay) FROM hr.payroll) b) x WHERE a IS DISTINCT FROM b`],
];

/** Checks as [{ title, sql }] for the loaded domains. */
export function checksFor(domains) {
  const dated = tablesOf(domains).filter((t) => !PLAN_TABLES.has(t.name) && !t.name.startsWith('sample_meta.')).flatMap((t) =>
    t.columns.filter((c) => /^(date|timestamptz)$/.test(c.type) && !PLANS.has(c.name)).map((c) =>
      `SELECT count(*) n FROM ${t.name}, sample_meta.data_info i WHERE ${c.name} > ${c.type === 'date' ? "(i.as_of AT TIME ZONE 'UTC')::date" : 'i.as_of'}`));
  return [
    { title: 'Nothing that happened is dated after the as-of moment', sql: `SELECT sum(n) FROM (${dated.join(' UNION ALL ')}) x` },
    ...CHECKS.filter(([, needs]) => needs.every((d) => domains.includes(d))).map(([title, , sql]) => ({ title, sql })),
  ];
}
