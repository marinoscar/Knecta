import {
  createContext,
  useContext,
  useEffect,
  useState,
  useCallback,
  useRef,
  ReactNode,
} from 'react';
import { useNavigate, useLocation } from 'react-router-dom';
import { api, ApiError } from '../services/api';
import { isTemporaryFailure } from '../services/http';
import { AuthProvider as AuthProviderType } from '../types';
import type { AuthProvidersResponse, PasswordAwareUser } from '../types/password-auth';
import { loginWithPassword } from '../services/passwordAuth';
import { clearWizardDraft } from '../components/semantic-models/wizard/wizardDraft';
import { AUTH_RETURN_URL_KEY, peekReturnPath, safeReturnPath } from '../utils/returnUrl';

/** The outcome of a password sign-in that the server accepted. */
export interface PasswordSignInResult {
  passwordChangeRequired: boolean;
}

interface AuthContextValue {
  user: PasswordAwareUser | null;
  isLoading: boolean;
  isAuthenticated: boolean;
  providers: AuthProviderType[];
  /** Email and password sign-in is on (Administration → Authentication, #477). */
  passwordEnabled: boolean;
  /** `GET /api/auth/providers` has answered (or failed). */
  providersLoaded: boolean;
  /**
   * Why the session could not be checked when the app opened: Knecta did not
   * answer. The person may still be signed in, so this is not "signed out".
   */
  sessionError?: string | null;
  /** Check the session again after `sessionError`. */
  retrySession?: () => Promise<void>;
  /** The signed-in user must choose a new password before anything else. */
  passwordChangeRequired: boolean;
  login: (provider: string) => void;
  /**
   * Sign in with email and password. Stores the access token as the OAuth
   * callback does (the server sets the refresh cookie) and loads the user.
   * Throws the `ApiError` of a refused sign-in (401, 423, 429).
   */
  loginWithPassword: (email: string, password: string) => Promise<PasswordSignInResult>;
  /** Sign out and go to `redirectTo` (default `/login`). */
  logout: (redirectTo?: string) => Promise<void>;
  refreshUser: () => Promise<void>;
  /** Re-read `GET /api/auth/providers`, e.g. after password sign-in is switched (#477). */
  refreshProviders: () => Promise<void>;
}

export const AuthContext = createContext<AuthContextValue | null>(null);

interface AuthProviderProps {
  children: ReactNode;
}

export function AuthProvider({ children }: AuthProviderProps) {
  const [user, setUser] = useState<PasswordAwareUser | null>(null);
  const [isLoading, setIsLoading] = useState(true);
  const [providers, setProviders] = useState<AuthProviderType[]>([]);
  const [passwordEnabled, setPasswordEnabled] = useState(false);
  const [providersLoaded, setProvidersLoaded] = useState(false);
  const [sessionError, setSessionError] = useState<string | null>(null);
  const navigate = useNavigate();
  const location = useLocation();
  const initRef = useRef(false);

  // What a person wrote in a wizard goes with them: signed out, session ended, or somebody else signed in
  const userId = user?.id;
  useEffect(() => (userId ? clearWizardDraft : undefined), [userId]);

  const fetchProviders = useCallback(async () => {
    try {
      const response = await api.get<AuthProvidersResponse>('/auth/providers', {
        skipAuth: true,
      });
      setProviders((response.providers ?? []) as AuthProviderType[]);
      setPasswordEnabled(response.password?.enabled === true);
    } catch (error) {
      console.error('Failed to load auth providers:', error);
    } finally {
      setProvidersLoaded(true);
    }
  }, []);

  // Fetch auth providers on mount
  useEffect(() => {
    void fetchProviders();
  }, [fetchProviders]);

  const fetchUser = useCallback(async () => {
    try {
      const userData = await api.get<PasswordAwareUser>('/auth/me');
      setUser(userData);
      setSessionError(null);
    } catch (error) {
      if (error instanceof ApiError && error.status === 401) {
        setUser(null);
        api.setAccessToken(null);
      }
      throw error;
    }
  }, []);

  const restoreSession = useCallback(async () => {
    setIsLoading(true);
    setSessionError(null);
    try {
      // Try to refresh token (uses httpOnly cookie)
      const refreshed = await api.refreshToken();
      if (refreshed) {
        await fetchUser();
      }
    } catch (error) {
      console.error('Auth initialization failed:', error);
      if (isTemporaryFailure(error)) setSessionError((error as ApiError).message);
    } finally {
      setIsLoading(false);
    }
  }, [fetchUser]);

  // Check for existing session on mount (runs only once)
  useEffect(() => {
    // Skip if already initialized or on auth callback page
    // (the callback page will set the token from the address)
    if (initRef.current || location.pathname === '/auth/callback') {
      setIsLoading(false);
      return;
    }
    initRef.current = true;
    void restoreSession();
  }, [location.pathname, restoreSession]);

  const login = useCallback((provider: string) => {
    // Store return URL for redirect after login (including query params)
    // (only a same-origin path: `safeReturnPath`). Without router state, keep
    // the path `ProtectedRoute` already stored.
    const fromLocation = location.state?.from;
    const fromState = fromLocation
      ? safeReturnPath(`${fromLocation.pathname}${fromLocation.search || ''}`)
      : null;
    const returnUrl = fromState ?? peekReturnPath() ?? '/';
    sessionStorage.setItem(AUTH_RETURN_URL_KEY, returnUrl);

    // Redirect to OAuth provider
    window.location.href = `/api/auth/${provider}`;
  }, [location.state]);

  const signInWithPassword = useCallback(
    async (email: string, password: string): Promise<PasswordSignInResult> => {
      const result = await loginWithPassword({ email, password });
      // Same as the OAuth callback page: the access token lives in memory.
      api.setAccessToken(result.accessToken);
      try {
        await fetchUser();
      } catch (error) {
        api.setAccessToken(null);
        throw error;
      }
      return { passwordChangeRequired: result.passwordChangeRequired === true };
    },
    [fetchUser],
  );

  const logout = useCallback(async (redirectTo: string = '/login') => {
    try {
      await api.post('/auth/logout');
    } catch (error) {
      console.error('Logout error:', error);
    } finally {
      setUser(null);
      api.setAccessToken(null);
      navigate(redirectTo);
    }
  }, [navigate]);

  const refreshUser = useCallback(async () => {
    await fetchUser();
  }, [fetchUser]);

  const value: AuthContextValue = {
    user,
    isLoading,
    isAuthenticated: !!user,
    providers,
    passwordEnabled,
    providersLoaded,
    sessionError,
    retrySession: restoreSession,
    passwordChangeRequired: user?.passwordChangeRequired === true,
    login,
    loginWithPassword: signInWithPassword,
    logout,
    refreshUser,
    refreshProviders: fetchProviders,
  };

  return (
    <AuthContext.Provider value={value}>
      {children}
    </AuthContext.Provider>
  );
}

export function useAuth(): AuthContextValue {
  const context = useContext(AuthContext);
  if (!context) {
    throw new Error('useAuth must be used within an AuthProvider');
  }
  return context;
}
