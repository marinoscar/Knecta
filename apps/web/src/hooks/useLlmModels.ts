import { useCallback, useEffect, useRef, useState } from 'react';
import { getLlmModels } from '../services/api';
import type { AvailableModel } from '../types';

interface UseLlmModelsResult {
  /** The models the person may use, in the order to show; the last known ones while they are read again. */
  models: AvailableModel[];
  /** The first read has not ended. */
  isLoading: boolean;
  error: string | null;
  refresh: () => Promise<void>;
}

export function useLlmModels(): UseLlmModelsResult {
  const [models, setModels] = useState<AvailableModel[]>([]);
  const [isLoading, setIsLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const request = useRef(0);

  const refresh = useCallback(async () => {
    const current = ++request.current;
    try {
      const answer = await getLlmModels();
      if (current !== request.current) return;
      setModels(answer.models);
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

  return { models, isLoading, error, refresh };
}
