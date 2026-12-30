/**
 * One way to send a request and to say what happened when it fails (#815):
 * the API client, the streams, the upload and the downloads all go through
 * `fetchWithSession`, so no screen shows the browser's own error text.
 */

import { REQUEST_TIMED_OUT, accessSentence } from './errorCodes';

export const API_BASE_URL = import.meta.env.VITE_API_BASE_URL || '/api';

/** The request got no answer: no connection, or the server is down. */
export const NETWORK_ERROR_MESSAGE = 'Knecta could not be reached. Check your connection and try again.';
/** The proxy gave up on the API (502, 503, 504), or the request ran out of time. */
export const UNAVAILABLE_ERROR_MESSAGE = 'Knecta did not answer in time. It may still be working; try again in a moment.';
/** 504 `REQUEST_TIMED_OUT`: the API stopped the request before the proxy did. Nothing was stored. */
export const REQUEST_TIMED_OUT_MESSAGE = 'This took too long, so Knecta stopped it. Nothing was changed. Try again, with less at once if you can.';
/** A success whose body is not JSON. */
export const UNREADABLE_ANSWER_MESSAGE = 'Knecta sent an answer this page could not read. Reload the page and try again.';
/** An error answer that does not say why. */
export const REQUEST_ERROR_MESSAGE = 'Knecta could not complete the request. Try again in a moment.';

/** Wait before a GET that found no connection is sent once more. */
export const GET_RETRY_DELAY_MS = 500;

/**
 * - `network`: the request got no answer (`status` 0)
 * - `timeout`: the request's own time limit ran out (`status` 0)
 * - `unavailable`: the proxy answered in place of the API, or the API says it is not ready
 * - `http`: the API answered
 */
export type ApiErrorKind = 'network' | 'timeout' | 'unavailable' | 'http';

export class ApiError extends Error {
  constructor(
    message: string,
    public status: number,
    public code?: string,
    public details?: unknown,
    public kind: ApiErrorKind = 'http',
  ) {
    super(message);
    this.name = 'ApiError';
  }
}

/** True when the API gave no answer of its own, so nobody can tell whether a write was stored. */
export function gotNoAnswer(err: unknown): boolean {
  return !(err instanceof ApiError) || err.kind !== 'http';
}

/** True for a failure that says nothing about the request or the session: trying again later can work. */
export function isTemporaryFailure(err: unknown): boolean {
  return err instanceof ApiError && (err.kind !== 'http' || err.status >= 500);
}

const errorName = (err: unknown): unknown => (typeof err === 'object' && err !== null ? (err as { name?: unknown }).name : undefined);

/**
 * What a rejected `fetch`, or a body that broke off, means. An abort stays an
 * `AbortError`: a person's Stop is not a connection problem.
 */
export function toRequestError(err: unknown): unknown {
  if (errorName(err) === 'TypeError') return new ApiError(NETWORK_ERROR_MESSAGE, 0, undefined, undefined, 'network');
  if (errorName(err) === 'TimeoutError') return new ApiError(UNAVAILABLE_ERROR_MESSAGE, 0, undefined, undefined, 'timeout');
  return err;
}

/** Reads a body (`() => response.blob()`), with the errors of a request when the connection breaks off. */
export async function readBody<T>(read: () => Promise<T>): Promise<T> {
  try {
    return await read();
  } catch (err) {
    throw toRequestError(err);
  }
}

/** The JSON body of a successful response, unwrapped from the `{ data }` envelope. */
export async function readJson<T>(response: Response): Promise<T> {
  let body;
  try {
    body = await response.json();
  } catch (err) {
    if (errorName(err) === 'SyntaxError') throw new ApiError(UNREADABLE_ANSWER_MESSAGE, response.status);
    throw toRequestError(err);
  }
  return body?.data ?? body;
}

const PROXY_STATUSES: readonly number[] = [502, 503, 504];

/** The error of a non-2xx response: the API's own message and code, else a plain sentence (`fallback`). */
export async function errorFromResponse(response: Response, fallback = REQUEST_ERROR_MESSAGE): Promise<ApiError> {
  let body: { message?: string; code?: string; details?: unknown } = {};
  try {
    body = (await response.json()) ?? {};
  } catch {
    // Not JSON: the page of a proxy, or no body
  }
  const unavailable = PROXY_STATUSES.includes(response.status) && !body.code;
  const known = body.code === REQUEST_TIMED_OUT ? REQUEST_TIMED_OUT_MESSAGE : (accessSentence(body.code) ?? body.message);
  const plain = unavailable ? UNAVAILABLE_ERROR_MESSAGE : response.status === 401 ? 'Unauthorized' : fallback;
  return new ApiError(known || plain, response.status, body.code, body.details, unavailable ? 'unavailable' : 'http');
}

