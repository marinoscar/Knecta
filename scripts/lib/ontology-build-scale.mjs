// Pure parts of scripts/ontology-build-scale-check.mjs (#700): the options, the
// generated semantic model, the targets of epic #690 and the report. No I/O
// here, so node:test can cover it.

export const TARGETS = Object.freeze({
  maxLoopBlockMs: 1000, // the API never stops answering for a second or more
  maxPeakRssMb: 1300, // process memory, under the 1.5 GB container limit
  heapLimitMb: 1024, // NODE_OPTIONS=--max-old-space-size of the measured process
  maxSeedTransactionMs: 30_000, // "well under" the 60 s limit of the seed transaction: half of it
  maxSliceBytes: 300 * 1024, // no business slice response exceeds 300 KB
  maxDeleteAnswerMs: 2000, // a deletion answers at once and runs in the background (epic #744)
});

/** The five steps of a build, in order (epic #690, D2). */
export const BUILD_STEP_KEYS = Object.freeze(['load_graph', 'embed_graph', 'seed_concepts', 'project_concepts', 'embed_concepts']);
/** The five steps of a deletion, in order (epic #744, D6). */
export const DELETION_STEP_KEYS = Object.freeze(['take_out_of_use', 'delete_graph', 'delete_glossary', 'delete_chats', 'delete_rest']);

export const USAGE = `Usage: node scripts/ontology-build-scale-check.mjs --tables N --yes-throwaway-database
  --tables N               tables of the generated semantic model (required)
  --fields N               fields per table (default 20)
  --embedding-delay-ms N   wait of the stub embedding provider per call (default 0)
  --extra-checks           also open the ontology page, rebuild and delete
  --chats N                with --extra-checks: chats on the ontology before the deletion, each with
                           6 messages and 8 traces of 20 KB of prompt (default 0)
  --yes-throwaway-database required: POSTGRES_DB and Neo4j may be written to and thrown away

Needs apps/api built, and POSTGRES_HOST, POSTGRES_DB (migrations applied), POSTGRES_USER,
POSTGRES_PASSWORD, NEO4J_HOST, NEO4J_PORT, NEO4J_USER, NEO4J_PASSWORD.
Exit 0: every target met. 1: a target missed. 2: not run or not cleaned up. 130: interrupted.`;

/** Parse argv (without node and script) into options. Throws on a bad one. */
export function parseArgs(argv) {
  const opts = { tables: null, fields: 20, embeddingDelayMs: 0, extraChecks: false, chats: 0, confirmed: false, help: false };
  const count = (flag, value, min) => {
    const n = Number(value);
    if (value === undefined || value === '' || !Number.isInteger(n) || n < min) throw new Error(`${flag} needs a whole number of at least ${min}`);
    return n;
  };
  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i];
    if (a === '--tables') opts.tables = count(a, argv[++i], 1);
    else if (a === '--fields') opts.fields = count(a, argv[++i], 2); // id and parent_id
    else if (a === '--embedding-delay-ms') opts.embeddingDelayMs = count(a, argv[++i], 0);
    else if (a === '--extra-checks') opts.extraChecks = true;
    else if (a === '--chats') opts.chats = count(a, argv[++i], 0);
    else if (a === '--yes-throwaway-database') opts.confirmed = true;
    else if (a === '--help' || a === '-h') opts.help = true;
    else throw new Error(`Unknown option ${a}`);
  }
  if (!opts.help && opts.tables === null) throw new Error('--tables is required');
  if (opts.chats > 0 && !opts.extraChecks) throw new Error('--chats needs --extra-checks: only that deletes the ontology');
  return opts;
}

/**
 * The semantic model of the epic's measurements: T tables of F fields, each
 * table pointing at a parent (four children per table).
 */
export function generateModel(tables, fields) {
  const datasets = Array.from({ length: tables }, (_, t) => ({
    name: `table_${t}`,
    source: `db.public.table_${t}`,
    description: `Records of business object number ${t}, as captured by the operational system for reporting and audit.`,
    primary_key: ['id'],
    ai_context: { synonyms: [`object ${t}`, `entity ${t}`, `record ${t}`] },
    fields: Array.from({ length: fields }, (_, f) => {
      const name = f === 0 ? 'id' : f === 1 ? 'parent_id' : `attr_${t}_${f}`;
      return {
        name,
        label: name.replace(/_/g, ' '),
        description: `The value of attribute ${f} for business object ${t}, kept for analysis and used in filters and groupings.`,
        expression: { dialects: [{ dialect: 'ANSI_SQL', expression: name }] },
        ai_context: { synonyms: [`property ${f} of ${t}`, `field ${f} ${t}`] },
      };
    }),
  }));
  const relationships = Array.from({ length: tables - 1 }, (_, i) => ({
    name: `rel_${i + 1}`,
    from: `table_${i + 1}`,
    to: `table_${Math.floor(i / 4)}`,
    from_columns: ['parent_id'],
    to_columns: ['id'],
  }));
  return { version: '0.1.1', semantic_model: [{ name: 'scale', description: 'scale test', datasets, relationships, metrics: [] }] };
}

