// Parts of scripts/field-test.mjs (#861) that decide something: the options, the
// question set, the stream parser, the summary of a stored message, the run of
// one question and the table. Every request goes through the `fetch` given to
// `createClient`, so node:test covers all of it without a server.

export const MODES = ['standard', 'deep_research'];
/** The agent stops asking after its third clarification round. */
export const MAX_REPLIES = 3;
/** `cancelled`: somebody stopped the answer (#817). */
const ENDED = ['complete', 'failed', 'clarification_needed', 'cancelled'];
/** An answer that ended without its result: it may hold no record of its queries, and nothing follows it. */
const CUT_SHORT = ['failed', 'cancelled'];
const UUID = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i;

// ─── Options ───

/** Parse argv (without node and script) into options. Throws on anything it does not know. */
export function parseArgs(argv, env = {}) {
  const opts = {
    baseUrl: env.KNECTA_URL ?? '',
    token: (env.KNECTA_PAT ?? '').trim(),
    ontologyId: '',
    file: '',
    parallel: 3,
    timeoutSeconds: 1200,
    groups: [],
    questions: [],
    out: '',
    keepAnswers: false,
    yes: false,
    cleanup: false,
    help: false,
  };
  const list = (v) => v.split(',').map((s) => s.trim()).filter(Boolean);
  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i];
    const value = () => {
      const v = argv[(i += 1)];
      if (v === undefined || v.startsWith('--')) throw new Error(`${a} needs a value`);
      return v;
    };
    if (a === '--ontology') opts.ontologyId = value();
    else if (a === '--file') opts.file = value();
    else if (a === '--parallel') opts.parallel = Number(value());
    else if (a === '--timeout') opts.timeoutSeconds = Number(value());
    else if (a === '--group') opts.groups.push(...list(value()));
    else if (a === '--question') opts.questions.push(...list(value()));
    else if (a === '--out') opts.out = value();
    else if (a === '--keep-answers') opts.keepAnswers = true;
    else if (a === '--yes') opts.yes = true;
    else if (a === '--cleanup') opts.cleanup = true;
    else if (a === '--help' || a === '-h') opts.help = true;
    else throw new Error(`Unknown option ${a}`);
  }
  if (!Number.isInteger(opts.parallel) || opts.parallel < 1 || opts.parallel > 10) throw new Error('--parallel must be a whole number from 1 to 10');
  if (!Number.isInteger(opts.timeoutSeconds) || opts.timeoutSeconds < 30 || opts.timeoutSeconds > 7200) {
    throw new Error('--timeout must be a whole number of seconds from 30 to 7200');
  }
  if (opts.cleanup && opts.yes) throw new Error('--cleanup only deletes the chats of an earlier run; use it without --yes');
  return opts;
}

/** The API root of a Knecta address (`https://host` or `https://host/api`). Throws without repeating the address. */
export function apiRoot(address) {
  let url;
  try {
    url = new URL(address);
  } catch {
    throw new Error('KNECTA_URL is not a valid address');
  }
  if (!/^https?:$/.test(url.protocol)) throw new Error('KNECTA_URL must start with http:// or https://');
  if (url.username || url.password) throw new Error('KNECTA_URL must not hold a user name or password');
  const path = url.pathname.replace(/\/+$/, '');
  return `${url.origin}${path.endsWith('/api') ? path : `${path}/api`}`;
}

/** Throws unless the value can be sent as a bearer token; the message never holds it. */
export function checkToken(token) {
  if (!/^[\w.~+/=-]+$/.test(token)) throw new Error('KNECTA_PAT is missing or is not a token');
}

// ─── The question set ───

