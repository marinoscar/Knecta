// Pure parts of scripts/change-history-scale-check.mjs (#1178): the options, the
// targets of docs/specs/CHANGE-HISTORY.md ("Limits") and the report. No I/O
// here, so node:test can cover it.

export const TARGETS = Object.freeze({
  maxAddedMs: 1500, // extra time of a recorded write, at the median
  maxRebuildMs: 2000, // rebuild of one version, at the median
  maxListMs: 500, // one page of the version list, at the median
});

/** The most elements a version lists (`MAX_LISTED_ITEMS`). Above it nothing is listed, which is quicker and not what is measured. */
export const MAX_LISTED = 5000;
/** A full copy every this many versions, so the farthest version has 24 change sets to apply. */
export const FULL_COPY_EVERY = 25;

export const USAGE = `Usage: node scripts/change-history-scale-check.mjs --yes-throwaway-database [options]
  --datasets N             datasets of the generated semantic model (default 500)
  --fields N               fields per dataset (default 10); at most ${MAX_LISTED} fields in all, the most one version lists
  --versions N             versions of the model whose list is read (default 10000)
  --repeats N              times each bulk write and each read is measured (default 5)
  --yes-throwaway-database required: POSTGRES_DB may be written to and thrown away

Needs apps/api built, and POSTGRES_HOST, POSTGRES_DB (migrations applied), POSTGRES_USER,
POSTGRES_PASSWORD. Calls no model and needs no Neo4j.
Exit 0: every target met. 1: a target missed. 2: not run or not cleaned up. 130: interrupted.`;

/** Parse argv (without node and script) into options. Throws on a bad one. */
export function parseArgs(argv) {
  const opts = { datasets: 500, fields: 10, versions: 10_000, repeats: 5, confirmed: false, help: false };
  const least = { '--datasets': 1, '--fields': 2, '--versions': 100, '--repeats': 1 }; // fields: id and parent_id
  for (let i = 0; i < argv.length; i += 1) {
    const flag = argv[i];
    if (flag in least) {
      const value = argv[++i];
      const n = Number(value);
      if (!value || !Number.isInteger(n) || n < least[flag]) throw new Error(`${flag} needs a whole number of at least ${least[flag]}`);
      opts[flag.slice(2)] = n;
    } else if (flag === '--yes-throwaway-database') opts.confirmed = true;
    else if (flag === '--help' || flag === '-h') opts.help = true;
    else throw new Error(`Unknown option ${flag}`);
  }
  if (opts.datasets * opts.fields > MAX_LISTED) throw new Error(`At most ${MAX_LISTED} fields in all: a version lists no more`);
  return opts;
}

/** The middle of the numbers; of an even count, the mean of the two in the middle. */
export function median(numbers) {
  if (numbers.length === 0) return null;
  const sorted = [...numbers].sort((a, b) => a - b);
  const half = sorted.length >> 1;
  return sorted.length % 2 === 1 ? sorted[half] : (sorted[half - 1] + sorted[half]) / 2;
}

/** The versions to record after `version` until one is as far from its full copy as it gets. */
export const versionsToFarthest = (version, every = FULL_COPY_EVERY) => (every - 1 - (version % every) + every) % every;

/**
 * What one measure took: `ms`, its median and range. For a write also the same
 * write without history, and `added`, the difference of the two medians.
 */
export function figuresOf({ ms, withoutMs }) {
  const took = median(ms);
  const without = withoutMs ? median(withoutMs) : null;
  return { took, without, added: took === null || without === null ? null : took - without };
}

/** Every miss, as sentences. Empty: all targets met. A measure is { name, target, ms, withoutMs?, error? }. */
export function judge(result, targets = TARGETS) {
  const misses = [];
  if (result.failed) misses.push(result.failed);
  for (const name of result.expected) if (!result.measures.some((m) => m.name === name)) misses.push(`${name}: not measured`);
  for (const m of result.measures) {
    const { took, added } = figuresOf(m);
    const judged = m.target === 'maxAddedMs' ? added : took;
    const limit = targets[m.target];
    if (judged === null || limit === undefined) misses.push(`${m.name}: not measured`);
    else if (judged > limit) misses.push(`${m.name}: ${Math.round(judged)} ms${m.target === 'maxAddedMs' ? ' added' : ''} (target at most ${limit} ms)`);
  }
  return misses;
}

const cell = (v) => String(v === null ? '-' : typeof v === 'number' ? Math.round(v) : v).padStart(9);
const rangeOf = (ms) => (ms.length ? `${Math.round(Math.min(...ms))}-${Math.round(Math.max(...ms))}` : '-').padStart(12);

/** The printed report: { text, misses }. */
export function formatReport(result, targets = TARGETS) {
  const { datasets, fields, versions, modelMb } = result;
  const out = [
    `${datasets} datasets, ${datasets * fields} fields, semantic model ${modelMb} MB; list of ${versions} versions. Times in ms, median of each measure.`,
    ...(result.fsync === 'off' ? ['PostgreSQL runs with fsync off: a commit does not wait for the disk.'] : []),
    '',
    `${'measure'.padEnd(52)} ${cell('n')} ${cell('median')} ${'range'.padStart(12)} ${cell('without')} ${cell('added')} ${cell('target')}`,
  ];
  for (const m of result.measures) {
    const { took, without, added } = figuresOf(m);
    out.push(`${m.name.padEnd(52)} ${cell(m.ms.length)} ${cell(took)} ${rangeOf(m.ms)} ${cell(without)} ${cell(added)} ${cell(targets[m.target] ?? null)}`);
  }
  const misses = judge(result, targets);
  out.push('', misses.length === 0 ? 'All targets met.' : `Missed ${misses.length}:`, ...misses.map((m) => `  - ${m}`));
  return { text: out.join('\n'), misses };
}