/**
 * Longest block of the main thread inside [from, to]. A block is
 * { from, to } in ms; only the part inside the window counts.
 */
export function longestBlock(blocks, from = -Infinity, to = Infinity) {
  let longest = 0;
  for (const b of blocks) longest = Math.max(longest, Math.min(b.to, to) - Math.max(b.from, from));
  return Math.round(longest);
}

/**
 * Peak heap and process memory (MB of 10^6 bytes) over the samples that
 * overlap [from, to]. A sample { from, to, heap, rss } in bytes covers the
 * time since the one before it.
 */
export function peakMemory(samples, from = -Infinity, to = Infinity) {
  let heap = 0;
  let rss = 0;
  for (const s of samples) {
    if (s.to <= from || s.from >= to) continue;
    heap = Math.max(heap, s.heap);
    rss = Math.max(rss, s.rss);
  }
  return { peakHeapMb: Math.round(heap / 1e6), peakRssMb: Math.round(rss / 1e6) };
}

function limits(m, what, targets) {
  const misses = [];
  if (m.blockMs >= targets.maxLoopBlockMs) misses.push(`${what}: main thread blocked ${m.blockMs} ms (target < ${targets.maxLoopBlockMs} ms)`);
  if (m.peakRssMb >= targets.maxPeakRssMb) misses.push(`${what}: process memory ${m.peakRssMb} MB (target < ${targets.maxPeakRssMb} MB)`);
  return misses;
}

/** Misses of one build (a create or a rebuild). */
function judgeBuild(run, targets) {
  const at = run.name;
  const misses = [];
  if (run.error) misses.push(`${at}: failed (${run.error})`);
  if (!run.finished) return [...misses, `${at}: did not end`, ...limits(run, at, targets)];
  for (const key of BUILD_STEP_KEYS) {
    const step = run.steps.find((s) => s.key === key);
    if (step?.state !== 'done') misses.push(`${at}: step ${key} is ${step ? step.state : 'missing'}${step?.errorCode ? ` (${step.errorCode})` : ''}`);
  }
  if (run.buildStatus !== 'completed') misses.push(`${at}: stored build is ${run.buildStatus ?? 'missing'}, not completed`);
  if (run.ontologyStatus !== 'ready') misses.push(`${at}: ontology is ${run.ontologyStatus ?? 'missing'}, not ready`);
  if (run.projectionStale !== false) misses.push(`${at}: projection_stale is ${run.projectionStale ?? 'unknown (no business model)'}`);
  if (run.seedTransactionMs == null) {
    // A rebuild of an ontology with concepts only checks them: no seed transaction.
    if (run.name === 'create') misses.push(`${at}: the seed transaction was not measured`);
  } else if (run.seedTransactionMs >= targets.maxSeedTransactionMs) {
    misses.push(`${at}: seed transaction ${run.seedTransactionMs} ms (target < ${targets.maxSeedTransactionMs} ms)`);
  }
  return [...misses, ...limits(run, at, targets)];
}

/** Misses of the deletion. A preview has the limits of a page read, and must have counted what is there. */
function judgeDeletion(d, chats, targets) {
  const misses = [];
  for (const p of d.previews) {
    if (p.error) misses.push(`${p.label}: failed (${p.error})`);
    else if (!p.graphCounted || p.chats !== chats) misses.push(`${p.label}: counted ${p.chats} chats of ${chats}, graph ${p.graphCounted ? 'counted' : 'not counted'}`);
    misses.push(...limits(p, p.label, targets));
  }
  if (d.error) misses.push(`delete: failed (${d.error})`);
  if (d.answer == null) misses.push('delete: the answer was not measured');
  else if (d.answer.ms >= targets.maxDeleteAnswerMs) misses.push(`delete: answered after ${d.answer.ms} ms (target < ${targets.maxDeleteAnswerMs} ms)`);
  for (const key of DELETION_STEP_KEYS) {
    const step = d.steps.find((s) => s.key === key);
    if (step?.state !== 'done') misses.push(`delete: step ${key} is ${step ? step.state : 'missing'}`);
  }
  if (d.rowsBefore === 0) misses.push('delete: no row was counted before it, so what is left is not known');
  if (d.leftRows == null || d.leftNodes == null) misses.push('delete: what is left was not counted');
  else if (d.leftRows || d.leftNodes) misses.push(`delete: left ${d.leftRows} rows and ${d.leftNodes} graph nodes`);
  return [...misses, ...limits(d, 'delete', targets)];
}