/** Checks a parsed question file and returns it. Throws with every problem found. */
export function validateSet(doc) {
  const problems = [];
  const text = (v) => typeof v === 'string' && v.trim() !== '';
  if (!text(doc?.name)) problems.push('name is missing');
  if (!text(doc?.clarificationReply)) problems.push('clarificationReply is missing');
  const groups = doc?.groups && typeof doc.groups === 'object' ? doc.groups : {};
  for (const [id, g] of Object.entries(groups)) if (!text(g?.title) || !text(g?.pass)) problems.push(`group ${id}: title and pass are required`);
  const questions = Array.isArray(doc?.questions) ? doc.questions : [];
  if (questions.length === 0) problems.push('questions is empty');
  const seen = new Set();
  questions.forEach((q, i) => {
    const at = text(q?.id) ? q.id : `question ${i + 1}`;
    // The id names the chat and goes into the results
    if (!/^[A-Za-z0-9_-]{1,20}$/.test(q?.id ?? '')) problems.push(`${at}: id must be 1 to 20 letters, digits, - or _`);
    if (seen.has(q?.id)) problems.push(`${at}: the id is used twice`);
    seen.add(q?.id);
    if (!Object.hasOwn(groups, q?.group ?? '')) problems.push(`${at}: unknown group`);
    if (!MODES.includes(q?.mode)) problems.push(`${at}: mode must be ${MODES.join(' or ')}`);
    if (!text(q?.question)) problems.push(`${at}: question is missing`);
    if (q?.followUps !== undefined && !(Array.isArray(q.followUps) && q.followUps.every(text))) problems.push(`${at}: followUps must be a list of texts`);
  });
  if (problems.length) throw new Error(`The question file is not valid:\n- ${problems.join('\n- ')}`);
  return doc;
}

/** The questions of the groups and ids asked for, in file order; all of them when none is asked for. */
export function selectQuestions(set, groups = [], ids = []) {
  const unknown = [
    ...groups.filter((g) => !Object.hasOwn(set.groups, g)).map((g) => `group ${g}`),
    ...ids.filter((id) => !set.questions.some((q) => q.id === id)).map((id) => `question ${id}`),
  ];
  if (unknown.length) throw new Error(`Not in the question file: ${unknown.join(', ')}`);
  if (!groups.length && !ids.length) return set.questions;
  return set.questions.filter((q) => groups.includes(q.group) || ids.includes(q.id));
}

// ─── The web API ───

/** A failed request, named by a code only: a server message or an address can hold text that must not be stored. */
export class RequestFailed extends Error {
  constructor(code, status = null) {
    super(code);
    this.code = code;
    this.status = status;
  }
}

/** Reads server-sent events from text chunks; `onEvent` gets each parsed `data:` object. */
export function createSseParser(onEvent) {
  let buffer = '';
  return (chunk) => {
    buffer += chunk;
    const lines = buffer.split(/\r?\n/);
    buffer = lines.pop();
    for (const line of lines) {
      if (!line.startsWith('data:')) continue; // keep-alive comments and blank lines
      try {
        onEvent(JSON.parse(line.slice(5)));
      } catch {
        // Not an event of ours; the stored message is what counts
      }
    }
  };
}

/**
 * The calls the field test makes. `requestMs` limits one plain request, and
 * `idleMs` the silence of a stream (the API sends a keep-alive every 30 s).
 */
