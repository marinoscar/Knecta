import { ChatOpenAIResponses, OpenAIClient, wrapOpenAIClientError } from '@langchain/openai';

/** Codes of a failure on the provider's side. The API has no HTTP status for a call that failed after it started. */
const SERVER_ERRORS: ReadonlySet<unknown> = new Set(['server_error', 'server_is_overloaded']);
const RATE_LIMITS: ReadonlySet<unknown> = new Set(['rate_limit_exceeded', 'insufficient_quota']);

/** The status Chat Completions would have answered with; what decides on another attempt reads it. */
function statusOf({ code, type }: { code?: unknown; type?: unknown }): number {
  if (RATE_LIMITS.has(code) || RATE_LIMITS.has(type)) return 429;
  // Without a code or a type nothing says that the request was wrong
  if (SERVER_ERRORS.has(code) || SERVER_ERRORS.has(type) || !(code || (type && type !== 'error'))) return 500;
  return 400;
}

/** The error a Responses call ends with, in the shape of a refused request: message, `code`, `status`, `error`. */
function failure(reported: { code?: unknown; message?: unknown; type?: unknown } | null | undefined, headers?: Headers): unknown {
  const error = { ...reported, message: reported?.message || 'The provider could not complete the response.' };
  return wrapOpenAIClientError(OpenAIClient.APIError.generate(statusOf(error), { error }, undefined, headers ?? new Headers()));
}

/**
 * The Responses client of every OpenAI and Azure OpenAI model (#1562). The
 * library ignores a stream that fails or stops in the middle, throws failures
 * without a status, and parses a structured reply that is cut or refused.
 * Here each of them ends as it does on Chat Completions. Nothing of the
 * request changes.
 */
export class CheckedResponses extends ChatOpenAIResponses {
  /** The library's own, but it never asks the client to parse a reply (`setParsed`), and a failed one is an error. */
  override async completionWithRetry(request: any, requestOptions?: any): Promise<any> {
    return this.caller.call(async () => {
      const clientOptions = this._getClientOptions(requestOptions);
      let result: any;
      try {
        result = await this.client.responses.create(request, clientOptions);
      } catch (error) {
        throw wrapOpenAIClientError(error);
      }
      if (request?.stream) return checkedEvents(result, requestOptions?.signal);
      if (result?.status === 'failed' || result?.error) throw failure(result.error);
      return result;
    });
  }

  override async _generate(messages: any, options: any, runManager?: any): Promise<any> {
    const result = await super._generate(messages, options, runManager);
    for (const { message } of result.generations) this.setParsed(message, options);
    return result;
  }

  override async *_streamResponseChunks(messages: any, options: any, runManager?: any): AsyncGenerator<any> {
    for await (const chunk of super._streamResponseChunks(messages, options, runManager)) {
      this.setParsed(chunk.message, options, (chunk.message.response_metadata as any)?.output);
      yield chunk;
    }
  }

  /**
   * Sets the value of a structured reply, checked against its schema, on a
   * completed message. A reply that was cut, refused or does not fit gets none.
   */
  private setParsed(message: any, options: any, output?: any): void {
    if (message.response_metadata?.status !== 'completed' || 'parsed' in message.additional_kwargs || message.additional_kwargs.refusal) return;
    const format: any = this._getResponseFormat(options?.response_format);
    if (format?.type !== 'json_schema') return;
    // The last event of a stream carries the whole output; its message has no text
    const blocks: any[] = Array.isArray(output) ? output.flatMap((item: any) => item.content ?? []) : message.content;
    if (!Array.isArray(blocks) || blocks.some((block) => block.type === 'refusal')) return;
    const text = blocks.map((block) => (block.type === 'text' || block.type === 'output_text' ? block.text : '')).join('');
    try {
      message.additional_kwargs.parsed = format.$parseRaw ? format.$parseRaw(text) : JSON.parse(text);
    } catch {
      // The caller sees a reply without a value, as with every reply that does not fit
    }
  }
}

/**
 * The events of a stream, ending with an error where it failed or broke off.
 * The library drops the last event of a cut reply (`response.incomplete`), and
 * with it the reason and the token usage: it is passed on as the completed
 * event it knows (DA6.1, #845). The text format is left out of the last event,
 * so the library does not parse the reply itself (`setParsed`).
 */
async function* checkedEvents(events: AsyncIterable<any>, signal?: AbortSignal): AsyncGenerator<any> {
  try {
    for await (const event of events) {
      if (event?.type === 'response.completed' || event?.type === 'response.incomplete') {
        yield { ...event, type: 'response.completed', response: { ...event.response, text: undefined } };
        return;
      }
      if (event?.type === 'response.failed') throw failure(event.response?.error);
      if (event?.type === 'error') throw failure(event);
      yield event;
    }
  } catch (error: any) {
    // An `error` event with a nested error: the client throws it without a status
    if (error instanceof OpenAIClient.APIError && error.status === undefined && error.error) throw failure(error.error as object, error.headers);
    throw error;
  }
  // The client ends an aborted stream quietly, and whoever aborted it knows
  if (signal?.aborted) return;
  throw new OpenAIClient.APIConnectionError({ message: 'The connection ended before the response was complete.' });
}
