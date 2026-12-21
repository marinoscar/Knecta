// The sign-in methods this deployment offers (epic #381), from the public
// `GET /api/auth/providers`. Screens that only make sense with password
// sign-in on hide themselves while `methods.password` is false; while the
// methods load, or when they cannot be read, password is treated as off.
import { useCallback, useEffect, useState } from 'react';

import { getSignInMethods } from '../services/accountSecurity';
import type { SignInMethods } from '../types/account-security';

export interface UseSignInMethods {
  methods: SignInMethods;
  isLoading: boolean;
  error: string | null;
  reload: () => Promise<void>;
}

const NONE: SignInMethods = { password: false, sso: [] };

export function useSignInMethods(): UseSignInMethods {
  const [methods, setMethods] = useState<SignInMethods>(NONE);
  const [isLoading, setIsLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const reload = useCallback(async () => {
    setIsLoading(true);
    setError(null);
    try {
      setMethods(await getSignInMethods());
    } catch {
      setError("Couldn't load the sign-in methods.");
      setMethods(NONE);
    } finally {
      setIsLoading(false);
    }
  }, []);

  useEffect(() => {
    void reload();
  }, [reload]);

  return { methods, isLoading, error, reload };
}
