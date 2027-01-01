/**
 * The network edge of Anthropic for the wire tests (#1569): a fake `fetch` that
 * records every request as it would leave the machine and answers it in the
 * shape of the Messages API. Nothing reaches the real API.
 */
export interface SentRequest {
  url: string;
  headers: Headers;
  body: any;
}

export const THINKING = { type: 'thinking', thinking: 'I think about it.', signature: 'sig-thinking' };
/** What newer models send by default: the text of the thought is left out. */
export const OMITTED_THINKING = { type: 'thinking', thinking: '', signature: 'sig-omitted' };
export const REDACTED = { type: 'redacted_thinking', data: 'opaque-bytes' };

export const USAGE = { input_tokens: 60, output_tokens: 50, cache_creation_input_tokens: 10, cache_read_input_tokens: 30 };

export interface Reply {
  content: any[];
  stop_reason?: string;
}

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

function streamed(model: string, reply: Reply): Response {
  const base = { id: 'msg_1', type: 'message', role: 'assistant', model, stop_sequence: null };
  const list: any[] = [{ type: 'message_start', message: { ...base, content: [], stop_reason: null, usage: { ...USAGE, output_tokens: 0 } } }];
  reply.content.forEach((block, index) => {
    const delta = (d: object) => list.push({ type: 'content_block_delta', index, delta: d });
    const start = (b: object) => list.push({ type: 'content_block_start', index, content_block: b });
    if (block.type === 'thinking') {
      start({ type: 'thinking', thinking: '', signature: '' });
      if (block.thinking) delta({ type: 'thinking_delta', thinking: block.thinking });
      delta({ type: 'signature_delta', signature: block.signature });
    } else if (block.type === 'text') {
      start({ type: 'text', text: '' });
      delta({ type: 'text_delta', text: block.text });
    } else if (block.type === 'tool_use') {
      start({ ...block, input: {} });
      delta({ type: 'input_json_delta', partial_json: JSON.stringify(block.input) });
    } else {
      start(block);
    }
    list.push({ type: 'content_block_stop', index });
  });
  list.push({ type: 'message_delta', delta: { stop_reason: reply.stop_reason ?? 'end_turn', stop_sequence: null }, usage: { output_tokens: USAGE.output_tokens } });
  list.push({ type: 'message_stop' });
  return new Response(list.map((e) => `event: ${e.type}\ndata: ${JSON.stringify(e)}\n\n`).join(''), {
    headers: { 'content-type': 'text/event-stream' },
  });
}

/** An ordinary reply to `body`: thinking first unless it was switched off, then what was asked for. */
export function ordinaryReply(body: any, answer: unknown = { city: 'Lima' }): Reply {
  const thinking = body.thinking?.type === 'disabled' ? [] : [THINKING];
  if (body.tool_choice?.type === 'tool') {
    return { content: [...thinking, { type: 'tool_use', id: 'toolu_1', name: body.tool_choice.name, input: answer }], stop_reason: 'tool_use' };
  }
  // A structured reply whose tool could not be forced, because the model thinks
  if (body.tools?.[0]?.name === 'extract') return { content: [...thinking, { type: 'tool_use', id: 'toolu_1', name: 'extract', input: answer }], stop_reason: 'tool_use' };
  if (body.output_config?.format) return { content: [...thinking, { type: 'text', text: JSON.stringify(answer) }] };
  const answered = JSON.stringify(body.messages ?? []).includes('"tool_result"');
  if (body.tools && !answered) {
    return {
      content: [...thinking, { type: 'text', text: 'Looking.' }, { type: 'tool_use', id: 'toolu_1', name: body.tools[0].name, input: { a: 'x' } }],
      stop_reason: 'tool_use',
    };
  }
  return { content: [...thinking, { type: 'text', text: 'Lima.' }] };
}

export class AnthropicStub {
  readonly sent: SentRequest[] = [];
  /** The reply to each request; or a ready `Response`, for errors. */
  reply: (body: any) => Reply | Response = (body) => ordinaryReply(body);
  private real?: typeof fetch;

  install(): void {
    this.real = globalThis.fetch;
    globalThis.fetch = (async (input: any, init?: any) => {
      const url = String(typeof input === 'string' ? input : (input.url ?? input.href));
      const body = JSON.parse(String(init?.body));
      this.sent.push({ url, headers: new Headers(init?.headers), body });
      const reply = this.reply(body);
      if (reply instanceof Response) return reply;
      if (body.stream) return streamed(body.model, reply);
      return json({
        id: 'msg_1',
        type: 'message',
        role: 'assistant',
        model: body.model,
        stop_sequence: null,
        stop_reason: reply.stop_reason ?? 'end_turn',
        content: reply.content,
        usage: USAGE,
      });
    }) as typeof fetch;
  }

  uninstall(): void {
    if (this.real) globalThis.fetch = this.real;
    this.sent.length = 0;
    this.reply = (body) => ordinaryReply(body);
  }

  /** The 404 Anthropic answers for a model it does not offer. */
  static notFound(model: string): Response {
    return json({ type: 'error', error: { type: 'not_found_error', message: `model: ${model}` } }, 404);
  }
}
