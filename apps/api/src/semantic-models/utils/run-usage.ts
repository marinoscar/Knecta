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
  at: Date;
}

export interface RunUsageTotals {
  promptTokens: number;
  completionTokens: number;
  totalTokens: number;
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

/** Counts every chat-model call of a run. Pass it in the graph's `callbacks`. */
export class RunUsageCounter extends BaseCallbackHandler {
  name = 'RunUsageCounter';
  readonly calls: CallTokens[] = [];

  async handleLLMEnd(output: any): Promise<void> {
    const usage = usageOfLlmOutput(output);
    this.calls.push({ ...usage, at: new Date() });
  }

  totals(): RunUsageTotals {
    const promptTokens = this.calls.reduce((a, c) => a + c.promptTokens, 0);
    const completionTokens = this.calls.reduce((a, c) => a + c.completionTokens, 0);
    return { promptTokens, completionTokens, totalTokens: promptTokens + completionTokens, llmCalls: this.calls.length };
  }
}
