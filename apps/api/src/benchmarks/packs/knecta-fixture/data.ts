/**
 * Deterministic seed data for the benchmark fixture warehouse.
 *
 * Everything here is invented. The generator uses a fixed-seed PRNG, so every
 * run (and every machine) produces byte-identical data. Rows are plain
 * arrays in the column order of `schema.sql`; dates are `YYYY-MM-DD` strings.
 */

export type Cell = string | number | boolean | null;

export interface TableData {
  name: string;
  columns: string[];
  rows: Cell[][];
}

export const FIXTURE_SCHEMA = 'knecta_bench';
export const FIXTURE_SEED = 20240607;

/** Load order: parents before children. */
export const TABLE_ORDER = [
  'regions',
  'states',
  'categories',
  'products',
  'promotions',
  'product_promotions',
  'dim_date',
  'stores',
  'employees',
  'customers',
  'orders',
  'order_items',
  'inventory',
] as const;

export type FixtureTableName = (typeof TABLE_ORDER)[number];

// ─── deterministic PRNG (mulberry32) ───

function makeRng(seed: number) {
  let a = seed >>> 0;
  const next = (): number => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  return {
    next,
    /** integer in [min, max] inclusive */
    int: (min: number, max: number) => min + Math.floor(next() * (max - min + 1)),
    pick: <T>(items: readonly T[]): T => items[Math.floor(next() * items.length)],
  };
}

// ─── date helpers (UTC, no timezone surprises) ───

const DAY_MS = 86_400_000;

function toIso(ms: number): string {
  return new Date(ms).toISOString().slice(0, 10);
}

function dateMs(iso: string): number {
  const [y, m, d] = iso.split('-').map(Number);
  return Date.UTC(y, m - 1, d);
}

function addDays(iso: string, days: number): string {
  return toIso(dateMs(iso) + days * DAY_MS);
}

function cents(value: number): number {
  return Math.round(value) / 100;
}

const MONTH_NAMES = [
  'January', 'February', 'March', 'April', 'May', 'June',
  'July', 'August', 'September', 'October', 'November', 'December',
];
const DAY_NAMES = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];

// ─── reference data ───

const REGIONS = ['West', 'East', 'Central', 'South'];

const STATES: Array<[string, string, number]> = [
  ['CA', 'California', 1],
  ['WA', 'Washington', 1],
  ['OR', 'Oregon', 1],
  ['NY', 'New York', 2],
  ['MA', 'Massachusetts', 2],
  ['IL', 'Illinois', 3],
  ['OH', 'Ohio', 3],
  ['TX', 'Texas', 4],
  ['FL', 'Florida', 4],
  ['GA', 'Georgia', 4],
];

const CITIES: Record<string, string[]> = {
  CA: ['Los Angeles', 'San Diego', 'San Jose'],
  WA: ['Seattle', 'Spokane'],
  OR: ['Portland', 'Eugene'],
  NY: ['New York City', 'Buffalo'],
  MA: ['Boston', 'Worcester'],
  IL: ['Chicago', 'Springfield'],
  OH: ['Columbus', 'Cleveland'],
  TX: ['Houston', 'Austin', 'Dallas'],
  FL: ['Miami', 'Orlando'],
  GA: ['Atlanta', 'Savannah'],
};

const CATEGORY_PRODUCTS: Array<[string, Array<[string, number]>]> = [
  ['Electronics', [
    ['Wireless Earbuds', 79.99], ['Bluetooth Speaker', 49.5], ['Smart Watch', 199],
    ['USB-C Charger', 24.99], ['Portable Monitor', 159.9], ['Webcam HD', 64.25],
  ]],
  ['Apparel', [
    ['Rain Jacket', 89], ['Running Shorts', 29.99], ['Wool Socks', 14.5],
    ['Denim Jeans', 59.95], ['Cotton Hoodie', 44.99], ['Baseball Cap', 19.75],
  ]],
  ['Home & Kitchen', [
    ['Chef Knife', 69.99], ['Cast Iron Pan', 39.5], ['Coffee Grinder', 34.99],
    ['Bamboo Cutting Board', 22.25], ['Stand Mixer', 249], ['Glass Storage Set', 27.8],
  ]],
  ['Sports & Outdoors', [
    ['Yoga Mat', 24.5], ['Camping Tent', 139.99], ['Trail Backpack', 74.9],
    ['Water Bottle', 17.99], ['Hiking Poles', 54.75], ['Foam Roller', 21.6],
  ]],
  ['Beauty', [
    ['Face Moisturizer', 26.4], ['Sunscreen SPF 50', 15.99], ['Hair Dryer', 59.5],
    ['Lip Balm Set', 9.99], ['Perfume Sampler', 38.25], ['Nail Care Kit', 18.7],
  ]],
  ['Toys', [
    ['Building Blocks', 32.99], ['Puzzle 1000 Pieces', 16.5], ['Remote Control Car', 47.9],
    ['Board Game Classic', 28.75], ['Plush Bear', 19.99], ['Art Supply Box', 23.4],
  ]],
];

