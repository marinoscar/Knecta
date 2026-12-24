import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import {
  BUILD_STEP_KEYS,
  DELETION_STEP_KEYS,
  TARGETS,
  formatReport,
  generateModel,
  judge,
  longestBlock,
  parseArgs,
  peakMemory,
  withHeapLimit,
} from './ontology-build-scale.mjs';

const measures = { ms: 1000, blockMs: 100, peakHeapMb: 300, peakRssMb: 600 };
const build = (over = {}) => ({
  name: 'create',
  ...measures,
  finished: true,
  buildStatus: 'completed',
  ontologyStatus: 'ready',
  projectionStale: false,
  seedTransactionMs: 2000,
  steps: BUILD_STEP_KEYS.map((key) => ({ key, state: 'done', done: 5, total: 5, errorCode: null, ...measures })),
  counts: { concepts: 5 },
  ...over,
});
const deleted = (over = {}) => ({
  ...measures,
  previews: [{ label: 'preview, first', chats: 0, graphCounted: true, ...measures }],
  answer: { ...measures, ms: 40 },
  steps: DELETION_STEP_KEYS.map((key) => ({ key, state: 'done', done: 5, total: 5, ...measures })),
  polls: { count: 9, slowestMs: 20 },
  rowsBefore: 50,
  leftRows: 0,
  leftNodes: 0,
  ...over,
});
const result = (over = {}) => ({
  tables: 65,
  fields: 20,
  modelMb: 0.9,
  embeddingDelayMs: 0,
  extraChecks: false,
  builds: [build()],
  reads: [],
  deleted: null,
  overall: measures,
  crashed: null,
  ...over,
});

test('parseArgs needs --tables and keeps the confirmation off by default', () => {
  assert.deepEqual(parseArgs(['--tables', '65']), { tables: 65, fields: 20, embeddingDelayMs: 0, extraChecks: false, chats: 0, confirmed: false, help: false });
  const all = parseArgs(['--tables', '500', '--fields', '10', '--embedding-delay-ms', '50', '--extra-checks', '--chats', '100', '--yes-throwaway-database']);
  assert.deepEqual(all, { tables: 500, fields: 10, embeddingDelayMs: 50, extraChecks: true, chats: 100, confirmed: true, help: false });
  assert.throws(() => parseArgs([]), /--tables is required/);
  assert.throws(() => parseArgs(['--tables', 'many']), /whole number/);
  assert.throws(() => parseArgs(['--tables']), /whole number/);
  assert.throws(() => parseArgs(['--tables', '5', '--fields', '1']), /at least 2/);
  assert.throws(() => parseArgs(['--tables', '5', '--chats', '10']), /needs --extra-checks/);
  assert.throws(() => parseArgs(['--tables', '5', '--force']), /Unknown option/);
  assert.equal(parseArgs(['--help']).help, true);
});

test('the script refuses to run without --yes-throwaway-database', () => {
  const script = fileURLToPath(new URL('../ontology-build-scale-check.mjs', import.meta.url));
  const run = spawnSync(process.execPath, [script, '--tables', '1'], { encoding: 'utf8', env: {} });
  assert.equal(run.status, 2);
  assert.match(run.stderr, /--yes-throwaway-database/);
});

test('generateModel is the model of the epic: T tables, F fields, four children per parent', () => {
  const [m] = generateModel(10, 20).semantic_model;
  assert.equal(m.datasets.length, 10);
  assert.ok(m.datasets.every((d) => d.fields.length === 20 && d.primary_key[0] === 'id'));
  assert.deepEqual(m.datasets[3].fields.slice(0, 3).map((f) => f.name), ['id', 'parent_id', 'attr_3_2']);
  assert.equal(m.relationships.length, 9);
  assert.deepEqual([m.relationships[4].from, m.relationships[4].to], ['table_5', 'table_1']);
  assert.equal(generateModel(1, 2).semantic_model[0].relationships.length, 0);
});

test('a block and a memory peak count for the windows they overlap', () => {
  const blocks = [{ from: 0, to: 200 }, { from: 900, to: 2400 }];
  assert.equal(longestBlock(blocks), 1500);
  assert.equal(longestBlock(blocks, 0, 1000), 200);
  assert.equal(longestBlock(blocks, 1000, 2000), 1000);
  assert.equal(longestBlock(blocks, 3000, 4000), 0);
  const samples = [
    { from: 0, to: 100, heap: 100e6, rss: 400e6 },
    { from: 100, to: 200, heap: 300e6, rss: 900e6 },
    { from: 200, to: 300, heap: 200e6, rss: 500e6 },
  ];
  assert.deepEqual(peakMemory(samples), { peakHeapMb: 300, peakRssMb: 900 });
  assert.deepEqual(peakMemory(samples, 200, 300), { peakHeapMb: 200, peakRssMb: 500 });
});

