// Turns the source files into one SQL file for psql. Pure functions: no network, no disk.
import { createHash } from 'node:crypto';
import { DATABASE, SCHEMA, SOURCE_COMMIT } from './tables.mjs';

/** Throws unless the bytes are the ones the kit was made with. */
export function checkSha256(table, bytes) {
  const actual = createHash('sha256').update(bytes).digest('hex');
  if (actual !== table.sha256) {
    throw new Error(`${table.file} is not the expected file: SHA-256 ${actual}, expected ${table.sha256}`);
  }
}

export function decode(table, bytes) {
  return new TextDecoder(table.utf16 ? 'utf-16le' : 'utf-8', { fatal: true }).decode(bytes);
}

/**
 * The records of a file. A field ends at a tab and the last field of a record at
 * the end of its line, so a line break inside a `multiline` column is part of the
 * value. Anywhere else it means a record with too few fields.
 */
export function parseRecords(table, text) {
  const { columns } = table;
  const last = columns.length - 1;
  const records = [];
  let at = 0;
  while (at < text.length) {
    const record = [];
    const fail = (why) => {
      throw new Error(`${table.file}, record ${records.length + 1}: ${why}`);
    };
    for (let i = 0; i < last; i += 1) {
      const tab = text.indexOf('\t', at);
      if (tab === -1) fail(`${i + 1} fields, expected ${columns.length}`);
      const value = text.slice(at, tab);
      if (value.includes('\n') && !columns[i].multiline) fail(`the line ends inside ${columns[i].name}`);
      record.push(value);
      at = tab + 1;
    }
    const newline = text.indexOf('\n', at);
    const end = newline === -1 ? text.length : newline;
    const value = text.slice(at, end).replace(/\r$/, '');
    if (value.includes('\t')) fail(`more than ${columns.length} fields`);
    record.push(value);
    at = end + 1;
    records.push(record);
  }
  return records;
}

const SHAPES = {
  integer: /^-?\d+$/,
  numeric: /^-?(\d+(\.\d*)?|\.\d+)$/,
  date: /^(\d{4}-\d{2}-\d{2}) \d{2}:\d{2}:\d{2}(\.\d+)?$/,
  boolean: /^[01]$/,
  uuid: /^\{?([0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12})\}?$/i,
};

/** One value for COPY's text format. An empty one is NULL. */
export function copyValue(column, value) {
  if (value === '') return '\\N';
  const kind = column.uuid ? 'uuid' : column.type.replace(/\(.*/, '');
  const match = SHAPES[kind]?.exec(value);
  if (SHAPES[kind] && !match) throw new Error(`${column.name}: ${JSON.stringify(value.slice(0, 40))} is not of type ${kind}`);
  if (kind === 'date') return match[1];
  if (kind === 'uuid') return match[1].toLowerCase();
  if (kind === 'boolean') return value === '1' ? 't' : 'f';
  if (kind !== 'text') return value;
  const kept = column.trim ? value.trimEnd() : value;
  return kept.replace(/\\/g, '\\\\').replace(/\t/g, '\\t').replace(/\n/g, '\\n').replace(/\r/g, '\\r');
}

/** The COPY lines of one table. Throws when the number of rows is not the known one. */
export function copyLines(table, text) {
  const records = parseRecords(table, text);
  if (records.length !== table.rows) throw new Error(`${table.file} has ${records.length} rows, expected ${table.rows}`);
  return records.map((record, i) => {
    try {
      return record.flatMap((value, c) => (table.columns[c].skip ? [] : [copyValue(table.columns[c], value)])).join('\t');
    } catch (error) {
      throw new Error(`${table.file}, record ${i + 1}, ${error.message}`);
    }
  });
}

/** Always quoted: some names have capitals and one is a reserved word. */
const name = (id) => `"${id.replace(/"/g, '""')}"`;
const names = (ids) => ids.map(name).join(', ');
const relation = (table) => `${SCHEMA}.${name(table)}`;

/** The whole SQL file. `texts` holds the decoded text of each file by file name. */
export function buildSql(tables, texts) {
  const out = [
    '-- Adventure Works for Knecta, written by examples/adventure-works/build-sql.mjs.',
    '-- Data: Microsoft SQL Server Samples, MIT License (see NOTICE.md).',
    `-- Source commit: ${SOURCE_COMMIT}`,
    '-- One transaction: when a table exists already, or anything else fails, nothing changes.',
    '\\set ON_ERROR_STOP on',
    "SET client_encoding = 'UTF8';",
    '',
    'DO $$',
    'BEGIN',
    `  IF current_database() <> '${DATABASE}' THEN`,
    `    RAISE EXCEPTION 'This file must be loaded into a database named ${DATABASE}, not %: the semantic model names it.', current_database();`,
    '  END IF;',
    'END $$;',
    '',
    'BEGIN;',
    `CREATE SCHEMA IF NOT EXISTS ${SCHEMA};`,
    '',
  ];
  for (const table of tables) {
    const kept = table.columns.filter((c) => !c.skip);
    out.push(
      `CREATE TABLE ${relation(table.name)} (`,
      ...kept.map((c) => `  ${name(c.name)} ${c.type},`),
      `  PRIMARY KEY (${names(table.key)})`,
      ');',
      '',
    );
  }
  for (const table of tables) {
    const kept = table.columns.filter((c) => !c.skip);
    out.push(
      `COPY ${relation(table.name)} (${names(kept.map((c) => c.name))}) FROM stdin;`,
      ...copyLines(table, texts[table.file]),
      '\\.',
      '',
    );
  }
  for (const table of tables) {
    for (const [column, target, targetColumn] of table.refs ?? []) {
      out.push(`ALTER TABLE ${relation(table.name)} ADD FOREIGN KEY (${name(column)}) REFERENCES ${relation(target)} (${name(targetColumn)});`);
    }
  }
  // Before the COMMIT: after it, the row estimates of the statistics view count the loaded rows twice
  out.push('', ...tables.map((t) => `ANALYZE ${relation(t.name)};`), '', 'COMMIT;', '');
  return out.join('\n');
}
