// node --test scripts/lib/
// The deciding parts of scripts/field-test.mjs, and the script itself against a fake Knecta.
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, afterEach, test } from 'node:test';
import { fileURLToPath } from 'node:url';
import {
  apiRoot,
  budgetText,
  chatIdsOf,
  checkToken,
  createSseParser,
  exitCode,
  forEachLimit,
  formatReport,
  parseArgs,
  selectQuestions,
  summarizeMessage,
  summarizeTraces,
  validateSet,
} from './field-test.mjs';

const SCRIPT = fileURLToPath(new URL('../field-test.mjs', import.meta.url));
const TOKEN = 'pat_secret-token';
const ONTOLOGY = '11111111-1111-4111-8111-111111111111';
const tmp = mkdtempSync(join(tmpdir(), 'field-test-'));
after(() => rmSync(tmp, { recursive: true, force: true }));

const SET = {
  name: 'two-groups',
  clarificationReply: 'Use your assumptions.',
  groups: { A: { title: 'Smoke', pass: 'One query.' }, F: { title: 'Deep research', pass: 'A report.' } },
  questions: [
    { id: 'A1', group: 'A', mode: 'standard', question: 'How many wells?' },
    { id: 'A2', group: 'A', mode: 'standard', question: 'Netback?', followUps: ['Only the top play.', 'And by month.'] },
    { id: 'F1', group: 'F', mode: 'deep_research', question: 'Why?' },
  ],
};

// ─── Options and set ───

test('parseArgs reads the environment and the flags', () => {
  const o = parseArgs(['--ontology', 'x', '--group', 'A,F', '--question', 'C3', '--parallel', '2', '--yes'], { KNECTA_URL: 'http://h', KNECTA_PAT: ' pat_1\n' });
  assert.deepEqual([o.ontologyId, o.groups, o.questions, o.parallel, o.yes, o.token, o.baseUrl], ['x', ['A', 'F'], ['C3'], 2, true, 'pat_1', 'http://h']);
  assert.deepEqual([parseArgs([]).parallel, parseArgs([]).timeoutSeconds, parseArgs([]).keepAnswers], [3, 1200, false]);
});

test('parseArgs refuses unknown flags, missing values and numbers out of range', () => {
  for (const args of [['--nope'], ['--out'], ['--out', '--yes'], ['--parallel', '0'], ['--parallel', 'x'], ['--timeout', '5'], ['--cleanup', '--yes']]) {
    assert.throws(() => parseArgs(args), undefined, args.join(' '));
  }
  // A token on the command line would be visible to every user of the machine
  assert.throws(() => parseArgs(['--token', 'x']), /Unknown option --token/);
});

test('apiRoot takes the address with or without /api, and never repeats it in an error', () => {
  assert.equal(apiRoot('https://h.example'), 'https://h.example/api');
  assert.equal(apiRoot('http://localhost:8319/api/'), 'http://localhost:8319/api');
  for (const bad of ['', 'knecta', 'ftp://h', 'https://user:hunter2@h']) {
    assert.throws(() => apiRoot(bad), (e) => /KNECTA_URL/.test(e.message) && !e.message.includes('hunter2'));
  }
});

test('checkToken refuses what cannot be a header, without repeating it', () => {
  checkToken(TOKEN);
  for (const bad of ['', 'pat_a\nX: b']) assert.throws(() => checkToken(bad), (e) => !e.message.includes('pat_a'));
});

test('validateSet names every problem', () => {
  assert.equal(validateSet(SET), SET);
  assert.throws(() => validateSet(null), /questions is empty/);
  const bad = { ...SET, questions: [SET.questions[0], { id: 'A1', group: 'Z', mode: 'fast', question: '', followUps: 'x' }] };
  assert.throws(() => validateSet(bad), (e) => ['used twice', 'unknown group', 'mode must be', 'question is missing', 'followUps'].every((p) => e.message.includes(p)));
});

