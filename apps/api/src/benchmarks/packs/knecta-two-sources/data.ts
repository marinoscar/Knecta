/**
 * Deterministic seed data of the two-source suite (#649). Everything is
 * invented; a fixed seed gives the same rows on every machine. Rows are in
 * the column order of `schema.sql`; dates are `YYYY-MM-DD` strings.
 */
import type { PackTableData } from '../../suites/suite.types';

const SEED = 20261224;

export const ERP_TABLES = ['customers', 'products', 'orders', 'order_items'] as const;
export const SUPPORT_TABLES = ['agents', 'tickets', 'web_sessions'] as const;

const SEGMENTS = ['Enterprise', 'Mid-market', 'Small business'];
const REGIONS = ['North', 'South', 'East', 'West'];
const CATEGORIES = ['Backup', 'Networking', 'Security', 'Storage'];
const TEAMS = ['Billing desk', 'Field support', 'Technical desk'];
const PAGES = ['/pricing', '/docs', '/status', '/contact'];

/** mulberry32: a small generator with a fixed seed. */
function random(seed: number) {
  let a = seed;
  const next = () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  const int = (min: number, max: number) => min + Math.floor(next() * (max - min + 1));
  const pick = <T>(values: readonly T[]): T => values[int(0, values.length - 1)];
  /** A day of 2023 or 2024. */
  const day = () => new Date(Date.UTC(2023, 0, 1 + int(0, 730))).toISOString().slice(0, 10);
  return { next, int, pick, day };
}

/** Amounts are counted in cents, so no sum depends on floating point. */
const money = (cents: number) => (cents / 100).toFixed(2);
const code = (prefix: string, n: number) => `${prefix}-${String(n * 37 + 1000)}`;
const list = <T>(n: number, row: (i: number) => T): T[] => Array.from({ length: n }, (_, i) => row(i + 1));

export function buildTwoSourcesData(): Record<string, PackTableData> {
  const r = random(SEED);
  const customers = list(48, (i) => [code('CUS', i), `Customer ${String(i).padStart(2, '0')}`, r.pick(SEGMENTS), r.pick(REGIONS)]);
  const prices = list(24, () => r.int(1500, 90000));
  const products = prices.map((cents, i) => [code('PRD', i + 1), `Product ${String(i + 1).padStart(2, '0')}`, CATEGORIES[i % CATEGORIES.length], money(cents)]);

  // The last five customers never ordered
  const orders = list(160, (i) => [i, customers[r.int(0, 42)][0], r.day(), r.next() < 0.12 ? 'Cancelled' : r.pick(['Shipped', 'Shipped', 'Open'])]);
  const orderItems: Array<Array<string | number>> = [];
  for (const [orderId] of orders) {
    for (let n = r.int(1, 4); n > 0; n--) {
      const p = r.int(0, products.length - 1);
      const quantity = r.int(1, 6);
      orderItems.push([orderItems.length + 1, orderId, products[p][0], quantity, money(prices[p] * quantity)]);
    }
  }

  const agents = list(7, (i) => [i, `Agent ${i}`, TEAMS[i % TEAMS.length]]);
  // The first six customers never opened a ticket; one ticket in seven is about no product
  const tickets = list(190, (i) => [
    i,
    customers[r.int(6, 47)][0],
    r.next() < 0.15 ? null : products[r.int(0, products.length - 1)][0],
    r.int(1, agents.length),
    r.day(),
    r.pick(['Low', 'Normal', 'Normal', 'High', 'Urgent']),
    r.next() < 0.3 ? 'Open' : 'Closed',
    money(r.int(1, 48) * 25),
  ]);
  const webSessions = list(80, (i) => [i, r.day(), r.pick(PAGES), r.int(1, 15)]);

  const table = (name: string, columns: string[], rows: PackTableData['rows']): PackTableData => ({ name, columns, rows });
  return {
    customers: table('customers', ['customer_code', 'customer_name', 'segment', 'region'], customers),
    products: table('products', ['product_code', 'product_name', 'category', 'unit_price'], products),
    orders: table('orders', ['order_id', 'customer_code', 'order_date', 'status'], orders),
    order_items: table('order_items', ['order_item_id', 'order_id', 'product_code', 'quantity', 'line_total'], orderItems),
    agents: table('agents', ['agent_id', 'agent_name', 'team'], agents),
    tickets: table('tickets', ['ticket_id', 'customer_ref', 'product_ref', 'agent_id', 'opened_on', 'priority', 'status', 'hours_spent'], tickets),
    web_sessions: table('web_sessions', ['session_id', 'started_on', 'landing_page', 'page_views'], webSessions),
  };
}
