import { test } from 'node:test';
import assert from 'node:assert/strict';
import { TARGETS, median, judge, formatReport, parseArgs } from './ontology-scale.mjs';

test('median of odd, even and empty lists', () => {
  assert.equal(median([3, 1, 2]), 2);
  assert.equal(median([1, 2, 3, 4]), 2.5);
  assert.equal(median([]), 0);
});

test('judge passes a call inside every target', () => {
  assert.equal(judge({ label: 'summary', coldMs: 120, warmMs: [10, 12], bytes: 4000 }).ok, true);
});

test('judge flags time, size, canvas and page-size misses', () => {
  assert.match(judge({ label: 'a', coldMs: 600, warmMs: [], bytes: 1 }).failures[0], /cold 600 ms/);
  assert.match(judge({ label: 'a', coldMs: 1, warmMs: [900, 900, 900], bytes: 1 }).failures[0], /warm median/);
  assert.match(judge({ label: 'a', coldMs: 1, bytes: TARGETS.maxBytes }).failures[0], /KB/);
  assert.match(judge({ label: 'a', coldMs: 1, bytes: 1, concepts: 151 }).failures[0], /151 concepts/);
  assert.match(judge({ label: 'a', coldMs: 1, bytes: 1, items: 51 }).failures[0], /51 items/);
});

test('a call that was not measured is reported, not failed', () => {
  const { text, misses } = formatReport([{ label: 'search', notMeasured: 'no embedding provider' }]);
  assert.equal(misses, 0);
  assert.match(text, /NOT MEASURED \(no embedding provider\)/);
});

test('formatReport counts misses', () => {
  const { text, misses } = formatReport([
    { label: 'summary', coldMs: 10, warmMs: [5], bytes: 100 },
    { label: 'overview', coldMs: 900, warmMs: [5], bytes: 100 },
  ]);
  assert.equal(misses, 1);
  assert.match(text, /RESULT: 1 target\(s\) missed/);
});

test('parseArgs reads env defaults and flags', () => {
  const o = parseArgs(['--seed', '--runs', '3', '--ontology', 'x'], { KNECTA_PAT: 'pat_1', KNECTA_API_URL: 'http://h/api/' });
  assert.deepEqual([o.seed, o.runs, o.ontologyId, o.token, o.baseUrl], [true, 3, 'x', 'pat_1', 'http://h/api']);
  assert.throws(() => parseArgs(['--nope']), /Unknown option/);
});
