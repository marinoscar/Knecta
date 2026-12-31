import { TYPE_ALIASES } from './types/provider-config.types';

/** Provider types whose API has a web search tool of its own that Knecta binds. */
const WEB_SEARCH_TYPES: ReadonlySet<string> = new Set(['openai', 'azure_openai', 'anthropic']);

/**
 * Whether the provider of this type can search the web. The only place that
 * says so: the Data Agent's tool and `GET /api/llm/models` both ask here.
 */
export function supportsWebSearch(providerType: string): boolean {
  return WEB_SEARCH_TYPES.has(TYPE_ALIASES[providerType] ?? providerType);
}
