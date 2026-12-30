// The two model servers of the model selection journey (#1395): each an
// OpenAI-compatible server of its own, on its own port, that keeps the method,
// path and model name of every request. Never a header or a body, so never a
// key or a question. `GET /__requests` returns the record, `DELETE` empties it.
//
// What it answers is what the model test and a question about a business term
// need: a structured reply (as `response_format` or a forced tool), the `echo`
// tool call of the test, and a sentence, plain or streamed.
import http from 'node:http';

const USAGE = { prompt_tokens: 700, completion_tokens: 30, total_tokens: 730 };
/** The first call about a business model (#1232): a question about what a term means. */
const DEFINITION = { kind: 'definition', needs: [{ phrase: 'customer', term: 'Customer' }] };

const readBody = async (req) => {
  let text = '';
  for await (const chunk of req) text += chunk;
  return text ? JSON.parse(text) : {};
};

/** The assistant message of one chat completion request. */
function reply(body, label) {
  const tools = (body.tools ?? []).map((t) => t.function.name);
  const forced = body.tool_choice?.function?.name;
  const schema = body.response_format?.json_schema?.name;
  const value = (name) => (/classify/.test(name) ? DEFINITION : { ok: true });
  const call = (name, args) => ({ content: null, tool_calls: [{ id: 'call_1', type: 'function', function: { name, arguments: JSON.stringify(args) } }] });
  if (schema) return { content: JSON.stringify(value(schema)) };
  if (forced && forced !== 'echo') return call(forced, value(forced));
  if (tools.includes('echo')) return call('echo', { text: 'hello' });
  return { content: `A customer is a person or company that buys from us. Written by ${label}.` };
}

function complete(res, body, message) {
  const base = { id: 'chatcmpl-stub', created: Math.floor(Date.now() / 1000), model: body.model };
  const finish = message.tool_calls ? 'tool_calls' : 'stop';
  if (!body.stream) {
    res.writeHead(200, { 'content-type': 'application/json' });
    return res.end(JSON.stringify({ ...base, object: 'chat.completion', choices: [{ index: 0, message: { role: 'assistant', ...message }, finish_reason: finish }], usage: USAGE }));
  }
  res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-cache' });
  const chunk = (delta, reason = null, extra = {}) =>
    res.write(`data: ${JSON.stringify({ ...base, object: 'chat.completion.chunk', choices: [{ index: 0, delta, finish_reason: reason }], ...extra })}\n\n`);
  if (message.tool_calls) chunk({ role: 'assistant', content: null, tool_calls: message.tool_calls.map((c, index) => ({ index, ...c })) });
  else for (const word of message.content.match(/\S+\s*/g)) chunk({ role: 'assistant', content: word });
  chunk({}, finish, { usage: USAGE });
  return res.end('data: [DONE]\n\n');
}

/**
 * Starts one server on 127.0.0.1. `label` is what its sentences say wrote them,
 * `models` what `GET /v1/models` lists.
 */
export async function startModelServer({ port, label, models }) {
  let requests = [];
  const server = http.createServer(async (req, res) => {
    const send = (status, value) => res.writeHead(status, { 'content-type': 'application/json' }).end(JSON.stringify(value));
    const { pathname } = new URL(req.url, 'http://model');
    try {
      if (pathname === '/__requests') {
        if (req.method === 'DELETE') requests = [];
        return send(200, requests);
      }
      const body = await readBody(req);
      requests.push({ method: req.method, path: pathname, model: body.model ?? null });
      if (req.method === 'GET' && pathname === '/v1/models') return send(200, { object: 'list', data: models.map((id) => ({ id })) });
      if (req.method === 'POST' && pathname === '/v1/chat/completions') return complete(res, body, reply(body, label));
      return send(404, { error: { message: 'not stubbed' } });
    } catch (error) {
      return send(500, { error: { message: error.message } });
    }
  });
  await new Promise((resolve, reject) => server.once('error', reject).listen(port, '127.0.0.1', resolve));
  return {
    url: `http://127.0.0.1:${port}`,
    close() {
      server.closeAllConnections();
      server.close();
    },
  };
}