export function createClient({ root, token, fetch: doFetch = fetch, requestMs = 60_000, idleMs = 90_000 }) {
  const headers = { Authorization: `Bearer ${token}`, Accept: 'application/json' };

  /** A redirect is an error: a followed POST would arrive as a GET. */
  async function send(method, path, { body, signal, accept } = {}) {
    let res;
    try {
      res = await doFetch(`${root}${path}`, {
        method,
        redirect: 'error',
        signal,
        headers: { ...headers, ...(accept ? { Accept: accept } : {}), ...(body ? { 'Content-Type': 'application/json' } : {}) },
        body: body ? JSON.stringify(body) : undefined,
      });
    } catch (error) {
      throw new RequestFailed(signal?.aborted ? 'request_timeout' : `network_${code(error?.cause?.code) ?? 'error'}`);
    }
    if (res.ok) return res;
    const reason = await res.json().then((j) => code(j?.code), () => null);
    throw new RequestFailed(`http_${res.status}${reason ? `:${reason}` : ''}`, res.status);
  }

  async function json(method, path, body) {
    const res = await send(method, path, { body, signal: AbortSignal.timeout(requestMs) });
    if (res.status === 204) return null;
    const parsed = await res.json().catch(() => null);
    // The API wraps every answer as { data, meta }
    const data = parsed && typeof parsed === 'object' && 'data' in parsed ? parsed.data : parsed;
    if (data === null || data === undefined) throw new RequestFailed('empty_response');
    return data;
  }

  return {
    /** A cheap read that fails for a wrong address, token or ontology, and for one not available in the Data Agent. */
    check: (ontologyId) => json('GET', `/data-agent/ontologies/${ontologyId}/starter-questions`),
    createChat: (name, ontologyId) => json('POST', '/data-agent/chats', { name, ontologyId }),
    postMessage: (chatId, content, mode) => json('POST', `/data-agent/chats/${chatId}/messages`, { content, mode }),
    getChat: (chatId) => json('GET', `/data-agent/chats/${chatId}`),
    getTraces: (chatId, messageId) => json('GET', `/data-agent/chats/${chatId}/messages/${messageId}/traces`),
    deleteChat: (chatId) => json('DELETE', `/data-agent/chats/${chatId}`),

    /**
     * Opens the stream that makes the agent run, and reads it to its end.
     * Returns whether the last event arrived: a dropped stream does not stop
     * the run on the server. Throws only when the API refuses the request.
     */
    async stream(chatId, messageId, limitMs) {
      const controller = new AbortController();
      const limit = setTimeout(() => controller.abort(), limitMs);
      let idle = setTimeout(() => controller.abort(), idleMs);
      let finished = false;
      try {
        const res = await send('POST', `/data-agent/chats/${chatId}/messages/${messageId}/stream`, { signal: controller.signal, accept: 'text/event-stream' });
        const parse = createSseParser((event) => {
          if (event?.type === 'message_complete' || event?.type === 'message_error') finished = true;
        });
        const decoder = new TextDecoder();
        for await (const chunk of res.body ?? []) {
          clearTimeout(idle);
          idle = setTimeout(() => controller.abort(), idleMs);
          parse(decoder.decode(chunk, { stream: true }));
        }
      } catch (error) {
        // A gateway error says nothing about the run; a refusal does
        if (error instanceof RequestFailed && error.status >= 400 && error.status < 500) throw error;
      } finally {
        clearTimeout(limit);
        clearTimeout(idle);
      }
      return finished;
    },
  };
}

// ─── The summary of a stored message: codes, counts and timings only ───

const isObject = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const obj = (v) => (isObject(v) ? v : {});
const arr = (v) => (Array.isArray(v) ? v : []);
const num = (v) => (typeof v === 'number' && Number.isFinite(v) ? v : null);
const bool = (v) => (typeof v === 'boolean' ? v : null);
const count = (v) => (Array.isArray(v) ? v.length : null);
/** An identifier defined in code, or null: a free text (it has spaces) never passes. */
export function code(v) {
  return typeof v === 'string' && /^[\w.:/-]{1,80}$/.test(v) ? v : null;
}
/** A reason that is a code, `other` for a free text, null when absent. */
const reasonCode = (v) => (v === undefined || v === null ? null : (code(v) ?? 'other'));

/** The keys of a guard outcome whose text is a value of a closed list. */
const OUTCOME_KEYS = ['outcome', 'status', 'reason', 'skippedReason', 'resolvedBy', 'overlap'];

/** A guard outcome without its names: switches and numbers stay, a list becomes its length. */
function guardOutcome(value) {
  const out = {};
  for (const [key, v] of Object.entries(obj(value))) {
    if (typeof v === 'boolean' || num(v) !== null) out[key] = v;
    else if (Array.isArray(v)) out[key] = v.length;
    else if (OUTCOME_KEYS.includes(key) && v !== null) out[key] = reasonCode(v);
  }
  return out;
}

