// Reads verified-queries.yaml and adds its questions to an ontology.

const ID = /^[A-Za-z0-9_-]{1,40}$/;
/** The limits of POST /api/ontologies/:id/verified-queries. */
const LIMITS = { question: [3, 2000], sql: [1, 20000], notes: [1, 4000] };

/** One-line text: double-quoted, or plain where YAML reads it as the same text. */
function scalar(raw, fail) {
  if (raw.startsWith('"')) {
    try {
      return JSON.parse(raw);
    } catch {
      return fail('the quoted text must end on this line, with nothing after it');
    }
  }
  if (raw === '') return fail('the value is missing; it must be on the same line');
  if (/^[\s'[\]{}>|*&!%@`#,]|^[-?:](\s|$)|:(\s|$)|\s#/.test(raw)) return fail('put this text in double quotes');
  return raw;
}

/**
 * Reads exactly this shape, so that no YAML package is needed, and refuses
 * anything else with its line number:
 *
 *   # a comment line
 *   queries:
 *     - id: aw01
 *       question: One line, plain or in double quotes
 *       sql: |
 *         SELECT 1
 *       notes: Optional, one line
 */
export function parseQueries(source) {
  const lines = source.replace(/^\uFEFF/, '').split(/\r?\n/);
  const queries = [];
  let started = false;
  let current = null;
  let i = 0;
  const fail = (why, line = i + 1) => {
    throw new Error(`line ${line}: ${why}`);
  };
  const finish = () => {
    if (!current) return;
    for (const key of ['question', 'sql']) if (current.query[key] === undefined) fail(`${current.query.id} has no ${key}`, current.line);
    queries.push(current.query);
  };

  for (; i < lines.length; i += 1) {
    const line = lines[i].trimEnd();
    if (/^\s*(#|$)/.test(line)) continue;
    if (!started) {
      if (line !== 'queries:') fail('expected "queries:"');
      started = true;
      continue;
    }
    const item = /^ {2}- id: (.*)$/.exec(line);
    if (item) {
      finish();
      if (!ID.test(item[1])) fail('the id must be 1 to 40 letters, digits, - or _');
      if (queries.some((q) => q.id === item[1])) fail(`the id ${item[1]} is used twice`);
      current = { line: i + 1, query: { id: item[1] } };
      continue;
    }
    const entry = /^ {4}(question|sql|notes):(?: (.*))?$/.exec(line);
    if (!entry || !current) fail('expected "  - id:", or "    question:", "    sql: |" or "    notes:" of a query');
    const [, key, raw = ''] = entry;
    const at = i + 1;
    if (current.query[key] !== undefined) fail(`${key} is given twice`);

    let value;
    if (key === 'sql') {
      if (raw !== '|') fail('write "sql: |" and the SQL below it');
      const block = [];
      // The first line that is indented less ends the SQL
      while (i + 1 < lines.length && /^( {6}|\s*$)/.test(lines[i + 1])) {
        i += 1;
        if (block.length === 0 && !/^ {6}\S/.test(lines[i])) fail('the SQL must start here, with 6 spaces before it');
        block.push(lines[i].slice(6).trimEnd());
      }
      value = block.join('\n').trimEnd();
    } else {
      value = scalar(raw.trim(), fail);
    }
    const [min, max] = LIMITS[key];
    if (value.trim().length < min || value.length > max) fail(`${key} must have ${min} to ${max} characters`, at);
    if (key === 'question' && queries.some((q) => sameQuestion(q.question) === sameQuestion(value))) fail('the question is in the file twice', at);
    current.query[key] = value;
  }
  finish();
  if (queries.length === 0) fail('there is no query');
  return queries;
}

/** Two questions with the same result here are the same question. */
export const sameQuestion = (question) => question.trim().toLowerCase();

/** The address of the API: https://host, https://host/api and a path before it are all accepted. */
export function apiRoot(address) {
  let url;
  try {
    url = new URL(address);
  } catch {
    throw new Error('KNECTA_URL is missing or is not a valid address');
  }
  if (!/^https?:$/.test(url.protocol)) throw new Error('KNECTA_URL must start with http:// or https://');
  if (url.username || url.password) throw new Error('KNECTA_URL must not hold a user name or password');
  const path = url.pathname.replace(/\/+$/, '');
  return `${url.origin}${path.endsWith('/api') ? path : `${path}/api`}`;
}

export function parseArgs(argv, env = {}) {
  const opts = { ontologyId: '', dryRun: false, help: false, token: (env.KNECTA_PAT ?? '').trim(), root: '' };
  for (let i = 0; i < argv.length; i += 1) {
    if (argv[i] === '--ontology') opts.ontologyId = argv[(i += 1)] ?? '';
    else if (argv[i] === '--dry-run') opts.dryRun = true;
    else if (argv[i] === '--help') opts.help = true;
    else throw new Error(`Unknown option ${argv[i]}`);
  }
  if (opts.help) return opts;
  if (!/^[0-9a-f-]{36}$/i.test(opts.ontologyId)) throw new Error('--ontology needs the id of an ontology');
  opts.root = apiRoot(env.KNECTA_URL ?? '');
  if (!/^[\w.~+/=-]+$/.test(opts.token)) throw new Error('KNECTA_PAT is missing or is not a token');
  return opts;
}

/**
 * Lists what the ontology has, then adds each missing question. Returns
 * `{ added, present, refused: [{ id, message }] }`; a dry run returns the
 * missing ones as `missing` and sends nothing but the listing. Throws when
 * nothing could be done: no answer, or a token or ontology that cannot be used.
 */
export async function importQueries({ root, token, ontologyId, queries, dryRun = false, fetch: doFetch = fetch, log = () => {} }) {
  const url = `${root}/ontologies/${ontologyId}/verified-queries`;

  async function call(method, body) {
    let res;
    try {
      res = await doFetch(url, {
        method,
        redirect: 'error', // a followed POST would arrive as a GET
        signal: AbortSignal.timeout(90_000),
        headers: { Authorization: `Bearer ${token}`, Accept: 'application/json', ...(body ? { 'Content-Type': 'application/json' } : {}) },
        body: body && JSON.stringify(body),
      });
    } catch (error) {
      throw new Error(`no answer from Knecta (${error.cause?.code ?? error.cause?.message ?? error.name})`);
    }
    const json = await res.json().catch(() => null);
    if (res.ok) return json?.data;
    const detail = json?.details?.error;
    const error = new Error([`HTTP ${res.status}`, json?.message, detail].filter((part) => typeof part === 'string').join(': '));
    error.denied = res.status === 401 || res.status === 403;
    throw error;
  }

  const listed = await call('GET');
  if (!Array.isArray(listed?.items)) throw new Error('KNECTA_URL does not answer like Knecta');
  const known = new Set(listed.items.map((item) => sameQuestion(item.question)));
  const missing = queries.filter((q) => !known.has(sameQuestion(q.question)));
  const result = { added: 0, present: queries.length - missing.length, missing: missing.map((q) => q.id), refused: [] };
  if (dryRun) return result;

  for (const { id, question, sql, notes } of missing) {
    try {
      await call('POST', { question, sql, ...(notes ? { notes } : {}) });
      result.added += 1;
      log(`${id}: added`);
    } catch (error) {
      // Every other question would get the same answer
      if (error.denied && result.added === 0 && result.refused.length === 0) throw error;
      result.refused.push({ id, message: error.message });
      log(`${id}: refused`);
    }
  }
  return result;
}