const PROMOTIONS: Array<[string, number, string, string]> = [
  ['Spring Sale', 10, '2023-03-15', '2023-04-15'],
  ['Summer Sale', 15, '2023-06-15', '2023-07-31'],
  ['Back to School', 12.5, '2024-08-01', '2024-09-15'],
  ['Holiday Special', 20, '2024-11-20', '2024-12-31'],
];

/** Promotion codes, stored lower case (DA3.2: a unique key, so the value index does not hold them). */
const PROMO_CODES = ['spring23', 'summer23', 'school24', 'holiday24'];

/** One postal code per city, stored as zero-padded text (DA3.2: number-like, so not in the value index). */
const CITY_POSTAL_CODES: Record<string, string> = {
  'Los Angeles': '90012', 'San Diego': '92101', 'San Jose': '95113',
  Seattle: '98101', Spokane: '99201',
  Portland: '97204', Eugene: '97401',
  'New York City': '10001', Buffalo: '14202',
  Boston: '02108', Worcester: '01608',
  Chicago: '60601', Springfield: '62701',
  Columbus: '43215', Cleveland: '44113',
  Houston: '77002', Austin: '78701', Dallas: '75201',
  Miami: '33130', Orlando: '32801',
  Atlanta: '30303', Savannah: '31401',
};

const STORE_NAMES: Array<[string, string]> = [
  ['Seattle Flagship', 'WA'],
  ['Portland Pearl', 'OR'],
  ['Los Angeles Central', 'CA'],
  ['New York Midtown', 'NY'],
  ['Boston Harbor', 'MA'],
  ['Chicago Loop', 'IL'],
  ['Houston Galleria', 'TX'],
  ['Atlanta Midtown', 'GA'],
];

const FIRST_NAMES = [
  'Avery', 'Blake', 'Casey', 'Dana', 'Elliot', 'Finley', 'Gray', 'Harper', 'Indigo', 'Jordan',
  'Kai', 'Logan', 'Morgan', 'Noor', 'Oakley', 'Parker', 'Quinn', 'Riley', 'Sage', 'Taylor',
];
const LAST_NAMES = [
  'Abbott', 'Bennett', 'Carver', 'Dalton', 'Ellis', 'Fowler', 'Garner', 'Hayes', 'Irwin', 'Jensen',
  'Keller', 'Lowell', 'Mercer', 'Nolan', 'Osborne', 'Pruitt', 'Quincy', 'Rhodes', 'Sutton', 'Tanner',
];

const SEGMENTS = ['Consumer', 'Consumer', 'Consumer', 'Corporate', 'Corporate', 'Home Office'];

const DATE_START = '2023-01-01';
const DATE_END = '2025-01-31'; // ship dates of late-2024 orders can fall in 2025
const ORDER_START = '2023-01-01';
const ORDER_END = '2024-12-28';
const INVENTORY_SNAPSHOTS = ['2024-06-30', '2024-12-31'];

