#!/usr/bin/env node
// Runs the official Apache Ossie validator, at the commit Knecta pins, on the
// 0.3 documents Knecta writes: the export of the two built-in gold models and of
// the replayed generated model, and the ontology and mapping seeded from each.
// Exit 0 passed, 1 a document failed, 2 the check did not run.
//
//   node scripts/ossie-conformance.mjs [--keep]
//
// Needs the dependencies installed, git and uv (https://docs.astral.sh/uv/). It
// calls no model, database or warehouse. OSSIE_REPO_DIR names a checkout of
// apache/ossie at the pinned commit; without it the commit is fetched to a
// temporary folder. --keep leaves the documents and says where they are.

import { execFile, execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { judge, pinnedCommit, validatorArgs } from './lib/ossie-conformance.mjs';

const REPOSITORY = 'https://github.com/apache/ossie.git';
const api = fileURLToPath(new URL('../apps/api/', import.meta.url));
const work = mkdtempSync(join(tmpdir(), 'ossie-conformance-'));
const documents = join(work, 'documents');
const keep = process.argv.includes('--keep');

const git = (cwd, ...args) => execFileSync('git', ['-C', cwd, ...args], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();

/** A checkout of the pinned commit: the one given, which must be at it, or a new one. */
function upstream(commit) {
  const given = process.env.OSSIE_REPO_DIR;
  const dir = given ? resolve(given) : join(work, 'ossie');
  if (!given) {
    execFileSync('git', ['init', '--quiet', dir]);
    git(dir, 'fetch', '--quiet', '--depth', '1', REPOSITORY, commit);
    git(dir, 'checkout', '--quiet', 'FETCH_HEAD');
  }
  const head = git(dir, 'rev-parse', 'HEAD');
  if (head !== commit) throw new Error(`${dir} is at ${head}, Knecta pins ${commit}`);
  return dir;
}

/** The replay of a generation runs on jest stubs, so a spec writes the documents. */
function writeDocuments() {
  execFileSync('npx', ['jest', '--config', './test/jest.config.js', 'test/conformance/ossie-documents.spec.ts'], {
    cwd: api,
    env: { ...process.env, NODE_ENV: 'test', OSSIE_DOCUMENTS_DIR: documents },
    stdio: ['ignore', 'ignore', 'inherit'],
  });
  return readdirSync(documents).sort();
}

/** The validator's dependencies are those of the day of the pinned commit, so a new release cannot change a result. */
function validate(dir, asOf, fileName) {
  const args = ['run', '--quiet', '--no-project', '--exclude-newer', asOf, 'validation/validate.py', ...validatorArgs(fileName), join(documents, fileName)];
  return new Promise((done, fail) => {
    execFile('uv', args, { cwd: dir, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 }, (err, stdout, stderr) => {
      if (err && typeof err.code !== 'number') fail(err);
      else done({ fileName, code: err ? err.code : 0, output: `${stdout}${stderr}`, gold: /^knecta[-_]/.test(fileName) });
    });
  });
}

let exitCode = 2;
try {
  const commit = pinnedCommit(readFileSync(join(api, 'src/semantic-models/agent/osi/ossie-03/schema-validator.ts'), 'utf8'));
  const dir = upstream(commit);
  const asOf = git(dir, 'show', '-s', '--format=%cI', 'HEAD');
  const files = writeDocuments();
  if (files.length === 0) throw new Error('No document was written');
  console.log(`Official Ossie validator at ${commit.slice(0, 7)}, ${files.length} documents`);
  // The first run alone: it fills uv's cache for the others
  const [first, ...others] = files;
  const results = [await validate(dir, asOf, first), ...(await Promise.all(others.map((f) => validate(dir, asOf, f))))];
  let failed = 0;
  for (const result of results) {
    const problems = judge(result);
    console.log(`${problems.length === 0 ? 'PASS' : 'FAIL'}  ${result.fileName}${problems.length > 0 ? `: ${problems.join('; ')}` : ''}`);
    if (problems.length > 0) {
      failed += 1;
      console.log(result.output.replace(/^/gm, '      '));
    }
  }
  console.log(failed === 0 ? 'All documents pass.' : `${failed} of ${files.length} documents fail.`);
  exitCode = failed === 0 ? 0 : 1;
} catch (err) {
  console.error(`The check did not run: ${err instanceof Error ? err.message : err}`);
} finally {
  if (keep) console.log(`Documents: ${documents}`);
  else rmSync(work, { recursive: true, force: true });
}
process.exit(exitCode);
