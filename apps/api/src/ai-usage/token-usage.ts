/** The tokens of one chat model call. The four counts never overlap: their sum is what the call used. */
export interface ChatTokenUsage {
  inputTokens: number;
  cachedInputTokens: number;
  outputTokens: number;
  reasoningTokens: number;
  /** The provider reported no usage: 1 token per 4 characters. */
  estimated: boolean;
}

const CHARACTERS_PER_TOKEN = 4;

const n = (v: unknown): number => (typeof v === 'number' && Number.isFinite(v) && v > 0 ? Math.round(v) : 0);

export function estimateTokens(characters: number): number {
  return Math.ceil(n(characters) / CHARACTERS_PER_TOKEN);
}

function split(input: number, output: number, cached: number, reasoning: number): ChatTokenUsage {
  // A detail is part of its total, so it is never more than it
  const cachedInputTokens = Math.min(cached, input);
  const reasoningTokens = Math.min(reasoning, output);
  return {
    inputTokens: input - cachedInputTokens,
    cachedInputTokens,
    outputTokens: output - reasoningTokens,
    reasoningTokens,
    estimated: false,
  };
}

/** The usage the provider reported for a call, or null when it reported none. `output` is what `handleLLMEnd` gets. */
export function reportedTokenUsage(output: any): ChatTokenUsage | null {
  const message = output?.generations?.[0]?.[0]?.message;
  const usage = message?.usage_metadata;
  if (n(usage?.input_tokens) || n(usage?.output_tokens)) {
    // Anthropic repeats the cached tokens at the end of a stream and LangChain adds both up: its own count comes first
    const cached = message.response_metadata?.usage?.cache_read_input_tokens ?? usage.input_token_details?.cache_read;
    return split(n(usage.input_tokens), n(usage.output_tokens), n(cached), n(usage.output_token_details?.reasoning));
  }
  const tokenUsage = output?.llmOutput?.tokenUsage;
  if (n(tokenUsage?.promptTokens) || n(tokenUsage?.completionTokens)) {
    return split(n(tokenUsage.promptTokens), n(tokenUsage.completionTokens), 0, 0);
  }
  const raw = output?.llmOutput?.usage;
  const input = n(raw?.input_tokens ?? raw?.prompt_tokens);
  const completion = n(raw?.output_tokens ?? raw?.completion_tokens);
  return input || completion ? split(input, completion, 0, 0) : null;
}

/**
 * The token counts of one ended call, by type. `promptCharacters`: the length
 * of its prompt, for the estimate when the provider reported nothing.
 */
export function splitTokenUsage(output: any, promptCharacters = 0): ChatTokenUsage {
  const reported = reportedTokenUsage(output);
  if (reported) return reported;
  const generation = output?.generations?.[0]?.[0];
  const generated = generation?.message ? messageCharacters(generation.message) : textCharacters(generation?.text);
  return {
    inputTokens: estimateTokens(promptCharacters),
    cachedInputTokens: 0,
    outputTokens: estimateTokens(generated),
    reasoningTokens: 0,
    estimated: true,
  };
}

/** The characters of a chat message: its text and the calls of its tools. */
export function messageCharacters(message: any): number {
  const calls: any[] = message?.tool_calls ?? [];
  return (
    textCharacters(message?.content) +
    calls.reduce((sum, call) => sum + textCharacters(call?.name) + (JSON.stringify(call?.args ?? {})?.length ?? 0), 0)
  );
}

function textCharacters(content: unknown): number {
  if (typeof content === 'string') return content.length;
  if (!Array.isArray(content)) return 0;
  return content.reduce((sum: number, part: any) => sum + textCharacters(typeof part === 'string' ? part : (part?.text ?? part?.thinking)), 0);
}
