/**
 * The chat client of a model server of one's own (#1389): Chat Completions of
 * the OpenAI API, and nothing else of it. The library decides several things
 * by the name of a model (another API, a role, the name of the output limit,
 * how a structured reply is asked for). A name on a server of one's own says
 * nothing about that, so each of them follows the provider's settings here.
 */
import { AIMessage, coerceMessageLikeToMessage, HumanMessage, type BaseMessage } from '@langchain/core/messages';
import { RunnableLambda } from '@langchain/core/runnables';
import { toJsonSchema } from '@langchain/core/utils/json_schema';
import { ChatOpenAI, ChatOpenAICompletions } from '@langchain/openai';
import type { MaxTokensField, StructuredOutputWay } from './config';
import { ModelServerError, type ModelServerErrorKind } from './errors';
import { isPromptTooLongText } from '../prompt-too-long';
import { modelServerFetch, type ModelServer } from './request';

export interface OwnServerModelInput {
  server: ModelServer;
  model: string;
  structuredOutput: StructuredOutputWay;
  sendsReasoningEffort: boolean;
  maxTokensField: MaxTokensField;
  temperature: number;
  /** Sent only with `sendsReasoningEffort`. */
  reasoningLevel?: string;
  /** Most output tokens of a call. */
  maxTokens?: number;
  timeout?: number;
  maxRetries: number;
}

type Fields = Record<string, any> & { ownServer: OwnServerModelInput };

/** The client library insists on a key. The real one is added in `request.ts`. */
const NO_KEY = 'not-sent';

const METHODS = { json_schema: 'jsonSchema', tool: 'functionCalling', json_object: 'jsonMode' } as const;

export function createOwnServerChatModel(input: OwnServerModelInput): ChatOpenAI {
  const { server, ...settings } = input;
  return new OwnServerChatModel({
    // Without the server: what a client object holds can be written out by the library
    ownServer: settings as OwnServerModelInput,
    apiKey: NO_KEY,
    modelName: input.model,
    temperature: input.temperature,
    maxRetries: input.maxRetries,
    ...(input.timeout ? { timeout: input.timeout } : {}),
    ...(input.maxTokens ? { maxTokens: input.maxTokens } : {}),
    onFailedAttempt: stopUnlessRetryable,
    configuration: {
      baseURL: server.baseUrl,
      organization: null,
      project: null,
      // `OPENAI_LOG` would write requests and replies to the log
      logLevel: 'off',
      fetch: modelServerFetch(server),
    },
  });
}

export class OwnServerChatModel extends ChatOpenAI {
  constructor(fields: Fields) {
    super({ ...fields, completions: new OwnServerCompletions(fields) } as never);
  }

  private get ownServer(): OwnServerModelInput {
    return (this as any).fields.ownServer;
  }

  /** The library chooses the Responses API for some names and options; this server has Chat Completions. */
  override _useResponsesApi(): boolean {
    return false;
  }

  override withConfig(config: any): any {
    const model = new OwnServerChatModel((this as any).fields);
    (model as any).defaultOptions = { ...(this as any).defaultOptions, ...config };
    return model;
  }

  override async getNumTokens(content: unknown): Promise<number> {
    return estimatedTokens(content);
  }

  override withStructuredOutput(schema: any, config?: any): any {
    const way = this.ownServer.structuredOutput;
    // The library refuses `jsonSchema` for some model names; it sees one it does not know
    const self = Object.create(this, { model: { value: 'own-server-model' } });
    const { strict, ...rest } = config ?? {};
    const structured = ChatOpenAI.prototype.withStructuredOutput.call(self, schema, {
      ...rest,
      ...(strict !== undefined && way !== 'json_object' ? { strict } : {}),
      method: METHODS[way],
    } as never) as any;
    if (way !== 'json_object') return structured;
    // This way tells the server only "JSON", so the model has to read the schema
    return RunnableLambda.from((input: any) => withSchemaInstruction(input, toJsonSchema(schema))).pipe(structured);
  }
}

export class OwnServerCompletions extends ChatOpenAICompletions {
  private readonly ownServer: OwnServerModelInput;

  constructor(fields: Fields) {
    super(fields as never);
    this.ownServer = fields.ownServer;
  }

