// node --test scripts/lib/
// The kit of examples/retail-company, simulated at its smallest scale. No network, no database.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { parseArgs } from '../../examples/retail-company/lib/args.mjs';
import { checksFor } from '../../examples/retail-company/lib/checks.mjs';
import { DAY, asOfMoment, day, isoDay, isoTime } from '../../examples/retail-company/lib/dates.mjs';
import { eventsOf } from '../../examples/retail-company/lib/events.mjs';
import { simulate } from '../../examples/retail-company/lib/simulate.mjs';
import { copyValue, makeRows, sqlOf, tablesOf } from '../../examples/retail-company/lib/sql.mjs';
import { DOMAINS, META, META_TABLES, TABLES } from '../../examples/retail-company/lib/tables.mjs';

const CLI = fileURLToPath(new URL('../../examples/retail-company/casa-alameda.mjs', import.meta.url));
const ALL = [...TABLES, ...META_TABLES];
/** sample_meta.data_info is written by makeRows, not by the simulation. */
const SIMULATED = ALL.filter((t) => t.name !== 'sample_meta.data_info');

// ─── Simulations, each run once and shared ───

/** Map of table name to rows as objects by column name. */
function run(asOf, seed = 'alameda') {
  const columns = new Map(ALL.map((t) => [t.name, t.columns.map((c) => c.name)]));
  const rows = new Map(SIMULATED.map((t) => [t.name, []]));
  simulate({
    seed, scale: 0.1, asOf,
    emit: (table, values) => {
      const names = columns.get(table);
      assert.equal(values.length, names?.length, table);
      rows.get(table).push(Object.fromEntries(names.map((n, i) => [n, values[i]])));
    },
  });
  return rows;
}
const cache = new Map();
const at = (asOf, seed = 'alameda') => {
  const key = `${asOf} ${seed}`;
  if (!cache.has(key)) cache.set(key, run(asOf, seed));
  return cache.get(key);
};
const EARLIER = asOfMoment('2024-06-16'); // a Sunday
const LATER = asOfMoment('2025-01-31'); // past a year end
const MONDAY_NOON = day('2024-06-17') * DAY + 12 * 3600;
const MONDAY_END = asOfMoment('2024-06-17');

const keyOf = (table, row) => table.key.map((k) => row[k]).join('|');
const byKey = (table, rows) => new Map(rows.map((r) => [keyOf(table, r), r]));

/** Columns that are empty until something happens. */
const FILLED_LATER = {
  'core.stores': ['closed_on'],
  'hr.employees': ['terminated_on', 'termination_reason'],
  'product.products': ['discontinued_on'],
  'product.price_history': ['valid_to'],
  'supply.purchase_orders': ['received_on'],
  'supply.shipments': ['delivered_at'],
  'service.tickets': ['first_response_at', 'resolved_at'],
};
/** Columns that say how far something is. */
const STATES = { 'sales.orders': ['order_status'], 'supply.purchase_orders': ['purchase_status'] };

/** Every row of `before` is in `after`; only an empty value may be filled and a state may move. */
function assertKept(before, after, alsoMoving = {}) {
  for (const table of SIMULATED) {
    const now = byKey(table, after.get(table.name));
    const free = [...(STATES[table.name] ?? []), ...(alsoMoving[table.name] ?? [])];
    for (const old of before.get(table.name)) {
      const key = keyOf(table, old);
      const row = now.get(key);
      assert.ok(row, `${table.name} ${key} is gone`);
      for (const [column, value] of Object.entries(old)) {
        if (free.includes(column) || (value === null && FILLED_LATER[table.name]?.includes(column))) continue;
        if (row[column] !== value) assert.fail(`${table.name} ${key}.${column}: ${value} became ${row[column]}`);
      }
    }
  }
}

// ─── Repeatable and stable ───

test('the same inputs give identical rows, another seed gives others', () => {
  const first = at(EARLIER);
  assert.deepStrictEqual(run(EARLIER), first);
  const other = at(EARLIER, 'another');
  for (const name of ['sales.orders', 'crm.customers', 'product.products', 'hr.employees']) {
    assert.notDeepStrictEqual(other.get(name), first.get(name), name);
  }
});

