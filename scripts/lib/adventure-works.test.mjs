// node --test scripts/lib/
// The two scripts of examples/adventure-works, on small inline files. No network, no database.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { buildSql, checkSha256, copyLines, copyValue, decode, parseRecords } from '../../examples/adventure-works/lib/build-sql.mjs';
import { TABLES } from '../../examples/adventure-works/lib/tables.mjs';
import { apiRoot, importQueries, parseArgs, parseQueries } from '../../examples/adventure-works/lib/verified-queries.mjs';

const KIT = fileURLToPath(new URL('../../examples/adventure-works/', import.meta.url));
const run = (script, args, env = {}) => spawnSync(process.execPath, [join(KIT, script), ...args], { encoding: 'utf8', env: { ...process.env, ...env } });

// ─── build-sql ───

const REVIEW = {
  name: 'Review',
  file: 'Review.csv',
  rows: 2,
  columns: [
    { name: 'id', type: 'integer' },
    { name: 'group', type: 'text' },
    { name: 'computed', skip: true },
    { name: 'comments', type: 'text', multiline: true },
    { name: 'day', type: 'date' },
  ],
  key: ['id'],
  refs: [['id', 'other', 'id']],
};
const REVIEW_TEXT = '1\ta\\b\t9\tone\n\ntwo\t2013-09-18 00:00:00\n2\t\t9\tthree\t2013-11-13 10:17:21.510000000\n';

test('a line break inside a multiline column does not end a record', () => {
  assert.deepEqual(parseRecords(REVIEW, REVIEW_TEXT), [
    ['1', 'a\\b', '9', 'one\n\ntwo', '2013-09-18 00:00:00'],
    ['2', '', '9', 'three', '2013-11-13 10:17:21.510000000'],
  ]);
});

test('a record with too few or too many fields is an error that says where', () => {
  const table = { file: 'x.csv', columns: [{ name: 'a' }, { name: 'b' }, { name: 'c' }] };
  assert.throws(() => parseRecords(table, '1\t2\t3\n4\t5\n6\t7\t8\n'), /x\.csv, record 2: the line ends inside b/);
  assert.throws(() => parseRecords(table, '1\t2\t3\t4\n'), /record 1: more than 3 fields/);
  assert.throws(() => parseRecords(table, '1\t2\t3\n4\t5'), /record 2: 2 fields, expected 3/);
});

test('UTF-16 files with a byte order mark and CRLF are read', () => {
  const table = { utf16: true, file: 'x.csv', columns: [{ name: 'a' }, { name: 'b' }] };
  assert.deepEqual(parseRecords(table, decode(table, Buffer.from('\uFEFF1\tأ\r\n2\té\r\n', 'utf16le'))), [
    ['1', 'أ'],
    ['2', 'é'],
  ]);
});

test('values are escaped and converted for COPY', () => {
  const text = { name: 't', type: 'text' };
  assert.equal(copyValue(text, ''), '\\N');
  assert.equal(copyValue(text, 'NULL'), 'NULL');
  assert.equal(copyValue(text, 'R '), 'R ');
  assert.equal(copyValue(text, '\\N a\tb\nc\r"d"'), '\\\\N a\\tb\\nc\\r"d"');
  assert.equal(copyValue({ ...text, trim: true }, 'en    '), 'en');
  assert.equal(copyValue({ ...text, uuid: true }, '{694215B7-08F7-4C0D-ACB1-D734BA44C0C8}'), '694215b7-08f7-4c0d-acb1-d734ba44c0c8');
  assert.equal(copyValue({ name: 'd', type: 'date' }, '2011-05-31 00:00:00'), '2011-05-31');
  assert.equal(copyValue({ name: 'b', type: 'boolean' }, '1'), 't');
  assert.equal(copyValue({ name: 'b', type: 'boolean' }, '0'), 'f');
  assert.equal(copyValue({ name: 'n', type: 'numeric(19,4)' }, '20565.6206'), '20565.6206');
  assert.throws(() => copyValue({ name: 'n', type: 'numeric(19,4)' }, '1,5'), /n: "1,5" is not of type numeric/);
  assert.throws(() => copyValue({ name: 'i', type: 'integer' }, '1.5'), /i: "1.5" is not of type integer/);
});