  override invocationParams(options?: any, extra?: any): any {
    const { max_tokens: asOld, max_completion_tokens: asNew, ...params } = super.invocationParams(options, extra) as any;
    const limit = asOld ?? asNew;
    return limit === undefined ? params : { ...params, [this.ownServer.maxTokensField]: limit };
  }

  protected override _getReasoningParams(): any {
    const { sendsReasoningEffort, reasoningLevel } = this.ownServer;
    return sendsReasoningEffort && reasoningLevel ? { effort: reasoningLevel } : undefined;
  }

  override async getNumTokens(content: unknown): Promise<number> {
    return estimatedTokens(content);
  }

  /** Always a plain `create`: the parsing one of the library throws away a reply it cannot parse. */
  override async completionWithRetry(request: any, requestOptions?: any): Promise<any> {
    const options = (this as any)._getClientOptions(requestOptions);
    const signal: AbortSignal | undefined = requestOptions?.signal;
    const body = {
      ...request,
      // For some names the library renames the role, which other servers do not know
      messages: request.messages.map((message: any) => (message.role === 'developer' ? { ...message, role: 'system' } : message)),
    };
    const reply = await this.caller.call(async () => {
      try {
        const answer = await (this as any).client.chat.completions.create(body, options);
        if (!request.stream && !Array.isArray(answer?.choices)) throw new ModelServerError('not_openai');
        return answer;
      } catch (error) {
        throw ownError(error, 'unknown');
      }
    });
    return request.stream ? checkedStream(reply, signal) : reply;
  }
}

async function* checkedStream(events: AsyncIterable<any>, signal?: AbortSignal): AsyncGenerator<any> {
  let any = false;
  try {
    for await (const event of events) {
      any = true;
      yield event;
    }
  } catch (error) {
    throw ownError(error, 'failed_while_answering');
  }
  if (!any && !signal?.aborted) throw new ModelServerError('not_openai');
}

/**
 * The error of a call in our own words. The library's own errors can quote
 * what the server wrote, so only its time limit and an abort pass as they are.
 */
function ownError(error: unknown, otherwise: ModelServerErrorKind): Error {
  let known: any = error;
  for (let depth = 0; known && depth < 5; depth += 1, known = known.cause) {
    if (known instanceof ModelServerError) return known;
  }
  const e = error as { name?: string; message?: string; constructor?: { name?: string } } | null;
  const type = e?.constructor?.name;
  if (type === 'APIConnectionTimeoutError') return Object.assign(new Error('Request timed out.'), { name: 'TimeoutError' });
  if (type === 'APIUserAbortError' || e?.name === 'AbortError') return Object.assign(new Error('AbortError'), { name: 'AbortError' });
  if (error instanceof SyntaxError) return new ModelServerError('not_openai');
  if (isPromptTooLongText(`${e?.message ?? ''} ${(error as any)?.code ?? ''}`)) return new ModelServerError('prompt_too_long');
  return new ModelServerError((error as any)?.code === 'ECONNRESET' ? 'connection_lost' : otherwise);
}

/** Ends the retries of the client for what another attempt cannot change. */
function stopUnlessRetryable(error: any): void {
  if (error?.name === 'AbortError' || (error instanceof ModelServerError && !error.retryable)) throw error;
}

/** Four characters a token. The library would download a word list from a public address. */
function estimatedTokens(content: unknown): number {
  return Math.ceil((typeof content === 'string' ? content : (JSON.stringify(content) ?? '')).length / 4);
}

function withSchemaInstruction(input: any, schema: unknown): BaseMessage[] {
  const messages: BaseMessage[] =
    typeof input === 'string'
      ? [new HumanMessage(input)]
      : Array.isArray(input)
        ? input.map(coerceMessageLikeToMessage)
        : input.toChatMessages();
  const text = `Reply with one JSON object and nothing else. It must match this JSON schema:\n${JSON.stringify(schema)}`;
  const last = messages[messages.length - 1];
  if (!last || AIMessage.isInstance(last) || last.getType() !== 'human') return [...messages, new HumanMessage(text)];
  const content = typeof last.content === 'string' ? `${last.content}\n\n${text}` : [...last.content, { type: 'text' as const, text }];
  return [...messages.slice(0, -1), new HumanMessage({ content: content as never })];
}