test('selectQuestions joins groups and ids in file order, and refuses unknown ones', () => {
  const ids = (...args) => selectQuestions(SET, ...args).map((q) => q.id);
  assert.deepEqual(ids(), ['A1', 'A2', 'F1']);
  assert.deepEqual(ids(['F'], ['A1']), ['A1', 'F1']);
  assert.throws(() => ids(['Z'], ['C3']), /group Z, question C3/);
});

// ─── Stream and message ───

test('the stream parser joins cut chunks and passes over keep-alives and broken lines', () => {
  const events = [];
  const parse = createSseParser((e) => events.push(e.type));
  for (const chunk of [': keep-alive\n\ndata: {"type":"mess', 'age_start"}\n\ndata: {broken\n', '\ndata: {"type":"message_complete"}\r\n\r\n']) parse(chunk);
  assert.deepEqual(events, ['message_start', 'message_complete']);
});

const STANDARD = {
  status: 'complete',
  content: 'SECRET answer',
  metadata: {
    durationMs: 11540,
    llmCallCount: 2,
    tokensUsed: { prompt: 30000, completion: 700, total: 30700 },
    executedQueries: [{ kind: 'answer', sql: 'SELECT SECRET' }, { kind: 'probe', sql: 'SELECT SECRET' }],
    routing: { route: 'simple', tier: 'simple', escalated: false, conceptCoverage: { checked: true, missing: ['SECRET'] }, ambiguousDate: { checked: false, skippedReason: 'clarify', candidates: [] } },
    guards: { metricConformance: { checked: true, verbatim: 1, adapted: ['SECRET'], reason: 'SECRET words here' } },
    stepResults: [{ emptyResultProbe: { outcome: 'genuine_empty' }, sqlResult: { rows: [['SECRET']] } }],
    caveats: ['SECRET caveat'],
    cannotAnswer: { reason: 'SECRET free text', missingConcepts: ['SECRET'] },
    diagnostics: { context: { commit: 'abc123', provider: 'openai' }, signals: [{ code: 'llm_retry', phase: 'router', count: 2 }, { code: 'guard_fired', name: 'emptyResultProbe' }] },
  },
};

test('a Standard message becomes codes, counts and timings, with no text of it', () => {
  const s = summarizeMessage(STANDARD);
  assert.deepEqual([s.seconds, s.modelCalls, s.tokens.total, s.queries, s.tier, s.caveats, s.commit], [11.5, 2, 30700, 2, 'simple', 1, 'abc123']);
  assert.deepEqual(s.queriesByKind, { answer: 1, probe: 1 });
  assert.deepEqual(s.guards, {
    metricConformance: { checked: true, verbatim: 1, adapted: 1, reason: 'other' },
    conceptCoverage: { checked: true, missing: 1 },
    ambiguousDate: { checked: false, skippedReason: 'clarify', candidates: 0 },
    emptyResultProbe: { genuine_empty: 1 },
  });
  assert.deepEqual(s.signals[0], { code: 'llm_retry', name: null, phase: 'router', count: 2 });
  assert.equal(s.cannotAnswer, 'other');
  assert.doesNotMatch(JSON.stringify(s), /SECRET/);
});

test('what a message does not hold is null', () => {
  const s = summarizeMessage({ status: 'complete', metadata: {} });
  for (const key of ['seconds', 'modelCalls', 'tokens', 'tier', 'signals', 'guards', 'resolvedQuestion', 'periodCoverage', 'research', 'clarificationQuestions', 'investigationMode']) assert.equal(s[key], null, key);
  assert.equal(s.queries, 0);
  assert.equal(summarizeMessage({ status: 'failed', metadata: { error: 'llm_timeout' } }).queries, null);
  assert.equal(summarizeMessage({ status: 'cancelled', metadata: {} }).queries, null);
  assert.equal(summarizeMessage(undefined).queries, null);
  assert.deepEqual(summarizeMessage({ status: 'complete', metadata: { research: {} } }).research.budget, null);
});

