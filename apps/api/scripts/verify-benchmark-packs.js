#!/usr/bin/env node
/**
 * Loads every built-in benchmark suite pack from the BUILT output (`dist`)
 * and checks it against its manifest (BM.3, #240).
 *
 * Proves that `nest build` copied the pack's `.sql` and `.yaml` files next to
 * the compiled code (nest-cli.json `assets`), so a production image carries
 * them. Run after `npm run build`; the API Dockerfile runs it in the build
 * stage, so an image without the pack files fails to build.
 *
 *   node scripts/verify-benchmark-packs.js [distDir]
 *
 * A generated pack (the scale pack, BM.22) has no data files: its files are
 * built in memory by its compiled generator, so loading it from `dist` proves
 * the compiled code builds the same content (counts and fingerprint).
 *
 * Exit code 0 when every pack loads and matches; 1 otherwise.
 */
const path = require('path');

const distDir = path.resolve(process.argv[2] || path.join(__dirname, '..', 'dist'));
const problems = [];

let registryModule;
let fingerprintModule;
try {
  registryModule = require(path.join(distDir, 'benchmarks', 'suites', 'suite-registry.js'));
  fingerprintModule = require(path.join(distDir, 'benchmarks', 'suites', 'pack-fingerprint.js'));
} catch (err) {
  console.error(`FAIL cannot load the suite registry from ${distDir}: ${err.message}`);
  console.error('Run `npm run build` first.');
  process.exit(1);
}

const registry = new registryModule.SuiteRegistry();
const suites = registry.list();
if (suites.length === 0) problems.push('no built-in suites registered');

for (const summary of suites) {
  const label = `${summary.key} v${summary.version}`;
  let suite;
  try {
    suite = registry.load(summary.key);
  } catch (err) {
    problems.push(`${label}: ${err.message}`);
    continue;
  }
  const m = suite.manifest;
  if (!m.dir.startsWith(distDir)) problems.push(`${label}: loaded from ${m.dir}, not from ${distDir}`);

  const data = m.buildData();
  const model = m.buildSemanticModel().semantic_model[0];
  const actual = {
    questions: suite.questions.length,
    categories: Object.values(suite.categories).filter((n) => n > 0).length,
    verifiedQueries: suite.verifiedQueries.length,
    valuePhrases: suite.valuePhrases.length,
    tables: m.tableOrder.length,
    rows: m.tableOrder.reduce((n, t) => n + data[t].rows.length, 0),
    datasets: model.datasets.length,
    relationships: (model.relationships || []).length,
    metrics: (model.metrics || []).length,
  };
  for (const [k, v] of Object.entries(actual)) {
    if (m.counts[k] !== v) problems.push(`${label}: counts.${k} is ${m.counts[k]} in the manifest, ${v} in the pack`);
  }
  const { fingerprint } = fingerprintModule.computePackFingerprint(m, suite);
  if (fingerprint !== m.fingerprint) problems.push(`${label}: fingerprint ${fingerprint} differs from the stored ${m.fingerprint}`);

  console.log(
    `${problems.length === 0 ? 'OK  ' : 'FAIL'} ${label} from ${path.relative(process.cwd(), m.dir) || '.'}: ` +
      `${actual.questions} questions, ${actual.verifiedQueries} verified queries, ${actual.valuePhrases} value phrases, ` +
      `${actual.tables} tables, ${actual.rows} rows, schema.sql ${suite.schemaSql.length} bytes`,
  );
}

if (problems.length > 0) {
  for (const p of problems) console.error(`FAIL ${p}`);
  process.exit(1);
}
