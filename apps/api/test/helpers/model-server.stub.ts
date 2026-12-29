import * as http from 'node:http';
import * as net from 'node:net';
import type { AddressInfo } from 'node:net';

/**
 * A model server of one's own, as an OpenAI-compatible stub on 127.0.0.1
 * (#1389). `reply` sees each parsed request and returns what the model says.
 */
export interface StubRequest {
  method: string;
  path: string;
  headers: http.IncomingHttpHeaders;
  body: any;
}

export type StubReply =
  | { text: string; finishReason?: string }
  | { tool: { name: string; args: unknown } }
  | { status: number; body?: unknown; headers?: Record<string, string> }
  | { raw: string; contentType: string }
  /** Ends the connection, after the first parts of a streamed reply when there are any. */
  | { cutAfter: string }
  /** An error event inside a stream. */
  | { streamError: unknown };

export interface ModelServerStub {
  baseUrl: string;
  port: number;
  requests: StubRequest[];
  /** Requests for a completion, in order. */
  completions(): StubRequest[];
  close(): Promise<void>;
}

export async function startModelServer(reply: (request: StubRequest) => StubReply | Promise<StubReply>, models = ['local-model']): Promise<ModelServerStub> {
  const requests: StubRequest[] = [];
  const server = http.createServer(async (req, res) => {
    let text = '';
    for await (const part of req) text += part;
    const request: StubRequest = { method: req.method!, path: req.url!, headers: req.headers, body: text ? JSON.parse(text) : undefined };
    requests.push(request);
    const json = (status: number, body: unknown, headers: Record<string, string> = {}) =>
      res.writeHead(status, { 'content-type': 'application/json', ...headers }).end(JSON.stringify(body));

    const answer: StubReply = request.path.endsWith('/models') && models.length > 0 ? { raw: '', contentType: '' } : await reply(request);
    if (request.path.endsWith('/models') && models.length > 0) return json(200, { object: 'list', data: models.map((id) => ({ id })) });
    if ('status' in answer) return json(answer.status, answer.body ?? {}, answer.headers);
    if ('raw' in answer) return res.writeHead(200, { 'content-type': answer.contentType }).end(answer.raw);

    const usage = { prompt_tokens: 7, completion_tokens: 3, total_tokens: 10 };
    const base = { id: 'c1', created: 1, model: request.body?.model };
    if (request.body?.stream) {
      res.writeHead(200, { 'content-type': 'text/event-stream' });
      const send = (data: unknown) => res.write(`data: ${JSON.stringify(data)}\n\n`);
      const part = (delta: object, finish: string | null = null) =>
        send({ ...base, object: 'chat.completion.chunk', choices: [{ index: 0, delta, finish_reason: finish }] });
      if ('streamError' in answer) {
        part({ role: 'assistant', content: 'a' });
        send({ error: answer.streamError });
        return res.end();
      }
      if ('cutAfter' in answer) {
        part({ role: 'assistant', content: answer.cutAfter });
        return setTimeout(() => res.destroy(), 20);
      }
      if ('tool' in answer) {
        const call = { index: 0, id: 't1', type: 'function', function: { name: answer.tool.name, arguments: JSON.stringify(answer.tool.args) } };
        part({ role: 'assistant', content: null, tool_calls: [call] });
        part({}, 'tool_calls');
      } else {
        const middle = Math.ceil(answer.text.length / 2);
        part({ role: 'assistant', content: answer.text.slice(0, middle) });
        part({ content: answer.text.slice(middle) });
        part({}, answer.finishReason ?? 'stop');
      }
      send({ ...base, object: 'chat.completion.chunk', choices: [], usage });
      res.write('data: [DONE]\n\n');
      return res.end();
    }
    if ('cutAfter' in answer || 'streamError' in answer) return res.destroy();
    const message =
      'tool' in answer
        ? { role: 'assistant', content: null, tool_calls: [{ id: 't1', type: 'function', function: { name: answer.tool.name, arguments: JSON.stringify(answer.tool.args) } }] }
        : { role: 'assistant', content: answer.text };
    const finish = 'tool' in answer ? 'tool_calls' : (answer.finishReason ?? 'stop');
    return json(200, { ...base, object: 'chat.completion', choices: [{ index: 0, message, finish_reason: finish }], usage });
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address() as AddressInfo;
  return {
    baseUrl: `http://127.0.0.1:${port}/v1`,
    port,
    requests,
    completions: () => requests.filter(({ path }) => path.endsWith('/chat/completions')),
    close: () =>
      new Promise((resolve) => {
        server.closeAllConnections();
        server.close(() => resolve());
      }),
  };
}

/**
 * Every host this process opens a connection to while it is installed, from
 * under all HTTP clients (`fetch` included): `host:port` as it was asked for.
 */
export function recordConnections(): { hosts: Set<string>; stop(): void } {
  const hosts = new Set<string>();
  const original = net.Socket.prototype.connect;
  net.Socket.prototype.connect = function (this: net.Socket, ...args: any[]) {
    const first = Array.isArray(args[0]) ? args[0][0] : args[0];
    const target = typeof first === 'object' && first !== null ? first : { port: args[0], host: args[1] };
    if (target.path && !target.port) hosts.add('local socket');
    else hosts.add(`${target.host ?? 'localhost'}:${target.port}`);
    return (original as any).apply(this, args);
  } as never;
  return { hosts, stop: () => void (net.Socket.prototype.connect = original) };
}

/** What the reply to a structured call must look like, by how it was asked for. */
export function structuredReply(request: StubRequest, value: unknown): StubReply {
  const tool = request.body.tool_choice?.function?.name;
  return tool ? { tool: { name: tool, args: value } } : { text: JSON.stringify(value) };
}

/** Public addresses and keys that a client library would read. None may be used. */
export const PUBLIC_ENVIRONMENT = {
  OPENAI_BASE_URL: 'https://public.example.com/v1',
  OPENAI_API_BASE: 'https://public.example.com/v1',
  OPENAI_API_KEY: 'sk-env-public-key',
  OPENAI_ORGANIZATION: 'org-env',
  OPENAI_ORG_ID: 'org-env',
  OPENAI_PROJECT_ID: 'proj-env',
  OPENAI_LOG: 'debug',
  HTTP_PROXY: 'http://proxy.example.com:3128',
  HTTPS_PROXY: 'http://proxy.example.com:3128',
  http_proxy: 'http://proxy.example.com:3128',
  https_proxy: 'http://proxy.example.com:3128',
};

export function useEnvironment(values: Record<string, string>): () => void {
  const before = Object.fromEntries(Object.keys(values).map((name) => [name, process.env[name]]));
  Object.assign(process.env, values);
  return () => {
    for (const [name, value] of Object.entries(before)) {
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    }
  };
}
