// Writes the simulated rows as SQL for psql. No disk and no network.
import { META, META_TABLES, TABLES } from './tables.mjs';
import { START, isoDay, isoTime } from './dates.mjs';
import { simulate } from './simulate.mjs';

export const KIT = 'casa-alameda';
/** Raise it when a change of the kit changes any row: `refresh` then refuses older data. */
export const KIT_VERSION = 2;

const schemaOf = (table) => table.name.split('.')[0];
const literal = (value) => `'${String(value).replace(/'/g, "''")}'`;

/** One value for COPY's text format. */
export function copyValue(value) {
  if (value === null || value === undefined) return '\\N';
  if (value === true) return 't';
  if (value === false) return 'f';
  const text = String(value);
  return /[\\\t\n\r]/.test(text) ? text.replace(/\\/g, '\\\\').replace(/\t/g, '\\t').replace(/\n/g, '\\n').replace(/\r/g, '\\r') : text;
}

export function tablesOf(domains) {
  return [...TABLES.filter((t) => domains.includes(schemaOf(t))), ...META_TABLES];
}

/** The rows of each table as COPY text: Map of table name to `{ count, chunks }`. */
export function makeRows({ seed, scale, asOf, domains }) {
  const tables = tablesOf(domains);
  const rows = new Map(tables.map((t) => [t.name, { count: 0, chunks: [], open: [], width: t.columns.length }]));
  const emit = (name, values) => {
    const target = rows.get(name);
    if (!target) return; // A domain that is not wanted
    if (values.length !== target.width) throw new Error(`${name}: ${values.length} values for ${target.width} columns`);
    target.count += 1;
    target.open.push(values.map(copyValue).join('\t'));
    if (target.open.length === 5000) target.chunks.push(`${target.open.splice(0).join('\n')}\n`);
  };
  simulate({ seed, scale, asOf, emit });
  emit(`${META}.data_info`, [KIT, KIT_VERSION, seed, scale, domains.join(','), isoDay(START), isoTime(asOf)]);
  for (const target of rows.values()) if (target.open.length) target.chunks.push(`${target.open.splice(0).join('\n')}\n`);
  return rows;
}

function createTable(table) {
  const columns = table.columns.map((c) => `  ${c.name} ${c.type}${c.null ? '' : ' NOT NULL'},`);
  const comments = table.columns.filter((c) => c.comment).map((c) => `COMMENT ON COLUMN ${table.name}.${c.name} IS ${literal(c.comment)};`);
  return [`CREATE TABLE ${table.name} (`, ...columns, `  PRIMARY KEY (${table.key.join(', ')})`, ');', `COMMENT ON TABLE ${table.name} IS ${literal(table.comment)};`, ...comments, ''].join('\n');
}

/** Foreign keys to a domain that is not loaded are left out. */
function foreignKeys(tables) {
  const byName = new Map(tables.map((t) => [t.name, t]));
  return tables.flatMap((t) => t.columns.filter((c) => byName.has(c.ref)).flatMap((c) => [
    `ALTER TABLE ${t.name} ADD FOREIGN KEY (${c.name}) REFERENCES ${c.ref} (${byName.get(c.ref).columns[0].name});`,
    ...(t.key[0] === c.name ? [] : [`CREATE INDEX ON ${t.name} (${c.name});`]),
  ]));
}

/**
 * The SQL in pieces, in one transaction. `load` creates everything and stops when
 * a schema is there already. `refresh` replaces the rows only, so rights that
 * were given on the tables stay; it stops when the data are not the kit's.
 * `reader` is a role that may read the domains, but never the answer key.
 */
export function* sqlOf(mode, { seed, scale, asOf, domains, reader }) {
  const tables = tablesOf(domains);
  const schemas = [...domains, META];
  const rows = makeRows({ seed, scale, asOf, domains });
  yield [
    `-- Casa Alameda, an invented retail company, up to ${isoTime(asOf)}. Written by the casa-alameda generator.`,
    '\\set ON_ERROR_STOP on',
    "SET client_encoding = 'UTF8';",
    'SET client_min_messages = warning;',
    "SET TIME ZONE 'UTC';",
    'BEGIN;',
    `SELECT pg_advisory_xact_lock(hashtext('${KIT}')) \\g /dev/null`,
    '',
  ].join('\n');

  if (mode === 'load') {
    yield `DO $$
DECLARE found text;
BEGIN
  SELECT string_agg(nspname, ', ') INTO found FROM pg_namespace WHERE nspname IN (${schemas.map(literal).join(', ')});
  IF found IS NOT NULL THEN
    RAISE EXCEPTION 'This database already has the schema(s) %. Load into an empty database, or use refresh.', found;
  END IF;
END $$;
${schemas.map((s) => `CREATE SCHEMA ${s};`).join('\n')}
${tables.map(createTable).join('\n')}
`;
  } else {
    yield `DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM ${META}.data_info WHERE kit = '${KIT}' AND kit_version = ${KIT_VERSION} AND domains = ${literal(domains.join(','))}) THEN
    RAISE EXCEPTION 'These data were not loaded by this version of the kit.';
  END IF;
END $$;
TRUNCATE ${tables.map((t) => t.name).join(', ')};
`;
  }
  for (const t of tables) {
    const { chunks } = rows.get(t.name);
    yield `COPY ${t.name} (${t.columns.map((c) => c.name).join(', ')}) FROM stdin;\n`;
    yield* chunks;
    yield '\\.\n';
    rows.delete(t.name);
  }
  if (mode === 'load') yield `${foreignKeys(tables).join('\n')}\n`;
  if (mode === 'load' && reader) {
    const role = `"${reader.replace(/"/g, '""')}"`;
    yield `GRANT USAGE ON SCHEMA ${domains.join(', ')} TO ${role};\nGRANT SELECT ON ALL TABLES IN SCHEMA ${domains.join(', ')} TO ${role};\n`;
  }
  yield `${tables.map((t) => `ANALYZE ${t.name};`).join('\n')}\nCOMMIT;\n`;
}