/** Every `overlap` code inside `metadata.periodCoverage` (#855), never its dates. */
function overlaps(value) {
  if (Array.isArray(value)) return value.flatMap(overlaps);
  if (!isObject(value)) return [];
  return Object.entries(value).flatMap(([key, v]) => (key === 'overlap' ? [reasonCode(v)] : overlaps(v))).filter(Boolean);
}

function countBy(values) {
  const out = {};
  for (const v of values) out[v] = (out[v] ?? 0) + 1;
  return out;
}

function researchSummary(research) {
  if (!isObject(research)) return null;
  const { brief, budget, limits, report } = research;
  const investigations = arr(research.subQuestions)
    .filter((s) => isObject(s?.investigation))
    .map(({ id, subQuestionId, investigation: i }) => ({
      id: code(id) ?? code(subQuestionId),
      mode: code(i.mode),
      toolCalls: num(i.toolCalls),
      retrieves: num(i.retrieves),
      probes: num(i.probes),
      submits: num(i.submits),
      rejected: arr(i.rejected).map((r) => reasonCode(r?.code)),
      fallback: reasonCode(i.fallback),
      crossSource: reasonCode(i.crossSource),
    }));
  return {
    scopeOutcome: code(research.scopeOutcome),
    toolsUnavailable: reasonCode(obj(obj(research.scope).toolsUnavailable).code),
    conceptToolCalls: num(brief?.toolCalls),
    concepts: count(brief?.concepts),
    subQuestions: count(brief?.subQuestions),
    findings: Array.isArray(report?.findings) ? countBy(report.findings.map((f) => reasonCode(f?.status) ?? 'unknown')) : null,
    stoppedBy: reasonCode(report?.stoppedBy),
    writer: code(report?.writer),
    budget: isObject(budget)
      ? {
          subQuestions: num(budget.subQuestions),
          maxSubQuestions: num(budget.maxSubQuestions),
          queries: num(budget.queries),
          maxQueries: num(budget.maxQueries),
          llmCalls: num(budget.llmCalls),
          maxLlmCalls: num(budget.maxLlmCalls),
          elapsedSeconds: num(budget.elapsedSeconds),
          maxDurationSeconds: num(limits?.maxDurationSeconds),
          costUsd: num(budget.costUsd),
          costKnown: bool(budget.costKnown),
          budgetUsd: num(budget.budgetUsd),
        }
      : null,
    investigationMode: code(obj(limits?.investigation).mode),
    investigations: investigations.length ? investigations : null,
  };
}

/** What a stored assistant message says about its run. Everything absent is null; no text of it is kept. */
export function summarizeMessage(message) {
  const m = obj(message?.metadata);
  const ended = ENDED.includes(message?.status);
  const routing = obj(m.routing);
  const context = obj(obj(m.diagnostics).context);
  const queries = Array.isArray(m.executedQueries) ? m.executedQueries : null;
  const guards = {};
  for (const [name, value] of Object.entries({
    ...obj(m.guards),
    conceptCoverage: routing.conceptCoverage,
    ambiguousDate: routing.ambiguousDate,
    competingMeasures: routing.competingMeasures,
    requirements: m.requirements,
    answerCheck: m.answerCheck,
  })) {
    if (isObject(value) && code(name)) guards[name] = guardOutcome(value);
  }
  const probes = arr(m.stepResults).filter((s) => isObject(s?.emptyResultProbe));
  if (probes.length) guards.emptyResultProbe = countBy(probes.map((s) => reasonCode(s.emptyResultProbe.outcome) ?? 'unknown'));
  return {
    seconds: num(m.durationMs) === null ? null : round(m.durationMs / 1000),
    modelCalls: num(m.llmCallCount),
    tokens: isObject(m.tokensUsed) ? { prompt: num(m.tokensUsed.prompt), completion: num(m.tokensUsed.completion), total: num(m.tokensUsed.total) } : null,
    // Absent on an answer that ran no query
    queries: queries ? queries.length : ended && !CUT_SHORT.includes(message.status) ? 0 : null,
    queriesByKind: queries ? countBy(queries.map((q) => reasonCode(q?.kind) ?? 'unknown')) : null,
    route: code(routing.route),
    tier: code(routing.tier),
    escalated: bool(routing.escalated),
    error: reasonCode(m.error),
    cannotAnswer: isObject(m.cannotAnswer) ? (reasonCode(m.cannotAnswer.reason) ?? 'other') : null,
    clarificationQuestions: count(m.clarificationQuestions),
    caveats: count(m.caveats),
    signals: isObject(m.diagnostics)
      ? arr(m.diagnostics.signals).map((s) => ({ code: reasonCode(s?.code), name: reasonCode(s?.name), phase: reasonCode(s?.phase), count: num(s?.count) ?? 1 }))
      : null,
    guards: Object.keys(guards).length ? guards : null,
    resolvedQuestion: isObject(m.resolvedQuestion) ? { isReply: bool(m.resolvedQuestion.isReply), rounds: num(m.resolvedQuestion.rounds) } : null,
    periodCoverage: m.periodCoverage === undefined || m.periodCoverage === null ? null : [...new Set(overlaps(m.periodCoverage))],
    research: researchSummary(m.research),
    commit: code(context.commit),
    provider: code(context.provider),
    investigationMode: code(obj(obj(obj(obj(context.settings).dataAgent).research).investigation).mode),
  };
}

