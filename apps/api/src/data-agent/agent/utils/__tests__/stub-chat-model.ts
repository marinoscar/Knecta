/**
 * A chat model for the DA5.1 (#471) specs: answers structured calls through a
 * tool call, streamed in small pieces (or not streamed at all), optionally
 * slow, silent, failing, or with reasoning summary fragments first.
 */
import { BaseChatModel } from '@langchain/core/language_models/chat_models';
import { AIMessage, AIMessageChunk, type BaseMessage } from '@langchain/core/messages';
import { ChatGenerationChunk, type ChatResult } from '@langchain/core/outputs';
import type { CallbackManagerForLLMRun } from '@langchain/core/callbacks/manager';

export interface StubChatModelOptions {
  /** The arguments of each tool (by tool name) the model answers with. */
  replies: Record<string, unknown>;
  /** False: the model cannot stream (`_generate` only). Default true. */
  streaming?: boolean;
  /** Characters per streamed fragment. Default 12. */
  pieceSize?: number;
  /** Delay before each streamed fragment (ms). */
  chunkDelayMs?: number;
  /** Delay before the first fragment or the non-streamed reply (ms). */
  firstDelayMs?: number;
  /** Never reply (until aborted). Applies to the first `hangCalls` requests, every request when absent. */
  hang?: boolean;
  hangCalls?: number;
  /** Throw this from the stream before any fragment (the plain call still answers). */
  streamError?: Error;
  /** Reasoning summary fragments sent before the reply (OpenAI Responses `reasoning` blocks). */
  reasoning?: string[];
  /** Plain (non-structured) reply text. */
  text?: string;
  /**
   * DA6.2 (#846): stream this many characters of the reply, then blank text
   * until aborted or the output maximum (`OUTPUT_MAX_CHARS`). Applies to the
   * first `whitespaceCalls` requests, every request when absent.
   */
  whitespaceAfter?: number;
  whitespaceCalls?: number;
  /** `finish_reason` of the reply: `length` is a reply cut at the output limit. Applies to the first `finishReasonCalls` requests, every request when absent. */
  finishReason?: string;
  finishReasonCalls?: number;
}

/** What a model that never ends its reply sends before the provider stops it: 128,000 tokens. */
export const OUTPUT_MAX_CHARS = 128_000 * 4;

const USAGE = { input_tokens: 10, output_tokens: 5, total_tokens: 15 };

const sleep = (ms: number, signal?: AbortSignal) =>
  new Promise<void>((resolve, reject) => {
    if (!ms) return resolve();
    const t = setTimeout(resolve, ms);
    signal?.addEventListener('abort', () => {
      clearTimeout(t);
      reject(new Error('AbortError'));
    });
  });

const never = (signal?: AbortSignal) =>
  new Promise<never>((_resolve, reject) => {
    signal?.addEventListener('abort', () => reject(new Error('AbortError: aborted')));
  });

export class StubChatModel extends BaseChatModel {
  readonly requests = { generate: 0, stream: 0 };
  /** Requests whose abort signal fired. */
  aborted = 0;
  /** Characters of reply text streamed, by request. */
  readonly streamedChars: number[] = [];
  private requestCount = 0;

  constructor(private readonly stub: StubChatModelOptions) {
    super({});
    if (stub.streaming === false) this.disableStreaming = true;
  }

  _llmType(): string {
    return 'stub';
  }

  bindTools(tools: any[]): any {
    return this.withConfig({ tools } as any);
  }

  private toolName(options: any): string | null {
    const tool = options?.tools?.[0];
    return tool?.function?.name ?? tool?.name ?? null;
  }

  private watch(signal?: AbortSignal): void {
    signal?.addEventListener('abort', () => {
      this.aborted += 1;
    });
  }

  /** `response_metadata` of the current request's reply. */
  private finish(): { response_metadata?: Record<string, unknown> } {
    const { finishReason, finishReasonCalls } = this.stub;
    if (!finishReason || (finishReasonCalls !== undefined && this.requestCount > finishReasonCalls)) return {};
    return { response_metadata: { finish_reason: finishReason } };
  }

