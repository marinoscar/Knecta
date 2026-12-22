import { ReactElement, ReactNode } from 'react';
import { render, RenderOptions, RenderResult } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { CssBaseline } from '@mui/material';
import { vi } from 'vitest';

// Import AuthContext, ThemeContextProvider, and NotificationContext
import { AuthContext } from '../../contexts/AuthContext';
import { ThemeContextProvider } from '../../contexts/ThemeContext';
import { NotificationContext } from '../../contexts/NotificationContext';
import type { AuthProvider as AuthProviderType } from '../../types';
import { ConfirmProvider } from '../../ui';

interface WrapperOptions {
  route?: string;
  theme?: 'light' | 'dark';
  authenticated?: boolean;
  user?: MockUser | null;
  isLoading?: boolean;
  providers?: AuthProviderType[];
  /** Email and password sign-in switched on (epic #381). */
  passwordEnabled?: boolean;
  providersLoaded?: boolean;
  /** Overrides of the mocked auth functions (login with a password, logout, refreshUser). */
  authOverrides?: Partial<MockAuthFunctions>;
}

export interface MockAuthFunctions {
  login: (provider: string) => void;
  loginWithPassword: (email: string, password: string) => Promise<{ passwordChangeRequired: boolean }>;
  logout: (redirectTo?: string) => Promise<void>;
  refreshUser: () => Promise<void>;
  refreshProviders: () => Promise<void>;
}

export interface MockUser {
  id: string;
  email: string;
  displayName: string | null;
  profileImageUrl: string | null;
  roles: { name: string }[];
  permissions: string[];
  isActive: boolean;
  createdAt: string;
  passwordChangeRequired?: boolean;
  isSuperAdmin?: boolean;
}

export const mockUser: MockUser = {
  id: 'test-user-id',
  email: 'test@example.com',
  displayName: 'Test User',
  profileImageUrl: null,
  roles: [{ name: 'viewer' }],
  permissions: ['user_settings:read', 'user_settings:write'],
  isActive: true,
  createdAt: new Date().toISOString(),
};

export const mockAdminUser: MockUser = {
  id: 'admin-user-id',
  email: 'admin@example.com',
  displayName: 'Admin User',
  profileImageUrl: null,
  roles: [{ name: 'admin' }],
  permissions: [
    'user_settings:read',
    'user_settings:write',
    'system_settings:read',
    'system_settings:write',
    'users:read',
    'users:write',
    'rbac:manage',
  ],
  isActive: true,
  createdAt: new Date().toISOString(),
};

// Default mock providers
const defaultMockProviders: AuthProviderType[] = [
  { name: 'google', authUrl: '/api/auth/google' },
];

// Mock Auth Provider for testing
interface MockAuthProviderProps {
  children: ReactNode;
  authenticated?: boolean;
  user?: MockUser | null;
  isLoading?: boolean;
  providers?: AuthProviderType[];
  passwordEnabled?: boolean;
  providersLoaded?: boolean;
  authOverrides?: Partial<MockAuthFunctions>;
}

function MockAuthProvider({
  children,
  authenticated = true,
  user = mockUser,
  isLoading = false,
  providers = defaultMockProviders,
  passwordEnabled = false,
  providersLoaded = true,
  authOverrides = {},
}: MockAuthProviderProps) {
  const currentUser = authenticated ? user : null;
  const contextValue = {
    user: currentUser,
    isLoading,
    isAuthenticated: authenticated,
    providers,
    passwordEnabled,
    providersLoaded,
    passwordChangeRequired: currentUser?.passwordChangeRequired === true,
    login: vi.fn(),
    loginWithPassword: vi.fn().mockResolvedValue({ passwordChangeRequired: false }),
    logout: vi.fn().mockResolvedValue(undefined),
    refreshUser: vi.fn().mockResolvedValue(undefined),
    refreshProviders: vi.fn().mockResolvedValue(undefined),
    ...authOverrides,
  };

  return (
    <AuthContext.Provider value={contextValue}>
      <NotificationContext.Provider value={{
        notify: vi.fn().mockResolvedValue(undefined),
        browserPermission: 'default' as const,
        requestBrowserPermission: vi.fn().mockResolvedValue(true),
        isSupported: true,
      }}>
        {children}
      </NotificationContext.Provider>
    </AuthContext.Provider>
  );
}

function createWrapper(options: WrapperOptions = {}) {
  const {
    route = '/',
    authenticated = true,
    user = mockUser,
    isLoading = false,
    providers = defaultMockProviders,
    passwordEnabled = false,
    providersLoaded = true,
    authOverrides,
  } = options;

  return function Wrapper({ children }: { children: ReactNode }) {
    return (
      <MemoryRouter initialEntries={[route]}>
        <ThemeContextProvider>
          <CssBaseline />
          <MockAuthProvider
            authenticated={authenticated}
            user={user}
            isLoading={isLoading}
            providers={providers}
            passwordEnabled={passwordEnabled}
            providersLoaded={providersLoaded}
            authOverrides={authOverrides}
          >
            <ConfirmProvider>{children}</ConfirmProvider>
          </MockAuthProvider>
        </ThemeContextProvider>
      </MemoryRouter>
    );
  };
}

interface CustomRenderOptions extends Omit<RenderOptions, 'wrapper'> {
  wrapperOptions?: WrapperOptions;
}

export function renderWithProviders(
  ui: ReactElement,
  options: CustomRenderOptions = {},
): RenderResult {
  const { wrapperOptions, ...renderOptions } = options;

  return render(ui, {
    wrapper: createWrapper(wrapperOptions),
    ...renderOptions,
  });
}

// Re-export everything from testing library
export * from '@testing-library/react';
export { renderWithProviders as render };
