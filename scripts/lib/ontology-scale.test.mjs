import { test } from 'node:test';
import assert from 'node:assert/strict';
import { TARGETS, median, judge, formatReport, parseArgs, seedLayer } from './ontology-scale.mjs';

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

/** The write service as the script uses it: a versioned layer, and a projection that only refreshProjection changes. */
function fakeWriter({ layer = null, refreshFails = false } = {}) {
  const state = { model: layer && { version: layer.version, projectionStale: false }, names: layer?.names ?? [], projected: layer?.names ?? [], calls: [] };
  return {
    state,
    readModel: async () => state.model && { ...state.model },
    writer: {
      async seed(id, documents, mode, userId, { expectedLayerVersion = 0 } = {}) {
        state.calls.push(['seed', id, mode, userId, expectedLayerVersion]);
        if (expectedLayerVersion !== (state.model?.version ?? 0)) throw new Error('409 stale');
        const next = documents.ontology.concepts.map((c) => c.name);
        const diff = { added: next.filter((n) => !state.names.includes(n)), changed: [], removed: state.names.filter((n) => !next.includes(n)) };
        state.model = { version: expectedLayerVersion + 1, projectionStale: false };
        state.names = next;
        return { diff, layerVersion: state.model.version };
      },
      async refreshProjection(id, touched) {
        state.calls.push(['refreshProjection', id, touched]);
        if (refreshFails) state.model.projectionStale = true;
        else state.projected = [...state.projected.filter((n) => !touched.includes(n)), ...touched.filter((n) => state.names.includes(n))];
      },
    },
  };
}
const document = () => ({ name: 'Large', concepts: [{ name: 'Well' }, { name: 'Field' }] });

test('seedLayer seeds over the stored version and removes the old concepts from the projection', async () => {
  const { state, readModel, writer } = fakeWriter({ layer: { version: 4, names: ['Orders', 'Well'] } });
  const seeded = await seedLayer({ ontologyId: 'o1', readModel, buildDocument: document, writer });
  assert.deepEqual(state.calls, [
    ['seed', 'o1', 'replace', null, 4],
    ['refreshProjection', 'o1', ['Well', 'Field', 'Orders']],
  ]);
  assert.deepEqual([...state.projected].sort(), ['Field', 'Well']);
  assert.deepEqual(seeded, { replacedVersion: 4, layerVersion: 5, concepts: 2, added: 1, changed: 0, removed: 1 });
});

test('seedLayer runs on an ontology without a business layer, and again with nothing to change', async () => {
  const { state, readModel, writer } = fakeWriter();
  assert.equal((await seedLayer({ ontologyId: 'o1', readModel, buildDocument: document, writer })).layerVersion, 1);
  state.projected = []; // the first run stopped before its refresh
  const again = await seedLayer({ ontologyId: 'o1', readModel, buildDocument: document, writer });
  assert.deepEqual([again.replacedVersion, again.layerVersion, again.added, again.removed], [1, 2, 0, 0]);
  assert.deepEqual(state.projected, ['Well', 'Field']);
});

test('seedLayer fails when the projection was not refreshed', async () => {
  const { readModel, writer } = fakeWriter({ refreshFails: true });
  await assert.rejects(seedLayer({ ontologyId: 'o1', readModel, buildDocument: document, writer }), /refresh of the projection failed/);
});
