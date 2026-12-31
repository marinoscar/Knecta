import { useCallback, useEffect, useRef, useState } from 'react';
import { getLlmModels } from '../services/api';
import type { AvailableModel } from '../types';

interface UseLlmModelsResult {
  /** The models the person may use, in the order to show; the last known ones while they are read again. Empty is not "nobody answers": see `noProvider`. */
  models: AvailableModel[];
  /** The first read has not ended. */
  isLoading: boolean;
  error: string | null;
  /** No question can be answered. Only when the server says so: if the list cannot be read, the person can ask. */
  noProvider: boolean;
  /** Whether a question with no model from the list can search the web; undefined while not known. */
  defaultWebSearch?: boolean;
  refresh: () => Promise<void>;
}

export function useLlmModels(): UseLlmModelsResult {
  const [models, setModels] = useState<AvailableModel[]>([]);
  const [isLoading, setIsLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [noProvider, setNoProvider] = useState(false);
  const [defaultWebSearch, setDefaultWebSearch] = useState<boolean>();
  const request = useRef(0);

  const refresh = useCallback(async () => {
    const current = ++request.current;
    try {
      const answer = await getLlmModels();
      if (current !== request.current) return;
      setModels(answer.models);
      // Absent from a server of the version before, during an update
      setNoProvider(answer.available === false);
      setDefaultWebSearch(answer.defaultWebSearch);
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

  return { models, isLoading, error, noProvider, defaultWebSearch, refresh };
}