  private hangs(): boolean {
    this.requestCount += 1;
    if (!this.stub.hang) return false;
    return this.stub.hangCalls === undefined || this.requestCount <= this.stub.hangCalls;
  }

  async _generate(_messages: BaseMessage[], options: this['ParsedCallOptions']): Promise<ChatResult> {
    this.requests.generate += 1;
    this.watch(options.signal);
    if (this.hangs()) await never(options.signal);
    await sleep(this.stub.firstDelayMs ?? 0, options.signal);
    const name = this.toolName(options);
    // An AIMessageChunk: the base withStructuredOutput parser reads only chunks
    const message = name
      ? new AIMessageChunk({
          content: '',
          tool_calls: [{ name, args: this.stub.replies[name] as Record<string, unknown>, id: 'call_1', type: 'tool_call' }],
          usage_metadata: USAGE,
          ...this.finish(),
        })
      : new AIMessage({ content: this.stub.text ?? 'ok', usage_metadata: USAGE, ...this.finish() });
    return { generations: [{ text: typeof message.content === 'string' ? message.content : '', message }] };
  }

  async *_streamResponseChunks(
    _messages: BaseMessage[],
    options: this['ParsedCallOptions'],
    runManager?: CallbackManagerForLLMRun,
  ): AsyncGenerator<ChatGenerationChunk> {
    this.requests.stream += 1;
    this.watch(options.signal);
    if (this.hangs()) await never(options.signal);
    if (this.stub.streamError) throw this.stub.streamError;
    await sleep(this.stub.firstDelayMs ?? 0, options.signal);
    const emit = async (message: AIMessageChunk) => {
      const chunk = new ChatGenerationChunk({ text: typeof message.content === 'string' ? message.content : '', message });
      yield_queue.push(chunk);
      await runManager?.handleLLMNewToken(chunk.text, { prompt: 0, completion: 0 }, undefined, undefined, undefined, { chunk });
    };
    const yield_queue: ChatGenerationChunk[] = [];
    for (const r of this.stub.reasoning ?? []) {
      await sleep(this.stub.chunkDelayMs ?? 0, options.signal);
      await emit(new AIMessageChunk({ content: [{ type: 'reasoning', reasoning: r } as any] }));
      yield yield_queue.shift()!;
    }
    const name = this.toolName(options);
    const reply = name ? JSON.stringify(this.stub.replies[name]) : this.stub.text ?? 'ok';
    const { whitespaceAfter, whitespaceCalls } = this.stub;
    const blank = whitespaceAfter !== undefined && (whitespaceCalls === undefined || this.requestCount <= whitespaceCalls);
    const text = blank ? reply.slice(0, whitespaceAfter).padEnd(OUTPUT_MAX_CHARS, '\n') : reply;
    const finish = blank ? { response_metadata: { finish_reason: 'length' } } : this.finish();
    const request = this.streamedChars.push(0) - 1;
    const size = this.stub.pieceSize ?? 12;
    for (let i = 0; i < text.length; i += size) {
      await sleep(this.stub.chunkDelayMs ?? 0, options.signal);
      if (options.signal?.aborted) throw new Error('AbortError: aborted');
      const piece = text.slice(i, i + size);
      const last = i + size >= text.length;
      this.streamedChars[request] += piece.length;
      const message = name
        ? new AIMessageChunk({
            content: '',
            tool_call_chunks: [{ name: i === 0 ? name : undefined, args: piece, id: i === 0 ? 'call_1' : undefined, index: 0, type: 'tool_call_chunk' }],
            ...(last ? { usage_metadata: USAGE, ...finish } : {}),
          })
        : new AIMessageChunk({ content: piece, ...(last ? { usage_metadata: USAGE, ...finish } : {}) });
      await emit(message);
      yield yield_queue.shift()!;
    }
  }
}
