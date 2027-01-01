import type { ConfigService } from '@nestjs/config';
import type { LLMProviderInfo } from './llm.service';
import { DEFAULT_MODELS, TYPE_ALIASES } from './types/provider-config.types';

/** The providers the environment variables set up, used when the database has none of their type. */
export function environmentProviders(config: Pick<ConfigService, 'get'>): LLMProviderInfo[] {
  const providers: LLMProviderInfo[] = [];
  const defaultProvider = config.get<string>('llm.defaultProvider');

  if (config.get<string>('llm.openai.apiKey')) {
    providers.push({
      name: 'openai',
      enabled: true,
      model: config.get<string>('llm.openai.model') || DEFAULT_MODELS.openai,
      isDefault: defaultProvider === 'openai',
    });
  }

  if (config.get<string>('llm.anthropic.apiKey')) {
    providers.push({
      name: 'anthropic',
      enabled: true,
      model: config.get<string>('llm.anthropic.model') || 'claude-sonnet-5-6',
      isDefault: defaultProvider === 'anthropic',
    });
  }

  const azureDeployment = config.get<string>('llm.azure.deployment');
  if (config.get<string>('llm.azure.apiKey') && config.get<string>('llm.azure.endpoint') && azureDeployment) {
    providers.push({ name: 'azure', enabled: true, model: azureDeployment, isDefault: defaultProvider === 'azure' });
  }

  return providers;
}

/** What the choice of the default model needs to know of the environment. */
export interface EnvironmentFacts {
  /** The type a request without a provider reaches when no provider is the default. */
  fallbackType: string;
  /** Types the environment variables can answer for. */
  usableTypes: string[];
}

export function environmentFacts(config: Pick<ConfigService, 'get'>): EnvironmentFacts {
  const canonical = (type: string) => TYPE_ALIASES[type] ?? type;
  return {
    fallbackType: canonical(config.get<string>('llm.defaultProvider') || 'openai'),
    usableTypes: environmentProviders(config).map(({ name }) => canonical(name)),
  };
}
