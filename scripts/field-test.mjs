#!/usr/bin/env node
/**
 * Runs a set of questions against a running Knecta through its web API and
 * records how each answer was made (#861). It spends model tokens.
 *
 *   export KNECTA_URL=https://knecta.example.com KNECTA_PAT=pat_...
 *   node scripts/field-test.mjs --ontology <id>                       # what would run; runs nothing
 *   node scripts/field-test.mjs --ontology <id> --yes                 # the whole set
 *   node scripts/field-test.mjs --ontology <id> --group F --question C3 --yes
 *   node scripts/field-test.mjs --cleanup --out <dir>                 # deletes the chats of that run
 *
 * Each question gets its own chat, "Field test <id>". Follow-ups go to the same
 * chat; a clarification question gets the reply text of the file, at most three
 * times. A dropped stream does not end a question: its stored message is polled.
 * Writes <out>/results.json (after every turn) and <out>/results.md: statuses,
 * codes, counts and timings, never a question, an answer, SQL or a row.
 * --keep-answers adds <out>/answers.json with the stored messages, which hold
 * all of those, and is refused where git would track the file.
 *
 * It grades nothing: a person fills the Verdict column.
 *
 * Exit codes: 0 every question was answered, or --cleanup left no chat behind;
 * 1 a question failed, timed out or still asked for clarification, or a chat
 * could not be deleted; 2 nothing was run (usage, no --yes, a file, address,
 * token or ontology that cannot be used). The token is read from KNECTA_PAT
 * only and is never printed.
 */
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join, relative, resolve } from 'node:path';
import { REPO_ROOT } from './lib/dev-env.mjs';
import {
  apiRoot,
  chatIdsOf,
  checkToken,
  createClient,
  deleteChats,
  exitCode,
  forEachLimit,
  formatReport,
  parseArgs,
  runQuestion,
  selectQuestions,
  validateSet,
} from './lib/field-test.mjs';

const USAGE = `Usage: KNECTA_URL=https://... KNECTA_PAT=pat_... node scripts/field-test.mjs --ontology <id> --yes [options]
       KNECTA_URL=https://... KNECTA_PAT=pat_... node scripts/field-test.mjs --cleanup --out <dir>

  --ontology <id>     The ontology to ask (ready, and available in the Data Agent).
  --yes               Run. It spends model tokens; without --yes nothing runs.
  --file <path>       Question set, YAML or .json (default apps/api/test/field-tests/oil-and-gas-2026-12.yaml).
  --group <A,B>       Only these groups. With --question, both sets.
  --question <C3,F1>  Only these questions.
  --parallel <n>      Questions at the same time, 1 to 10 (default 3).
  --timeout <s>       Time limit of one question, its follow-ups and replies included (default 1200).
  --out <dir>         A folder with no results yet (default field-test-results/<time>, git-ignored).
  --keep-answers      Also store the answers, SQL and rows, only where git does not track them.
  --cleanup           Delete the chats of the run in --out. Runs no question.

The token needs data_agent:read and data_agent:write, and data_agent:delete for --cleanup.`;

function stop(message) {
  console.error(message);
  process.exit(2);
}

/** Runs `work`, or ends with exit code 2 and its message: nothing has run yet. */
function orStop(work) {
  try {
    return work();
  } catch (error) {
    return stop(error.message);
  }
}

/** YAML needs the js-yaml of apps/api (npm ci). */
function readSet(path) {
  const text = readFileSync(path, 'utf8');
  if (path.endsWith('.json')) return JSON.parse(text);
  let yaml;
  try {
    yaml = createRequire(join(REPO_ROOT, 'apps', 'api', 'package.json'))('js-yaml');
  } catch {
    throw new Error('A YAML question file needs the installed dependencies: run npm ci first.');
  }
  return yaml.load(text);
}

/** True when `file` is in no git work tree, or ignored by the one it is in. */
function notTracked(file) {
  let dir = dirname(file);
  while (!existsSync(dir)) dir = dirname(dir);
  const git = (...args) => spawnSync('git', ['-C', dir, ...args], { encoding: 'utf8', env: { ...process.env, LC_ALL: 'C' } });
  const inside = git('rev-parse', '--is-inside-work-tree');
  if (inside.status !== 0) return /not a git repository/.test(inside.stderr ?? '');
  return git('check-ignore', '-q', file).status === 0;
}

