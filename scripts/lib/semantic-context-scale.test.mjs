import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import {
  TABLE_NAMES,
  TABLES_PER_STATEMENT,
  expectedMatches,
  formatReport,
  judge,
  parseArgs,
  schemaNames,
  schemaStatements,
  tableName,
} from './semantic-context-scale.mjs';

test('options: defaults, sizes and refusals', () => {
  assert.equal(parseArgs([]).confirmed, false);
  const opts = parseArgs(['--databases', '200', '--schemas', '50', '--tables', '20', '--keep', '--yes-throwaway-database']);
  assert.deepEqual([opts.databases, opts.schemas, opts.tables, opts.keep, opts.confirmed], [200, 50, 20, true, true]);
  assert.throws(() => parseArgs(['--databases', '0']), /at least 1/);
  assert.throws(() => parseArgs(['--schemas']), /at least 1/);
  assert.throws(() => parseArgs(['--rows', '1']), /Unknown option/);
});

test('generated names are unique plain identifiers', () => {
  const schemas = schemaNames(200, 50);
  assert.equal(new Set(schemas).size, 10_000);
  assert.equal(schemas[0], 'scx_d001_s01');
  assert.equal(schemas.at(-1), 'scx_d200_s50');
  const names = Array.from({ length: 45 }, (_, i) => tableName(i));
  assert.equal(new Set(names).size, 45);
  assert.equal(names[TABLE_NAMES.length], `${TABLE_NAMES[0]}_2`);
  assert.ok([...schemas.slice(0, 5), ...names].every((n) => /^[a-z][a-z0-9_]*$/.test(n)));
});

test('a schema is created with its tables in bounded statements', () => {
  const statements = schemaStatements('scx_d01_s01', TABLES_PER_STATEMENT + 1);
  assert.equal(statements.length, 3);
  assert.equal(statements[0], 'CREATE SCHEMA scx_d01_s01');
  assert.equal(statements[1].split(';').length, TABLES_PER_STATEMENT);
  assert.match(statements[2], /^CREATE TABLE scx_d01_s01\./);
});

test('expected matches follow the table names', () => {
  assert.equal(expectedMatches({ databases: 200, schemas: 50, tables: 20 }), 20_000);
  assert.equal(expectedMatches({ databases: 1, schemas: 1, tables: 3 }), 0);
});

const result = (first) => ({
  size: { databases: 2, schemas: 3, tables: 20 },
  build: { ms: 1500, reused: false },
  searches: [
    { key: 'first', label: 'first page', ms: 900, found: 12, expected: 12, partial: null, ...first },
    { key: 'far', label: 'page 100', ms: 9000, found: 12, expected: 12, partial: null },
  ],
  listingsKept: 6,
});

test('the first page is judged: its count and its time', () => {
  assert.deepEqual(judge(result()), []);
  assert.equal(judge(result({ found: 11 })).length, 1);
  assert.equal(judge(result({ partial: 'timeout' })).length, 1);
  assert.match(judge(result({ ms: 3000 }))[0], /took 3\.00 s, not under 3\.00 s/);
  assert.equal(judge(result({ ms: 4000, partial: 'timeout' })).length, 2);
  assert.equal(judge({ searches: [] }).length, 1);
  assert.match(formatReport(result()).text, /2 databases x 3 schemas x 20 tables = 120 tables \(built in 1\.50 s\)/);
  assert.match(formatReport(result({ found: 0 })).text, /Checks missed/);
});

test('the script does not run without the throwaway flag', () => {
  const script = fileURLToPath(new URL('../semantic-context-scale-check.mjs', import.meta.url));
  const run = spawnSync(process.execPath, [script], { encoding: 'utf8' });
  assert.equal(run.status, 2);
  assert.match(run.stderr, /--yes-throwaway-database/);
});