/** The longest model call and the largest reply, from the trace rows; prompts and replies are not kept. */
export function summarizeTraces(traces) {
  const max = (key) => arr(traces).reduce((top, t) => (num(t?.[key]) === null ? top : Math.max(top ?? 0, t[key])), null);
  const longest = max('durationMs');
  return { longestCallSeconds: longest === null ? null : round(longest / 1000), largestCallOutputTokens: max('completionTokens') };
}

const round = (n) => Math.round(n * 10) / 10;

// ─── The run ───

const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/** Runs `work` on every item, at most `limit` at a time. `work` must not throw. */
export async function forEachLimit(items, limit, work) {
  let next = 0;
  const worker = async () => {
    while (next < items.length) await work(items[next++]);
  };
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, worker));
}

/**
 * Runs the agent for a posted message and returns the stored message once it
 * ended, or null at the deadline. The stream only starts the run and says when
 * to look: the stored message is the result. A stream that dropped before the
 * API claimed the message is opened again (claiming is atomic, so the agent
 * never runs twice); after that the message is polled.
 */
async function answer(client, chatId, messageId, { deadline, pollMs }) {
  let streams = 0;
  let streamDropped = false;
  let missing = 0;
  let claimed = false;
  while (Date.now() < deadline) {
    if (!claimed) {
      if (streams === 3) throw new RequestFailed('not_started');
      if (streams) await wait(pollMs);
      streams += 1;
      if (!(await client.stream(chatId, messageId, deadline - Date.now()))) streamDropped = true;
    } else {
      await wait(Math.min(pollMs, Math.max(0, deadline - Date.now())));
    }
    try {
      const chat = await client.getChat(chatId);
      const message = arr(chat.messages).find((m) => m.id === messageId);
      if (message && ENDED.includes(message.status)) return { message, streamDropped };
      // The API writes `claimed` when the run starts
      claimed = message?.metadata?.claimed === true;
      missing = 0;
    } catch (error) {
      // One failed read is not the end of a run: a refusal is, or a minute of failures
      missing += 1;
      claimed = true;
      if ((error.status >= 400 && error.status < 500 && error.status !== 429) || missing > 12) throw error;
    }
  }
  return { message: null, streamDropped };
}

/** The trace rows are written while the answer ends: look again when some are missing. */
async function readTraces(client, chatId, messageId, expected, pollMs) {
  let traces = [];
  for (let i = 0; i < 3; i += 1) {
    if (i) await wait(Math.min(pollMs, 1000));
    traces = await client.getTraces(chatId, messageId).catch(() => []);
    if (expected !== null && arr(traces).length >= expected) break;
  }
  return summarizeTraces(traces);
}

