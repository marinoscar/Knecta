/**
 * Requests to a model server of one's own (#1389). Not the global `fetch`:
 *
 * - the name lookup is ours, so the address that is checked is the one that is
 *   connected to (`address.ts`);
 * - a redirect is an error, never followed;
 * - nothing but the configured server is asked, whatever a client library or
 *   an environment variable (a proxy included) says;
 * - the key and the headers are added here, so no client object, trace or
 *   debug output of a library holds them;
 * - a failed answer becomes a `ModelServerError`, without its body.
 */
import * as http from 'node:http';
import * as https from 'node:https';
import { Readable } from 'node:stream';
import { assertHostAllowed, checkedLookup, LINK_LOCAL } from './address';
import { connectionError, ModelServerError, statusError } from './errors';

/** Where the server is and what it asks for. */
export interface ModelServer {
  baseUrl: string;
  apiKey?: string;
  headers?: Record<string, string>;
}

/** Most of a failed answer that is looked at. */
const MAX_ERROR_BODY = 64 * 1024;
/** Most of the list of models that is read. */
const MAX_LIST_BODY = 5 * 1024 * 1024;
/** A connection with no byte for this long is ended: the longest `callTimeoutSeconds`. */
const SILENCE_LIMIT_MS = 30 * 60_000;
/** Headers of the client library that are passed on; all others are left out. */
const PASSED_ON = ['accept', 'content-type'];

// One connection per request: a kept one may be closed by the server just as it is used again
const AGENTS = {
  'http:': new http.Agent({ keepAlive: false }),
  'https:': new https.Agent({ keepAlive: false }),
};

/** `fetch` for one server, for the OpenAI client. */
export function modelServerFetch(server: ModelServer): typeof fetch {
  const base = new URL(server.baseUrl);
  const own: Record<string, string> = {};
  if (server.apiKey) own.authorization = `Bearer ${server.apiKey}`;
  for (const [name, value] of Object.entries(server.headers ?? {})) own[name.toLowerCase()] = value;

  return (async (input: string | URL | Request, init: RequestInit = {}) => {
    const url = new URL(input instanceof Request ? input.url : input);
    if (url.origin !== base.origin) throw new ModelServerError('unknown');
    const sent = new Headers(init.headers);
    const headers: Record<string, string> = { 'user-agent': 'Knecta', 'accept-encoding': 'identity' };
    for (const name of PASSED_ON) if (sent.has(name)) headers[name] = sent.get(name)!;
    const response = await send(url, {
      method: init.method ?? 'GET',
      headers: { ...headers, ...own },
      body: typeof init.body === 'string' ? init.body : undefined,
      signal: init.signal ?? undefined,
    });
    const status = response.statusCode ?? 0;
    if (status < 200 || status > 299) throw statusError(status, await readText(response, MAX_ERROR_BODY).catch(() => ''));
    if (/^text\/html\b/i.test(response.headers['content-type'] ?? '')) {
      response.destroy();
      throw new ModelServerError('not_openai');
    }
    return new Response(status === 204 ? null : (Readable.toWeb(response) as ReadableStream), {
      status,
      headers: { 'content-type': response.headers['content-type'] ?? 'application/json' },
    });
  }) as typeof fetch;
}

/** The names of the models the server offers (`GET <baseUrl>/models`). */
export async function listServerModels(server: ModelServer, signal?: AbortSignal): Promise<string[]> {
  const response = await modelServerFetch(server)(`${server.baseUrl}/models`, { headers: { accept: 'application/json' }, signal });
  let list: unknown;
  try {
    list = JSON.parse(await readText(Readable.fromWeb(response.body as never), MAX_LIST_BODY));
  } catch (error) {
    signal?.throwIfAborted();
    throw error instanceof SyntaxError ? new ModelServerError('not_openai') : connectionError(error);
  }
  const data = (list as { data?: unknown } | null)?.data;
  if (!Array.isArray(data)) throw new ModelServerError('not_openai');
  const names = data.map((entry) => (entry as { id?: unknown } | null)?.id);
  return [...new Set(names.filter((name): name is string => typeof name === 'string' && name.trim() !== ''))];
}

interface Outgoing {
  method: string;
  headers: Record<string, string>;
  body?: string;
  signal?: AbortSignal;
}

function send(url: URL, { method, headers, body, signal }: Outgoing): Promise<http.IncomingMessage> {
  return new Promise((resolve, reject) => {
    signal?.throwIfAborted();
    // Node.js looks nothing up for an address by number, so that one is checked here
    assertHostAllowed(url.hostname);
    const secure = url.protocol === 'https:';
    const options: https.RequestOptions = {
      method,
      headers: body === undefined ? headers : { ...headers, 'content-length': String(Buffer.byteLength(body)) },
      agent: AGENTS[secure ? 'https:' : 'http:'],
      lookup: checkedLookup as never,
      signal,
      ...(secure ? { rejectUnauthorized: true } : {}),
    };
    // Once more by Node.js, on the address it is about to connect to
    Object.assign(options, { blockList: LINK_LOCAL });
    const request = (secure ? https : http).request(url, options, resolve);
    request.setTimeout(SILENCE_LIMIT_MS, () => request.destroy(new ModelServerError('connection_lost')));
    request.on('error', (error) => reject(signal?.aborted ? error : connectionError(error)));
    request.end(body);
  });
}

async function readText(stream: Readable, limit: number): Promise<string> {
  const parts: Buffer[] = [];
  let size = 0;
  for await (const part of stream) {
    const bytes = Buffer.from(part);
    parts.push(bytes);
    size += bytes.length;
    if (size >= limit) break;
  }
  return Buffer.concat(parts).subarray(0, limit).toString('utf8');
}
