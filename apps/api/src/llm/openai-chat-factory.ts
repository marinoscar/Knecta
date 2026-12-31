import { ChatOpenAI, ChatOpenAICompletions } from '@langchain/openai';
import { CheckedResponses } from './openai-responses-client';
import { resolveOpenAiRequest, OpenAiRequestSettings } from './model-capabilities';

/**
 * @langchain/openai (1.2.x) sends `reasoning` only when its own name check
 * (`isReasoningModel`: `o<digit>` or `gpt-5*`) matches `this.model`. That check
 * misses GPT-6 and later, and Azure deployments where the model name is not
 * set, so a configured effort was silently dropped. These subclasses send the
 * configured reasoning for any model our capability table says reasons.
 */
function explicitReasoning(self: { reasoning?: unknown }, options?: any): any {
  let reasoning: any;
  if (self.reasoning !== undefined) reasoning = { ...(self.reasoning as object) };
  if (options?.reasoning !== undefined) reasoning = { ...reasoning, ...options.reasoning };
  if (options?.reasoningEffort !== undefined && reasoning?.effort === undefined) {
    reasoning = { ...reasoning, effort: options.reasoningEffort };
  }
  return reasoning;
}

/**
 * Sends the output-token limit as `max_completion_tokens` (DA6.1, #845). The
 * library does so only for the names its own check knows and sends the
 * deprecated `max_tokens` otherwise, which reasoning models refuse.
 */
export class MaxCompletionTokensCompletions extends ChatOpenAICompletions {
  override invocationParams(options?: any, extra?: any): any {
    const { max_tokens: limit, ...params } = super.invocationParams(options, extra) as any;
    return limit === undefined ? params : { ...params, max_completion_tokens: limit };
  }
}

export class ExplicitReasoningCompletions extends MaxCompletionTokensCompletions {
  protected override _getReasoningParams(options?: any): any {
    return explicitReasoning(this, options);
  }
}

export class ExplicitReasoningResponses extends CheckedResponses {
  protected override _getReasoningParams(options?: any): any {
    return explicitReasoning(this, options);
  }
}

/** Azure OpenAI takes `max_completion_tokens` from API version 2024-09-01-preview on. */
function takesMaxCompletionTokens(fields: Record<string, any>): boolean {
  const version = fields.configuration?.defaultQuery?.['api-version'];
  return typeof version !== 'string' || version.slice(0, 10) >= '2024-09-01';
}

export interface OpenAiChatModelInput {
  /** Constructor fields without temperature/reasoning (key, model, retries, output limit as `maxTokens`, configuration). */
  fields: Record<string, any>;
  /** Model name used to look up capabilities (for Azure: model, else deployment). */
  capabilityModel: string | undefined;
  reasoningLevel?: string;
  temperature?: number;
  /** True when the effort came from code defaults rather than an admin setting. */
  effortIsDefault?: boolean;
  /**
   * DA5.1: ask for a reasoning summary (`reasoning.summary: "auto"`) on a
   * model that reasons. OpenAI's reasoning guide: summaries come only from
   * the Responses API, which `@langchain/openai` then uses for the call
   * (`_useResponsesApi`); the streamed `response.reasoning_summary_text.delta`
   * events arrive as `reasoning` content blocks. Some organizations must be
   * verified before summaries are returned.
   */
  reasoningSummary?: boolean;
  /**
   * #848: the client is for function tools (`bindTools`). `reasoning` keeps
   * the effort and sends it through the Responses API, because newer models
   * refuse function tools with an effort in Chat Completions; a model that
   * takes no effort stays on Chat Completions. `no_reasoning` is the fallback:
   * Chat Completions (with `azureV1` the Responses API) with effort `none`,
   * sent whatever the capability table says, since leaving it out means the
   * model's own default effort.
   */
  toolCalling?: ToolCallingMode;
  /**
   * #1562: send every call through the Responses API (system setting
   * `llm.openaiResponsesApi.enabled`). Passed for the provider type `openai`
   * only. `no_reasoning` and the models without that API stay on Chat
   * Completions. Absent or false: the library's own choice, as above.
   */
  responsesApi?: boolean;
  /**
   * #1563: `fields` are those of the v1 address of Azure OpenAI
   * (`azureV1Fields`; system setting `llm.azureOpenaiResponsesApi.enabled`).
   * Every call uses the Responses API, `no_reasoning` included: there is no
   * deployment address to go back to.
   */
  azureV1?: boolean;
  /** Azure OpenAI: the fields that differ on the Responses API (its address has no deployment in it). */
  responsesFields?: Record<string, any>;
  /**
   * Azure OpenAI: the fields that differ on a call that goes to the Responses
   * API because a built-in tool is bound (web search, `azureV1Fields`).
   * Such a call keeps no state on the server.
   */
  builtInToolFields?: Record<string, any>;
}

export type ToolCallingMode = 'reasoning' | 'no_reasoning';

/**
 * The search models OpenAI serves on Chat Completions only, dated names
 * included: `gpt-4o-search-preview`, `gpt-4o-mini-search-preview`, `gpt-5-search-api`.
 */