/**
 * Asks one question in its own chat: the question, its follow-ups in order, and
 * the reply to each clarification. Never throws. `onChange(result)` is called as
 * soon as the chat exists and after every turn. `onAnswer` gets the stored
 * message of each turn, for `--keep-answers`.
 */
export async function runQuestion(client, question, { ontologyId, clarificationReply, timeoutMs, pollMs = 5000, onChange = () => {}, onAnswer = () => {} }) {
  const result = { id: question.id, group: question.group, mode: question.mode, chatId: null, status: 'running', turns: [] };
  const deadline = Date.now() + timeoutMs;
  let turn = 'question';
  let started = Date.now();
  const end = (status) => {
    result.status = status;
    onChange(result);
    return result;
  };
  try {
    result.chatId = (await client.createChat(`Field test ${question.id}`, ontologyId)).id ?? null;
    if (!result.chatId) throw new RequestFailed('empty_response');
    onChange(result);
    const texts = [question.question, ...(question.followUps ?? [])];
    for (const [i, text] of texts.entries()) {
      const name = i ? `follow-up ${i}` : 'question';
      let content = text;
      for (let reply = 0; ; reply += 1) {
        turn = reply ? `${name}, reply ${reply}` : name;
        started = Date.now();
        const pair = await client.postMessage(result.chatId, content, question.mode);
        const messageId = pair.assistantMessage?.id;
        if (!messageId) throw new RequestFailed('empty_response');
        const { message, streamDropped } = await answer(client, result.chatId, messageId, { deadline, pollMs });
        const clientSeconds = round((Date.now() - started) / 1000);
        if (!message) {
          result.turns.push({ turn, messageId, status: 'timed_out', clientSeconds, streamDropped });
          return end('timed_out');
        }
        const summary = summarizeMessage(message);
        const traces = await readTraces(client, result.chatId, messageId, summary.modelCalls, pollMs);
        result.turns.push({ turn, messageId, status: message.status, clientSeconds, streamDropped, ...summary, ...traces });
        onAnswer(result.id, turn, message);
        onChange(result);
        if (message.status === 'complete') break;
        if (CUT_SHORT.includes(message.status) || reply >= MAX_REPLIES) return end(message.status);
        content = clarificationReply;
      }
    }
    return end('complete');
  } catch (error) {
    // Only our own codes: any other message could hold an address or a header
    const failure = error instanceof RequestFailed ? error.code : 'internal_error';
    result.turns.push({ turn, messageId: null, status: 'error', error: failure, clientSeconds: round((Date.now() - started) / 1000) });
    return end('error');
  }
}

/** 0 when every question was answered, else 1. An answer is not a pass: a person grades it. */
export const exitCode = (results) => (results.every((r) => r.status === 'complete') ? 0 : 1);

// ─── The table ───

const cell = (v) => (v === null || v === undefined || v === '' ? '' : String(v).replace(/\|/g, '\\|'));
const row = (cells) => `| ${cells.map(cell).join(' | ')} |`;
const table = (head, rows) => [row(head), `|${head.map(() => '---').join('|')}|`, ...rows.map(row)].join('\n');

const signalText = (s) => `${s.code}${s.name ? `(${s.name})` : ''}${s.count > 1 ? ` x${s.count}` : ''}`;

function guardText(guards) {
  return Object.entries(guards ?? {})
    .map(([name, o]) => `${name}: ${Object.entries(o).map(([k, v]) => (v === true ? k : `${k}=${v}`)).join(' ')}`)
    .join('; ');
}

/** "queries 4/20, calls 12/40, 187/300 s, $0.31/2, concept tools 5, stopped by maxQueries". */
export function budgetText(research) {
  if (!research) return '';
  const b = research.budget;
  const of = (used, max) => `${used ?? '?'}/${max ?? '?'}`;
  return [
    ...(b ? [`queries ${of(b.queries, b.maxQueries)}`, `calls ${of(b.llmCalls, b.maxLlmCalls)}`, `${of(b.elapsedSeconds === null ? null : Math.round(b.elapsedSeconds), b.maxDurationSeconds)} s`] : []),
    ...(b && b.costUsd !== null ? [`${b.costKnown === false ? 'at least ' : ''}$${of(b.costUsd.toFixed(2), b.budgetUsd)}`] : []),
    ...(research.conceptToolCalls !== null ? [`concept tools ${research.conceptToolCalls}`] : []),
    ...(research.toolsUnavailable ? [`tools unavailable (${research.toolsUnavailable})`] : []),
    ...(research.stoppedBy ? [`stopped by ${research.stoppedBy}`] : []),
  ].join(', ');
}

