import { useState, useEffect, useCallback } from 'react';
import { getLlmProviders } from '../services/api';
import type { LLMProviderInfo } from '../types';

interface UseLlmProvidersResult {
  providers: LLMProviderInfo[];
  isLoading: boolean;
  error: string | null;
  refresh: () => Promise<void>;
}

export function useLlmProviders(): UseLlmProvidersResult {
  const [providers, setProviders] = useState<LLMProviderInfo[]>([]);
  const [isLoading, setIsLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const fetchProviders = useCallback(async () => {
    try {
      setIsLoading(true);
      setError(null);
      const response = await getLlmProviders();
      const enabledProviders = response.providers.filter((p) => p.enabled);
      setProviders(enabledProviders);
    } catch (err) {
      const message = err instanceof Error ? err.message : 'Failed to load providers';
      setError(message);
    } finally {
      setIsLoading(false);
    }
  }, []);

  useEffect(() => {
    fetchProviders();
  }, [fetchProviders]);

  return {
    providers,
    isLoading,
    error,
    refresh: fetchProviders,
  };
}