/** Every miss of a measured result, as sentences. Empty: all targets met. */
export function judge(result, targets = TARGETS) {
  const misses = [];
  if (result.crashed) misses.push(result.crashed);
  if (!result.builds.some((b) => b.name === 'create')) misses.push('create: not run');
  for (const run of result.builds) misses.push(...judgeBuild(run, targets));
  for (const read of result.reads) {
    const at = `page ${read.label}`;
    if (read.error) misses.push(`${at}: failed (${read.error})`);
    if (read.slice && read.bytes >= targets.maxSliceBytes) misses.push(`${at}: ${(read.bytes / 1024).toFixed(1)} KB (target < ${targets.maxSliceBytes / 1024} KB)`);
    misses.push(...limits(read, at, targets));
  }
  if (result.deleted) misses.push(...judgeDeletion(result.deleted, result.chats?.chats ?? 0, targets));
  if (result.extraChecks && !result.crashed) {
    if (!result.builds.some((b) => b.name === 'rebuild')) misses.push('rebuild: not run');
    if (result.reads.length === 0) misses.push('page reads: not run');
    if (!result.deleted) misses.push('delete: not run');
  }
  // Also what happened between the steps (hashing the model, the audit write).
  if (result.overall) misses.push(...limits(result.overall, 'whole run', targets));
  else misses.push('whole run: not measured');
  return misses;
}

const secs = (ms) => (ms == null ? '-' : (ms / 1000).toFixed(1));
const cell = (v) => String(v ?? '-').padStart(9);
const line = (name, state, ms, m, extra = '') =>
  `${name.padEnd(36)} ${state.padEnd(8)} ${secs(ms).padStart(8)} ${cell(m.blockMs)} ${cell(m.peakHeapMb)} ${cell(m.peakRssMb)}  ${extra}`.trimEnd();

/** The printed report: { text, misses }. */
export function formatReport(result, targets = TARGETS) {
  const out = [
    `${result.tables} tables, ${result.tables * result.fields} fields, semantic model ${result.modelMb} MB, embedding delay ${result.embeddingDelayMs} ms per call`,
  ];
  if (result.startRssMb) out.push(`process memory before the build: ${result.startRssMb} MB`);
  out.push('', `${'step'.padEnd(36)} ${'state'.padEnd(8)} ${'seconds'.padStart(8)} ${cell('block ms')} ${cell('heap MB')} ${cell('rss MB')}  counts, error code`);
  for (const run of result.builds) {
    out.push(line(run.name, run.finished ? (run.buildStatus ?? '-') : 'unended', run.ms, run, run.error ?? ''));
    for (const s of run.steps) {
      const note = [s.total ? `${s.done}/${s.total}` : null, s.errorCode].filter(Boolean).join(' ');
      out.push(line(`  ${s.key}`, s.state, s.ms, s, note));
    }
    const c = run.counts ?? {};
    const counts = Object.entries(c).map(([k, v]) => `${k} ${v}`);
    out.push(`  ontology ${run.ontologyStatus ?? '-'}, projection_stale ${run.projectionStale ?? '-'}, seed transaction ${secs(run.seedTransactionMs)} s${counts.length ? `, ${counts.join(', ')}` : ''}`);
  }
  for (const r of result.reads) out.push(line(`page ${r.label}`, r.error ? 'failed' : 'ok', r.ms, r, r.error ?? `${(r.bytes / 1024).toFixed(1)} KB`));
  if (result.deleted) {
    const d = result.deleted;
    if (result.chats) out.push(`  chats before the deletion: ${Object.entries(result.chats).map(([k, v]) => `${k} ${v}`).join(', ')}`);
    for (const p of d.previews) out.push(line(p.label, p.error ? 'failed' : 'ok', p.ms, p, p.error ?? ''));
    out.push(line('delete, whole', d.error ? 'failed' : 'ok', d.ms, d, d.error ?? `left ${d.leftRows ?? '?'} of ${d.rowsBefore ?? '?'} rows, ${d.leftNodes ?? '?'} graph nodes`));
    if (d.answer) out.push(line('  answer (202)', 'ok', d.answer.ms, d.answer, `${d.answer.ms} ms`));
    for (const s of d.steps) out.push(line(`  ${s.key}`, s.state, s.ms, s, s.total ? `${s.done}/${s.total}` : ''));
    if (d.polls) out.push(`  progress read ${d.polls.count} times while it ran, the slowest in ${d.polls.slowestMs} ms`);
  }
  if (result.overall) out.push(line('whole run', '-', result.overall.ms, result.overall));

  const misses = judge(result, targets);
  out.push(
    '',
    `targets: all five steps done, block < ${targets.maxLoopBlockMs} ms, process memory < ${targets.maxPeakRssMb} MB (heap limit ${targets.heapLimitMb} MB), seed transaction < ${targets.maxSeedTransactionMs / 1000} s, delete answered < ${targets.maxDeleteAnswerMs} ms and nothing left`,
    ...misses.map((m) => `MISS: ${m}`),
    misses.length === 0 ? 'RESULT: all targets met' : `RESULT: ${misses.length} target(s) missed`,
  );
  return { text: out.join('\n'), misses };
}

/** NODE_OPTIONS with the heap limit of the measured process, any other limit removed. */
export function withHeapLimit(nodeOptions = '', mb = TARGETS.heapLimitMb) {
  const rest = nodeOptions.replace(/--max[-_]old[-_]space[-_]size(=|\s+)\d+/g, '').trim();
  return [rest, `--max-old-space-size=${mb}`].filter(Boolean).join(' ');
}