test('the number of rows is checked', () => {
  assert.throws(() => copyLines({ ...REVIEW, rows: 3 }, REVIEW_TEXT), /Review\.csv has 2 rows, expected 3/);
});

test('the SQL is one transaction that creates, loads and links, and never drops', () => {
  const other = { name: 'other', file: 'other.csv', rows: 1, columns: [{ name: 'id', type: 'integer' }], key: ['id'] };
  const sql = buildSql([other, REVIEW], { 'other.csv': '1\n', 'Review.csv': REVIEW_TEXT });
  assert.match(sql, /^\\set ON_ERROR_STOP on$/m);
  assert.match(sql, /current_database\(\) <> 'adventureworks'/);
  assert.ok(sql.includes('CREATE TABLE main."Review" (\n  "id" integer,\n  "group" text,\n  "comments" text,\n  "day" date,\n  PRIMARY KEY ("id")\n);'));
  assert.ok(
    sql.includes('COPY main."Review" ("id", "group", "comments", "day") FROM stdin;\n1\ta\\\\b\tone\\n\\ntwo\t2013-09-18\n2\t\\N\tthree\t2013-11-13\n\\.\n'),
  );
  assert.ok(sql.includes('ALTER TABLE main."Review" ADD FOREIGN KEY ("id") REFERENCES main."other" ("id");'));
  assert.ok(sql.indexOf('\nBEGIN;') < sql.indexOf('CREATE SCHEMA') && sql.trimEnd().endsWith('COMMIT;'));
  assert.doesNotMatch(sql, /\bDROP\b|CREATE TABLE IF NOT EXISTS/i);
});

test('the table list is consistent: keys and references exist, a referenced column is a key', () => {
  assert.equal(TABLES.length, 13);
  const byName = new Map(TABLES.map((t) => [t.name, t]));
  for (const table of TABLES) {
    const loaded = table.columns.filter((c) => !c.skip).map((c) => c.name);
    assert.match(table.sha256, /^[0-9a-f]{64}$/);
    for (const column of [...table.key, ...(table.refs ?? []).map((r) => r[0])]) assert.ok(loaded.includes(column), `${table.name}.${column}`);
    for (const [, target, column] of table.refs ?? []) assert.deepEqual(byName.get(target)?.key, [column]);
  }
});

