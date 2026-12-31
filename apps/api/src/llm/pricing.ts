/**
 * LLM price table and per-call / per-answer cost (BM.5, #242).
 *
 * Turns the token counts recorded in `llm_traces` into US dollars, for the
 * benchmark scorecard, spend estimates and budgets (docs/specs/BENCHMARKS.md
 * §8.3 "Cost"). Embedding calls are not counted.
 *
 * Rules:
 * - **Never guess.** A provider and model the table (or an override) does not
 *   list is `known: false` with `usd: 0`. A caller that sums costs carries the
 *   flag on ("at least").
 * - **Model patterns.** Matching is case-insensitive on the trimmed model name.
 *   A pattern without `*` matches that exact name. `*` matches any run of
 *   characters (`claude-sonnet-4-5*` matches `claude-sonnet-4-5-20250929`).
 *   When several entries match, an exact pattern beats a wildcard one, and
 *   among wildcards the pattern with the most literal characters wins.
 * - **Effective date.** Among the entries of the chosen pattern, the one with
 *   the latest `effectiveDate` on or before the call's time applies. An entry
 *   without `effectiveDate` applies to any time and loses to a dated entry
 *   that has taken effect.
 * - **Overrides** (system setting `benchmarks.prices`, same shape as
 *   {@link priceOverrideSchema}) are searched first: any matching override
 *   wins over the built-in table. They carry negotiated prices and the
 *   Azure OpenAI, Snowflake Cortex and Databricks deployments, whose names
 *   (or prices) are the customer's own; the built-in table lists none of those.
 * - **Cached input.** `promptTokens` is the whole prompt, cached part included
 *   (as OpenAI's `prompt_tokens` and LangChain's `input_tokens` report it).
 *   `cachedTokens` of them are billed at the cached-input price; with no
 *   cached price, at the input price.
 * - **Long-context tiers.** Some models charge more for every token of a
 *   request whose prompt is over a threshold (Claude Haiku 5.5 over 100,000;
 *   OpenAI's newer models over 272,000). The table models that with
 *   `longContext`; overrides are flat.
 *
 * Built-in prices are the providers' public standard-tier list prices, checked
 * on 2026-12-21 against:
 * - Anthropic: https://platform.claude.com/docs/en/about-claude/pricing
 *   ("Cache hits and refreshes" is the cached-input price)
 * - OpenAI: https://developers.openai.com/api/docs/pricing (Standard tier)
 * The pages do not state when each price took effect, so built-in entries
 * carry `checkedOn` and no `effectiveDate`: they apply to any time until a
 * dated entry is added.
 */
import { z } from 'zod';
import { PROVIDER_TYPES, ProviderType, TYPE_ALIASES } from './types/provider-config.types';

const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/;

/**
 * One entry of the `benchmarks.prices` system setting. Prices are USD per
 * million tokens; `effectiveDate` is `YYYY-MM-DD` (UTC).
 */
export const priceOverrideSchema = z
  .object({
    provider: z.enum(PROVIDER_TYPES),
    model: z.string().trim().min(1).max(200),
    inputPerMTok: z.number().finite().nonnegative(),
    cachedInputPerMTok: z.number().finite().nonnegative().optional(),
    outputPerMTok: z.number().finite().nonnegative(),
    effectiveDate: z
      .string()
      .regex(ISO_DATE, 'effectiveDate must be YYYY-MM-DD')
      .refine((d) => !Number.isNaN(Date.parse(`${d}T00:00:00Z`)), 'effectiveDate is not a valid date')
      .optional(),
  })
  .strict();

export const priceOverridesSchema = z.array(priceOverrideSchema).max(500);

export type PriceOverride = z.infer<typeof priceOverrideSchema> & {
  /** Set in code only (`withBenchmarkPrices`): counts when no other override matches. */
  fallback?: true;
};

/** Prices for the tokens of a request whose prompt is over `overPromptTokens`. */
export interface LongContextPrice {
  overPromptTokens: number;
  inputPerMTok: number;
  cachedInputPerMTok?: number;
  outputPerMTok: number;
}

export interface PriceEntry {
  provider: ProviderType;
  /** Exact name, or a pattern with `*` wildcards (see the rules above). */
  model: string;
  inputPerMTok: number;
  /** Price of cached (cache-hit) input tokens; absent means the input price. */
  cachedInputPerMTok?: number;
  outputPerMTok: number;
  /** `YYYY-MM-DD`: the price applies from this date (UTC). */
  effectiveDate?: string;
  /** `YYYY-MM-DD`: when the price was checked against `source`. */
  checkedOn?: string;
  source?: string;
  longContext?: LongContextPrice;
}

