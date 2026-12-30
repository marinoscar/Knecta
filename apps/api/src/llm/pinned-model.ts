/**
 * A registered model as it is at one moment (#1395). A benchmark keeps one per
 * arm in its settings snapshot and runs on it, so a later change, switching
 * off or deletion of the model does not alter the run.
 *
 * Only the credentials are read from the provider when a trial runs: they are
 * never kept here, and neither is the address, which is kept as a keyed hash.
 * A provider that is off, gone or has another address since is refused
 * (`ProviderNotAvailableException`), never replaced by another one.
 */
import { z } from 'zod';
import { deploymentLookupName, type ModelSteps } from './phase-request';
import { ProviderNotAvailableException } from './provider-ref';
import { providerAddress } from './provider-secrets';
import { modelPricesSchema } from './registered-model-facts';
import type { ProviderType } from './types/provider-config.types';

/** The settings of a provider that decide what a request looks like. No credential, no address and no header is in the list. */
const PINNED_FIELDS: Record<ProviderType, readonly string[]> = {
  openai: ['model'],
  anthropic: ['model'],
  azure_openai: ['apiVersion', 'deployment', 'model'],
  snowflake_cortex: ['model'],
  databricks: ['endpoint'],
  openai_compatible: ['structuredOutput', 'sendsReasoningEffort', 'maxTokensField'],
};

const pinnedSettingsSchema = z.object({
  /** Keyed hash of the address the credentials go to. */
  addressHash: z.string(),
  settings: z.record(z.string(), z.union([z.string(), z.boolean()])),
});
/** The settings of a provider as they were. */
export type PinnedProviderSettings = z.infer<typeof pinnedSettingsSchema>;

export const pinnedModelSchema = pinnedSettingsSchema.extend({
  provider: z.object({ id: z.string(), type: z.string(), name: z.string() }),
  /** The exact name at the provider: the deployment for Azure OpenAI */
  model: z.string(),
  /** Shown to people */
  name: z.string(),
  /** As stored: they were checked when the model was saved */
  steps: z.record(z.string(), z.object({ model: z.string(), lookupModel: z.string(), reasoningLevel: z.string(), temperature: z.number() }).partial()).nullable(),
  /** How the provider is asked for a structured reply; null where Knecta has one way only */
  outputMode: z.string().nullable(),
  contextWindow: z.number().nullable(),
  prices: modelPricesSchema.nullable(),
  /** What was stated about every model of the provider: a step can name another one */
  facts: z.array(
    z.object({ provider: z.string(), model: z.string(), contextWindow: z.number().nullish(), prices: modelPricesSchema.nullish() }),
  ),
});
export type PinnedModel = z.infer<typeof pinnedModelSchema>;
/** `LlmModelConfig.pinned`: those settings, and what was stated about the models of the provider. */
export type PinnedProvider = PinnedProviderSettings & Pick<PinnedModel, 'facts'>;

type HashAddress = (address: string) => string;

export function pinSettings(type: string, config: Record<string, unknown>, hash: HashAddress): PinnedProviderSettings {
  const settings: PinnedProviderSettings['settings'] = {};
  for (const field of PINNED_FIELDS[type as ProviderType] ?? []) {
    const value = config[field];
    if (typeof value === 'string' || typeof value === 'boolean') settings[field] = value;
  }
  return { addressHash: hash(`${type} ${providerAddress(type as ProviderType, config)}`), settings };
}

/** The config of now with the settings of then: credentials and address are those of now, and the address must be the same. */
export function withPinnedSettings(
  type: string,
  config: Record<string, unknown>,
  pinned: PinnedProviderSettings,
  hash: HashAddress,
): Record<string, unknown> {
  if (pinSettings(type, config, hash).addressHash !== pinned.addressHash) {
    throw new ProviderNotAvailableException('The address of this LLM provider changed since the benchmark started.');
  }
  const result = { ...config };
  for (const field of PINNED_FIELDS[type as ProviderType] ?? []) delete result[field];
  return { ...result, ...pinned.settings };
}

/** The names the calls of a model are recorded and priced by: its own, and those of its steps. */
export function recordedNames({ provider, model, steps, settings }: Pick<PinnedModel, 'provider' | 'model' | 'settings'> & { steps: ModelSteps | null }): {
  model: string;
  steps: string[];
} {
  const nameOf = (name: string) => (provider.type === 'azure_openai' ? deploymentLookupName(settings, name) : name);
  const own = nameOf(model);
  const others = Object.values(steps ?? {}).flatMap((step) => step?.lookupModel || (step?.model ? nameOf(step.model) : []));
  return { model: own, steps: [...new Set(others)].filter((name) => name !== own) };
}
