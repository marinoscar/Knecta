// The stand-ins of scripts/e2e/long-running.mjs (#832): an OpenAI-compatible
// model server, a small S3 and a TCP proxy in front of PostgreSQL, each with a
// "gate" a test can close. A request that meets a closed gate is held open until
// the test releases it, so the middle of a job is reached and stays there
// without sleeping. No real provider, no real bucket, sample data only.
//
// Control, on the model server's port (the browser never calls it):
//   POST /control/hold?gate=llm:<name>|embed|s3put|warehouse
//   POST /control/release?gate=<gate>     (no gate: all)
//   GET  /control/state                   { held: { <gate>: n } }
import { createHash, randomUUID } from 'node:crypto';
import http from 'node:http';
import net from 'node:net';

/** Closed gates and what waits at them. */
function gates() {
  const closed = new Map(); // gate -> Set of continuations
  return {
    hold: (gate) => {
      if (!closed.has(gate)) closed.set(gate, new Set());
    },
    release(gate) {
      for (const name of gate ? [gate] : [...closed.keys()]) {
        const waiting = closed.get(name);
        closed.delete(name);
        waiting?.forEach((go) => go());
      }
    },
    /** Resolves at once when the gate is open. */
    pass: (gate) =>
      new Promise((resolve) => {
        const waiting = closed.get(gate);
        if (waiting) waiting.add(resolve);
        else resolve();
      }),
    isClosed: (gate) => closed.has(gate),
    wait(gate, go) {
      closed.get(gate)?.add(go);
    },
    state: () => Object.fromEntries([...closed].map(([gate, waiting]) => [gate, waiting.size])),
  };
}

const readBody = (req) =>
  new Promise((resolve, reject) => {
    const chunks = [];
    req.on('data', (c) => chunks.push(c));
    req.on('end', () => resolve(Buffer.concat(chunks)));
    req.on('error', reject);
  });

const sendJson = (res, value, status = 200) => {
  res.writeHead(status, { 'content-type': 'application/json' });
  res.end(JSON.stringify(value));
};

// ---------------------------------------------------------------------------
// The model
// ---------------------------------------------------------------------------

/** The smallest value a JSON schema accepts. */
function sample(schema, root = schema) {
  if (!schema) return null;
  if (schema.$ref) return sample(schema.$ref.split('/').slice(1).reduce((s, k) => s[k], root), root);
  const options = schema.anyOf ?? schema.oneOf;
  if (options) return options.some((o) => o.type === 'null') ? null : sample(options[0], root);
  if (schema.enum) return schema.enum[0];
  if (schema.const !== undefined) return schema.const;
  const type = Array.isArray(schema.type) ? (schema.type.includes('null') ? 'null' : schema.type[0]) : schema.type;
  if (type === 'object') return Object.fromEntries(Object.entries(schema.properties ?? {}).map(([k, v]) => [k, sample(v, root)]));
  if (type === 'array') return [];
  if (type === 'string') return 'Sample';
  if (type === 'number' || type === 'integer') return 0;
  if (type === 'boolean') return false;
  return null;
}

const textOf = (m) => (typeof m.content === 'string' ? m.content : (m.content ?? []).map((p) => p.text ?? '').join(''));
const words = (name) => name.replace(/_/g, ' ');

/** `describe_dataset`: one label and description per column line of the prompt. */
function describeAnswer(prompt) {
  const table = /Table: (?:\w+\.)?(\w+)/.exec(prompt)?.[1] ?? 'table';
  const evidence = prompt.split('## Column evidence')[1]?.split('## Rules')[0] ?? '';
  const columns = evidence
    .split('\n')
    .filter((line) => line.startsWith('{"name"'))
    .map((line) => JSON.parse(line).name);
  return {
    dataset: { name: table, label: words(table), description: `The ${words(table)} of the sample shop`, synonyms: [], instructions: null },
    fields: columns.map((name) => ({ name, label: words(name), description: `${words(name)} of a row`, is_time: false, synonyms: [] })),
  };
}

