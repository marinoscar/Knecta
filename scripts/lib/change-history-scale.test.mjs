import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { TARGETS, figuresOf, formatReport, judge, median, parseArgs, versionsToFarthest } from './change-history-scale.mjs';

const write = (over = {}) => ({ name: 'bulk', target: 'maxAddedMs', ms: [1300, 1200, 1900], withoutMs: [400, 300, 500], ...over });
const read = (over = {}) => ({ name: 'rebuild', target: 'maxRebuildMs', ms: [200, 300], ...over });
const result = (over = {}) => ({
  datasets: 500,
  fields: 10,
  versions: 10_000,
  modelMb: 1.7,
  fsync: 'on',
  expected: ['bulk', 'rebuild'],
  measures: [write(), read()],
  ...over,
});

test('parseArgs has the size of the spec as its default and keeps the confirmation off', () => {
  assert.deepEqual(parseArgs([]), { datasets: 500, fields: 10, versions: 10_000, repeats: 5, confirmed: false, help: false });
  assert.deepEqual(parseArgs(['--datasets', '100', '--fields', '49', '--versions', '1000', '--repeats', '3', '--yes-throwaway-database']), {
    datasets: 100,
    fields: 49,
    versions: 1000,
    repeats: 3,
    confirmed: true,
    help: false,
  });
});

test('parseArgs refuses what it cannot measure', () => {
  assert.throws(() => parseArgs(['--datasets', 'many']), /whole number/);
  assert.throws(() => parseArgs(['--fields']), /whole number/);
  assert.throws(() => parseArgs(['--fields', '1']), /at least 2/);
  assert.throws(() => parseArgs(['--repeats', '0']), /at least 1/);
  assert.throws(() => parseArgs(['--wipe']), /Unknown option/);
  // A version with more elements lists none of them, and that is quicker
  assert.throws(() => parseArgs(['--datasets', '501']), /At most 5000 fields/);
});

test('median', () => {
  assert.equal(median([3, 1, 2]), 2);
  assert.equal(median([4, 1, 2, 3]), 2.5);
  assert.equal(median([10, 9]), 9.5);
  assert.equal(median([]), null);
});

test('versionsToFarthest leads to the version before the next full copy', () => {
  assert.deepEqual([1, 23, 24, 25, 26].map((v) => versionsToFarthest(v)), [23, 1, 0, 24, 23]);
});

test('the cost of history is the difference of the two medians', () => {
  assert.deepEqual(figuresOf(write()), { took: 1300, without: 400, added: 900 });
  assert.deepEqual(figuresOf(read()), { took: 250, without: null, added: null });
});

test('judge holds each measure against its own target', () => {
  assert.deepEqual(judge(result()), []);
  assert.deepEqual(judge(result({ measures: [write({ ms: [1900] }), read({ ms: [2000] })] })), []); // at the limit
  assert.deepEqual(judge(result({ measures: [write({ ms: [1901] }), read({ ms: [2001] })] })), [
    'bulk: 1501 ms added (target at most 1500 ms)',
    'rebuild: 2001 ms (target at most 2000 ms)',
  ]);
  assert.equal(TARGETS.maxAddedMs, 1500);
  assert.equal(TARGETS.maxRebuildMs, 2000);
  assert.equal(TARGETS.maxListMs, 500);
});

test('what was not measured is a miss, never a pass', () => {
  assert.deepEqual(judge(result({ measures: [write()] })), ['rebuild: not measured']);
  assert.deepEqual(judge(result({ measures: [write({ withoutMs: [] }), read({ ms: [] })] })), ['bulk: not measured', 'rebuild: not measured']);
  assert.deepEqual(judge(result({ measures: [write(), read({ target: 'maxOther' })] })), ['rebuild: not measured']);
  assert.deepEqual(judge(result({ failed: 'failed: no database' })), ['failed: no database']);
});

test('the report names the size, the range and the misses, and says when fsync is off', () => {
  const ok = formatReport(result({ fsync: 'off' }));
  assert.match(ok.text, /500 datasets, 5000 fields/);
  assert.match(ok.text, /fsync off/);
  assert.match(ok.text, /bulk +3 +1300 +1200-1900 +400 +900 +1500/);
  assert.match(ok.text, /All targets met\./);
  assert.deepEqual(ok.misses, []);
  const missed = formatReport(result({ measures: [write({ ms: [4000] }), read()] }));
  assert.doesNotMatch(missed.text, /fsync/);
  assert.match(missed.text, /Missed 1:\n {2}- bulk: 3600 ms added/);
});

test('the script does nothing without the confirmation or without a named database', () => {
  const run = (args, env) => {
    const script = fileURLToPath(new URL('../change-history-scale-check.mjs', import.meta.url));
    return spawnSync(process.execPath, [script, ...args], { env: { PATH: process.env.PATH, ...env }, encoding: 'utf8' });
  };
  const refused = run([], { POSTGRES_HOST: 'x', POSTGRES_DB: 'x' });
  assert.equal(refused.status, 2);
  assert.match(refused.stderr, /--yes-throwaway-database/);
  const unnamed = run(['--yes-throwaway-database'], {});
  assert.equal(unnamed.status, 2);
  assert.match(unnamed.stderr, /POSTGRES_DB/);
  assert.equal(run(['--help'], {}).status, 0);
});