const CHAT_COMPLETIONS_ONLY = /^(gpt-4o(-mini)?-search-preview|gpt-5-search-api)(-\d|$)/;

/**
 * Function tools on the Responses API. Nothing is stored there (`zdrEnabled`
 * below), so `include` returns the reasoning encrypted and the client sends it
 * back with the tool results. Only here: `modelKwargs` also goes into Chat
 * Completions bodies.
 */
const TOOL_RESPONSES_FIELDS = {
  useResponsesApi: true,
  modelKwargs: { include: ['reasoning.encrypted_content'] },
};

/** First dated Azure OpenAI API version with the Responses API: `2025-03-01-preview` and later. */
const AZURE_RESPONSES_SINCE = '2025-03-01';

export function azureSupportsResponsesApi(apiVersion: string | undefined): boolean {
  const date = /^(\d{4}-\d{2}-\d{2})/.exec((apiVersion ?? '').trim())?.[1];
  return date !== undefined && date >= AZURE_RESPONSES_SINCE;
}

/**
 * The `responsesFields` of an Azure OpenAI client, or undefined when its API
 * version has no Responses API. The address is `<endpoint>/openai/responses`
 * and the deployment goes in the body as `model`; only Chat Completions has
 * the deployment in its path.
 */
export function azureResponsesFields(
  fields: Record<string, any>,
  azure: { endpoint: string; deployment: string; apiVersion: string },
): Record<string, any> | undefined {
  if (!azureSupportsResponsesApi(azure.apiVersion)) return undefined;
  return {
    modelName: azure.deployment,
    configuration: { ...fields.configuration, baseURL: `${azure.endpoint}/openai` },
  };
}

/**
 * Azure OpenAI at the v1 address asks for a structured reply with a function
 * the model must call, as its Chat Completions clients always did. Microsoft
 * documents length and range keywords, which Knecta's schemas have, as not
 * supported in a strict JSON schema there, and not every model takes one.
 */
class FunctionStructuredChatOpenAI extends ChatOpenAI {
  override withStructuredOutput(schema: any, config?: any): any {
    return super.withStructuredOutput(schema, { ...config, method: config?.method ?? 'functionCalling' });
  }
}

/**
 * Build a ChatOpenAI for OpenAI or Azure OpenAI that always carries an
 * explicit effort for reasoning models and never carries a temperature the
 * model rejects (see model-capabilities.ts).
 */
export function createOpenAiChatModel(input: OpenAiChatModelInput): {
  model: ChatOpenAI;
  settings: OpenAiRequestSettings;
} {
  const resolved = resolveOpenAiRequest(
    input.capabilityModel,
    input.reasoningLevel,
    input.temperature,
    input.effortIsDefault,
  );
  const withoutReasoning = input.toolCalling === 'no_reasoning' && resolved.effort !== undefined;
  const settings: OpenAiRequestSettings = withoutReasoning ? { effort: 'none' } : resolved;
  const responsesForTools = input.toolCalling === 'reasoning' && settings.effort !== undefined;
  const everyCall =
    input.azureV1 === true ||
    (input.responsesApi === true && input.toolCalling !== 'no_reasoning' && !CHAT_COMPLETIONS_ONLY.test((input.fields.modelName ?? '').trim().toLowerCase()));

  const fields: Record<string, any> = {
    ...input.fields,
    // #1560: the Responses API stores every response by default, and the library
    // also chooses that API by itself. This sends `store: false` there and drops
    // stored item ids from the history; Chat Completions does not read it.
    zdrEnabled: true,
    ...(settings.temperature !== undefined ? { temperature: settings.temperature } : {}),
    ...(settings.effort
      ? { reasoning: { effort: settings.effort, ...(input.reasoningSummary && !withoutReasoning ? { summary: 'auto' } : {}) } }
      : {}),
    ...(responsesForTools ? { ...TOOL_RESPONSES_FIELDS, ...(input.responsesFields ?? {}) } : {}),
    ...(everyCall ? { useResponsesApi: true } : {}),
  };

  if (settings.effort) {
    fields.completions = new ExplicitReasoningCompletions(fields);
  } else if (fields.maxTokens !== undefined && takesMaxCompletionTokens(fields)) {
    fields.completions = new MaxCompletionTokensCompletions(fields);
  }

  // Without `strict`, the Responses API rewrites a tool's schema to a strict one
  // where it can; Chat Completions reads it as false. A caller's own `strict` wins
  const responsesOnly = everyCall ? { ...fields, supportsStrictToolCalling: false } : fields;
  fields.responses = settings.effort ? new ExplicitReasoningResponses(responsesOnly) : new CheckedResponses(responsesOnly);
  // `ChatOpenAI` sends a call with a built-in tool to `responses`, whatever its other calls use
  if (input.builtInToolFields && !responsesForTools) {
    fields.responses = new ExplicitReasoningResponses({ ...responsesOnly, ...input.builtInToolFields });
  }

  return { model: input.azureV1 ? new FunctionStructuredChatOpenAI(fields) : new ChatOpenAI(fields), settings };
}
