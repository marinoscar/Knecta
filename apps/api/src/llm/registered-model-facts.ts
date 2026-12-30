/**
 * What an administrator states about a registered model (#1389): its context
 * window and its prices. A name on a server of one's own is in no table, and a
 * stated value is about this model, so it wins over the tables. Pure: the
 * caller reads what is stated on the models of the provider it uses
 * (`LlmService.modelFacts`) and passes it.
 */
import type { z } from 'zod';
import { canonical } from './model-test-proof';
import { modelWindowTokens } from './model-windows';
import { deploymentLookupName, type ModelSteps } from './phase-request';
import { normaliseProvider, priceOverrideSchema, type PriceOverride } from './pricing';

/** `llm_models.prices`: USD per million tokens, the fields of a `benchmarks.prices` entry. */
export const modelPricesSchema = priceOverrideSchema.omit({ provider: true, model: true, effectiveDate: true });
export type ModelPrices = z.infer<typeof modelPricesSchema>;

export interface RegisteredModelFacts {
  /** The type of the provider, or its alias. */
  provider: string;
  /** The name calls on it are looked up and recorded by. */
  model: string;
  contextWindow?: number | null;
  prices?: ModelPrices | null;
}

type Facts = readonly RegisteredModelFacts[] | null | undefined;

/** A row of `llm_models`, as far as this needs it. */
export interface StatedModel {
  model: string;
  steps: unknown;
  contextWindow: number | null;
  prices: unknown;
}

/**
 * What is stated about the models of one provider. An Azure OpenAI deployment
 * goes by the name of its calls: that of the provider's config, or the
 * `lookupModel` of a step on it. When two deployments share a name and differ
 * in a value, a call says too little to choose: that value is left out.
 */
export function modelFactsOf(type: string, config: Record<string, unknown>, models: readonly StatedModel[]): RegisteredModelFacts[] {
  const named = namesOfCalls(type, config, models);
  return [...new Set(named.map(({ name }) => name))].flatMap((name) => {
    const rows = named.filter((entry) => entry.name === name).map(({ row }) => row);
    const agreed = <T>(values: T[]): T | null => (values.every((value) => canonical(value) === canonical(values[0])) ? values[0] : null);
    const contextWindow = agreed(rows.map((row) => row.contextWindow ?? null));
    const prices = agreed(rows.map((row) => (row.prices ?? null) as ModelPrices | null));
    return contextWindow || prices ? [{ provider: type, model: name, contextWindow, prices }] : [];
  });
}

/** Each model of a provider with the names its calls are recorded by. */
export function namesOfCalls<R extends Pick<StatedModel, 'model' | 'steps'>>(type: string, config: Record<string, unknown>, models: readonly R[]): { name: string; row: R }[] {
  const named = models.map((row) => ({ name: type === 'azure_openai' ? deploymentLookupName(config, row.model) : row.model, row }));
  if (type === 'azure_openai') {
    for (const owner of models) {
      for (const step of Object.values((owner.steps ?? {}) as ModelSteps)) {
        const row = step?.lookupModel ? models.find((other) => other.model === (step.model || owner.model)) : undefined;
        if (row) named.push({ name: step!.lookupModel!, row });
      }
    }
  }
  return named;
}

/** The context window an administrator stated for a model, or null. */
export function statedWindowOf(provider: string, model: string | null | undefined, facts?: Facts): number | null {
  const stated = model ? facts?.find((entry) => isSameModel(entry, provider, model))?.contextWindow : null;
  return stated && stated > 0 ? stated : null;
}

/** The context window of a model: the stated one, else that of the table, else null. */
export const contextWindowOf = (provider: string, model: string | null | undefined, facts?: Facts): number | null =>
  statedWindowOf(provider, model, facts) ?? modelWindowTokens(provider, model);

/** The model an AI step answers on, with the facts of its provider. */
export interface AnsweringModel {
  provider: string;
  info: { model: string } | null | undefined;
  facts: readonly RegisteredModelFacts[];
}

/** A model and its window; `statedWindow` only when an administrator stated it. */
export interface ModelWindow {
  provider: string;
  model: string | null;
  windowTokens: number | null;
  statedWindow: number | null;
}

/** Its name and its window. Every step on a semantic model reads a window here, so that none forgets the stated one. */
export const windowOf = ({ provider, info, facts }: AnsweringModel): ModelWindow => ({
  provider,
  model: info?.model ?? null,
  windowTokens: contextWindowOf(provider, info?.model, facts),
  statedWindow: statedWindowOf(provider, info?.model, facts),
});

/** The stated prices as entries of `benchmarks.prices`. */
export function statedPrices(facts: Facts): PriceOverride[] {
  return (facts ?? []).flatMap(({ provider, model, prices }) =>
    prices ? [{ ...prices, provider: normaliseProvider(provider) as PriceOverride['provider'], model }] : [],
  );
}

/**
 * The price overrides for `priceOf` and `costOfCall` with the stated prices in
 * them. They replace an entry of the settings with exactly their name; an
 * exact name already wins over a pattern.
 */
export function withModelPrices(overrides: readonly PriceOverride[], facts: Facts): PriceOverride[] {
  const stated = statedPrices(facts);
  return [...overrides.filter((entry) => !stated.some((own) => isSameModel(own, entry.provider, entry.model))), ...stated];
}

/**
 * The same for a benchmark: `benchmarks.prices` wins, as it does over the
 * built-in table, and a stated price counts where it has none.
 */
export function withBenchmarkPrices(overrides: readonly PriceOverride[], stated: readonly PriceOverride[]): PriceOverride[] {
  return [...overrides, ...stated.map((entry) => ({ ...entry, fallback: true as const }))];
}

function isSameModel(entry: { provider: string; model: string }, provider: string, model: string): boolean {
  const name = (text: string) => text.trim().toLowerCase();
  return normaliseProvider(entry.provider) === normaliseProvider(provider) && name(entry.model) === name(model);
}
