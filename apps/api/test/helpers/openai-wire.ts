/**
 * The HTTP side of the OpenAI clients (#1562): replies and streams in the
 * documented shapes of both APIs, for a fake `fetch` under the installed
 * `@langchain/openai` and `openai` packages.
 */

export const json = (body: unknown, status = 200, headers: Record<string, string> = {}) =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json', ...headers } });

export const sse = (events: any[], tail = '') =>
  new Response(events.map((e) => `${e.type ? `event: ${e.type}\n` : ''}data: ${JSON.stringify(e)}\n\n`).join('') + tail, {
    headers: { 'content-type': 'text/event-stream' },
  });

export const RESPONSES_USAGE = {
  input_tokens: 100,
  output_tokens: 50,
  total_tokens: 150,
  input_tokens_details: { cached_tokens: 30 },
  output_tokens_details: { reasoning_tokens: 20 },
};

export const textDelta = (delta: string) => ({ type: 'response.output_text.delta', delta, item_id: 'msg', output_index: 0, content_index: 0 });

/** A response object whose message holds `text`, or a refusal when `text` is null. */
export const responseObject = (text: string | null, over: Record<string, unknown> = {}) => ({
  id: 'resp_1',
  object: 'response',
  created_at: 1,
  model: 'gpt-5.2',
  status: 'completed',
  error: null,
  incomplete_details: null,
  usage: RESPONSES_USAGE,
  output: [
    {
      type: 'message',
      id: 'msg',
      role: 'assistant',
      status: 'completed',
      content: [text === null ? { type: 'refusal', refusal: 'I cannot help with that.' } : { type: 'output_text', text, annotations: [] }],
    },
  ],
  ...over,
});

/** A provider error as `openai-wire` answers it over HTTP, on either API. */
export const httpError = (status: number, error: Record<string, unknown>) => json({ error }, status);
