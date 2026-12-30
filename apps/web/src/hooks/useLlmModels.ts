import { useCallback, useEffect, useRef, useState } from 'react';
import { getLlmModels, getLlmProviders } from '../services/api';
import type { AvailableModel } from '../types';

interface UseLlmModelsResult {
  /** The models the person may use, in the order to show; the last known ones while they are read again. Empty is not "nobody answers": see `noProvider`. */
  models: AvailableModel[];
  /** The first read has not ended. */
  isLoading: boolean;
  error: string | null;
  /** No AI provider is set up: no question can be answered. */
  noProvider: boolean;
  refresh: () => Promise<void>;
}

/**
 * A provider set up by environment variables, or one that waits for its upgrade, answers questions
 * without a model in the list. When this cannot be read, the server says whether it can answer.
 */
async function hasNoProvider(): Promise<boolean> {
  try {
    return !(await getLlmProviders()).providers.some((p) => p.enabled);
  } catch {
    return false;
  }
}

export function useLlmModels(): UseLlmModelsResult {
  const [models, setModels] = useState<AvailableModel[]>([]);
  const [isLoading, setIsLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [noProvider, setNoProvider] = useState(false);
  const request = useRef(0);

  const refresh = useCallback(async () => {
    const current = ++request.current;
    try {
      const answer = await getLlmModels();
      const none = answer.models.length === 0 && (await hasNoProvider());
      if (current !== request.current) return;
      setModels(answer.models);
      setNoProvider(none);
      setError(null);
    } catch (err) {
      if (current === request.current) setError(err instanceof Error && err.message ? err.message : 'The AI models could not be loaded');
    } finally {
      if (current === request.current) setIsLoading(false);
    }
  }, []);

  useEffect(() => {
    void refresh();
    return () => {
      request.current += 1;
    };
  }, [refresh]);

  return { models, isLoading, error, noProvider, refresh };
}
