// What the stand-in model answers in the question usage proof (#1060): the
// questions of tests/e2e/specs/question-usage.spec.ts and the router's reply to
// each, a fixed statement over the sample warehouse. No real model answers.
const S = 'knecta_bench';
const NET = "SUM(CASE WHEN orders.status <> 'Cancelled' THEN order_items.line_total ELSE 0 END)";
const ITEMS = `${S}.order_items AS order_items JOIN ${S}.orders AS orders ON orders.order_id = order_items.order_id`;

const netRevenue = {
  sql: `SELECT ${NET} AS net_revenue FROM ${ITEMS} WHERE orders.order_date >= DATE '2024-01-01' AND orders.order_date < DATE '2025-01-01'`,
  datasets: ['order_items', 'orders'],
  relationships: ['order_items_to_orders'],
};
const orderCount = {
  sql: `SELECT COUNT(DISTINCT orders.order_id) AS order_count FROM ${S}.orders AS orders`,
  datasets: ['orders'],
  relationships: [],
};

export const answers = [
  { key: 'revenue', text: 'What was net revenue in 2024, by order date?', ...netRevenue },
  { key: 'revenueAgain', text: 'Net revenue during 2024, counted by order date', ...netRevenue },
  { key: 'orders', text: 'How many orders have been placed?', ...orderCount },
  { key: 'ordersAgain', text: 'Count all the orders placed', ...orderCount },
];