/** The Deep research stages (the fake chat model of research-e2e, #450, over HTTP). */
function researchAnswer(properties, messages, research) {
  const concepts = [...new Set(research.subQuestions.flatMap((sq) => sq.concepts))];
  if ('subQuestions' in properties) {
    return {
      interpretation: 'Count the customers and the products of each category',
      concepts: concepts.map((name) => ({ name, role: 'entity' })),
      population: null,
      timeScope: null,
      subQuestions: research.subQuestions.map((sq) => ({ id: sq.id, text: sq.text, purpose: 'Answer one part of the question', dependsOn: [], concepts: sq.concepts })),
      noData: [],
      assumptions: [],
      alternatives: [],
    };
  }
  if ('decision' in properties) return { decision: 'continue', reason: 'The plan answers the question', add: [], drop: [] };
  const human = [...messages].reverse().find((m) => m.role === 'user');
  const asked = human ? textOf(human).trim() : '';
  // A suite may script the router's answer to a question (#1060): its statement, or the reply itself
  const known = research.answers?.find((a) => asked === a.text || asked.endsWith(`Question:\n${a.text}`)) ?? research.subQuestions.find((sq) => asked.includes(sq.text)) ?? research.subQuestions[0];
  const query = {
    sql: known.sql,
    description: 'Answer from the reference query',
    datasetsUsed: known.datasets,
    relationshipsUsed: known.relationships,
    measureDatasets: [],
    groupByColumns: [],
    expectedColumns: [],
    reconcileSql: null,
    chart: null,
    assumptions: [],
    timeWindow: null,
    filters: [],
  };
  // What a question to a business model without data needs (#1232)
  if ('needs' in properties) return { kind: known.needs ? 'data' : 'conversational', needs: known.needs ?? [] };
  if (!('route' in properties)) return query;
  return {
    route: 'simple',
    intent: 'Answer the sub-question',
    ambiguities: [],
    confidenceLevel: 'high',
    clarificationQuestions: [],
    followUpOf: null,
    query,
    requiredConcepts: [],
    requirements: [],
    ...known.router,
  };
}

/**
 * A turn of the investigation loop (`research.investigation.mode: tools`, the
 * default, #970): submit the sub-question's reference SQL at once. An accepted
 * submit ends the loop, so a turn that carries a tool result means the statement
 * was refused; that fails the run by name (`unexpected`).
 */
function investigateAnswer(messages, research, unexpected) {
  const prompt = messages.map(textOf).join('\n');
  const known = research.subQuestions.find((sq) => prompt.includes(`## Your sub-question\n\n${sq.text}`));
  if (!known) {
    unexpected.push('investigation of an unknown sub-question');
    return { gate: 'llm:investigate', content: 'OK' };
  }
  const result = messages.find((m) => m.role === 'tool');
  if (result) unexpected.push(`investigation of ${known.id}: submit refused (${/"code":\s*"(\w+)"/.exec(textOf(result))?.[1] ?? 'no code'})`);
  return { gate: 'llm:investigate', toolCalls: [{ name: 'submit', args: { sql: known.sql.trim(), measures: [], assumptions: [] } }] };
}