export interface ResolvedPrice extends PriceEntry {
  /** Where the price came from. */
  origin: 'table' | 'override';
}

const ANTHROPIC_SOURCE = 'https://platform.claude.com/docs/en/about-claude/pricing';
const OPENAI_SOURCE = 'https://developers.openai.com/api/docs/pricing';
const CHECKED_ON = '2026-12-31';

function anthropic(
  model: string,
  input: number,
  cached: number,
  output: number,
  longContext?: LongContextPrice,
): PriceEntry {
  return {
    provider: 'anthropic',
    model,
    inputPerMTok: input,
    cachedInputPerMTok: cached,
    outputPerMTok: output,
    checkedOn: CHECKED_ON,
    source: ANTHROPIC_SOURCE, // "Model pricing" table
    ...(longContext ? { longContext } : {}),
  };
}

/** OpenAI's long-context rates apply once a request's input exceeds 272,000 tokens. */
const OPENAI_LONG_CONTEXT_OVER = 272_000;

function openai(
  model: string,
  input: number,
  cached: number | undefined,
  output: number,
  long?: { input: number; cached?: number; output: number },
): PriceEntry {
  return {
    provider: 'openai',
    model,
    inputPerMTok: input,
    ...(cached !== undefined ? { cachedInputPerMTok: cached } : {}),
    outputPerMTok: output,
    checkedOn: CHECKED_ON,
    source: OPENAI_SOURCE, // Standard tier
    ...(long
      ? {
          longContext: {
            overPromptTokens: OPENAI_LONG_CONTEXT_OVER,
            inputPerMTok: long.input,
            ...(long.cached !== undefined ? { cachedInputPerMTok: long.cached } : {}),
            outputPerMTok: long.output,
          },
        }
      : {}),
  };
}

/**
 * Built-in list prices (USD per million tokens). Only `openai` and `anthropic`
 * have public per-model token prices; Azure OpenAI, Snowflake Cortex and
 * Databricks are priced per deployment, region or credit contract and are
 * left to `benchmarks.prices`.
 */