/** Build every table of the fixture. Pure and deterministic. */
export function buildFixtureData(seed: number = FIXTURE_SEED): Record<FixtureTableName, TableData> {
  const rng = makeRng(seed);

  const regions: TableData = {
    name: 'regions',
    columns: ['region_id', 'region_name'],
    rows: REGIONS.map((name, i) => [i + 1, name]),
  };

  const states: TableData = {
    name: 'states',
    columns: ['state_code', 'state_name', 'region_id'],
    rows: STATES.map(([code, name, regionId]) => [code, name, regionId]),
  };

  const categories: TableData = {
    name: 'categories',
    columns: ['category_id', 'category_name'],
    rows: CATEGORY_PRODUCTS.map(([name], i) => [i + 1, name]),
  };

  const productRows: Cell[][] = [];
  const productPriceCents = new Map<number, number>();
  let productId = 0;
  CATEGORY_PRODUCTS.forEach(([, items], categoryIndex) => {
    items.forEach(([name, price]) => {
      productId += 1;
      const priceCents = Math.round(price * 100);
      const costCents = Math.round(priceCents * (0.55 + rng.next() * 0.2));
      productPriceCents.set(productId, priceCents);
      // Every 9th product is discontinued.
      productRows.push([productId, name, categoryIndex + 1, cents(priceCents), cents(costCents), productId % 9 !== 0]);
    });
  });
  const products: TableData = {
    name: 'products',
    columns: ['product_id', 'product_name', 'category_id', 'unit_price', 'unit_cost', 'is_active'],
    rows: productRows,
  };

  const promotions: TableData = {
    name: 'promotions',
    columns: ['promotion_id', 'promotion_name', 'promo_code', 'discount_pct', 'start_date', 'end_date'],
    rows: PROMOTIONS.map(([name, pct, start, end], i) => [i + 1, name, PROMO_CODES[i], pct, start, end]),
  };

  // Each product is in 0, 1 or 2 promotions.
  const bridgeRows: Cell[][] = [];
  for (let pid = 1; pid <= productId; pid++) {
    const count = rng.int(0, 2);
    const chosen = new Set<number>();
    while (chosen.size < count) chosen.add(rng.int(1, PROMOTIONS.length));
    [...chosen].sort((a, b) => a - b).forEach((promoId) => bridgeRows.push([pid, promoId]));
  }
  const productPromotions: TableData = {
    name: 'product_promotions',
    columns: ['product_id', 'promotion_id'],
    rows: bridgeRows,
  };

  const dateRows: Cell[][] = [];
  for (let ms = dateMs(DATE_START); ms <= dateMs(DATE_END); ms += DAY_MS) {
    const d = new Date(ms);
    const dow = d.getUTCDay();
    const month = d.getUTCMonth();
    dateRows.push([
      toIso(ms),
      d.getUTCFullYear(),
      Math.floor(month / 3) + 1,
      month + 1,
      MONTH_NAMES[month],
      DAY_NAMES[dow],
      dow === 0 || dow === 6,
    ]);
  }
  const dimDate: TableData = {
    name: 'dim_date',
    columns: ['date_key', 'calendar_year', 'calendar_quarter', 'month_number', 'month_name', 'day_name', 'is_weekend'],
    rows: dateRows,
  };

  // Stores: store s is managed by employee 3s-2; each store has 3 employees.
  const storeRows: Cell[][] = STORE_NAMES.map(([name, state], i) => [
    i + 1,
    name,
    state,
    addDays('2015-01-01', rng.int(0, 2000)),
    3 * i + 1,
  ]);
  const stores: TableData = {
    name: 'stores',
    columns: ['store_id', 'store_name', 'state_code', 'opened_date', 'manager_id'],
    rows: storeRows,
  };

  const employeeRows: Cell[][] = [];
  const employeesByStore = new Map<number, number[]>();
  const titles = ['Store Manager', 'Sales Associate', 'Cashier'];
  for (let s = 1; s <= STORE_NAMES.length; s++) {
    for (let k = 0; k < 3; k++) {
      const employeeId = 3 * (s - 1) + k + 1;
      const name = `${FIRST_NAMES[(employeeId * 7) % FIRST_NAMES.length]} ${LAST_NAMES[(employeeId * 11 + 3) % LAST_NAMES.length]}`;
      employeeRows.push([employeeId, name, s, titles[k], addDays('2019-01-01', rng.int(0, 1800))]);
      employeesByStore.set(s, [...(employeesByStore.get(s) ?? []), employeeId]);
    }
  }
  const employees: TableData = {
    name: 'employees',
    columns: ['employee_id', 'employee_name', 'store_id', 'job_title', 'hire_date'],
    rows: employeeRows,
  };

  const stateWeights = ['CA', 'CA', 'CA', 'WA', 'WA', 'OR', 'NY', 'NY', 'MA', 'IL', 'IL', 'OH', 'TX', 'TX', 'FL', 'GA'];
  const customerRows: Cell[][] = [];
  const CUSTOMER_COUNT = 120;
  for (let id = 1; id <= CUSTOMER_COUNT; id++) {
    const first = FIRST_NAMES[(id * 3) % FIRST_NAMES.length];
    const last = LAST_NAMES[(id * 5 + 1) % LAST_NAMES.length];
    const state = rng.pick(stateWeights);
    // Same PRNG call order as before postal_code existed, so every other value is unchanged
    const city = rng.pick(CITIES[state]);
    customerRows.push([
      id,
      `${first} ${last}`,
      `${first.toLowerCase()}.${last.toLowerCase()}${id}@example.test`,
      state,
      city,
      CITY_POSTAL_CODES[city],
      rng.pick(SEGMENTS),
      addDays('2022-06-01', rng.int(0, 730)),
    ]);
  }
  const customers: TableData = {
    name: 'customers',
    columns: ['customer_id', 'customer_name', 'email', 'state_code', 'city', 'postal_code', 'segment', 'signup_date'],
    rows: customerRows,
  };

  const orderRows: Cell[][] = [];
  const itemRows: Cell[][] = [];
  const ORDER_COUNT = 600;
  const orderSpanDays = (dateMs(ORDER_END) - dateMs(ORDER_START)) / DAY_MS;
  const discounts = [0, 0, 0, 5, 10, 15];
  const priceFactors = [1, 1, 1, 0.95, 1.05];
  const statuses = [
    ...Array(16).fill('Completed'),
    ...Array(3).fill('Shipped'),
    'Cancelled',
  ] as string[];
  let itemId = 0;
  for (let orderId = 1; orderId <= ORDER_COUNT; orderId++) {
    const storeId = rng.int(1, STORE_NAMES.length);
    const employeeId = rng.pick(employeesByStore.get(storeId)!);
    const orderDate = addDays(ORDER_START, rng.int(0, orderSpanDays));
    const status = rng.pick(statuses);
    const shipDate = status === 'Cancelled' ? null : addDays(orderDate, rng.int(1, 7));
    const shippingCents = rng.int(499, 1999);
    orderRows.push([
      orderId,
      rng.int(1, CUSTOMER_COUNT),
      storeId,
      employeeId,
      orderDate,
      shipDate,
      status,
      cents(shippingCents),
    ]);

    const lineCount = rng.int(1, 4);
    const chosenProducts = new Set<number>();
    while (chosenProducts.size < lineCount) chosenProducts.add(rng.int(1, productId));
    [...chosenProducts].sort((a, b) => a - b).forEach((pid) => {
      itemId += 1;
      const quantity = rng.int(1, 5);
      const unitPriceCents = Math.round(productPriceCents.get(pid)! * rng.pick(priceFactors));
      const discount = rng.pick(discounts);
      const lineCents = Math.round((quantity * unitPriceCents * (100 - discount)) / 100);
      itemRows.push([itemId, orderId, pid, quantity, cents(unitPriceCents), discount, cents(lineCents)]);
    });
  }
  const orders: TableData = {
    name: 'orders',
    columns: ['order_id', 'customer_id', 'store_id', 'employee_id', 'order_date', 'ship_date', 'status', 'shipping_cost'],
    rows: orderRows,
  };
  const orderItems: TableData = {
    name: 'order_items',
    columns: ['order_item_id', 'order_id', 'product_id', 'quantity', 'unit_price', 'discount_pct', 'line_total'],
    rows: itemRows,
  };

  const inventoryRows: Cell[][] = [];
  let inventoryId = 0;
  for (const snapshot of INVENTORY_SNAPSHOTS) {
    for (let s = 1; s <= STORE_NAMES.length; s++) {
      for (let pid = 1; pid <= productId; pid++) {
        inventoryId += 1;
        inventoryRows.push([inventoryId, pid, s, snapshot, rng.int(0, 120)]);
      }
    }
  }
  const inventory: TableData = {
    name: 'inventory',
    columns: ['inventory_id', 'product_id', 'store_id', 'snapshot_date', 'units_on_hand'],
    rows: inventoryRows,
  };

  return {
    regions,
    states,
    categories,
    products,
    promotions,
    product_promotions: productPromotions,
    dim_date: dimDate,
    stores,
    employees,
    customers,
    orders,
    order_items: orderItems,
    inventory,
  };
}

// ─── SQL generation (shared by the PostgreSQL loader and the DuckDB test) ───

export function sqlLiteral(value: Cell): string {
  if (value === null) return 'NULL';
  if (typeof value === 'boolean') return value ? 'TRUE' : 'FALSE';
  if (typeof value === 'number') return String(value);
  return `'${value.replace(/'/g, "''")}'`;
}

/** INSERT statements for one table, batched so no statement is huge. */
export function insertStatements(table: TableData, batchSize = 200): string[] {
  const statements: string[] = [];
  for (let i = 0; i < table.rows.length; i += batchSize) {
    const batch = table.rows.slice(i, i + batchSize);
    const values = batch.map((row) => `(${row.map(sqlLiteral).join(', ')})`).join(',\n  ');
    statements.push(
      `INSERT INTO ${FIXTURE_SCHEMA}.${table.name} (${table.columns.join(', ')}) VALUES\n  ${values};`,
    );
  }
  return statements;
}

/** All INSERT statements in load order. */
export function allInsertStatements(data: Record<FixtureTableName, TableData>): string[] {
  return TABLE_ORDER.flatMap((name) => insertStatements(data[name]));
}