const RESEARCH = {
  scopeOutcome: 'brief',
  brief: { toolCalls: 5, concepts: [{}, {}], subQuestions: [{ text: 'SECRET' }], interpretation: 'SECRET' },
  budget: { queries: 4, maxQueries: 20, llmCalls: 12, maxLlmCalls: 40, elapsedSeconds: 187.4, costUsd: 0.312, costKnown: true, budgetUsd: 2, subQuestions: 1, maxSubQuestions: 8 },
  limits: { maxDurationSeconds: 300, investigation: { mode: 'tools' } },
  report: { findings: [{ status: 'confirmed', statement: 'SECRET' }], stoppedBy: 'maxQueries', writer: 'model' },
};

test('the fields that arrive with epic #844 are read, without dates or names', () => {
  const s = summarizeMessage({
    status: 'complete',
    metadata: {
      resolvedQuestion: { isReply: true, rounds: 1 },
      periodCoverage: { filters: [{ dataset: 'SECRET', overlap: 'none', covered: { min: '2020-SECRET' } }, { overlap: 'partial' }, { overlap: 'none' }] },
      research: {
        ...RESEARCH,
        scope: { toolsUnavailable: { code: 'model_error' } },
        subQuestions: [
          { id: 'sq1', text: 'SECRET', investigation: { mode: 'tools', toolCalls: 6, retrieves: 2, probes: 3, submits: 2, rejected: [{ code: 'fan_out', detail: 'SECRET' }], fallback: 'pipeline' } },
          { id: 'sq2' },
        ],
      },
    },
  });
  assert.deepEqual(s.resolvedQuestion, { isReply: true, rounds: 1 });
  assert.deepEqual(s.periodCoverage, ['none', 'partial']);
  assert.equal(s.research.toolsUnavailable, 'model_error');
  assert.equal(s.research.investigationMode, 'tools');
  assert.deepEqual(s.research.investigations, [
    { id: 'sq1', mode: 'tools', toolCalls: 6, retrieves: 2, probes: 3, submits: 2, rejected: ['fan_out'], fallback: 'pipeline', crossSource: null },
  ]);
  assert.doesNotMatch(JSON.stringify(s), /SECRET/);
});

test('the research budget is one line', () => {
  const { research } = summarizeMessage({ status: 'complete', metadata: { research: RESEARCH } });
  assert.equal(budgetText(research), 'queries 4/20, calls 12/40, 187/300 s, $0.31/2, concept tools 5, stopped by maxQueries');
  assert.equal(budgetText(null), '');
});

test('traces give the longest call and the largest reply', () => {
  assert.deepEqual(summarizeTraces([{ durationMs: 1200, completionTokens: 90 }, { durationMs: 647800, completionTokens: 10 }]), { longestCallSeconds: 647.8, largestCallOutputTokens: 90 });
  assert.deepEqual(summarizeTraces([]), { longestCallSeconds: null, largestCallOutputTokens: null });
});

// ─── Table, limits, exit code ───

test('the report has totals per group, a row per turn and an empty verdict', () => {
  const turn = { turn: 'question', status: 'complete', ...summarizeMessage(STANDARD), longestCallSeconds: 4, largestCallOutputTokens: 500 };
  const md = formatReport({ name: 'x', startedAt: 'now', results: [{ id: 'A1', group: 'A', mode: 'standard', status: 'complete', turns: [turn, { ...turn, turn: 'follow-up 1' }] }] }, SET.groups);
  assert.match(md, /Commit: abc123\. Provider: openai\. Investigation mode: not recorded\./);
  assert.match(md, /\| A Smoke \| 1 \| 1 \| 23 \| 4 \| 61400 \| One query\. \|/);
  assert.match(md, /\| A1 \| question \| standard \| complete \| 11\.5 \| 2 \| 4 \| 500 \| 30700 \| 2 \| simple \|.*llm_retry x2, guard_fired\(emptyResultProbe\).*metricConformance: checked verbatim=1.*\|  \|\n/);
  assert.match(md, /\| A1 \| follow-up 1 \|/);
  assert.doesNotMatch(md, /F Deep research/);
});

