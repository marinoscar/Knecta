import {
  ChatOpenAI,
  ChatOpenAICompletions,
  ChatOpenAIResponses,
} from '@langchain/openai';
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

export class ExplicitReasoningCompletions extends ChatOpenAICompletions {
  protected override _getReasoningParams(options?: any): any {
    return explicitReasoning(this, options);
  }
}

export class ExplicitReasoningResponses extends ChatOpenAIResponses {
  protected override _getReasoningParams(options?: any): any {
    return explicitReasoning(this, options);
  }
}

export interface OpenAiChatModelInput {
  /** Constructor fields without temperature/reasoning (key, model, retries, configuration). */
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
  const settings = resolveOpenAiRequest(
    input.capabilityModel,
    input.reasoningLevel,
    input.temperature,
    input.effortIsDefault,
  );

  const fields: Record<string, any> = {
    ...input.fields,
    ...(settings.temperature !== undefined ? { temperature: settings.temperature } : {}),
    ...(settings.effort
      ? { reasoning: { effort: settings.effort, ...(input.reasoningSummary ? { summary: 'auto' } : {}) } }
      : {}),
  };

  if (settings.effort) {
    fields.completions = new ExplicitReasoningCompletions(fields);
    fields.responses = new ExplicitReasoningResponses(fields);
  }

  return { model: new ChatOpenAI(fields), settings };
}
