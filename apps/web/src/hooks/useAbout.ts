import { useCallback, useEffect, useState } from 'react';
import { ApiError, getAbout } from '../services/api';
import type { AboutInfo } from '../types';

export interface UseAboutReturn {
  about: AboutInfo | null;
  isLoading: boolean;
  error: string | null;
  refresh: () => Promise<void>;
}

/** GET /api/admin/about: the deployed commit, the API process and the database. */
export function useAbout(): UseAboutReturn {
  const [about, setAbout] = useState<AboutInfo | null>(null);
  const [isLoading, setIsLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const refresh = useCallback(async () => {
    setIsLoading(true);
    setError(null);
    try {
      setAbout(await getAbout());
    } catch (err) {
      if (err instanceof ApiError && err.status === 403) {
        setError("You don't have permission to see this deployment's details.");
      } else {
        setError("Couldn't load this deployment's details.");
      }
    } finally {
      setIsLoading(false);
    }
  }, []);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  return { about, isLoading, error, refresh };
}
