/**
 * What an administrator states about a registered model (#1389): its context
 * window and its prices. A name on a server of one's own is in no table, and a
 * stated value is about this model, so it wins over the tables. Pure: the
 * caller passes the model.
 */
import type { z } from 'zod';
import { modelWindowTokens } from './model-windows';
import { normaliseProvider, priceOverrideSchema, type PriceOverride } from './pricing';

/** `llm_models.prices`: USD per million tokens, the fields of a `benchmarks.prices` entry. */
export const modelPricesSchema = priceOverrideSchema.omit({ provider: true, model: true, effectiveDate: true });
export type ModelPrices = z.infer<typeof modelPricesSchema>;

export interface RegisteredModelFacts {
  /** The type of the provider, or its alias. */
  provider: string;
  model: string;
  contextWindow?: number | null;
  prices?: ModelPrices | null;
}

/**
 * The context window of a model: the stated one, else that of the table, else
 * null. A step that runs on another model than `registered` gets the table.
 */
export function contextWindowOf(provider: string, model: string | null | undefined, registered?: RegisteredModelFacts | null): number | null {
  const stated = registered && model && isSameModel(registered, provider, model) ? registered.contextWindow : null;
  return stated && stated > 0 ? stated : modelWindowTokens(provider, model);
}

/**
 * The price overrides for `priceOf` and `costOfCall` with the stated prices of
 * a model in them. They replace an entry of the settings with exactly its name;
 * an exact name already wins over a pattern.
 */
export function withModelPrices(overrides: readonly PriceOverride[], registered: RegisteredModelFacts | null | undefined): PriceOverride[] {
  if (!registered?.prices) return [...overrides];
  const own = { ...registered.prices, provider: normaliseProvider(registered.provider), model: registered.model } as PriceOverride;
  return [...overrides.filter((entry) => !isSameModel(registered, entry.provider, entry.model)), own];
}

function isSameModel(registered: RegisteredModelFacts, provider: string, model: string): boolean {
  const name = (text: string) => text.trim().toLowerCase();
  return normaliseProvider(registered.provider) === normaliseProvider(provider) && name(registered.model) === name(model);
}
