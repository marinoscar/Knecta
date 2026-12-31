/**
 * The output-token limit of a model call (DA6.1, #845): what is sent to the
 * provider, and how a reply that was cut at it is recognised.
 */

/**
 * Most output tokens of models that accept less than the settings allow
 * (128,000). A request for more is refused by the provider, so the limit is
 * lowered to it. A model that is not listed gets the limit as configured.
 * Hosted names carry a prefix (`databricks-claude-3-7-sonnet`), so a name
 * matches anywhere after a separator.
 */
const MODEL_OUTPUT_MAXIMUMS: ReadonlyArray<{ match: RegExp; tokens: number }> = [
  { match: /(^|[^a-z0-9])(gpt-3\.5|gpt-4-turbo|gpt-4-(1106|0125)|gpt-4o-2024-05-13)/, tokens: 4_096 },
  { match: /(^|[^a-z0-9])(gpt-4o|chatgpt-4o|gpt-5(\.\d+)?-chat)/, tokens: 16_384 },
  { match: /(^|[^a-z0-9])gpt-4\.1/, tokens: 32_768 },
  { match: /(^|[^a-z0-9])o\d(-|$)/, tokens: 100_000 },
  { match: /(^|[^a-z0-9])claude-3-(haiku|sonnet|opus)/, tokens: 4_096 },
  { match: /(^|[^a-z0-9])claude-3-5-/, tokens: 8_192 },
  { match: /(^|[^a-z0-9])claude-3-7-/, tokens: 64_000 },
  { match: /(^|[^a-z0-9])(claude-opus-4(-[01])?(?!-?\d)|claude-opus-4(-1)?-20\d{6}|claude-4-opus)/, tokens: 32_000 },
  { match: /(^|[^a-z0-9])(claude-sonnet-4(-[05])?(?!-?\d)|claude-(sonnet-4|sonnet-4-5|haiku-4-5|opus-4-5)-20\d{6}|claude-(haiku|opus)-4-5|claude-4-sonnet)/, tokens: 64_000 },
];

/** The most of a stated window that one call asks for as its answer (#1455): 1/4. */
const STATED_WINDOW_DIVISOR = 4;

/** Never less for a stated window: fewer tokens hold no structured reply. Only a window under 1,024 tokens gets more than its quarter. */
const LEAST_OUTPUT_TOKENS = 256;

/** The model of a call, as far as its output limit depends on it. */
export interface OutputModel {
  /** Type of the provider. */
  provider?: string;
  /** The name calls on it are looked up and recorded by. */
  model: string | null | undefined;
  /** The context window an administrator stated (`statedWindowOf`); never one from the built-in table. */
  statedWindow: number | null;
}

/**
 * The limit to send for a model, or undefined for none (`0` or absent): the
 * setting, at most the maximum of the model, and at most a quarter of its
 * stated window, because many servers refuse a prompt that is over the window
 * together with the limit.
 */
export function outputTokenLimit({ provider, model, statedWindow }: OutputModel, maxOutputTokens: number | undefined): number | undefined {
  if (!maxOutputTokens || !(maxOutputTokens > 0)) return undefined;
  const name = (model ?? '').trim().toLowerCase();
  // A name on a server of one's own says nothing about the model
  const maximum = provider === 'openai_compatible' ? undefined : MODEL_OUTPUT_MAXIMUMS.find((m) => m.match.test(name))?.tokens;
  const share = statedWindow ? Math.max(LEAST_OUTPUT_TOKENS, Math.floor(statedWindow / STATED_WINDOW_DIVISOR)) : undefined;
  return Math.min(maxOutputTokens, maximum ?? Infinity, share ?? Infinity);
}

/** Output tokens left for the reply itself when Anthropic thinking has a fixed budget. */
export const ANTHROPIC_REPLY_TOKENS_OVER_BUDGET = 4_000;

/**
 * The Anthropic constructor fields of a limit (`outputTokenLimit`). `max_tokens` must be above a
 * fixed thinking budget, so the limit is raised to the budget plus 4,000.
 * The Anthropic client refuses a non-streamed request with a large
 * `max_tokens` unless it has an explicit time limit: without one of our own,
 * its default (10 minutes) is stated.
 */
export function anthropicLimitFields(
  limit: number | undefined,
  thinking: { type: string; budget_tokens?: number } | undefined,
  timeoutMs: number | undefined,
): { maxTokens?: number; clientOptions?: { timeout: number } } {
  if (limit === undefined) return {};
  const budget = thinking?.type === 'enabled' ? thinking.budget_tokens : undefined;
  return {
    maxTokens: budget === undefined ? limit : Math.max(limit, budget + ANTHROPIC_REPLY_TOKENS_OVER_BUDGET),
    ...(timeoutMs ? {} : { clientOptions: { timeout: 600_000 } }),
  };
}

/**
 * Whether a model reply was cut at the output-token limit. Reads what the
 * provider clients put on the message: Chat Completions `finish_reason`,
 * Anthropic `stop_reason` (on `additional_kwargs` when streamed) and the
 * Responses API's `incomplete_details`.
 */
export function outputLimitReached(message: unknown): boolean {
  const m = message as { response_metadata?: any; additional_kwargs?: any } | null | undefined;
  return [m?.response_metadata, m?.additional_kwargs].some(
    (meta) =>
      meta?.finish_reason === 'length' ||
      meta?.stop_reason === 'max_tokens' ||
      meta?.incomplete_details?.reason === 'max_output_tokens',
  );
}

/**
 * Whether a structured reply must not be used although the call succeeded: a
 * Claude model refused it, or could not keep to the schema (#1569).
 */
export function replyRefused(message: unknown): boolean {
  const m = message as { response_metadata?: any; additional_kwargs?: any } | null | undefined;
  return [m?.response_metadata, m?.additional_kwargs].some(
    (meta) => meta?.stop_reason === 'refusal' || meta?.stop_reason === 'schema_enforcement_failed',
  );
}

/** The OpenAI client throws, without the reply, when a parsed structured reply was cut at the limit. */
export function isOutputLimitError(error: unknown): boolean {
  return error instanceof Error && /length limit was reached/.test(error.message);
}
