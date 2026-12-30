/**
 * The Agent configuration of an answer that runs on no registered model
 * (#1093): the environment variables answer. A registered model has its own
 * settings (`answer-model.ts`, #1388).
 *
 * `agentConfigs.dataAgent` is keyed by provider type. A chat that names no
 * provider runs on the default provider, so its configuration is the entry of
 * that provider's type: without this, Administration > Agent configuration
 * did nothing for such a chat and the provider record's own model was used.
 *
 * This only chooses which settings are read. It never changes which provider
 * a run uses: the caller still passes the chat's own provider (or none) on.
 */
import type { LlmModelConfig } from '../../llm/llm.service';
import { isProviderId, type ProviderRef } from '../../llm/provider-ref';
import { TYPE_ALIASES } from '../../llm/types/provider-config.types';

/** Who can name the type of a provider (`LlmService`). */
export interface DefaultProviderSource {
  getDefaultProviderType(): Promise<string>;
  /** The type of the provider with this id; throws when it is disabled or missing. */
  resolveProviderType(provider: ProviderRef): Promise<string>;
}

const isObject = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);

/**
 * `agentConfigs.dataAgent[<type the run uses>]`, or undefined when there is
 * none. The type is `provider` when the chat names one (of an id, the type of
 * that provider), else the default provider's. The entry is looked up under the name as given first, then under
 * its alias (`azure` is `azure_openai`), as `LlmService.resolveModelName`
 * resolves a type. With no Agent configuration at all, the default provider is
 * not looked up and the result is undefined, as before.
 */
export async function resolveDataAgentProviderConfig(
  dataAgentConfigs: unknown,
  provider: ProviderRef | null | undefined,
  defaults: DefaultProviderSource,
): Promise<LlmModelConfig | undefined> {
  if (!isObject(dataAgentConfigs) || !Object.values(dataAgentConfigs).some(isObject)) return undefined;
  const type = isProviderId(provider) ? await defaults.resolveProviderType(provider) : provider || (await defaults.getDefaultProviderType());
  if (!type) return undefined;
  const entry = isObject(dataAgentConfigs[type]) ? dataAgentConfigs[type] : dataAgentConfigs[TYPE_ALIASES[type] ?? type];
  return isObject(entry) ? (entry as LlmModelConfig) : undefined;
}