test('judge passes a run inside every target', () => {
  assert.deepEqual(judge(result()), []);
  assert.match(formatReport(result()).text, /RESULT: all targets met/);
});

test('judge misses on each target', () => {
  const miss = (over, pattern) => {
    const misses = judge(result(over));
    assert.ok(misses.some((m) => pattern.test(m)), `${pattern} not in ${JSON.stringify(misses)}`);
  };
  const steps = build().steps.map((s) => (s.key === 'embed_graph' ? { ...s, state: 'failed', errorCode: 'embedding_failed' } : s));
  miss({ builds: [build({ steps, buildStatus: 'partial' })] }, /step embed_graph is failed \(embedding_failed\)/);
  miss({ builds: [build({ steps: steps.slice(2) })] }, /step load_graph is missing/);
  miss({ builds: [build({ projectionStale: true })] }, /projection_stale is true/);
  miss({ builds: [build({ projectionStale: null })] }, /projection_stale is unknown/);
  miss({ builds: [build({ ontologyStatus: 'failed' })] }, /ontology is failed/);
  miss({ builds: [build({ blockMs: TARGETS.maxLoopBlockMs })] }, /blocked 1000 ms/);
  miss({ overall: { ...measures, peakRssMb: TARGETS.maxPeakRssMb } }, /process memory 1300 MB/);
  miss({ builds: [build({ seedTransactionMs: TARGETS.maxSeedTransactionMs })] }, /seed transaction/);
  miss({ builds: [build({ seedTransactionMs: null })] }, /not measured/);
  miss({ builds: [build({ finished: false, error: 'ServiceUnavailable' })] }, /did not end/);
  miss({ crashed: 'the measured process ended (SIGABRT)' }, /SIGABRT/);
  miss({ builds: [] }, /create: not run/);
  miss({ overall: null }, /not measured/);
});

test('judge wants every extra check when asked, and judges them', () => {
  const missing = judge(result({ extraChecks: true }));
  assert.deepEqual(missing, ['rebuild: not run', 'page reads: not run', 'delete: not run']);
  const full = result({
    extraChecks: true,
    builds: [build(), build({ name: 'rebuild', seedTransactionMs: null })],
    reads: [{ label: 'summary', slice: true, bytes: 100, ...measures }],
    deleted: deleted(),
  });
  assert.deepEqual(judge(full), []);
  full.reads[0].bytes = TARGETS.maxSliceBytes;
  full.deleted.leftNodes = 3;
  assert.equal(judge(full).length, 2);
});

test('judge misses on each target of the deletion', () => {
  const miss = (over, pattern, chats) => {
    const misses = judge(result({ deleted: deleted(over), chats: chats && { chats } }));
    assert.equal(misses.length, 1, JSON.stringify(misses));
    assert.match(misses[0], pattern);
  };
  assert.deepEqual(judge(result({ deleted: deleted() })), []);
  miss({ answer: { ...measures, ms: TARGETS.maxDeleteAnswerMs } }, /answered after 2000 ms/);
  miss({ answer: null }, /answer was not measured/);
  miss({ error: 'graph_unavailable' }, /failed \(graph_unavailable\)/);
  miss({ steps: deleted().steps.slice(0, 4) }, /step delete_rest is missing/);
  miss({ leftRows: 2 }, /left 2 rows and 0 graph nodes/);
  miss({ leftNodes: null }, /not counted/);
  miss({ rowsBefore: 0 }, /no row was counted/);
  miss({ blockMs: TARGETS.maxLoopBlockMs }, /blocked 1000 ms/);
  miss({}, /counted 0 chats of 7/, 7);
  const { text } = formatReport(result({ deleted: deleted(), chats: { chats: 0, messages: 0 } }));
  assert.match(text, /answer \(202\)/);
  assert.match(text, /delete_chats/);
});

test('withHeapLimit replaces any other heap limit', () => {
  assert.equal(withHeapLimit(undefined), '--max-old-space-size=1024');
  assert.equal(withHeapLimit('--max-old-space-size=8192 --trace-warnings'), '--trace-warnings --max-old-space-size=1024');
  assert.equal(withHeapLimit('--max_old_space_size 4096'), '--max-old-space-size=1024');
});
