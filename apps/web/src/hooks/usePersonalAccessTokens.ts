// The signed-in person's personal access tokens over `/api/pat` (issue #153).
// Reads the list on mount; create, revoke and delete refetch it.
import { useCallback, useEffect, useRef, useState } from 'react';

import {
  createPersonalAccessToken,
  deletePersonalAccessToken,
  getPersonalAccessTokens,
  revokePersonalAccessToken,
} from '../services/pat';
import type { CreatePatBody, CreatePatResponse, PersonalAccessToken } from '../types/pat';

export interface UsePersonalAccessTokens {
  /** null until the first load succeeds. */
  tokens: PersonalAccessToken[] | null;
  isLoading: boolean;
  /** The load error, if the list could not be read. */
  error: string | null;
  fetchTokens: () => Promise<void>;
  createToken: (body: CreatePatBody) => Promise<CreatePatResponse>;
  revokeToken: (id: string) => Promise<void>;
  deleteToken: (id: string) => Promise<void>;
}

export function usePersonalAccessTokens(): UsePersonalAccessTokens {
  const [tokens, setTokens] = useState<PersonalAccessToken[] | null>(null);
  const [isLoading, setIsLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const mounted = useRef(true);

  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);

  const fetchTokens = useCallback(async () => {
    setIsLoading(true);
    setError(null);
    try {
      const list = await getPersonalAccessTokens();
      if (mounted.current) setTokens(list);
    } catch {
      if (mounted.current) setError("Couldn't load your access tokens.");
    } finally {
      if (mounted.current) setIsLoading(false);
    }
  }, []);

  const createToken = useCallback(
    async (body: CreatePatBody) => {
      const created = await createPersonalAccessToken(body);
      await fetchTokens();
      return created;
    },
    [fetchTokens],
  );

  const revokeToken = useCallback(
    async (id: string) => {
      await revokePersonalAccessToken(id);
      await fetchTokens();
    },
    [fetchTokens],
  );

  const deleteToken = useCallback(
    async (id: string) => {
      await deletePersonalAccessToken(id);
      if (mounted.current) setTokens((prev) => prev?.filter((t) => t.id !== id) ?? prev);
    },
    [],
  );

  useEffect(() => {
    void fetchTokens();
  }, [fetchTokens]);

  return { tokens, isLoading, error, fetchTokens, createToken, revokeToken, deleteToken };
}
