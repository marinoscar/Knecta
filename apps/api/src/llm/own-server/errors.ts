/**
 * What goes wrong with a model server of one's own (#1389), in our own words.
 * The body of a failed answer is never part of a message: a server can quote
 * the key, a header or the prompt in it, and the message reaches traces, logs
 * and the screen.
 */
import { isPromptTooLongText } from '../prompt-too-long';
import { isToolCallShapeError } from '../tool-calling-errors';

export type ModelServerErrorKind =
  | 'address_refused'
  | 'redirect'
  | 'key_refused'
  | 'not_found'
  | 'too_many_requests'
  | 'prompt_too_long'
  | 'request_refused'
  | 'tools_with_effort'
  | 'server_error'
  | 'connection_refused'
  | 'host_not_found'
  | 'unreachable'
  | 'connection_lost'
  | 'certificate'
  | 'protocol'
  | 'not_openai'
  | 'failed_while_answering'
  | 'unknown';

const SENTENCES: Record<ModelServerErrorKind, string> = {
  address_refused: 'This address is not allowed: it is, or its name stands for, a link-local address (169.254.0.0/16 or fe80::/10).',
  redirect: 'The address answers with a redirect, and redirects are not followed. Enter the address the server really has.',
  key_refused: 'The server refused the request as not allowed. Check the API key and the headers.',
  not_found: 'The server has nothing under this address or name. Check the address, which usually ends in /v1, and the exact name of the model.',
  too_many_requests: 'The server has too many requests at the moment. Try again later.',
  prompt_too_long: 'The request is over the maximum context length of the model.',
  request_refused: 'The server did not accept the request.',
  // `isToolCallShapeError` knows this one by its words: the tools are then asked for without an effort
  tools_with_effort: 'The server does not accept function tools together with reasoning_effort.',
  server_error: 'The server reported an error of its own.',
  connection_refused: 'No server answers at this address and port.',
  host_not_found: 'The host name of the address was not found.',
  unreachable: 'The server cannot be reached from Knecta.',
  connection_lost: 'The connection ended before the answer was complete.',
  certificate: 'The certificate of the server is not trusted. A private certificate authority is added with NODE_EXTRA_CA_CERTS.',
  protocol: 'The address does not answer as expected for its http:// or https://.',
  not_openai: 'The address answers, but not in the OpenAI API format. Check the address, which usually ends in /v1.',
  failed_while_answering: 'The server reported an error while it was answering.',
  unknown: 'The request to the server failed.',
};

const RETRYABLE: ReadonlySet<ModelServerErrorKind> = new Set([
  'too_many_requests',
  'server_error',
  'connection_refused',
  'host_not_found',
  'unreachable',
  'connection_lost',
  'failed_while_answering',
]);

export class ModelServerError extends Error {
  /** Read by what decides on another attempt (`isRetryableLlmError`). */
  readonly retryable: boolean;
  /** The code people and `isPromptTooLongError` look for; only of a prompt that is too long. */
  readonly code?: string;

  constructor(
    readonly kind: ModelServerErrorKind,
    readonly status?: number,
  ) {
    super(status === undefined ? SENTENCES[kind] : `HTTP ${status}. ${SENTENCES[kind]}`);
    this.name = 'ModelServerError';
    this.retryable = RETRYABLE.has(kind);
    if (kind === 'prompt_too_long') this.code = 'context_length_exceeded';
  }
}

/** The error of an answer with a status other than 2xx. `body` is only looked at, never kept. */
export function statusError(status: number, body: string): ModelServerError {
  if (status >= 300 && status < 400) return new ModelServerError('redirect', status);
  if (status === 401 || status === 403) return new ModelServerError('key_refused', status);
  if ((status === 400 || status === 413 || status === 422) && isPromptTooLongText(body)) return new ModelServerError('prompt_too_long', status);
  if (status === 400 && isToolCallShapeError({ status, message: body })) return new ModelServerError('tools_with_effort', status);
  if (status === 404) return new ModelServerError('not_found', status);
  if (status === 408 || status === 429) return new ModelServerError('too_many_requests', status);
  return new ModelServerError(status >= 500 ? 'server_error' : 'request_refused', status);
}

const KIND_OF_CODE: Record<string, ModelServerErrorKind> = {
  ERR_IP_BLOCKED: 'address_refused',
  ECONNREFUSED: 'connection_refused',
  ENOTFOUND: 'host_not_found',
  EAI_AGAIN: 'host_not_found',
  ETIMEDOUT: 'unreachable',
  EHOSTUNREACH: 'unreachable',
  ENETUNREACH: 'unreachable',
  ECONNRESET: 'connection_lost',
  EPIPE: 'connection_lost',
  ERR_STREAM_PREMATURE_CLOSE: 'connection_lost',
  EPROTO: 'protocol',
};

/** The error of a connection that failed, by the code Node.js gives it. */
export function connectionError(error: unknown): ModelServerError {
  if (error instanceof ModelServerError) return error;
  const e = error as { code?: unknown; errors?: unknown } | null | undefined;
  // Several addresses were tried: any refusal counts, else the last failure
  if (Array.isArray(e?.errors) && e.errors.length > 0) {
    const all = e.errors.map(connectionError);
    return all.find(({ kind }) => kind === 'address_refused') ?? all[all.length - 1];
  }
  const code = typeof e?.code === 'string' ? e.code : '';
  if (KIND_OF_CODE[code]) return new ModelServerError(KIND_OF_CODE[code]);
  if (/CERT|SELF_SIGNED|UNABLE_TO_(GET|VERIFY)|ISSUER/.test(code)) return new ModelServerError('certificate');
  if (/^(HPE_|ERR_SSL_|ERR_TLS_)/.test(code)) return new ModelServerError('protocol');
  return new ModelServerError('unknown');
}