const opts = orStop(() => parseArgs(process.argv.slice(2), process.env));
if (opts.help) {
  console.log(USAGE);
  process.exit(0);
}

const client = () =>
  orStop(() => {
    checkToken(opts.token);
    return createClient({ root: apiRoot(opts.baseUrl), token: opts.token });
  });

if (opts.cleanup) {
  if (!opts.out) stop(`--cleanup needs the --out folder of the run.\n\n${USAGE}`);
  const ids = orStop(() => chatIdsOf(JSON.parse(readFileSync(resolve(opts.out, 'results.json'), 'utf8'))));
  const { deleted, notFound, failed } = await deleteChats(client(), ids);
  console.log(`${deleted} chats deleted, ${notFound} not found (already deleted, or of another user or deployment), ${failed} failed.`);
  process.exit(failed ? 1 : 0);
}

const file = resolve(opts.file || join(REPO_ROOT, 'apps', 'api', 'test', 'field-tests', 'oil-and-gas-2026-12.yaml'));
const set = orStop(() => validateSet(readSet(file)));
const questions = orStop(() => selectQuestions(set, opts.groups, opts.questions));
const research = questions.filter((q) => q.mode === 'deep_research').length;
console.log(`${set.name}: ${questions.length} questions, ${research} of them in Deep research, ${opts.parallel} at a time.`);
console.log('WARNING: this asks a real Knecta and spends model tokens: about 35,000 per Standard answer, more per Deep research answer.');
if (!opts.yes) stop('Nothing was run. Add --yes to run it.');
if (!/^[0-9a-f-]{36}$/i.test(opts.ontologyId)) stop(`--ontology needs the id of an ontology.\n\n${USAGE}`);

const startedAt = new Date().toISOString();
const out = resolve(opts.out || join(REPO_ROOT, 'field-test-results', startedAt.replace(/[:.]/g, '-')));
const answersFile = join(out, 'answers.json');
// Overwriting a run would lose the ids of its chats
if (existsSync(join(out, 'results.json'))) stop('--out already holds the results of a run: choose another folder.');
if (opts.keepAnswers && !notTracked(answersFile)) stop('--keep-answers stores answers, SQL and rows: --out must be a folder that git ignores, or outside a repository.');

const api = client();
try {
  await api.check(opts.ontologyId);
} catch (error) {
  stop(`Knecta, the token or the ontology cannot be used (${error.code ?? 'internal_error'}). Nothing was run.`);
}
orStop(() => mkdirSync(out, { recursive: true }));

// In the order of the file, whatever ends first
const byId = new Map();
const answers = {};
const run = () => ({
  name: set.name,
  startedAt,
  ontologyId: opts.ontologyId,
  parallel: opts.parallel,
  timeoutSeconds: opts.timeoutSeconds,
  results: questions.filter((q) => byId.has(q.id)).map((q) => byId.get(q.id)),
});
const save = () => writeFileSync(join(out, 'results.json'), `${JSON.stringify(run(), null, 2)}\n`);
save();

await forEachLimit(questions, opts.parallel, async (question) => {
  const result = await runQuestion(api, question, {
    ontologyId: opts.ontologyId,
    clarificationReply: set.clarificationReply,
    timeoutMs: opts.timeoutSeconds * 1000,
    onChange: (current) => {
      byId.set(question.id, current);
      save();
    },
    onAnswer: (id, turn, message) => {
      if (!opts.keepAnswers) return;
      (answers[id] ??= []).push({ turn, content: message.content, metadata: message.metadata });
      writeFileSync(answersFile, `${JSON.stringify(answers, null, 2)}\n`);
    },
  });
  console.log(`${question.id}: ${result.status}, ${result.turns.length} turn(s)`);
});

const report = formatReport(run(), set.groups);
writeFileSync(join(out, 'results.md'), report);
console.log(`\n${report}`);
const shown = relative(process.cwd(), out) || '.';
console.log(`Results: ${shown}. Delete the chats when they are graded: node scripts/field-test.mjs --cleanup --out ${shown}`);
process.exitCode = exitCode(run().results); // not exit(): a piped report would be cut
