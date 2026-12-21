// Pure parts of scripts/ontology-scale-check.mjs: the targets of epic #202
// (4.9) and the checks against them. No I/O here, so node:test can cover it.

export const TARGETS = Object.freeze({
  maxMs: 500, // summary, neighbourhood and search answer in under 500 ms
  maxBytes: 300 * 1024, // no response exceeds 300 KB
  maxCanvasConcepts: 150, // the canvas never holds more than 150 cards
  pageSize: 50, // the list pages at 50
});

/** Median of a list of numbers (0 for an empty list). */
export function median(values) {
  if (values.length === 0) return 0;
  const s = [...values].sort((a, b) => a - b);
  const m = Math.floor(s.length / 2);
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
}

/**
 * Judge one measured call.
 * call: { label, coldMs, warmMs[], bytes, notes?: string[], concepts?: number, items?: number, notMeasured?: string }
 * Returns { label, ok, measured, failures[] }.
 */
export function judge(call, targets = TARGETS) {
  if (call.notMeasured) return { label: call.label, ok: true, measured: false, failures: [], reason: call.notMeasured };
  const failures = [];
  if (call.coldMs >= targets.maxMs) failures.push(`cold ${call.coldMs.toFixed(0)} ms >= ${targets.maxMs} ms`);
  const warm = median(call.warmMs ?? []);
  if (call.warmMs?.length && warm >= targets.maxMs) failures.push(`warm median ${warm.toFixed(0)} ms >= ${targets.maxMs} ms`);
  if (call.bytes >= targets.maxBytes) failures.push(`${(call.bytes / 1024).toFixed(1)} KB >= ${targets.maxBytes / 1024} KB`);
  if (call.concepts !== undefined && call.concepts > targets.maxCanvasConcepts) failures.push(`${call.concepts} concepts > ${targets.maxCanvasConcepts}`);
  if (call.items !== undefined && call.items > targets.pageSize) failures.push(`${call.items} items > page size ${targets.pageSize}`);
  return { label: call.label, ok: failures.length === 0, measured: true, failures };
}

/** A fixed-width table of the calls and their verdicts, as printed by the script. */
export function formatReport(calls, targets = TARGETS) {
  const rows = calls.map((c) => ({ c, v: judge(c, targets) }));
  const lines = [`${'call'.padEnd(34)} ${'KB'.padStart(8)} ${'cold ms'.padStart(9)} ${'warm ms'.padStart(9)}  verdict`];
  for (const { c, v } of rows) {
    if (!v.measured) {
      lines.push(`${c.label.padEnd(34)} ${'-'.padStart(8)} ${'-'.padStart(9)} ${'-'.padStart(9)}  NOT MEASURED (${v.reason})`);
      continue;
    }
    const warm = c.warmMs?.length ? median(c.warmMs).toFixed(1) : '-';
    const extra = c.notes?.length ? `  [${c.notes.join('; ')}]` : '';
    lines.push(
      `${c.label.padEnd(34)} ${(c.bytes / 1024).toFixed(1).padStart(8)} ${c.coldMs.toFixed(1).padStart(9)} ${warm.padStart(9)}  ${v.ok ? 'ok' : `MISS: ${v.failures.join(', ')}`}${extra}`,
    );
  }
  const misses = rows.filter((r) => !r.v.ok).length;
  lines.push(
    `targets: < ${targets.maxMs} ms, < ${targets.maxBytes / 1024} KB per response, <= ${targets.maxCanvasConcepts} concepts on the canvas, pages of ${targets.pageSize}`,
  );
  lines.push(misses === 0 ? 'RESULT: all measured targets met' : `RESULT: ${misses} target(s) missed`);
  return { text: lines.join('\n'), misses };
}

/** Parse argv (without node and script) into options. */
export function parseArgs(argv, env = {}) {
  const opts = {
    baseUrl: env.KNECTA_API_URL ?? 'http://localhost:8319/api',
    token: env.KNECTA_PAT ?? '',
    ontologyId: env.KNECTA_ONTOLOGY_ID ?? '',
    seed: false,
    runs: 5,
    query: 'how much did each well produce',
  };
  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i];
    if (a === '--seed') opts.seed = true;
    else if (a === '--base-url') opts.baseUrl = argv[++i];
    else if (a === '--token') opts.token = argv[++i];
    else if (a === '--ontology') opts.ontologyId = argv[++i];
    else if (a === '--runs') opts.runs = Number(argv[++i]);
    else if (a === '--query') opts.query = argv[++i];
    else if (a === '--help' || a === '-h') opts.help = true;
    else throw new Error(`Unknown option ${a}`);
  }
  opts.baseUrl = opts.baseUrl.replace(/\/+$/, '');
  if (!Number.isInteger(opts.runs) || opts.runs < 0) throw new Error('--runs must be a non-negative integer');
  return opts;
}