export const PRICE_TABLE: readonly PriceEntry[] = [
  // ── Anthropic ── source: https://platform.claude.com/docs/en/about-claude/pricing
  // Cache hits are 0.025x input on Fable/Mythos 5.1-5.2, 0.05x on Opus 5.5 and
  // Sonnet 5.5, 0.1x on every other model (footnotes 1 and 2 of that table).
  anthropic('claude-fable-5-2', 8, 0.2, 40),
  anthropic('claude-mythos-5-2', 8, 0.2, 40),
  anthropic('claude-fable-5-1', 10, 0.25, 50),
  anthropic('claude-mythos-5-1', 10, 0.25, 50),
  anthropic('claude-fable-5', 10, 1, 50),
  anthropic('claude-mythos-5', 10, 1, 50),
  anthropic('claude-opus-5-6', 4, 0.2, 20),
  anthropic('claude-opus-5-5', 4, 0.2, 20),
  anthropic('claude-opus-5', 5, 0.5, 25),
  anthropic('claude-opus-4-8', 5, 0.5, 25),
  anthropic('claude-opus-4-7', 5, 0.5, 25),
  anthropic('claude-opus-4-6', 5, 0.5, 25),
  anthropic('claude-opus-4-5*', 5, 0.5, 25), // claude-opus-4-5, claude-opus-4-5-20251101
  anthropic('claude-opus-4-1*', 15, 1.5, 75), // claude-opus-4-1, claude-opus-4-1-20250805
  anthropic('claude-opus-4', 15, 1.5, 75),
  anthropic('claude-opus-4-2025*', 15, 1.5, 75), // claude-opus-4-20250514
  anthropic('claude-sonnet-5-6', 2, 0.1, 10),
  anthropic('claude-sonnet-5-5', 2, 0.1, 10),
  anthropic('claude-sonnet-5', 2, 0.2, 10),
  anthropic('claude-sonnet-4-6', 3, 0.3, 15),
  anthropic('claude-sonnet-4-5*', 3, 0.3, 15), // claude-sonnet-4-5-20250929 (retired 2026-11-30)
  anthropic('claude-sonnet-4', 3, 0.3, 15),
  anthropic('claude-sonnet-4-2025*', 3, 0.3, 15), // claude-sonnet-4-20250514
  // Claude Haiku 5.5 is priced by prompt length: over 100,000 tokens, every token pays the higher rate.
  anthropic('claude-haiku-5-5', 0.1, 0.01, 0.5, {
    overPromptTokens: 100_000,
    inputPerMTok: 0.5,
    cachedInputPerMTok: 0.05,
    outputPerMTok: 2.5,
  }),
  anthropic('claude-haiku-4-5*', 1, 0.1, 5), // claude-haiku-4-5, claude-haiku-4-5-20251001

  // ── OpenAI ── source: https://developers.openai.com/api/docs/pricing (Standard tier)
  openai('gpt-6.3-astra', 8, 0.4, 40, { input: 16, cached: 0.8, output: 60 }),
  openai('gpt-6.2-astra', 8, 0.4, 40, { input: 16, cached: 0.8, output: 60 }),
  openai('gpt-6.2-sol', 2, 0.1, 10, { input: 4, cached: 0.2, output: 15 }),
  openai('gpt-6.1-sol', 2, 0.1, 10, { input: 4, cached: 0.2, output: 15 }),
  openai('gpt-6.1-terra', 1, 0.05, 5, { input: 2, cached: 0.1, output: 7.5 }),
  openai('gpt-6-astra', 10, 1, 50, { input: 20, cached: 2, output: 75 }),
  openai('gpt-6-sol', 2, 0.2, 10, { input: 4, cached: 0.4, output: 15 }),
  openai('gpt-6-luna', 0.1, 0.01, 0.5, { input: 0.2, cached: 0.02, output: 0.75 }),
  openai('gpt-5.6-sol', 5, 0.5, 30, { input: 10, cached: 1, output: 45 }),
  openai('gpt-5.6-terra', 2, 0.2, 12, { input: 4, cached: 0.4, output: 18 }),
  openai('gpt-5.6-luna', 0.2, 0.02, 1.2, { input: 0.4, cached: 0.04, output: 1.8 }),
  openai('gpt-5.5', 5, 0.5, 30, { input: 10, cached: 1, output: 45 }),
  openai('gpt-5.5-pro', 30, undefined, 180, { input: 60, output: 270 }),
  openai('gpt-5.4', 2.5, 0.25, 15, { input: 5, cached: 0.5, output: 22.5 }),
  openai('gpt-5.4-pro', 30, undefined, 180, { input: 60, output: 270 }),
  openai('gpt-5.4-mini', 0.75, 0.075, 4.5),
  openai('gpt-5.4-nano', 0.2, 0.02, 1.25),
  openai('gpt-5.3-codex', 1.75, 0.175, 14),
  openai('gpt-5.2', 1.75, 0.175, 14),
  openai('gpt-5.2-pro', 21, undefined, 168),
  openai('gpt-5.1', 1.25, 0.125, 10),
  openai('gpt-4.1', 2, 0.5, 8),
  openai('gpt-4.1-mini', 0.4, 0.1, 1.6),
  openai('gpt-4o', 2.5, 1.25, 10), // DEFAULT_MODELS.openai
  openai('gpt-4o-mini', 0.15, 0.075, 0.6),
];

// ─── Matching ────────────────────────────────────────────────────────────────

/** Canonical provider type: lower-cased, legacy aliases (`azure`) resolved. */
export function normaliseProvider(provider: string): string {
  const p = (provider ?? '').trim().toLowerCase();
  return TYPE_ALIASES[p] ?? p;
}

function normaliseModel(model: string): string {
  return (model ?? '').trim().toLowerCase();
}

const patternCache = new Map<string, RegExp>();

function patternRegex(pattern: string): RegExp {
  let re = patternCache.get(pattern);
  if (!re) {
    const body = pattern
      .split('*')
      .map((part) => part.replace(/[.+?^${}()|[\]\\]/g, '\\$&'))
      .join('.*');
    re = new RegExp(`^${body}$`);
    patternCache.set(pattern, re);
  }
  return re;
}

/** Higher is more specific; -1 when the pattern does not match. */
function specificity(pattern: string, model: string): number {
  const p = normaliseModel(pattern);
  if (!p.includes('*')) return p === model ? Number.MAX_SAFE_INTEGER : -1;
  if (!patternRegex(p).test(model)) return -1;
  return p.replace(/\*/g, '').length;
}

function effectiveTime(entry: PriceEntry): number {
  return entry.effectiveDate ? Date.parse(`${entry.effectiveDate}T00:00:00Z`) : Number.NEGATIVE_INFINITY;
}

function pick(entries: readonly PriceEntry[], provider: string, model: string, at: number): PriceEntry | null {
  let best: PriceEntry | null = null;
  let bestSpec = -1;
  let bestTime = Number.NEGATIVE_INFINITY;
  for (const entry of entries) {
    if (entry.provider !== provider) continue;
    const spec = specificity(entry.model, model);
    if (spec < 0) continue;
    const time = effectiveTime(entry);
    if (time > at) continue; // not yet in effect
    if (spec > bestSpec || (spec === bestSpec && (best === null || time >= bestTime))) {
      best = entry;
      bestSpec = spec;
      bestTime = time;
    }
  }
  return best;
}