test('a later as-of, past a year end, keeps every row of the closed days', () => {
  const before = at(EARLIER);
  const after = at(LATER);
  assertKept(before, after);

  // ...and adds none to those days
  const last = isoDay(Math.floor(EARLIER / DAY));
  const lastOrder = Math.max(...before.get('sales.orders').map((o) => o.order_id));
  const lastEntry = Math.max(...before.get('finance.journal_entries').map((e) => e.journal_entry_id));
  const sameDays = {
    'sales.orders': (r) => r.order_date <= last,
    'sales.order_lines': (r) => r.order_id <= lastOrder,
    'sales.payments': (r) => r.order_id <= lastOrder,
    'sales.returns': (r) => r.returned_on <= last,
    'crm.customers': (r) => r.signed_up_on <= last,
    'supply.inventory_snapshots': (r) => r.snapshot_date <= last,
    'finance.journal_entries': (r) => r.posted_on <= last,
    'finance.journal_lines': (r) => r.journal_entry_id <= lastEntry,
    'finance.budgets': (r) => r.budget_month < '2025',
  };
  for (const [name, then] of Object.entries(sameDays)) {
    assert.ok(before.get(name).length > 0, name);
    assert.equal(after.get(name).filter(then).length, before.get(name).length, name);
  }
  assert.ok(after.get('finance.budgets').some((b) => b.budget_month.startsWith('2025')));
});

test('a mid-day as-of gives a part of that day, and the end of the day keeps it', () => {
  const noon = at(MONDAY_NOON);
  const end = at(MONDAY_END);
  // Within a day an order can still be cancelled and a parcel can leave
  assertKept(noon, end, { 'sales.payments': ['payment_status'] });
  const today = (rows) => rows.get('sales.orders').filter((o) => o.order_date === '2024-06-17');
  assert.ok(today(noon).length > 0);
  assert.ok(today(noon).length < today(end).length);
  assert.ok(today(noon).every((o) => o.ordered_at <= isoTime(MONDAY_NOON)));
});

test('nothing that happened is dated after the as-of moment', () => {
  const plans = ['planned_end_on', 'expected_on', 'promised_on'];
  for (const asOf of [MONDAY_NOON, EARLIER, LATER]) {
    const rows = at(asOf);
    for (const table of SIMULATED) {
      if (table.name === 'core.calendar' || table.name === 'finance.budgets') continue;
      for (const column of table.columns.filter((c) => /^(date|timestamptz)$/.test(c.type) && !plans.includes(c.name))) {
        const limit = column.type === 'date' ? isoDay(Math.floor(asOf / DAY)) : isoTime(asOf);
        const late = rows.get(table.name).find((r) => r[column.name] !== null && r[column.name] > limit);
        assert.equal(late?.[column.name], undefined, `${table.name}.${column.name} as of ${isoTime(asOf)}`);
      }
    }
  }
});

// ─── It adds up and hangs together ───

const cents = (amount) => Math.round(Number(amount) * 100);
const sumBy = (rows, key, value) => rows.reduce((sums, r) => sums.set(r[key], (sums.get(r[key]) ?? 0) + cents(r[value])), new Map());

test('each order and its lines and payments add up', () => {
  const rows = at(LATER);
  const lines = rows.get('sales.order_lines');
  const net = sumBy(lines, 'order_id', 'net_amount');
  const tax = sumBy(lines, 'order_id', 'tax_amount');
  const paid = sumBy(rows.get('sales.payments'), 'order_id', 'payment_amount');
  for (const l of lines) assert.equal(cents(l.net_amount), l.quantity * cents(l.unit_price) - cents(l.discount_amount), `line ${l.order_line_id}`);
  for (const o of rows.get('sales.orders')) {
    assert.equal(net.get(o.order_id), cents(o.merchandise_amount), `order ${o.order_id}`);
    assert.equal(tax.get(o.order_id), cents(o.tax_amount), `order ${o.order_id}`);
    assert.equal(cents(o.total_amount), cents(o.merchandise_amount) + cents(o.shipping_amount) + cents(o.tax_amount), `order ${o.order_id}`);
    assert.equal(paid.get(o.order_id), cents(o.total_amount), `order ${o.order_id}`);
  }
});

test('each journal entry balances', () => {
  const rows = at(LATER);
  const lines = rows.get('finance.journal_lines');
  const debit = sumBy(lines, 'journal_entry_id', 'debit_amount');
  const credit = sumBy(lines, 'journal_entry_id', 'credit_amount');
  assert.ok(debit.size > 100);
  for (const e of rows.get('finance.journal_entries')) {
    assert.equal(debit.get(e.journal_entry_id) ?? 0, credit.get(e.journal_entry_id) ?? 0, `entry ${e.journal_entry_id}`);
  }
});

