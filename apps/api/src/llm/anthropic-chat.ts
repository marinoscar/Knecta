/**
 * The one place that builds the Anthropic client, for a saved provider and for
 * the provider of the environment (#1569). What a request carries comes from
 * `anthropic-capabilities.ts`.
 */
import { transformJSONSchema } from '@anthropic-ai/sdk/lib/transform-json-schema';
import { ChatAnthropic } from '@langchain/anthropic';
import { RunnableLambda, RunnablePassthrough, RunnableSequence } from '@langchain/core/runnables';
import { toJsonSchema } from '@langchain/core/utils/json_schema';
import { getAnthropicCapability, resolveAnthropicRequest } from './anthropic-capabilities';
import { anthropicLimitFields, outputLimitReached, replyRefused } from './output-limit';

/**
 * `max_tokens` of a model that may think, when no limit is set: the client's
 * own default for a model it does not know is 2,048, which thinking can use up.
 */
const THINKING_REPLY_TOKENS = 16_000;
/** The same where `adaptive` became a fixed budget of 4,096. */
const SUBSTITUTED_BUDGET_REPLY_TOKENS = 8_192;

/** Starts the sentence of a model Anthropic does not serve: retired, or a name it does not know. */
const UNAVAILABLE = 'Anthropic does not offer the model';

function unavailableSentence(model: string): string {
  return `${UNAVAILABLE} "${model}": it is retired or its name is not known. An administrator can choose another model under Administration, LLM providers.`;
}

export function isModelUnavailableMessage(message: unknown): boolean {
  return modelUnavailableSentence(message) !== null;
}

/** That sentence alone, out of a text that carries it (a node's "Planning failed: ..."); null without one. */
export function modelUnavailableSentence(text: unknown): string | null {
  const at = typeof text === 'string' ? text.indexOf(UNAVAILABLE) : -1;
  return at < 0 ? null : (text as string).slice(at);
}

/** The provider's "not found" of a model becomes a plain sentence; its status stays. Any other error is returned as it is. */
function inPlainWords(error: unknown, model: string): unknown {
  const e = error as { status?: unknown; message?: unknown } | null;
  if (e && e.status === 404 && typeof e.message === 'string' && /not_found_error/.test(e.message) && /\bmodel\b/.test(e.message)) {
    e.message = unavailableSentence(model);
  }
  return error;
}

/** The JSON text of a structured reply: its text blocks, without the thinking. */
function replyText(content: unknown): string {
  if (typeof content === 'string') return content;
  if (!Array.isArray(content)) return '';
  const texts = content.filter((block: any) => block?.type === 'text' && typeof block.text === 'string');
  return texts.map((block: any) => block.text).join('');
}

export class KnectaChatAnthropic extends ChatAnthropic {
  /**
   * Structured replies through `output_config.format` where the model has it:
   * newer models refuse a forced tool call. The reply is read here, because
   * the client's parser reads a reply with thinking blocks as one JSON text of
   * all blocks. A refused or cut reply is never used.
   */
  override withStructuredOutput(schema: any, config?: any): any {
    if (config?.method || !getAnthropicCapability(this.model).structuredOutputs) {
      return super.withStructuredOutput(schema, config);
    }
    const format = { type: 'json_schema' as const, schema: transformJSONSchema(toJsonSchema(schema) as any) };
    const llm = this.withConfig({ outputVersion: 'v0', outputConfig: { format } } as any);
    const parse = async (message: any): Promise<any> => {
      if (replyRefused(message) || outputLimitReached(message)) throw new Error('The reply is not complete.');
      const value = JSON.parse(replyText(message?.content));
      return typeof schema?.parseAsync === 'function' ? schema.parseAsync(value) : value;
    };
    if (!config?.includeRaw) return llm.pipe(RunnableLambda.from(parse));
    const parsed = RunnablePassthrough.assign({ parsed: (input: any) => parse(input.raw) });
    const none = RunnablePassthrough.assign({ parsed: () => null });
    return RunnableSequence.from([{ raw: llm }, parsed.withFallbacks({ fallbacks: [none] })]);
  }

  protected override async completionWithRetry(...args: any[]): Promise<any> {
    try {
      return await (ChatAnthropic.prototype as any).completionWithRetry.apply(this, args);
    } catch (error) {
      throw inPlainWords(error, this.model);
    }
  }

  protected override async createStreamWithRetry(...args: any[]): Promise<any> {
    try {
      return await (ChatAnthropic.prototype as any).createStreamWithRetry.apply(this, args);
    } catch (error) {
      throw inPlainWords(error, this.model);
    }
  }
}

export interface AnthropicChatModelInput {
  apiKey: string | undefined;
  model: string;
  maxRetries: number;
  /** `authToken: null`, and the address of a saved provider. */
  clientOptions: { baseURL?: string; authToken: null };
  reasoningLevel?: string;
  temperature?: number;
  /** `outputTokenLimit`, or undefined for none. */
  limit: number | undefined;
  timeoutMs: number | undefined;
  /** `thinking.display: "summarized"` (DA5.1): thinking blocks hold no text without it on newer models. */
  reasoningSummary?: boolean;
}

export function createAnthropicChatModel(input: AnthropicChatModelInput): ChatAnthropic {
  const request = resolveAnthropicRequest(input.model, input.reasoningLevel, input.temperature);
  const thinking =
    request.thinking && request.thinking.type !== 'disabled' && input.reasoningSummary
      ? { ...request.thinking, display: 'summarized' as const }
      : request.thinking;

  const options: Record<string, any> = {
    anthropicApiKey: input.apiKey,
    modelName: input.model,
    maxRetries: input.maxRetries,
    clientOptions: { ...input.clientOptions, ...(input.timeoutMs ? { timeout: input.timeoutMs } : {}) },
  };
  if (request.temperature !== undefined) options.temperature = request.temperature;
  // `disabled` is the client's default: it is left out here, and removed below where there is no field
  if (thinking && thinking.type !== 'disabled') options.thinking = thinking;
  if (!thinking) {
    // The model may think: the client must keep its blocks apart, and the request still has no `thinking` field
    options.thinking = { type: 'adaptive' };
    options.invocationKwargs = { thinking: undefined };
  }
  if (request.effort) options.outputConfig = { effort: request.effort };

  const substituted = input.reasoningLevel === 'adaptive' && thinking?.type === 'enabled';
  const fallback = !getAnthropicCapability(input.model).temperature
    ? THINKING_REPLY_TOKENS
    : substituted
      ? SUBSTITUTED_BUDGET_REPLY_TOKENS
      : undefined;
  const limit = anthropicLimitFields(input.limit ?? fallback, thinking, input.timeoutMs);
  Object.assign(options, limit, { clientOptions: { ...options.clientOptions, ...limit.clientOptions } });

  const client = new KnectaChatAnthropic(options);
  // `max_tokens` must be above a fixed budget, and with no limit the client's default for the model may not be
  if (thinking?.type !== 'enabled' || !(client.maxTokens! <= thinking.budget_tokens)) return client;
  const raised = anthropicLimitFields(thinking.budget_tokens, thinking, input.timeoutMs);
  return new KnectaChatAnthropic({ ...options, ...raised, clientOptions: { ...options.clientOptions, ...raised.clientOptions } });
}