function toTime(at: Date | string | number | undefined): number {
  if (at === undefined || at === null) return Date.now();
  const t = at instanceof Date ? at.getTime() : typeof at === 'number' ? at : Date.parse(at);
  return Number.isNaN(t) ? Date.now() : t;
}

/**
 * The price of `model` on `provider` at time `at` (default now), or `null`
 * when neither an override nor the table lists it.
 */
export function priceOf(
  provider: string,
  model: string,
  at?: Date | string | number,
  overrides: readonly PriceOverride[] = [],
): ResolvedPrice | null {
  const p = normaliseProvider(provider);
  const m = normaliseModel(model);
  if (!p || !m) return null;
  const time = toTime(at);
  const fromOverride =
    pick(overrides.filter((entry) => !entry.fallback) as readonly PriceEntry[], p, m, time) ??
    pick(overrides.filter((entry) => entry.fallback) as readonly PriceEntry[], p, m, time);
  if (fromOverride) return { ...fromOverride, origin: 'override' };
  const fromTable = pick(PRICE_TABLE, p, m, time);
  return fromTable ? { ...fromTable, origin: 'table' } : null;
}

// ─── Cost ────────────────────────────────────────────────────────────────────

export interface CallUsage {
  provider: string;
  model: string;
  /** Whole prompt, cached part included. */
  promptTokens: number;
  completionTokens: number;
  /** Part of `promptTokens` served from the provider's prompt cache. */
  cachedTokens?: number;
  /** When the call ran (default now): selects the effective price. */
  at?: Date | string | number;
}

export interface Cost {
  usd: number;
  /** False when a price was missing: `usd` is then a lower bound. */
  known: boolean;
}

function count(n: number | null | undefined): number {
  return typeof n === 'number' && Number.isFinite(n) && n > 0 ? n : 0;
}

/** Cost of one LLM call. Unknown provider or model: `{ usd: 0, known: false }`. */
export function costOfCall(call: CallUsage, overrides: readonly PriceOverride[] = []): Cost {
  const price = priceOf(call.provider, call.model, call.at, overrides);
  if (!price) return { usd: 0, known: false };

  const prompt = count(call.promptTokens);
  const completion = count(call.completionTokens);
  const cached = Math.min(count(call.cachedTokens), prompt);
  const uncached = prompt - cached;

  const tier =
    price.longContext && prompt > price.longContext.overPromptTokens ? price.longContext : price;
  const cachedRate = tier.cachedInputPerMTok ?? tier.inputPerMTok;

  const usd = (uncached * tier.inputPerMTok + cached * cachedRate + completion * tier.outputPerMTok) / 1_000_000;
  return { usd, known: true };
}

/** The fields of an `llm_traces` row that cost needs. */
export interface TraceUsage {
  provider: string;
  model: string;
  promptTokens: number;
  completionTokens: number;
  cachedTokens?: number | null;
  startedAt?: Date | string | null;
}

export interface AnswerCost extends Cost {
  calls: number;
  /** Calls with no price; when above 0, `known` is false and `usd` a lower bound. */
  unpricedCalls: number;
  /** Distinct `provider/model` pairs that had no price. */
  unpricedModels: string[];
}

/** The figure to store or show: null when calls were made and none of them had a price. With a price for a part, a lower bound (`known: false`). */
export function usdOrUnknown({ usd, calls, unpricedCalls }: Pick<AnswerCost, 'usd' | 'calls' | 'unpricedCalls'>): number | null {
  return calls > 0 && unpricedCalls === calls ? null : usd;
}

/** Sums the cost of the LLM calls (trace rows) of one answer. */
export function costOfAnswer(
  traces: readonly TraceUsage[],
  overrides: readonly PriceOverride[] = [],
): AnswerCost {
  let usd = 0;
  let unpricedCalls = 0;
  const unpriced = new Set<string>();
  for (const t of traces) {
    const cost = costOfCall(
      {
        provider: t.provider,
        model: t.model,
        promptTokens: t.promptTokens,
        completionTokens: t.completionTokens,
        cachedTokens: t.cachedTokens ?? undefined,
        at: t.startedAt ?? undefined,
      },
      overrides,
    );
    usd += cost.usd;
    if (!cost.known) {
      unpricedCalls += 1;
      unpriced.add(`${normaliseProvider(t.provider)}/${t.model}`);
    }
  }
  return {
    usd,
    known: unpricedCalls === 0,
    calls: traces.length,
    unpricedCalls,
    unpricedModels: [...unpriced].sort(),
  };
}
