#!/usr/bin/env node
/**
 * Casa Alameda: an invented retail company whose data always run up to now.
 * Node 22 or later, no packages. `load`, `refresh` and `check` use psql, which
 * reads PGHOST, PGPORT, PGUSER, PGPASSWORD and PGDATABASE as usual.
 *
 *   node casa-alameda.mjs load    --database casa_alameda     # into an empty database
 *   node casa-alameda.mjs refresh --database casa_alameda     # brings it up to now; run it every day
 *   node casa-alameda.mjs check   --database casa_alameda     # is it current, and does it add up?
 *   node casa-alameda.mjs sql     --out casa-alameda.sql      # a file for psql instead
 *
 * Options: --as-of YYYY-MM-DD (the end of that day; without it, this moment),
 * --scale 0.1 to 10, --domains sales,crm,..., --seed <text>, --max-age-hours 30.
 * `refresh` keeps the scale, domains and seed of the load.
 *
 * Exit codes: 0 done, 1 failed or a check did not pass, 2 wrong usage.
 */
import { spawn, spawnSync } from 'node:child_process';
import { once } from 'node:events';
import { createWriteStream, renameSync, rmSync } from 'node:fs';
import { resolve } from 'node:path';
import { asOfMoment, isoTime } from './lib/dates.mjs';
import { checksFor } from './lib/checks.mjs';
import { KIT, KIT_VERSION, sqlOf } from './lib/sql.mjs';
import { parseArgs } from './lib/args.mjs';

const USAGE = `Usage: node casa-alameda.mjs load|refresh|check|sql [options]
  load, refresh, check   --database <name>   (or PGDATABASE)
  sql                    --out <file.sql>
  load, refresh, sql     --as-of YYYY-MM-DD
  load, sql              --scale <0.1 to 10>  --domains <a,b,...>  --seed <text>
  check                  --max-age-hours <hours, 30 by default>`;

const psqlArgs = (opts) => ['-X', '-q', '-v', 'ON_ERROR_STOP=1', ...(opts.database ? ['-d', opts.database] : [])];

/** Runs one statement and returns the rows as arrays of text. */
function ask(opts, sql) {
  const result = spawnSync('psql', [...psqlArgs(opts), '-At', '-F', '\t', '-c', sql], { encoding: 'utf8' });
  if (result.error) throw new Error(result.error.code === 'ENOENT' ? 'psql was not found. Install the PostgreSQL client, or use the sql command.' : result.error.message);
  if (result.status !== 0) throw new Error(result.stderr.trim() || 'psql failed');
  return result.stdout.split('\n').filter(Boolean).map((line) => line.split('\t'));
}

/** What was loaded. Throws when the database does not hold these data. */
function loaded(opts) {
  const [[there]] = ask(opts, "SELECT to_regclass('sample_meta.data_info') IS NOT NULL");
  const [row] = there === 't' ? ask(opts, 'SELECT kit, kit_version, seed, scale, domains, extract(epoch FROM as_of)::bigint FROM sample_meta.data_info') : [];
  if (row?.[0] !== KIT) throw new Error('This database does not hold the data of this kit. Use load, into an empty database.');
  if (Number(row[1]) !== KIT_VERSION) throw new Error(`The data were loaded by version ${row[1]} of the kit; this is version ${KIT_VERSION}. Load them again into an empty database.`);
  return { seed: row[2], scale: Number(row[3]), domains: row[4].split(','), asOf: Number(row[5]) };
}

async function write(stream, pieces) {
  for (const piece of pieces) if (!stream.write(piece)) await once(stream, 'drain');
}

async function pipeToPsql(opts, pieces) {
  const child = spawn('psql', psqlArgs(opts), { stdio: ['pipe', 'inherit', 'inherit'] });
  const ended = new Promise((done, fail) => {
    child.on('error', (error) => fail(error.code === 'ENOENT' ? new Error('psql was not found. Install the PostgreSQL client, or use the sql command.') : error));
    child.on('close', (code) => (code === 0 ? done() : fail(new Error('psql stopped with an error. Nothing was changed.'))));
  });
  child.stdin.on('error', () => {}); // psql ended early: `ended` says why
  const sent = write(child.stdin, pieces).then(() => child.stdin.end(), () => {});
  await Promise.race([ended, sent]);
  await ended;
}

async function toFile(out, pieces) {
  const temporary = `${out}.${process.pid}.tmp`;
  try {
    const stream = createWriteStream(temporary);
    await once(stream, 'open');
    await write(stream, pieces);
    stream.end();
    await once(stream, 'close');
    renameSync(temporary, out);
  } finally {
    rmSync(temporary, { force: true });
  }
}

function check(opts) {
  const info = loaded(opts);
  const age = (Date.now() / 1000 - info.asOf) / 3600;
  let failed = 0;
  const report = (ok, title, detail) => {
    if (!ok) failed += 1;
    console.log(`${ok ? 'PASS' : 'FAIL'}  ${title}${ok ? '' : `: ${detail}`}`);
  };
  console.log(`Data up to ${isoTime(info.asOf)}, scale ${info.scale}, domains ${info.domains.join(', ')}`);
  report(age <= opts.maxAgeHours, `The data are at most ${opts.maxAgeHours} hours old`, `they are ${Math.floor(age)} hours old; run refresh`);
  // The end of today is at most 24 hours ahead
  report(age >= -24, 'The data do not run ahead of today', `they run ${Math.floor(-age / 24)} days ahead; run refresh`);
  for (const { title, sql } of checksFor(info.domains)) {
    const wrong = Number(ask(opts, sql)[0][0]);
    report(wrong === 0, title, `${wrong} wrong`);
  }
  return failed ? 1 : 0;
}

async function main(opts) {
  if (opts.command === 'check') return check(opts);
  const asOf = asOfMoment(opts.asOf);
  if (opts.command === 'sql') {
    await toFile(resolve(opts.out), sqlOf('load', { ...opts, asOf }));
    console.log(`Wrote ${opts.out}, up to ${isoTime(asOf)}. Load it with: psql -d <empty database> -f ${opts.out}`);
    return 0;
  }
  const settings = opts.command === 'refresh' ? loaded(opts) : opts;
  await pipeToPsql(opts, sqlOf(opts.command, { ...settings, asOf }));
  console.log(`${opts.command === 'load' ? 'Loaded' : 'Refreshed'}: the data now run up to ${isoTime(asOf)}.`);
  return 0;
}

let opts;
try {
  opts = parseArgs(process.argv.slice(2));
  if (opts.asOf) asOfMoment(opts.asOf);
} catch (error) {
  console.error(`${error.message}\n${USAGE}`);
  process.exit(2);
}
if (opts.command === 'help') {
  console.log(USAGE);
  process.exit(0);
}
try {
  process.exitCode = await main(opts);
} catch (error) {
  console.error(error.message);
  process.exitCode = 1;
}