function assertKeys(rows, label) {
  const tables = new Map(ALL.map((t) => [t.name, t]));
  for (const table of SIMULATED) {
    const own = rows.get(table.name);
    assert.equal(new Set(own.map((r) => keyOf(table, r))).size, own.length, `${label}: primary key of ${table.name}`);
    for (const column of table.columns) {
      const empty = !column.null && own.some((r) => r[column.name] === null || r[column.name] === undefined);
      assert.ok(!empty, `${label}: ${table.name}.${column.name} is empty`);
      if (!column.ref) continue;
      const target = tables.get(column.ref);
      const values = new Set(rows.get(column.ref).map((r) => r[target.columns[0].name]));
      const missing = own.find((r) => r[column.name] !== null && !values.has(r[column.name]));
      assert.equal(missing?.[column.name], undefined, `${label}: ${table.name}.${column.name} has no row in ${column.ref}`);
    }
  }
}

test('primary keys are unique and every foreign key resolves', () => {
  for (const asOf of [MONDAY_NOON, EARLIER, LATER]) assertKeys(at(asOf), isoTime(asOf));
});

test('every foreign key resolves in the days before a new store opens', () => {
  // Staff are hired up to 14 days before the store in Queretaro opens on 2024-05-10
  assertKeys(at(asOfMoment('2024-05-01')), '2024-05-01');
});

test('a table comes after the tables it refers to, and sample_meta is no domain', () => {
  const seen = new Set();
  for (const table of TABLES) {
    for (const { ref } of table.columns.filter((c) => c.ref)) assert.ok(ref === table.name || seen.has(ref), `${table.name} before ${ref}`);
    seen.add(table.name);
  }
  assert.ok(!DOMAINS.includes(META));
  assert.ok(META_TABLES.every((t) => t.name.startsWith(`${META}.`)));
});

test('each year has one event of each kind, and they rotate', () => {
  const codes = ['ad_waste', 'faulty_product', 'late_supplier', 'slow_carrier', 'staff_leaving'];
  const stored = at(LATER).get('sample_meta.events');
  for (const year of ['2023', '2024']) {
    assert.deepEqual(stored.filter((e) => e.started_on.startsWith(year)).map((e) => e.code).sort(), codes, year);
  }
  const productOf = (year) => ({ id: year, name: `p${year}` });
  const years = [2023, 2024, 2025, 2026, 2027].map((y) => eventsOf(y, productOf));
  for (let i = 1; i < years.length; i += 1) {
    for (const kind of Object.keys(years[0])) assert.notEqual(years[i][kind].subject, years[i - 1][kind].subject, `${kind} ${2023 + i}`);
  }
});

// ─── Arguments, SQL and the command ───

test('asOfMoment: now without a date, the end of a day with one, and refusals', () => {
  assert.equal(asOfMoment('', 1_700_000_000_999), 1_700_000_000);
  assert.equal(asOfMoment('2024-02-29'), Date.parse('2024-02-29T23:59:59Z') / 1000);
  assert.equal(asOfMoment('2024-01-01'), Date.parse('2024-01-01T23:59:59Z') / 1000);
  for (const bad of ['2025-02-29', '2025-13-01', '2025-1-1', 'today', '2025-01-01T00:00:00Z']) {
    assert.throws(() => asOfMoment(bad), /must be a date/, bad);
  }
  assert.throws(() => asOfMoment('2023-12-31'), /2024-01-01 or later/);
});

test('parseArgs: defaults, one order of domains and errors', () => {
  const opts = parseArgs(['load']);
  assert.deepEqual([opts.seed, opts.scale, opts.domains, opts.maxAgeHours], ['alameda', 1, DOMAINS, 30]);
  assert.deepEqual(parseArgs(['load', '--domains', 'sales, core,sales']).domains, ['core', 'sales']);
  assert.equal(parseArgs(['--help']).command, 'help');
  const errors = [
    [[], /command is missing/], [['drop'], /Unknown command/], [['load', '--out', 'x'], /has no option/], [['load', 'scale', '1'], /has no option/],
    [['load', '--scale'], /needs a value/], [['load', '--seed', '--scale'], /needs a value/], [['sql'], /--out is missing/],
    [['load', '--scale', '0.05'], /--scale/], [['load', '--scale', '11'], /--scale/], [['load', '--scale', '1.001'], /--scale/],
    [['load', '--domains', 'sales,sample_meta'], /Unknown domain sample_meta/], [['check', '--max-age-hours', '0'], /above 0/],
  ];
  for (const [argv, message] of errors) assert.throws(() => parseArgs(argv), message, argv.join(' '));
});

