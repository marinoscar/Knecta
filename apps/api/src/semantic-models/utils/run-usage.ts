/**
 * Token usage of a semantic-model agent run (BM.19, #256).
 *
 * The agent's nodes add up their own tokens in graph state, but not every
 * call reports there (structured output, retries). `RunUsageCounter` is a
 * LangChain callback that sees every chat-model call of the run and keeps one
 * entry per call, so the run's cost can be priced call by call
 * (`costOfAnswer` in `src/llm/pricing.ts`).
 */
import { BaseCallbackHandler } from '@langchain/core/callbacks/base';

export interface CallTokens {
  promptTokens: number;
  completionTokens: number;
  /** Prompt tokens read from the provider's cache (part of `promptTokens`); null when it reports none. */
  cachedTokens: number | null;
  at: Date;
}

export interface RunUsageTotals {
  promptTokens: number;
  completionTokens: number;
  totalTokens: number;
  /** Null when no call reported cached tokens. */
  cachedTokens: number | null;
  llmCalls: number;
}

const n = (v: unknown): number => (typeof v === 'number' && Number.isFinite(v) && v > 0 ? v : 0);

/**
 * Prompt and completion tokens of one `handleLLMEnd` output. Reads the
 * message `usage_metadata` of each generation first (every LangChain chat
 * model sets it), then `llmOutput.tokenUsage` (OpenAI) or `llmOutput.usage`
 * (Anthropic). Zero when the provider reported nothing.
 */
export function usageOfLlmOutput(output: any): { promptTokens: number; completionTokens: number } {
  let prompt = 0;
  let completion = 0;
  let found = false;
  for (const batch of (output?.generations ?? []) as any[]) {
    for (const g of (Array.isArray(batch) ? batch : [batch]) as any[]) {
      const usage = g?.message?.usage_metadata;
      if (usage) {
        found = true;
        prompt += n(usage.input_tokens);
        completion += n(usage.output_tokens);
      }
    }
  }
  if (found) return { promptTokens: prompt, completionTokens: completion };
  const tu = output?.llmOutput?.tokenUsage;
  if (tu) return { promptTokens: n(tu.promptTokens), completionTokens: n(tu.completionTokens) };
  const u = output?.llmOutput?.usage;
  if (u) return { promptTokens: n(u.input_tokens ?? u.prompt_tokens), completionTokens: n(u.output_tokens ?? u.completion_tokens) };
  return { promptTokens: 0, completionTokens: 0 };
}

/**
 * Prompt tokens one call read from the provider's prompt cache (SMC.7, #642);
 * null when the provider says nothing about a cache. They are part of the
 * prompt tokens of `usageOfLlmOutput`, never added to them.
 */
export function cachedTokensOfLlmOutput(output: any): number | null {
  let cached: number | null = null;
  for (const batch of (output?.generations ?? []) as any[]) {
    for (const g of (Array.isArray(batch) ? batch : [batch]) as any[]) {
      const read = g?.message?.usage_metadata?.input_token_details?.cache_read;
      if (typeof read === 'number' && Number.isFinite(read)) cached = (cached ?? 0) + n(read);
    }
  }
  return cached;
}

/** Counts every chat-model call of a run. Pass it in the graph's `callbacks`. */
export class RunUsageCounter extends BaseCallbackHandler {
  name = 'RunUsageCounter';
  readonly calls: CallTokens[] = [];

  /** `onCall`: the totals after each call. */
  constructor(private readonly onCall?: (totals: RunUsageTotals) => void) {
    super();
  }

  async handleLLMEnd(output: any): Promise<void> {
    const usage = usageOfLlmOutput(output);
    this.calls.push({ ...usage, cachedTokens: cachedTokensOfLlmOutput(output), at: new Date() });
    this.onCall?.(this.totals());
  }

  totals(): RunUsageTotals {
    const promptTokens = this.calls.reduce((a, c) => a + c.promptTokens, 0);
    const completionTokens = this.calls.reduce((a, c) => a + c.completionTokens, 0);
    const reported = this.calls.flatMap((c) => (c.cachedTokens === null ? [] : [c.cachedTokens]));
    const cachedTokens = reported.length > 0 ? reported.reduce((a, c) => a + c, 0) : null;
    return { promptTokens, completionTokens, totalTokens: promptTokens + completionTokens, cachedTokens, llmCalls: this.calls.length };
  }
}