/** Resolves after `ms`; rejects at once, like `fetch`, when the request is aborted. */
function wait(ms: number, signal?: AbortSignal | null): Promise<void> {
  return new Promise((resolve, reject) => {
    const stop = () => {
      clearTimeout(timer);
      reject(signal?.reason ?? new DOMException('Aborted', 'AbortError'));
    };
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', stop);
      resolve();
    }, ms);
    if (signal?.aborted) stop();
    else signal?.addEventListener('abort', stop, { once: true });
  });
}

/** `fetch` with the errors above. Only a GET is sent once more: any other method may already have changed something. */
export async function send(url: string, init: RequestInit): Promise<Response> {
  try {
    return await fetch(url, init);
  } catch (err) {
    const error = toRequestError(err);
    const again = (init.method ?? 'GET') === 'GET' && error instanceof ApiError && error.kind === 'network';
    if (!again) throw error;
  }
  try {
    await wait(GET_RETRY_DELAY_MS, init.signal);
    return await fetch(url, init);
  } catch (err) {
    throw toRequestError(err);
  }
}

/** `send` for a form, with how much of it has left the browser (0 to 100): `fetch` does not tell. */
function sendForm(url: string, form: FormData, headers: Record<string, string>, onProgress: (percent: number) => void): Promise<Response> {
  return new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    xhr.open('POST', url);
    xhr.withCredentials = true;
    for (const [name, value] of Object.entries(headers)) xhr.setRequestHeader(name, value);
    xhr.upload.onprogress = (event) => {
      if (event.lengthComputable && event.total > 0) onProgress(Math.floor((event.loaded / event.total) * 100));
    };
    xhr.onload = () => resolve(new Response(xhr.status === 204 ? null : xhr.responseText, { status: xhr.status }));
    xhr.onerror = () => reject(toRequestError(new TypeError('The upload got no answer')));
    xhr.send(form);
  });
}

/** The web session of the API client (`api`). */
export interface RequestSession {
  getAccessToken(): string | null;
  /** False when the server refused; throws when it could not be asked. */
  refreshToken(): Promise<boolean>;
}

export interface SessionRequestInit extends RequestInit {
  /** Send no token and do not refresh it. */
  skipAuth?: boolean;
}

/**
 * Sends a request to the API with the web token, refreshed once on a 401.
 * Returns any response, a non-2xx one included (`errorFromResponse`). Throws
 * an `ApiError` when there is none, also when the refresh found no connection.
 */
export async function fetchWithSession(session: RequestSession, endpoint: string, options: SessionRequestInit = {}): Promise<Response> {
  const { skipAuth = false, ...init } = options;
  return inSession(session, skipAuth, (auth) => {
    const headers: Record<string, string> = { ...(init.headers as Record<string, string> | undefined) };
    // Only for a JSON body: Fastify 5 refuses the header without a body, and a form sets its own
    if (typeof init.body === 'string') headers['Content-Type'] = 'application/json';
    return send(`${API_BASE_URL}${endpoint}`, { ...init, headers: { ...headers, ...auth }, credentials: 'include' });
  });
}

/** `fetchWithSession` for a file upload, with its percentage. */
export function uploadWithSession(session: RequestSession, endpoint: string, form: FormData, onProgress: (percent: number) => void): Promise<Response> {
  return inSession(session, false, (auth) => sendForm(`${API_BASE_URL}${endpoint}`, form, auth, onProgress));
}

/** Sends with the header of the token, and once more after a 401 that a refresh answers. */
async function inSession(session: RequestSession, skipAuth: boolean, attempt: (auth: Record<string, string>) => Promise<Response>): Promise<Response> {
  const auth = (): Record<string, string> => {
    const token = skipAuth ? null : session.getAccessToken();
    return token ? { Authorization: `Bearer ${token}` } : {};
  };
  const response = await attempt(auth());
  if (response.status === 401 && !skipAuth && (await session.refreshToken())) return attempt(auth());
  return response;
}