test('forEachLimit keeps to the limit and visits all', async () => {
  let running = 0;
  let most = 0;
  const seen = [];
  await forEachLimit([1, 2, 3, 4, 5], 2, async (n) => {
    most = Math.max(most, (running += 1));
    await new Promise((r) => setTimeout(r, 5));
    running -= 1;
    seen.push(n);
  });
  assert.equal(most, 2);
  assert.deepEqual(seen.sort(), [1, 2, 3, 4, 5]);
});

test('only answered questions give exit code 0', () => {
  assert.equal(exitCode([{ status: 'complete' }]), 0);
  for (const status of ['failed', 'cancelled', 'timed_out', 'clarification_needed', 'error']) assert.equal(exitCode([{ status: 'complete' }, { status }]), 1);
});

test('chatIdsOf takes only chat ids from a results file', () => {
  assert.deepEqual(chatIdsOf({ results: [{ chatId: ONTOLOGY }, { chatId: null }, { chatId: '../users/1' }] }), [ONTOLOGY]);
  assert.throws(() => chatIdsOf({}), /not a results\.json/);
});

// ─── The script against a fake Knecta ───

let server;
afterEach(() => {
  server?.closeAllConnections();
  server?.close();
  server = undefined;
});

/** `behave(ctx)` runs on each stream request; ctx.end(status, metadata) stores the end of the message. */
async function fakeKnecta(behave, { check = 200 } = {}) {
  const state = { chats: new Map(), posts: [], streams: 0, running: 0, most: 0, deleted: [], unauthorized: 0 };
  const uuid = (n) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
  let n = 0;
  server = createServer(async (req, res) => {
    let body = '';
    for await (const c of req) body += c;
    const send = (status, data) => {
      res.writeHead(status, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify(status < 400 ? { data, meta: {} } : data));
    };
    if (req.headers.authorization !== `Bearer ${TOKEN}`) state.unauthorized += 1;
    const path = req.url.replace('/api/data-agent', '');
    const [, , chatId, , messageId, last] = path.split('/');
    if (path.endsWith('/starter-questions')) return send(check, check < 400 ? { questions: [] } : { code: 'ONTOLOGY_NOT_AVAILABLE', message: 'SECRET' });
    if (req.method === 'POST' && path === '/chats') {
      const chat = { id: uuid((n += 1)), ...JSON.parse(body), messages: [] };
      state.chats.set(chat.id, chat);
      return send(201, chat);
    }
    const chat = state.chats.get(chatId);
    if (!chat) return send(404, { code: 'NOT_FOUND' });
    if (req.method === 'DELETE') {
      state.chats.delete(chatId);
      state.deleted.push(chat.name);
      res.writeHead(204);
      return res.end();
    }
    if (last === 'traces') return send(200, [{ durationMs: 2000, completionTokens: 50, promptMessages: 'SECRET' }]);
    if (last === 'stream') {
      const message = chat.messages.find((m) => m.id === messageId);
      state.streams += 1;
      state.most = Math.max(state.most, (state.running += 1));
      const event = (e) => res.write(`data: ${JSON.stringify(e)}\n\n`);
      await behave({
        chat,
        message,
        stream: state.streams,
        event,
        drop: () => res.destroy(),
        open: () => res.writeHead(200, { 'Content-Type': 'text/event-stream' }),
        end: (status, metadata = {}) => Object.assign(message, { status, metadata, content: 'SECRET answer' }),
      });
      state.running -= 1;
      return res.end();
    }
    if (req.method === 'POST') {
      const { content, mode } = JSON.parse(body);
      state.posts.push({ chat: chat.name, content, mode });
      const assistantMessage = { id: uuid((n += 1)), role: 'assistant', status: 'generating', content: '', metadata: {} };
      chat.messages.push({ id: uuid((n += 1)), role: 'user', content }, assistantMessage);
      return send(201, { userMessage: {}, assistantMessage });
    }
    return send(200, chat);
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  return { state, url: `http://127.0.0.1:${server.address().port}` };
}

const normal = async ({ open, event, end }) => {
  open();
  event({ type: 'message_start' });
  await new Promise((r) => setTimeout(r, 20));
  end('complete', { llmCallCount: 1, durationMs: 1000 });
  event({ type: 'message_complete' });
};

const setFile = join(tmp, 'set.json');
writeFileSync(setFile, JSON.stringify(SET));
let outs = 0;
const newOut = () => join(tmp, `out-${(outs += 1)}`);

/** Runs the script without blocking this process, which is also the server. */
function runScript(url, args, env = {}) {
  return new Promise((resolve) => {
    const child = spawn(process.execPath, [SCRIPT, ...args], { env: { ...process.env, KNECTA_URL: url, KNECTA_PAT: TOKEN, ...env } });
    let output = '';
    child.stdout.on('data', (d) => (output += d));
    child.stderr.on('data', (d) => (output += d));
    child.on('close', (status) => {
      assert.ok(!output.includes(TOKEN), 'the token is never printed');
      resolve({ status, output });
    });
  });
}
const start = (url, out, ...more) => runScript(url, ['--ontology', ONTOLOGY, '--file', setFile, '--out', out, '--yes', ...more]);
const results = (out) => JSON.parse(readFileSync(join(out, 'results.json'), 'utf8')).results;

test('a run asks every question, follow-ups in the same chat, and stores no text', async () => {
  const { state, url } = await fakeKnecta(normal);
  const out = newOut();
  const r = await start(url, out, '--parallel', '2');
  assert.equal(r.status, 0, r.output);
  assert.match(r.output, /WARNING: .*spends model tokens/);
  assert.equal(state.unauthorized, 0);
  assert.ok(state.most <= 2, `${state.most} at a time`);
  assert.deepEqual(state.posts.filter((p) => p.chat === 'Field test A2').map((p) => p.content), ['Netback?', 'Only the top play.', 'And by month.']);
  assert.deepEqual(state.posts.find((p) => p.chat === 'Field test F1'), { chat: 'Field test F1', content: 'Why?', mode: 'deep_research' });
  assert.deepEqual(results(out).map((q) => [q.id, q.status, q.turns.length]), [['A1', 'complete', 1], ['A2', 'complete', 3], ['F1', 'complete', 1]]);
  assert.equal(results(out)[0].turns[0].longestCallSeconds, 2);
  const stored = readFileSync(join(out, 'results.json'), 'utf8') + readFileSync(join(out, 'results.md'), 'utf8') + r.output;
  assert.doesNotMatch(stored, /SECRET|Netback|pat_/);
  assert.equal(existsSync(join(out, 'answers.json')), false);

  // The chats stay until a person has graded them
  const cleaned = await runScript(url, ['--cleanup', '--out', out]);
  assert.equal(cleaned.status, 0, cleaned.output);
  assert.deepEqual(state.deleted.sort(), ['Field test A1', 'Field test A2', 'Field test F1']);
  assert.match((await runScript(url, ['--cleanup', '--out', out])).output, /0 chats deleted, 3 not found/);
});

test('a clarification gets the reply of the file, at most three times', async () => {
  const { state, url } = await fakeKnecta(async ({ open, chat, end }) => {
    open();
    const first = chat.messages.length === 2;
    end(chat.name.endsWith('F1') || first ? 'clarification_needed' : 'complete', { clarificationQuestions: [{ question: 'SECRET' }] });
  });
  const out = newOut();
  assert.equal((await start(url, out, '--question', 'A1,F1')).status, 1);
  assert.deepEqual(state.posts.filter((p) => p.chat === 'Field test A1').map((p) => p.content), ['How many wells?', SET.clarificationReply]);
  const [a1, f1] = results(out);
  assert.deepEqual([a1.status, a1.turns.map((t) => t.turn)], ['complete', ['question', 'question, reply 1']]);
  assert.deepEqual([f1.status, f1.turns.length], ['clarification_needed', 4]);
});

test('a dropped stream is polled, and opened again only when the run had not started', { timeout: 60_000 }, async () => {
  const { state, url } = await fakeKnecta(async ({ chat, stream, message, open, event, drop, end }) => {
    if (chat.name.endsWith('A1')) {
      open();
      event({ type: 'message_start' });
      message.metadata = { claimed: true };
      setTimeout(() => end('complete', { llmCallCount: 1 }), 1500);
      return drop();
    }
    if (stream < 3) return drop(); // before the message was claimed
    open();
    return end('complete');
  });
  const out = newOut();
  const r = await start(url, out, '--question', 'A1,F1', '--parallel', '1');
  assert.equal(r.status, 0, r.output);
  assert.equal(state.streams, 3);
  assert.deepEqual(results(out).map((q) => [q.status, q.turns[0].streamDropped]), [['complete', true], ['complete', true]]);
});

test('a failed answer skips its follow-ups; a refusal is recorded by its code only', async () => {
  const { state, url } = await fakeKnecta(async ({ open, chat, end }) => {
    open();
    if (chat.name.endsWith('A2')) end('failed', { error: 'llm_timeout' });
    else end('complete');
  });
  const out = newOut();
  assert.equal((await start(url, out, '--group', 'A')).status, 1);
  assert.equal(state.posts.filter((p) => p.chat === 'Field test A2').length, 1);
  assert.deepEqual(results(out).map((q) => q.status), ['complete', 'failed']);
  assert.equal(results(out)[1].turns[0].error, 'llm_timeout');
});

test('an answer that somebody stopped ends its question at once', async () => {
  const { state, url } = await fakeKnecta(async ({ open, chat, end }) => {
    open();
    end(chat.name.endsWith('A2') ? 'cancelled' : 'complete');
  });
  const out = newOut();
  assert.equal((await start(url, out, '--group', 'A')).status, 1);
  assert.equal(state.posts.filter((p) => p.chat === 'Field test A2').length, 1);
  assert.deepEqual(results(out).map((q) => q.status), ['complete', 'cancelled']);
});

test('nothing runs without --yes, a usable token, address and ontology, or into a used folder', async () => {
  const { state, url } = await fakeKnecta(normal, { check: 409 });
  const out = newOut();
  const base = ['--ontology', ONTOLOGY, '--file', setFile, '--out', out];
  assert.equal((await runScript(url, base)).status, 2);
  assert.equal((await runScript(url, [...base, '--yes'], { KNECTA_PAT: '' })).status, 2);
  assert.equal((await runScript('', [...base, '--yes'])).status, 2);
  assert.equal((await runScript(url, ['--file', setFile, '--yes'])).status, 2);
  const refused = await runScript(url, [...base, '--yes']);
  assert.equal(refused.status, 2);
  assert.match(refused.output, /http_409:ONTOLOGY_NOT_AVAILABLE/);
  assert.doesNotMatch(refused.output, /SECRET/);
  assert.equal(existsSync(out), false);
  mkdirSync(out);
  writeFileSync(join(out, 'results.json'), '{}');
  assert.match((await runScript(url, [...base, '--yes'])).output, /already holds the results/);
  assert.equal(state.posts.length, 0);
});

test('--keep-answers stores the messages only where git does not track them', async () => {
  const { state, url } = await fakeKnecta(normal);
  const repo = join(tmp, 'repo');
  spawnSync('git', ['init', '-q', repo]);
  writeFileSync(join(repo, '.gitignore'), 'ignored/\n');
  const tracked = await start(url, join(repo, 'tracked'), '--question', 'A1', '--keep-answers');
  assert.equal(tracked.status, 2);
  assert.equal(state.posts.length, 0);
  for (const out of [join(repo, 'ignored', 'run'), newOut()]) {
    const r = await start(url, out, '--question', 'A1', '--keep-answers');
    assert.equal(r.status, 0, r.output);
    assert.equal(JSON.parse(readFileSync(join(out, 'answers.json'), 'utf8')).A1[0].content, 'SECRET answer');
    assert.doesNotMatch(readFileSync(join(out, 'results.json'), 'utf8'), /SECRET/);
  }
});

test('the default output folder is ignored by git', () => {
  const root = fileURLToPath(new URL('../..', import.meta.url));
  assert.equal(spawnSync('git', ['-C', root, 'check-ignore', '-q', 'field-test-results/x/answers.json']).status, 0);
});