test('copyValue escapes for COPY', () => {
  assert.equal(copyValue(null), '\\N');
  assert.equal(copyValue(undefined), '\\N');
  assert.equal(copyValue(true), 't');
  assert.equal(copyValue(false), 'f');
  assert.equal(copyValue(0), '0');
  assert.equal(copyValue(''), '');
  assert.equal(copyValue("Roble & Lino's"), "Roble & Lino's");
  assert.equal(copyValue('\\N a\tb\nc\r'), '\\\\N a\\tb\\nc\\r');
});

const SETTINGS = { seed: 'alameda', scale: 0.1, asOf: asOfMoment('2024-01-15') };
const sql = (mode, domains) => [...sqlOf(mode, { ...SETTINGS, domains })].join('');

test('makeRows keeps the wanted domains and says what was loaded', () => {
  const rows = makeRows({ ...SETTINGS, domains: ['core'] });
  assert.deepEqual([...rows.keys()], tablesOf(['core']).map((t) => t.name));
  assert.equal(rows.get('sample_meta.data_info').count, 1);
  assert.match(rows.get('sample_meta.data_info').chunks.join(''), /^casa-alameda\t1\talameda\t0\.1\tcore\t2023-01-01\t2024-01-15T23:59:59\+00\n$/);
});

test('load refuses existing schemas and makes no foreign key to a domain left out', () => {
  const text = sql('load', ['core', 'sales']);
  assert.match(text, /^\\set ON_ERROR_STOP on$/m);
  assert.match(text, /nspname IN \('core', 'sales', 'sample_meta'\)[\s\S]*RAISE EXCEPTION 'This database already has/);
  assert.ok(text.indexOf('RAISE EXCEPTION') < text.indexOf('CREATE SCHEMA core;'));
  assert.ok(text.indexOf('\nBEGIN;') < text.indexOf('CREATE SCHEMA') && text.trimEnd().endsWith('COMMIT;'));
  assert.doesNotMatch(text, /\bDROP\b|\bTRUNCATE\b|IF NOT EXISTS/);
  const targets = [...text.matchAll(/FOREIGN KEY \(\w+\) REFERENCES (\w+)\./g)].map((m) => m[1]);
  assert.ok(targets.includes('core') && targets.includes('sales'));
  assert.deepEqual(targets.filter((t) => t !== 'core' && t !== 'sales'), []);
});

test('refresh replaces the rows and creates nothing', () => {
  const text = sql('refresh', ['core']);
  assert.match(text, new RegExp(`^TRUNCATE ${tablesOf(['core']).map((t) => t.name).join(', ')};$`, 'm'));
  assert.ok(text.indexOf('RAISE EXCEPTION') < text.indexOf('TRUNCATE'));
  assert.doesNotMatch(text, /\bCREATE\b|\bDROP\b|\bALTER\b/);
  assert.ok(text.includes('COPY core.stores (') && text.trimEnd().endsWith('COMMIT;'));
});

test('only the checks of the loaded domains run', () => {
  const titles = (domains) => checksFor(domains).map((c) => c.title);
  assert.deepEqual(titles(['core']), ['Nothing that happened is dated after the as-of moment']);
  assert.ok(titles(DOMAINS).includes('Every journal entry balances'));
  assert.ok(!titles(['finance']).includes('Revenue in the ledger equals sales, by month and store'));
});

test('the command exits 2 on wrong usage and 0 on help', () => {
  const cli = (...args) => spawnSync(process.execPath, [CLI, ...args], { encoding: 'utf8' });
  const wrong = [[], ['drop'], ['sql'], ['load', '--scale', '99'], ['load', '--as-of', '2023-01-01'], ['refresh', '--seed', 'x'], ['check', '--max-age-hours', 'x']];
  for (const args of wrong) {
    const r = cli(...args);
    assert.equal(r.status, 2, args.join(' '));
    assert.match(r.stderr, /Usage:/);
  }
  assert.equal(cli('--help').status, 0);
});
