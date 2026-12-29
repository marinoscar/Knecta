// Pure parts of scripts/semantic-context-scale-check.mjs (#1336): the options,
// the generated catalog, the verdict and the report. No I/O here, so node:test
// can cover it.

/** Schemas of one PostgreSQL database stand in for the databases of a warehouse. */
export const SCHEMA_PREFIX = 'scx_';

/** The text searched for; the table names below hold it twice. */
export const SEARCH_TERM = 'invoice';

/** The tables of every generated schema; a schema with more of them gets numbered copies. */
export const TABLE_NAMES = Object.freeze([
  'customers', 'orders', 'order_lines', 'invoices', 'invoice_lines', 'payments', 'products', 'categories', 'suppliers', 'shipments',
  'warehouses', 'stock_levels', 'employees', 'departments', 'accounts', 'contracts', 'tickets', 'campaigns', 'leads', 'budgets',
]);

/** Most time the first page of a search may take on the generated catalog (#1342). */
export const FIRST_PAGE_TARGET_MS = 3_000;

/** A page well down the results, timed beside the first: it takes several statements. */
export const FAR_PAGE = 100;

/** Most tables created by one statement: each takes locks until its transaction ends. */
export const TABLES_PER_STATEMENT = 50;

export const USAGE = `Usage: node scripts/semantic-context-scale-check.mjs --yes-throwaway-database
  --databases N            databases of the generated catalog (default 20)
  --schemas N              schemas per database (default 10)
  --tables N               tables per schema (default 20)
  --workers N              sessions that build and remove the catalog (default 4)
  --max-seconds N          longest a search may take before it is given up (default 900)
  --keep                   leave the catalog in the database; a later run of the same size uses it
  --yes-throwaway-database required: POSTGRES_DB is written to and may be thrown away

Each database is N schemas named ${SCHEMA_PREFIX}d<database>_s<schema> of the one PostgreSQL database.
The size of epic #1334: --databases 200 --schemas 50 --tables 20 (200,000 tables).

Needs apps/api built, and POSTGRES_HOST, POSTGRES_DB, POSTGRES_PORT, POSTGRES_USER, POSTGRES_PASSWORD.
Calls no model and writes to no Knecta table.
Exit 0: every check met. 1: a check missed. 2: not run or not cleaned up. 130: interrupted.`;

/** Parse argv (without node and script) into options. Throws on a bad one. */
export function parseArgs(argv) {
  const opts = { databases: 20, schemas: 10, tables: 20, workers: 4, maxSeconds: 900, keep: false, confirmed: false, help: false };
  const numbers = { '--databases': 'databases', '--schemas': 'schemas', '--tables': 'tables', '--workers': 'workers', '--max-seconds': 'maxSeconds' };
  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i];
    if (Object.hasOwn(numbers, a)) {
      const value = argv[++i];
      const n = Number(value);
      if (value === undefined || value === '' || !Number.isInteger(n) || n < 1) throw new Error(`${a} needs a whole number of at least 1`);
      opts[numbers[a]] = n;
    } else if (a === '--keep') opts.keep = true;
    else if (a === '--yes-throwaway-database') opts.confirmed = true;
    else if (a === '--help' || a === '-h') opts.help = true;
    else throw new Error(`Unknown option ${a}`);
  }
  return opts;
}

export function tableName(index) {
  const copy = Math.floor(index / TABLE_NAMES.length);
  const name = TABLE_NAMES[index % TABLE_NAMES.length];
  return copy === 0 ? name : `${name}_${copy + 1}`;
}

export function schemaNames(databases, schemas) {
  const number = (n, of) => String(n).padStart(Math.max(2, String(of).length), '0');
  const names = [];
  for (let d = 1; d <= databases; d += 1) {
    for (let s = 1; s <= schemas; s += 1) names.push(`${SCHEMA_PREFIX}d${number(d, databases)}_s${number(s, schemas)}`);
  }
  return names;
}

/**
 * The statements of one schema, each a transaction of its own. No text column
 * and no index, so a table is one relation and one file.
 */
export function schemaStatements(schema, tables) {
  const statements = [`CREATE SCHEMA ${schema}`];
  for (let first = 0; first < tables; first += TABLES_PER_STATEMENT) {
    const creates = [];
    for (let i = first; i < Math.min(tables, first + TABLES_PER_STATEMENT); i += 1) {
      creates.push(`CREATE TABLE ${schema}.${tableName(i)} (id integer, created_on date, amount integer)`);
    }
    statements.push(creates.join(';\n'));
  }
  return statements;
}

/** Tables of the whole catalog whose name holds the term. */
export function expectedMatches({ databases, schemas, tables }, term = SEARCH_TERM) {
  let perSchema = 0;
  for (let i = 0; i < tables; i += 1) if (tableName(i).includes(term)) perSchema += 1;
  return perSchema * databases * schemas;
}

/**
 * The checks that are judged, both on the first request of an empty cache: it
 * counts every matching table, and it answers within the target.
 */
export function judge(result) {
  const first = result.searches.find((s) => s.key === 'first');
  if (!first) return ['the first page was not measured'];
  const misses = [];
  if (first.partial !== null || first.found !== first.expected) misses.push('the first page did not count every matching table');
  if (first.ms >= FIRST_PAGE_TARGET_MS) misses.push(`the first page took ${seconds(first.ms)}, not under ${seconds(FIRST_PAGE_TARGET_MS)}`);
  return misses;
}

const seconds = (ms) => `${(ms / 1000).toFixed(2)} s`;
const number = (n) => n.toLocaleString('en-US');

export function formatReport(result) {
  const { databases, schemas, tables } = result.size;
  const rows = [
    ['search', 'time', 'found', 'of', 'not read'],
    ...result.searches.map((s) => [s.label, seconds(s.ms), number(s.found), number(s.expected), s.partial ?? '-']),
  ];
  const widths = rows[0].map((_, i) => Math.max(...rows.map((r) => r[i].length)));
  const line = (row) => `| ${row.map((cell, i) => cell.padEnd(widths[i])).join(' | ')} |`;
  const misses = judge(result);
  const text = [
    `Catalog: ${number(databases)} databases x ${number(schemas)} schemas x ${number(tables)} tables = ${number(databases * schemas * tables)} tables` +
      ` (${result.build.reused ? 'already there' : `built in ${seconds(result.build.ms)}`})`,
    `Search for "${SEARCH_TERM}" over one connection, through the catalog service:`,
    line(rows[0]),
    `|${widths.map((w) => '-'.repeat(w + 2)).join('|')}|`,
    ...rows.slice(1).map(line),
    `Answers kept in memory after these searches: ${number(result.listingsKept)} (the catalog has ${number(databases * schemas)} schemas)`,
    `Target: the first page in under ${seconds(FIRST_PAGE_TARGET_MS)}.`,
    misses.length === 0 ? 'Checks: all met.' : `Checks missed: ${misses.join('; ')}`,
  ].join('\n');
  return { text, misses };
}