/** The report cites each finding that has a result; no figure is typed by the model. */
function reportText(prompt) {
  const answered = [...prompt.matchAll(/### \[(f\d+)\][^\n]*\nPurpose:[^\n]*\nStatus: ([^\n]*)/g)]
    .filter((m) => !m[2].startsWith('not answerable'))
    .map((m) => m[1]);
  return [
    'The sample warehouse answers the question; each finding comes from one checked query.',
    '## What we found',
    answered.map((id) => `[${id}] The query for this finding returned {{${id}.row_count}} row(s).`).join('\n\n') || 'No result.',
    '## What we could not answer',
    'Nothing.',
    '## Assumptions',
    '- None beyond the ones listed with each finding.',
  ].join('\n\n');
}

/** `{ gate, content?, toolCalls? }` of one chat completion request. */
function answerChat(body, research, unexpected) {
  const messages = body.messages ?? [];
  const system = messages.filter((m) => m.role === 'system' || m.role === 'developer').map(textOf).join('\n');
  const prompt = messages.map(textOf).join('\n');
  const format = body.response_format?.json_schema;
  const forced = typeof body.tool_choice === 'object' ? body.tool_choice.function.name : null;
  const tools = body.tools ?? [];
  const schema = format?.schema ?? tools.find((t) => t.function.name === forced)?.function.parameters;
  const name = format?.name ?? forced;

  if (schema) {
    const properties = schema.properties ?? {};
    let value;
    let gate = `llm:${name}`;
    // A suite may say more of a table from what the call read (#1351)
    if (name === 'describe_dataset') value = research.describe ? research.describe(prompt, describeAnswer(prompt)) : describeAnswer(prompt);
    // A suite may script the draft of a dataset query (#1324)
    else if (name === 'draft_dataset_query' && research.queryDraft) value = { ...sample(schema), ...research.queryDraft };
    // Keep every candidate; the null fields are how OpenAI says "nothing" (#946)
    else if (name === 'generate_relationships') value = { selected_candidate_ids: [...new Set(prompt.match(/\bc\d+\b/g) ?? [])], proposed_relationships: null, model_ai_context: null };
    else if ('subQuestions' in properties || 'decision' in properties || 'route' in properties || 'needs' in properties || ('sql' in properties && 'datasetsUsed' in properties)) {
      value = researchAnswer(properties, messages, research);
      gate = 'subQuestions' in properties ? 'llm:brief' : 'decision' in properties ? 'llm:reflect' : 'llm:sql';
    } else value = sample(schema);
    return forced ? { gate, toolCalls: [{ name: forced, args: value }] } : { gate, content: JSON.stringify(value) };
  }
  if (tools.some((t) => t.function.name === 'submit')) return investigateAnswer(messages, research, unexpected);
  if (tools.length > 0) {
    // The concept tools of the scope stage
    const read = messages.some((m) => m.role === 'tool');
    const concepts = [...new Set(research.subQuestions.flatMap((sq) => sq.concepts))];
    return read
      ? { gate: 'llm:scope', content: 'Concepts read.' }
      : { gate: 'llm:scope', toolCalls: concepts.map((c) => ({ name: 'get_concept', args: { name: c } })) };
  }
  if (system.includes('You write the final report of a research run')) return { gate: 'llm:report', content: reportText(system) };
  return { gate: 'llm:text', content: 'OK' };
}

const USAGE = { prompt_tokens: 500, completion_tokens: 100, total_tokens: 600 };

function completion(res, body, { content = null, toolCalls }) {
  const id = `chatcmpl-${randomUUID()}`;
  const base = { id, created: Math.floor(Date.now() / 1000), model: body.model };
  const calls = toolCalls?.map((c, index) => ({ index, id: `call_${index}`, type: 'function', function: { name: c.name, arguments: JSON.stringify(c.args) } }));
  const finish = calls ? 'tool_calls' : 'stop';
  if (!body.stream) {
    const message = { role: 'assistant', content, ...(calls ? { tool_calls: calls } : {}) };
    return sendJson(res, { ...base, object: 'chat.completion', choices: [{ index: 0, message, finish_reason: finish }], usage: USAGE });
  }
  res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-cache' });
  const chunk = (choices, extra = {}) => res.write(`data: ${JSON.stringify({ ...base, object: 'chat.completion.chunk', choices, ...extra })}\n\n`);
  chunk([{ index: 0, delta: { role: 'assistant', content: content === null ? null : '', ...(calls ? { tool_calls: calls } : {}) }, finish_reason: null }]);
  if (content !== null) chunk([{ index: 0, delta: { content }, finish_reason: null }]);
  chunk([{ index: 0, delta: {}, finish_reason: finish }]);
  if (body.stream_options?.include_usage) chunk([], { usage: USAGE });
  res.end('data: [DONE]\n\n');
}

// The Responses API, which provider type `openai` calls (#1562). A request is
// turned into what `answerChat` reads, and its answer into a Responses reply or
// event stream, so the answers above are the only ones.

function chatRequest(body) {
  const messages = [];
  for (const item of body.input) {
    if (item.type === 'function_call') {
      const call = { id: item.call_id, type: 'function', function: { name: item.name, arguments: item.arguments } };
      const last = messages.at(-1);
      if (last?.tool_calls) last.tool_calls.push(call);
      else messages.push({ role: 'assistant', content: null, tool_calls: [call] });
    } else if (item.type === 'function_call_output') {
      messages.push({ role: 'tool', tool_call_id: item.call_id, content: item.output });
    } else if (item.type === undefined || item.type === 'message') {
      messages.push({ role: item.role, content: item.content });
    }
  }
  const format = body.text?.format;
  return {
    model: body.model,
    messages,
    tools: body.tools?.filter((t) => t.type === 'function').map((t) => ({ type: 'function', function: { name: t.name, parameters: t.parameters } })),
    tool_choice: body.tool_choice?.type === 'function' ? { type: 'function', function: { name: body.tool_choice.name } } : body.tool_choice,
    response_format: format?.type === 'json_schema' ? { type: 'json_schema', json_schema: { name: format.name, schema: format.schema } } : undefined,
  };
}

function response(res, body, { content = null, toolCalls }) {
  const id = `resp_${randomUUID()}`;
  const output = toolCalls
    ? toolCalls.map((c, index) => ({ type: 'function_call', id: `fc_${index}`, call_id: `call_${index}`, name: c.name, arguments: JSON.stringify(c.args), status: 'completed' }))
    : [{ type: 'message', id: `msg_${randomUUID()}`, role: 'assistant', status: 'completed', content: [{ type: 'output_text', text: content ?? '', annotations: [] }] }];
  const reply = {
    id,
    object: 'response',
    created_at: Math.floor(Date.now() / 1000),
    model: body.model,
    status: 'completed',
    error: null,
    incomplete_details: null,
    output,
    usage: {
      input_tokens: USAGE.prompt_tokens,
      output_tokens: USAGE.completion_tokens,
      total_tokens: USAGE.total_tokens,
      input_tokens_details: { cached_tokens: 0 },
      output_tokens_details: { reasoning_tokens: 0 },
    },
  };
  if (!body.stream) return sendJson(res, reply);
  res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-cache' });
  const send = (event) => res.write(`event: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`);
  send({ type: 'response.created', response: { ...reply, status: 'in_progress', output: [], usage: null } });
  output.forEach((item, output_index) => {
    const call = item.type === 'function_call';
    send({ type: 'response.output_item.added', output_index, item: { ...item, status: 'in_progress', ...(call ? { arguments: '' } : { content: [] }) } });
    if (call) send({ type: 'response.function_call_arguments.delta', output_index, item_id: item.id, delta: item.arguments });
    else send({ type: 'response.output_text.delta', output_index, item_id: item.id, content_index: 0, delta: item.content[0].text });
    send({ type: 'response.output_item.done', output_index, item });
  });
  send({ type: 'response.completed', response: reply });
  res.end();
}

function embedding(text, base64) {
  const seed = createHash('sha256').update(String(text)).digest();
  const vector = Array.from({ length: 1536 }, (_, i) => (seed[i % 32] - 128) / 128 + (i % 7) / 100);
  return base64 ? Buffer.from(new Float32Array(vector).buffer).toString('base64') : vector;
}

// ---------------------------------------------------------------------------
// S3, path style, in memory: what the storage provider of the API calls
// ---------------------------------------------------------------------------

/** Removes the `aws-chunked` framing the SDK may send. */
function unchunk(req, body) {
  if (!String(req.headers['content-encoding'] ?? '').includes('aws-chunked') && !String(req.headers['x-amz-content-sha256'] ?? '').startsWith('STREAMING')) return body;
  const parts = [];
  let at = 0;
  while (at < body.length) {
    const end = body.indexOf('\r\n', at);
    const size = parseInt(body.subarray(at, end).toString().split(';')[0], 16);
    if (!size) break;
    parts.push(body.subarray(end + 2, end + 2 + size));
    at = end + 2 + size + 2;
  }
  return Buffer.concat(parts);
}

function s3Server(gate) {
  const objects = new Map(); // "bucket/key" -> Buffer
  const uploads = new Map(); // uploadId -> Map(part -> Buffer)
  const xml = (res, body, status = 200, headers = {}) => {
    res.writeHead(status, { 'content-type': 'application/xml', ...headers });
    res.end(body ? `<?xml version="1.0" encoding="UTF-8"?>${body}` : undefined);
  };
  const etag = (buffer) => `"${createHash('md5').update(buffer).digest('hex')}"`;
  const escape = (s) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;');

  return http.createServer(async (req, res) => {
    const url = new URL(req.url, 'http://s3');
    const [, bucket, ...rest] = url.pathname.split('/');
    const key = rest.map(decodeURIComponent).join('/');
    const path = `${bucket}/${key}`;
    const q = url.searchParams;
    const body = unchunk(req, await readBody(req));

    // The converted table on its way to the bucket: the middle of a data import
    if ((req.method === 'PUT' || req.method === 'POST') && key.endsWith('.parquet')) await gate.pass('s3put');

    if (req.method === 'PUT' && q.has('uploadId')) {
      uploads.get(q.get('uploadId'))?.set(Number(q.get('partNumber')), body);
      return xml(res, '', 200, { etag: etag(body) });
    }
    if (req.method === 'PUT') {
      const source = req.headers['x-amz-copy-source'];
      if (source) {
        const copied = objects.get(decodeURIComponent(String(source)).replace(/^\//, ''));
        if (!copied) return xml(res, '<Error><Code>NoSuchKey</Code></Error>', 404);
        objects.set(path, copied);
        return xml(res, `<CopyObjectResult><ETag>${etag(copied)}</ETag></CopyObjectResult>`);
      }
      if (key) objects.set(path, body);
      return xml(res, '', 200, { etag: etag(body) });
    }
    if (req.method === 'POST' && q.has('uploads')) {
      const id = randomUUID();
      uploads.set(id, new Map());
      return xml(res, `<InitiateMultipartUploadResult><Bucket>${bucket}</Bucket><Key>${escape(key)}</Key><UploadId>${id}</UploadId></InitiateMultipartUploadResult>`);
    }
    if (req.method === 'POST' && q.has('uploadId')) {
      const parts = [...(uploads.get(q.get('uploadId')) ?? new Map())].sort(([a], [b]) => a - b).map(([, b]) => b);
      const whole = Buffer.concat(parts);
      objects.set(path, whole);
      uploads.delete(q.get('uploadId'));
      return xml(res, `<CompleteMultipartUploadResult><Bucket>${bucket}</Bucket><Key>${escape(key)}</Key><ETag>${etag(whole)}</ETag></CompleteMultipartUploadResult>`);
    }
    if (req.method === 'POST' && q.has('delete')) {
      for (const m of body.toString().matchAll(/<Key>([^<]*)<\/Key>/g)) objects.delete(`${bucket}/${m[1]}`);
      return xml(res, '<DeleteResult/>');
    }
    if (req.method === 'DELETE') {
      if (q.has('uploadId')) uploads.delete(q.get('uploadId'));
      else objects.delete(path);
      return xml(res, '', 204);
    }
    if (req.method === 'GET' && q.has('list-type')) {
      const prefix = `${bucket}/${q.get('prefix') ?? ''}`;
      const found = [...objects].filter(([name]) => name.startsWith(prefix));
      const contents = found.map(([name, b]) => `<Contents><Key>${escape(name.slice(bucket.length + 1))}</Key><Size>${b.length}</Size></Contents>`).join('');
      return xml(res, `<ListBucketResult><Name>${bucket}</Name><KeyCount>${found.length}</KeyCount><IsTruncated>false</IsTruncated>${contents}</ListBucketResult>`);
    }
    if (!key) return xml(res, '');
    const object = objects.get(path);
    if (!object) return xml(res, req.method === 'HEAD' ? '' : '<Error><Code>NoSuchKey</Code></Error>', 404);
    const range = /bytes=(\d*)-(\d*)/.exec(req.headers.range ?? '');
    let part = object;
    const headers = { etag: etag(object), 'last-modified': new Date().toUTCString(), 'accept-ranges': 'bytes', 'content-type': 'application/octet-stream' };
    if (range) {
      const start = range[1] ? Number(range[1]) : Math.max(0, object.length - Number(range[2]));
      const end = range[1] && range[2] ? Math.min(Number(range[2]), object.length - 1) : object.length - 1;
      part = object.subarray(start, end + 1);
      headers['content-range'] = `bytes ${start}-${end}/${object.length}`;
    }
    res.writeHead(range ? 206 : 200, { ...headers, 'content-length': part.length });
    res.end(req.method === 'HEAD' ? undefined : part);
  });
}

// ---------------------------------------------------------------------------
// The warehouse, behind a proxy that can stop passing statements on
// ---------------------------------------------------------------------------

function tcpProxy(gate, target, sockets) {
  return net.createServer((client) => {
    const upstream = net.connect(target.port, target.host);
    sockets.add(client).add(upstream);
    let queue = null;
    client.on('data', (data) => {
      if (queue) return queue.push(data);
      if (!gate.isClosed('warehouse')) return upstream.write(data);
      queue = [data];
      gate.wait('warehouse', () => {
        for (const held of queue) upstream.write(held);
        queue = null;
      });
    });
    upstream.on('data', (data) => client.write(data));
    for (const [a, b] of [
      [client, upstream],
      [upstream, client],
    ]) {
      a.on('error', () => b.destroy());
      a.on('close', () => {
        sockets.delete(a);
        b.end();
      });
    }
  });
}

// ---------------------------------------------------------------------------

/**
 * @param research Filled by the caller before a Deep research runs:
 *   `{ subQuestions: [{ id, text, concepts, sql, datasets, relationships }] }`
 */
export async function startStubs({ modelPort, s3Port, proxyPort, postgres, research }) {
  const gate = gates();
  const sockets = new Set();
  const unexpected = [];

  const model = http.createServer(async (req, res) => {
    const url = new URL(req.url, 'http://model');
    const raw = await readBody(req);
    if (url.pathname.startsWith('/control/')) {
      const name = url.searchParams.get('gate');
      if (url.pathname === '/control/hold') gate.hold(name);
      else if (url.pathname === '/control/release') gate.release(name);
      return sendJson(res, { held: gate.state() });
    }
    try {
      const body = JSON.parse(raw.toString() || '{}');
      if (url.pathname.endsWith('/embeddings')) {
        await gate.pass('embed');
        const input = Array.isArray(body.input) ? body.input : [body.input];
        return sendJson(res, {
          object: 'list',
          model: body.model,
          data: input.map((text, index) => ({ object: 'embedding', index, embedding: embedding(text, body.encoding_format === 'base64') })),
          usage: { prompt_tokens: input.length, total_tokens: input.length },
        });
      }
      // Chat Completions stays for OpenAI-compatible providers and the #848 fallback
      const responses = url.pathname.endsWith('/responses');
      if (responses || url.pathname.endsWith('/chat/completions')) {
        const answer = answerChat(responses ? chatRequest(body) : body, research, unexpected);
        await gate.pass(answer.gate);
        if (res.destroyed) return undefined;
        return (responses ? response : completion)(res, body, answer);
      }
      unexpected.push(`${req.method} ${url.pathname}`);
      return sendJson(res, { error: { message: 'not stubbed' } }, 404);
    } catch (error) {
      unexpected.push(`${url.pathname}: ${error.message}`);
      return sendJson(res, { error: { message: error.message } }, 500);
    }
  });

  const s3 = s3Server(gate);
  const proxy = tcpProxy(gate, postgres, sockets);
  const listen = (server, port) => new Promise((resolve, reject) => server.once('error', reject).listen(port, '127.0.0.1', resolve));
  await Promise.all([listen(model, modelPort), listen(s3, s3Port), listen(proxy, proxyPort)]);

  return {
    unexpected,
    close() {
      gate.release();
      for (const socket of sockets) socket.destroy();
      for (const server of [model, s3]) {
        server.closeAllConnections();
        server.close();
      }
      proxy.close();
    },
  };
}