test('the semantic model reads the tables and columns that build-sql makes, with their types', () => {
  const datasets = readFileSync(join(KIT, 'semantic-model.yaml'), 'utf8').split(/^ {6}- name: (?=\S+\n {8}fields:)/m).slice(1);
  for (const table of TABLES) {
    const dataset = datasets.find((d) => d.startsWith(`${table.name}\n`));
    assert.ok(dataset?.includes(`source: adventureworks.main.${table.name}\n`), table.name);
    const fields = dataset.split(/^ {10}- name: /m).slice(1).map((f) => [
      /expression: (\S+)\n/.exec(f)[1],
      /data_type\\?":\\?"(\w+)/.exec(f)[1],
    ]);
    const columns = table.columns.filter((c) => !c.skip).map((c) => [c.name, c.type.replace(/\(.*/, '')]);
    assert.deepEqual(fields.sort(), columns.sort(), table.name);
  }
});

test('a file with a wrong checksum stops the build and writes nothing', () => {
  const bytes = Buffer.from('1\n');
  const sha256 = createHash('sha256').update(bytes).digest('hex');
  assert.doesNotThrow(() => checkSha256({ file: 'x.csv', sha256 }, bytes));
  assert.throws(() => checkSha256({ file: 'x.csv', sha256 }, Buffer.from('2\n')), /x\.csv is not the expected file/);

  const dir = mkdtempSync(join(tmpdir(), 'adventure-works-'));
  try {
    for (const { file } of TABLES) writeFileSync(join(dir, file), 'x');
    const before = readdirSync(dir);
    const r = run('build-sql.mjs', ['--from', dir, '--out', join(dir, 'out.sql')]);
    assert.equal(r.status, 1);
    assert.match(r.stderr, /CountryRegionCurrency\.csv is not the expected file[\s\S]*Nothing was written/);
    assert.deepEqual(readdirSync(dir), before);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('build-sql refuses a call it does not understand', () => {
  for (const args of [[], ['--out'], ['--out', 'x.sql', '--force']]) assert.equal(run('build-sql.mjs', args).status, 2, args.join(' '));
});

// ─── import-queries ───

const FILE = `# Questions
queries:
  - id: aw01
    question: How many orders are there?
    sql: |
      SELECT COUNT(*)

      FROM main.salesorderheader -- "all": every one
        WHERE 1 = 1
    notes: "Sales: \\"all\\" of them # really"

  # the second
  - id: aw02
    question: "Sales by territory: which is first?"
    sql: |
      SELECT 1
`;

test('the question file is read', () => {
  const expected = [
    {
      id: 'aw01',
      question: 'How many orders are there?',
      sql: 'SELECT COUNT(*)\n\nFROM main.salesorderheader -- "all": every one\n  WHERE 1 = 1',
      notes: 'Sales: "all" of them # really',
    },
    { id: 'aw02', question: 'Sales by territory: which is first?', sql: 'SELECT 1' },
  ];
  assert.deepEqual(parseQueries(FILE), expected);
  assert.deepEqual(parseQueries(FILE.replaceAll('\n', '\r\n')), expected);
});

test('the questions of the kit are read, and none is relative to today', () => {
  const queries = parseQueries(readFileSync(join(KIT, 'verified-queries.yaml'), 'utf8'));
  assert.ok(queries.length >= 5, 'a benchmark suite needs 5');
  for (const { id, question, sql } of queries) {
    assert.match(sql, /^(SELECT|WITH)\b/i, id);
    assert.doesNotMatch(sql, /\b(now\s*\(|current_date|current_timestamp)/i, id);
    assert.doesNotMatch(question, /\b(today|yesterday|(last|this|current|past) (week|month|quarter|year))\b/i, id);
  }
});

test('anything else in the question file is refused with its line', () => {
  const query = (body) => `queries:\n  - id: a\n${body}`;
  const cases = [
    ['', /no query/],
    ['items:\n', /^line 1: expected "queries:"/],
    ['queries:\n- id: a\n', /^line 2: expected/],
    ['queries:\n    question: abc\n', /^line 2: expected/],
    ['queries:\n  - id: a b\n', /^line 2: the id/],
    [query('    question: abc\n'), /^line 2: a has no sql/],
    [query('    title: abc\n'), /^line 3: expected/],
    [query('    question: a: b\n'), /^line 3: put this text in double quotes/],
    [query("    question: 'abc'\n"), /^line 3: put this text in double quotes/],
    [query('    question: >\n      abc\n'), /^line 3: put this text in double quotes/],
    [query('    question: abc # note\n'), /^line 3: put this text in double quotes/],
    [query('    question: "abc" # note\n'), /^line 3: the quoted text/],
    [query('    question:\n      abc\n'), /^line 3: the value is missing/],
    [query('    question: abc\n      more\n'), /^line 4: expected/],
    [query('    question: abc\n    question: abd\n'), /^line 4: question is given twice/],
    [query('    sql: SELECT 1\n'), /^line 3: write "sql: \|"/],
    [query('    sql: |\n        SELECT 1\n'), /^line 4: the SQL must start here/],
    [query('    sql: |\n    question: abc\n'), /^line 3: sql must have/],
    [`${FILE}  - id: aw02\n`, /the id aw02 is used twice/],
    [`${FILE}  - id: aw03\n    question: "how many ORDERS are there? "\n`, /the question is in the file twice/],
  ];
  for (const [source, message] of cases) assert.throws(() => parseQueries(source), { message }, source);
});

test('the options and the address are checked, and no message holds the token', () => {
  const id = '11111111-2222-3333-4444-555555555555';
  const env = { KNECTA_URL: 'https://knecta.example.com/', KNECTA_PAT: ' pat_abc ' };
  const opts = parseArgs(['--ontology', id, '--dry-run'], env);
  assert.deepEqual([opts.root, opts.token, opts.ontologyId, opts.dryRun], ['https://knecta.example.com/api', 'pat_abc', id, true]);
  assert.equal(apiRoot('http://localhost:8319/api/'), 'http://localhost:8319/api');
  assert.throws(() => parseArgs([], env), /--ontology/);
  assert.throws(() => parseArgs(['--ontology', id, '--yes'], env), /Unknown option/);
  assert.throws(() => parseArgs(['--ontology', id], { KNECTA_PAT: 'pat_abc' }), /KNECTA_URL/);
  assert.throws(() => parseArgs(['--ontology', id], { ...env, KNECTA_PAT: 'pat abc' }), (e) => /KNECTA_PAT/.test(e.message) && !e.message.includes('pat abc'));
  const r = run('import-queries.mjs', [], { KNECTA_URL: '', KNECTA_PAT: 'pat_abc' });
  assert.equal(r.status, 2);
  assert.doesNotMatch(r.stdout + r.stderr, /pat_abc/);
});

/** A stand-in for the API. `answer` gives the status and body of each POST. */
function api(items, answer = () => [201, { data: {} }]) {
  const posts = [];
  const fetch = async (url, init) => {
    assert.equal(url, 'https://k/api/ontologies/o/verified-queries');
    assert.equal(init.headers.Authorization, 'Bearer t');
    if (init.method === 'GET') return Response.json({ data: { items, total: items.length } });
    const body = JSON.parse(init.body);
    posts.push(body);
    const [status, json] = answer(body);
    return Response.json(json, { status });
  };
  return { posts, options: { root: 'https://k/api', token: 't', ontologyId: 'o', queries: parseQueries(FILE), fetch } };
}

test('only missing questions are added, with the fields the API takes', async () => {
  const { posts, options } = api([{ question: ' how many orders ARE there?' }]);
  const result = await importQueries(options);
  assert.deepEqual(posts, [{ question: 'Sales by territory: which is first?', sql: 'SELECT 1' }]);
  assert.deepEqual([result.added, result.present, result.refused], [1, 1, []]);
});

test('a dry run sends no question', async () => {
  const { posts, options } = api([]);
  const result = await importQueries({ ...options, dryRun: true });
  assert.deepEqual([posts, result.missing, result.added], [[], ['aw01', 'aw02'], 0]);
});

test('a refused question is reported with the message of the API and the others are added', async () => {
  const { options } = api([], (body) =>
    body.notes ? [400, { code: 'BAD_REQUEST', message: 'The SQL failed the warehouse dry run', details: { stage: 'dry_run', error: 'no such table' } }] : [201, { data: {} }],
  );
  const result = await importQueries(options);
  assert.equal(result.added, 1);
  assert.deepEqual(result.refused, [{ id: 'aw01', message: 'HTTP 400: The SQL failed the warehouse dry run: no such table' }]);
});

test('without the permission to write, or without an answer, it stops', async () => {
  const denied = api([], () => [403, { code: 'FORBIDDEN', message: 'Insufficient permissions' }]);
  await assert.rejects(importQueries(denied.options), /HTTP 403: Insufficient permissions/);
  assert.equal(denied.posts.length, 1);
  const down = Object.assign(new TypeError('fetch failed'), { cause: { code: 'ECONNREFUSED' } });
  await assert.rejects(importQueries({ ...denied.options, fetch: () => Promise.reject(down) }), /no answer from Knecta \(ECONNREFUSED\)/);
  const page = () => Promise.resolve(new Response('<html></html>'));
  await assert.rejects(importQueries({ ...denied.options, fetch: page }), /does not answer like Knecta/);
});