const outcomeText = (t) =>
  [t.error, t.cannotAnswer && `cannot answer: ${t.cannotAnswer}`, t.periodCoverage?.length && `period: ${t.periodCoverage.join(', ')}`].filter(Boolean).join('; ');

const total = (values) => {
  const known = values.filter((v) => typeof v === 'number');
  return known.length ? round(known.reduce((a, b) => a + b, 0)) : null;
};
/** A value every turn agrees on, or all of them. */
const distinct = (results, key) => [...new Set(results.flatMap((r) => r.turns.map((t) => t[key])).filter(Boolean))].join(', ') || 'not recorded';

/** The Markdown report: totals per group, then one row per turn with an empty verdict for a person to fill. */
export function formatReport({ name, startedAt, results }, groups) {
  const byGroup = Object.entries(groups)
    .map(([id, g]) => ({ id, g, rows: results.filter((r) => r.group === id) }))
    .filter(({ rows }) => rows.length);
  return [
    `# Field test ${name}`,
    '',
    `Started ${startedAt}. Commit: ${distinct(results, 'commit')}. Provider: ${distinct(results, 'provider')}. Investigation mode: ${distinct(results, 'investigationMode')}.`,
    '',
    'An answered question is not a pass: grade each one by hand against the pass criterion of its group.',
    '',
    table(
      ['Group', 'Questions', 'Answered', 'Seconds', 'Model calls', 'Tokens', 'Pass criterion'],
      byGroup.map(({ id, g, rows }) => {
        const turns = rows.flatMap((r) => r.turns);
        return [
          `${id} ${g.title}`,
          rows.length,
          rows.filter((r) => r.status === 'complete').length,
          total(turns.map((t) => t.seconds ?? t.clientSeconds)),
          total(turns.map((t) => t.modelCalls)),
          total(turns.map((t) => t.tokens?.total)),
          g.pass,
        ];
      }),
    ),
    '',
    table(
      ['Id', 'Turn', 'Mode', 'Status', 'Seconds', 'Model calls', 'Longest call s', 'Largest reply tokens', 'Tokens', 'Queries', 'Tier', 'Outcome', 'Signals', 'Guards', 'Research budget', 'Verdict'],
      results.flatMap((r) =>
        r.turns.map((t) => [
          r.id,
          t.turn,
          r.mode,
          t.status,
          t.seconds ?? t.clientSeconds,
          t.modelCalls,
          t.longestCallSeconds,
          t.largestCallOutputTokens,
          t.tokens?.total,
          t.queries,
          t.tier,
          outcomeText(t),
          (t.signals ?? []).map(signalText).join(', '),
          guardText(t.guards),
          budgetText(t.research),
          '',
        ]),
      ),
    ),
    '',
  ].join('\n');
}

// ─── Clean-up ───

/** The chat ids of a results file. Throws when it is not one. */
export function chatIdsOf(run) {
  if (!Array.isArray(run?.results)) throw new Error('This is not a results.json of the field test');
  return run.results.map((r) => r?.chatId).filter((id) => typeof id === 'string' && UUID.test(id));
}

/** Deletes chats one by one; a chat that is not there is counted, not a failure. */
export async function deleteChats(client, ids) {
  const counts = { deleted: 0, notFound: 0, failed: 0 };
  for (const id of ids) {
    try {
      await client.deleteChat(id);
      counts.deleted += 1;
    } catch (error) {
      counts[error.status === 404 ? 'notFound' : 'failed'] += 1;
    }
  }
  return counts;
}
