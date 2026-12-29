import type { ProviderType } from './types/provider-config.types';

/** A provider's config with another model, by its exact name there: the deployment of Azure OpenAI, the serving endpoint of Databricks. */
export function configWithModel(type: ProviderType, config: Record<string, unknown>, model: string): Record<string, unknown> {
  switch (type) {
    case 'azure_openai': {
      // `model` only describes the deployment of the config, so it does not hold for another one
      const { model: describes, ...rest } = config;
      return { ...rest, deployment: model, ...(describes !== undefined && config.deployment === model ? { model: describes } : {}) };
    }
    case 'databricks':
      return { ...config, endpoint: model };
    default:
      return { ...config, model };
  }
}
