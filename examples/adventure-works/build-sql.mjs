#!/usr/bin/env node
/**
 * Writes the SQL file that loads the Adventure Works tables of this kit into an
 * empty PostgreSQL database named "adventureworks". Node only, no packages.
 *
 *   node build-sql.mjs --out adventure-works.sql               # downloads 13 files (about 22 MB)
 *   node build-sql.mjs --out adventure-works.sql --from <dir>  # reads them from a folder
 *   psql -d adventureworks -f adventure-works.sql
 *
 * Every file is checked by SHA-256 and number of rows. When one is wrong,
 * nothing is written. Exit codes: 0 written, 1 failed, 2 wrong usage.
 */
import { spawnSync } from 'node:child_process';
import { readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { buildSql, checkSha256, decode } from './lib/build-sql.mjs';
import { SOURCE_URL, TABLES } from './lib/tables.mjs';

const USAGE = `Usage: node build-sql.mjs --out <file.sql> [--from <folder with the CSV files>]`;

function parseArgs(argv) {
  const opts = { out: '', from: '' };
  for (let i = 0; i < argv.length; i += 1) {
    const key = { '--out': 'out', '--from': 'from' }[argv[i]];
    const value = argv[i + 1];
    if (!key) throw new Error(`Unknown option ${argv[i]}`);
    if (!value || value.startsWith('--')) throw new Error(`${argv[i]} needs a value`);
    opts[key] = value;
    i += 1;
  }
  if (!opts.out) throw new Error('--out is missing');
  return opts;
}

async function download(file) {
  const url = `${SOURCE_URL}/${file}`;
  try {
    const res = await fetch(url, { signal: AbortSignal.timeout(300_000) });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    return Buffer.from(await res.arrayBuffer());
  } catch (error) {
    throw new Error(
      `Could not download ${url} (${error.cause?.code ?? error.message}).\n` +
        `Download these files by hand into one folder and use --from <folder>:\n${TABLES.map((t) => `  ${SOURCE_URL}/${t.file}`).join('\n')}`,
    );
  }
}

async function main(opts) {
  console.log(opts.from ? `Reading ${TABLES.length} files from ${opts.from}` : `Downloading ${TABLES.length} files from ${SOURCE_URL}`);
  const files = await Promise.all(TABLES.map((t) => (opts.from ? readFileSync(join(opts.from, t.file)) : download(t.file))));
  const texts = {};
  TABLES.forEach((table, i) => {
    checkSha256(table, files[i]);
    texts[table.file] = decode(table, files[i]);
  });
  const sql = buildSql(TABLES, texts);

  const out = resolve(opts.out);
  const temporary = `${out}.${process.pid}.tmp`;
  try {
    writeFileSync(temporary, sql);
    renameSync(temporary, out);
  } finally {
    rmSync(temporary, { force: true });
  }
  for (const table of TABLES) console.log(`  ${table.name}: ${table.rows} rows`);
  console.log(`Wrote ${out}. Load it with: psql -d adventureworks -f ${opts.out}`);
}

let opts;
try {
  opts = parseArgs(process.argv.slice(2));
} catch (error) {
  console.error(`${error.message}\n${USAGE}`);
  process.exit(2);
}

const { HTTPS_PROXY, https_proxy, NODE_USE_ENV_PROXY } = process.env;
if (!opts.from && (HTTPS_PROXY || https_proxy) && !NODE_USE_ENV_PROXY) {
  // Node reads the proxy variables only when this one is set at its start
  // (22.21 and 24 or later; an older Node ignores it and connects directly)
  const child = spawnSync(process.execPath, process.argv.slice(1), { stdio: 'inherit', env: { ...process.env, NODE_USE_ENV_PROXY: '1' } });
  process.exit(child.status ?? 1);
}

try {
  await main(opts);
} catch (error) {
  console.error(`${error.message}\nNothing was written.`);
  process.exitCode = 1;
}
