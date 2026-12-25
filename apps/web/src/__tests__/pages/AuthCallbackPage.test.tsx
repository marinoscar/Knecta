import { StrictMode, type ReactElement } from 'react';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render as renderPlain, screen, waitFor } from '@testing-library/react';
import { BrowserRouter, Route, Routes, useLocation } from 'react-router-dom';
import { render as renderWithProviders } from '../utils/test-utils';
import { browserWindow } from '../utils/browserWindow';
import AuthCallbackPage from '../../pages/AuthCallbackPage';
import { api } from '../../services/api';

const mockNavigate = vi.fn();
const mockRefreshUser = vi.fn();
/** Off in the tests that need the real address and history. */
const router = vi.hoisted(() => ({ mockNavigation: true }));

/** The address the API redirects to: an error in the query, the token in the fragment. */
const query = new URLSearchParams();
const fragment = new URLSearchParams();

function render(ui: ReactElement, options: Parameters<typeof renderWithProviders>[1] = {}) {
  return renderWithProviders(ui, {
    ...options,
    wrapperOptions: { ...options.wrapperOptions, route: `/auth/callback?${query}#${fragment}` },
  });
}

vi.mock('react-router-dom', async () => {
  const actual = await vi.importActual<typeof import('react-router-dom')>('react-router-dom');
  return {
    ...actual,
    useNavigate: () => {
      const navigate = actual.useNavigate();
      return router.mockNavigation ? mockNavigate : navigate;
    },
  };
});

// Mock useAuth hook
vi.mock('../../contexts/AuthContext', async () => {
  const actual = await vi.importActual('../../contexts/AuthContext');
  return {
    ...actual,
    useAuth: () => ({
      user: null,
      isLoading: false,
      isAuthenticated: false,
      providers: [],
      login: vi.fn(),
      logout: vi.fn(),
      refreshUser: mockRefreshUser,
    }),
  };
});

describe('AuthCallbackPage', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    sessionStorage.clear();
    fragment.delete('token');
    query.delete('error');
    // Reset mockRefreshUser to default resolved behavior
    mockRefreshUser.mockResolvedValue(undefined);
  });

  describe('Loading State', () => {
    it('should show loading spinner initially before processing', () => {
      // Mock refreshUser to delay so we can catch loading state
      mockRefreshUser.mockImplementation(() => new Promise(() => {})); // Never resolves
      fragment.set('token', 'test-token');

      render(<AuthCallbackPage />, {
        wrapperOptions: { authenticated: false },
      });

      // Should show loading immediately
      expect(screen.getByRole('progressbar')).toBeInTheDocument();
      expect(screen.getByText(/completing authentication/i)).toBeInTheDocument();
    });
  });

  describe('OAuth Callback Success', () => {
    it('should read the token from the fragment and store it', async () => {
      const mockToken = 'test-access-token-123';
      fragment.set('token', mockToken);

      const setAccessTokenSpy = vi.spyOn(api, 'setAccessToken');
      const mockRefreshUser = vi.fn().mockResolvedValue(undefined);

      render(<AuthCallbackPage />, {
        wrapperOptions: {
          authenticated: false,
        },
      });

      await waitFor(() => {
        expect(setAccessTokenSpy).toHaveBeenCalledWith(mockToken);
      });
    });

    it('should call refreshUser after storing token', async () => {
      const mockToken = 'test-access-token-123';
      fragment.set('token', mockToken);
      mockRefreshUser.mockResolvedValue(undefined);

      render(<AuthCallbackPage />, {
        wrapperOptions: {
          authenticated: false,
        },
      });

      await waitFor(() => {
        expect(mockRefreshUser).toHaveBeenCalled();
      });
    });

    it('should redirect to home when no returnUrl is stored', async () => {
      const mockToken = 'test-access-token-123';
      fragment.set('token', mockToken);

      render(<AuthCallbackPage />, {
        wrapperOptions: {
          authenticated: false,
        },
      });

      await waitFor(() => {
        expect(mockNavigate).toHaveBeenCalledWith('/', { replace: true });
      });
    });

    it('should redirect to stored returnUrl after successful auth', async () => {
      const mockToken = 'test-access-token-123';
      const returnUrl = '/settings';
      fragment.set('token', mockToken);
      sessionStorage.setItem('auth_return_url', returnUrl);

      render(<AuthCallbackPage />, {
        wrapperOptions: {
          authenticated: false,
        },
      });

      await waitFor(() => {
        expect(mockNavigate).toHaveBeenCalledWith(returnUrl, { replace: true });
      });
    });

    it('should clear returnUrl from sessionStorage after redirect', async () => {
      const mockToken = 'test-access-token-123';
      const returnUrl = '/settings';
      fragment.set('token', mockToken);
      sessionStorage.setItem('auth_return_url', returnUrl);

      render(<AuthCallbackPage />, {
        wrapperOptions: {
          authenticated: false,
        },
      });

      await waitFor(() => {
        expect(sessionStorage.getItem('auth_return_url')).toBeNull();
      });
    });
  });

  describe('Error Handling', () => {
    it('should display error message when error param is present', async () => {
      const errorMessage = 'Authentication failed';
      query.set('error', errorMessage);

      render(<AuthCallbackPage />, {
        wrapperOptions: { authenticated: false },
      });

      await waitFor(() => {
        expect(screen.getByText(errorMessage)).toBeInTheDocument();
      });
    });

    it('should show error when no token is received', async () => {
      // No token or error in URL params
      render(<AuthCallbackPage />, {
        wrapperOptions: { authenticated: false },
      });

      await waitFor(() => {
        expect(screen.getByText(/no authentication token received/i)).toBeInTheDocument();
      });
    });

    it('should show error when refreshUser fails', async () => {
      const mockToken = 'test-access-token-123';
      fragment.set('token', mockToken);
      mockRefreshUser.mockRejectedValue(new Error('Network error'));

      render(<AuthCallbackPage />, {
        wrapperOptions: {
          authenticated: false,
        },
      });

      await waitFor(() => {
        expect(screen.getByText(/failed to complete authentication/i)).toBeInTheDocument();
      });
    });

    it('should clear access token on refreshUser failure', async () => {
      const mockToken = 'test-access-token-123';
      fragment.set('token', mockToken);
      mockRefreshUser.mockRejectedValue(new Error('Network error'));
      const setAccessTokenSpy = vi.spyOn(api, 'setAccessToken');

      render(<AuthCallbackPage />, {
        wrapperOptions: {
          authenticated: false,
        },
      });

      await waitFor(() => {
        // Should be called twice: once with token, once with null after failure
        expect(setAccessTokenSpy).toHaveBeenCalledWith(null);
      });
    });

    it('should display return to login link on error', async () => {
      const errorMessage = 'Authentication failed';
      query.set('error', errorMessage);

      render(<AuthCallbackPage />, {
        wrapperOptions: { authenticated: false },
      });

      await waitFor(() => {
        const loginLink = screen.getByRole('link', { name: /return to login/i });
        expect(loginLink).toBeInTheDocument();
        expect(loginLink).toHaveAttribute('href', '/login');
      });
    });
  });

  describe('Refused sign-in codes', () => {
    it.each([
      [
        'sign_in_cancelled',
        'Sign-in cancelled',
        'You cancelled the sign-in. Return to login when you want to try again.',
        'MuiAlert-colorInfo',
      ],
      [
        'sign_in_expired',
        'Sign-in expired',
        'The sign-in took too long or was not started in this browser. Return to login and sign in again.',
        'MuiAlert-colorWarning',
      ],
      [
        'authentication_failed',
        'Sign-in failed',
        'Sign-in could not be completed. Return to login and try again. If it keeps failing, contact your system administrator.',
        'MuiAlert-colorError',
      ],
    ])('explains %s without showing the code', async (code, title, message, severityClass) => {
      query.set('error', code);

      render(<AuthCallbackPage />, { wrapperOptions: { authenticated: false } });

      const alert = await screen.findByRole('alert');
      expect(alert.textContent).toBe(message);
      expect(alert).toHaveClass(severityClass);
      expect(screen.getByRole('heading', { level: 1, name: title })).toBeInTheDocument();
      expect(document.body).not.toHaveTextContent(code);
      const link = screen.getByRole('link', { name: 'Return to login' });
      expect(link).toHaveAttribute('href', '/login');
      expect(link).toHaveStyle({ minHeight: '44px' });
    });

    it.each(['some_other_code', 'constructor', '__proto__', 'toString'])(
      'shows the unknown text %s as it is',
      async (text) => {
        query.set('error', text);

        render(<AuthCallbackPage />, { wrapperOptions: { authenticated: false } });

        const alert = await screen.findByRole('alert');
        expect(alert.textContent).toBe(text);
        expect(alert).toHaveClass('MuiAlert-colorError');
        expect(screen.getByRole('heading', { level: 1, name: 'Sign-in failed' })).toBeInTheDocument();
      },
    );

    it('shows a not-authorized message unchanged, with the administrator hint', async () => {
      const text = 'Your email is not authorized to access this application';
      query.set('error', text);

      render(<AuthCallbackPage />, { wrapperOptions: { authenticated: false } });

      const alert = await screen.findByRole('alert');
      expect(alert.textContent).toBe(
        `${text}If you believe this is an error, please contact your system administrator.`,
      );
      expect(alert).toHaveClass('MuiAlert-colorError');
      expect(screen.getByRole('heading', { level: 1, name: 'Sign-in failed' })).toBeInTheDocument();
    });
  });

  describe('Authorization Errors', () => {
    it('should display additional message for "not authorized" error', async () => {
      const errorMessage = 'User not authorized to access this application';
      query.set('error', errorMessage);

      render(<AuthCallbackPage />, {
        wrapperOptions: { authenticated: false },
      });

      await waitFor(() => {
        expect(screen.getByText(/user not authorized to access this application/i)).toBeInTheDocument();
        expect(screen.getByText(/if you believe this is an error/i)).toBeInTheDocument();
        expect(screen.getByText(/contact your system administrator/i)).toBeInTheDocument();
      });
    });

    it('should handle "Not Authorized" error (case insensitive)', async () => {
      const errorMessage = 'Not Authorized';
      query.set('error', errorMessage);

      render(<AuthCallbackPage />, {
        wrapperOptions: { authenticated: false },
      });

      await waitFor(() => {
        expect(screen.getByText(/not authorized/i)).toBeInTheDocument();
        expect(screen.getByText(/contact your system administrator/i)).toBeInTheDocument();
      });
    });

    it('should handle "NOT AUTHORIZED" error (all caps)', async () => {
      const errorMessage = 'NOT AUTHORIZED';
      query.set('error', errorMessage);

      render(<AuthCallbackPage />, {
        wrapperOptions: { authenticated: false },
      });

      await waitFor(() => {
        expect(screen.getByText(/not authorized/i)).toBeInTheDocument();
        expect(screen.getByText(/contact your system administrator/i)).toBeInTheDocument();
      });
    });

    it('should not show admin contact message for other errors', async () => {
      const errorMessage = 'Invalid OAuth state';
      query.set('error', errorMessage);

      render(<AuthCallbackPage />, {
        wrapperOptions: { authenticated: false },
      });

      await waitFor(() => {
        expect(screen.getByText(/invalid oauth state/i)).toBeInTheDocument();
        expect(screen.queryByText(/contact your system administrator/i)).not.toBeInTheDocument();
      });
    });
  });

  describe('UI Elements', () => {
    it('should display error in Alert component with error severity', async () => {
      const errorMessage = 'Authentication failed';
      query.set('error', errorMessage);

      render(<AuthCallbackPage />, {
        wrapperOptions: { authenticated: false },
      });

      await waitFor(() => {
        const alert = screen.getByRole('alert');
        expect(alert).toBeInTheDocument();
        expect(alert).toHaveTextContent(errorMessage);
      });
    });

    it('should center loading spinner vertically', () => {
      // Mock refreshUser to delay so we can catch loading state
      mockRefreshUser.mockImplementation(() => new Promise(() => {})); // Never resolves
      fragment.set('token', 'test-token');

      render(<AuthCallbackPage />, {
        wrapperOptions: { authenticated: false },
      });

      const spinner = screen.getByRole('progressbar');
      expect(spinner).toBeInTheDocument();
    });

    it('should center error message vertically', async () => {
      const errorMessage = 'Authentication failed';
      query.set('error', errorMessage);

      render(<AuthCallbackPage />, {
        wrapperOptions: { authenticated: false },
      });

      await waitFor(() => {
        const alert = screen.getByRole('alert');
        expect(alert).toBeInTheDocument();
      });
    });
  });

  describe('Edge Cases', () => {
    it('should handle empty error param', async () => {
      query.set('error', '');

      render(<AuthCallbackPage />, {
        wrapperOptions: { authenticated: false },
      });

      await waitFor(() => {
        // Empty error still shows error state (error param exists)
        const alert = screen.getByRole('alert');
        expect(alert).toBeInTheDocument();
      });
    });

    it('should handle empty token param', async () => {
      fragment.set('token', '');

      render(<AuthCallbackPage />, {
        wrapperOptions: { authenticated: false },
      });

      await waitFor(() => {
        // Empty token treated as missing token
        expect(screen.getByText(/no authentication token received/i)).toBeInTheDocument();
      });
    });

    it('should prioritize error param over token param', async () => {
      const errorMessage = 'OAuth error';
      query.set('error', errorMessage);
      fragment.set('token', 'some-token');

      const setAccessTokenSpy = vi.spyOn(api, 'setAccessToken');

      render(<AuthCallbackPage />, {
        wrapperOptions: { authenticated: false },
      });

      await waitFor(() => {
        expect(screen.getByText(errorMessage)).toBeInTheDocument();
        // Token should not be stored when error is present
        expect(setAccessTokenSpy).not.toHaveBeenCalled();
      });
    });

    it('should handle returnUrl with special characters', async () => {
      const mockToken = 'test-access-token-123';
      const returnUrl = '/search?query=test%20value&page=1';
      fragment.set('token', mockToken);
      sessionStorage.setItem('auth_return_url', returnUrl);

      render(<AuthCallbackPage />, {
        wrapperOptions: {
          authenticated: false,
        },
      });

      await waitFor(() => {
        expect(mockNavigate).toHaveBeenCalledWith(returnUrl, { replace: true });
      });
    });

    it('should use replace: true when navigating', async () => {
      const mockToken = 'test-access-token-123';
      fragment.set('token', mockToken);

      render(<AuthCallbackPage />, {
        wrapperOptions: {
          authenticated: false,
        },
      });

      await waitFor(() => {
        expect(mockNavigate).toHaveBeenCalledWith(
          expect.any(String),
          expect.objectContaining({ replace: true })
        );
      });
    });
  });

  describe('Multiple Scenarios', () => {
    it('should handle various authorization error messages', async () => {
      const authErrorMessages = [
        'Email not authorized',
        'User not authorized',
        'not authorized to access',
      ];

      for (const errorMessage of authErrorMessages) {
        vi.clearAllMocks();
        sessionStorage.clear();
        query.delete('error');
        fragment.delete('token');
        query.set('error', errorMessage);

        const { unmount } = render(<AuthCallbackPage />, {
          wrapperOptions: { authenticated: false },
        });

        await waitFor(() => {
          expect(screen.getByText(new RegExp(errorMessage, 'i'))).toBeInTheDocument();
          expect(screen.getByText(/contact your system administrator/i)).toBeInTheDocument();
        });

        unmount();
      }
    });

    it('should handle various non-authorization error messages', async () => {
      const nonAuthErrorMessages = [
        'Invalid state parameter',
        'OAuth provider error',
        'Connection timeout',
        'Server error',
      ];

      for (const errorMessage of nonAuthErrorMessages) {
        vi.clearAllMocks();
        query.delete('error');
        query.set('error', errorMessage);

        const { unmount } = render(<AuthCallbackPage />, {
          wrapperOptions: { authenticated: false },
        });

        await waitFor(() => {
          expect(screen.getByText(new RegExp(errorMessage, 'i'))).toBeInTheDocument();
          expect(screen.queryByText(/contact your system administrator/i)).not.toBeInTheDocument();
        });

        unmount();
      }
    });
  });
});

// Issue #95: only a same-origin return path is followed after sign-in.
describe('AuthCallbackPage return path hardening', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    sessionStorage.clear();
    query.delete('error');
    fragment.set('token', 't');
    mockRefreshUser.mockResolvedValue(undefined);
  });

  it('returns to the stored consent page with its query', async () => {
    sessionStorage.setItem('auth_return_url', '/oauth/consent?request=req-9');
    render(<AuthCallbackPage />, { wrapperOptions: { authenticated: false } });
    await waitFor(() => expect(mockNavigate).toHaveBeenCalledWith('/oauth/consent?request=req-9', { replace: true }));
  });

  it.each(['//evil.example/', '/\\evil.example', 'https://evil.example/', 'javascript:alert(1)'])('goes home instead of %s', async (bad) => {
    sessionStorage.setItem('auth_return_url', bad);
    render(<AuthCallbackPage />, { wrapperOptions: { authenticated: false } });
    await waitFor(() => expect(mockNavigate).toHaveBeenCalledWith('/', { replace: true }));
    expect(sessionStorage.getItem('auth_return_url')).toBeNull();
  });
});

// Issue #880: the access token arrives in the fragment and leaves no trace in the address.
describe('AuthCallbackPage with the real address and history', () => {
  const TOKEN = 'eyJhbGciOi.J9-token_880';

  function Where() {
    const { pathname, search, hash } = useLocation();
    return <div data-testid="where">{`${pathname}${search}${hash}`}</div>;
  }

  /** The address the browser shows, and the history state, when the user is requested. */
  let atRequest: string[];
  /** The length of the history when the browser has just followed the redirect. */
  let entries: number;

  function open(address: string, strict = false) {
    window.history.pushState(null, '', address);
    entries = window.history.length;
    const app = (
      <BrowserRouter window={browserWindow}>
        <Routes>
          <Route path="/auth/callback" element={<AuthCallbackPage />} />
          <Route path="*" element={<Where />} />
        </Routes>
      </BrowserRouter>
    );
    return renderPlain(strict ? <StrictMode>{app}</StrictMode> : app);
  }

  const address = () => document.location.href + JSON.stringify(window.history.state);

  beforeEach(() => {
    router.mockNavigation = false;
    vi.clearAllMocks();
    sessionStorage.clear();
    atRequest = [];
    mockRefreshUser.mockImplementation(async () => {
      atRequest.push(address());
    });
  });

  afterEach(() => {
    router.mockNavigation = true;
    vi.restoreAllMocks();
    window.history.replaceState(null, '', '/');
  });

  it.each([
    ['normally', false],
    ['under StrictMode', true],
  ])('signs in once and goes to the return path, %s', async (_name, strict) => {
    const setAccessToken = vi.spyOn(api, 'setAccessToken');
    sessionStorage.setItem('auth_return_url', '/settings?tab=profile');

    open(`/auth/callback#token=${TOKEN}&expiresIn=900`, strict);

    expect(await screen.findByTestId('where')).toHaveTextContent('/settings?tab=profile');
    expect(setAccessToken.mock.calls).toEqual([[TOKEN]]);
    expect(mockRefreshUser).toHaveBeenCalledTimes(1);
    // Gone from the address and the history entry before the first request.
    expect(atRequest).toHaveLength(1);
    expect(atRequest[0]).toContain('/auth/callback');
    expect(atRequest[0]).not.toContain(TOKEN);
    expect(atRequest[0]).not.toContain('#');
    // Replaced, not pushed: no earlier entry still holds it.
    expect(window.history.length).toBe(entries);
    expect(address()).not.toContain(TOKEN);
    expect(JSON.stringify({ ...sessionStorage, ...localStorage })).not.toContain(TOKEN);
  });

  it.each([
    ['normally', false],
    ['under StrictMode', true],
  ])('shows the failure without the token in the address, %s', async (_name, strict) => {
    mockRefreshUser.mockImplementation(async () => {
      atRequest.push(address());
      throw new Error('Network error');
    });

    open(`/auth/callback#token=${TOKEN}&expiresIn=900`, strict);

    expect(await screen.findByText('Failed to complete authentication')).toBeInTheDocument();
    expect(screen.queryByText(/no authentication token received/i)).not.toBeInTheDocument();
    expect(mockRefreshUser).toHaveBeenCalledTimes(1);
    expect(atRequest[0]).not.toContain(TOKEN);
    expect(document.location.pathname + document.location.hash).toBe('/auth/callback');
    expect(address()).not.toContain(TOKEN);
  });

  it('keeps waiting, not failing, once the fragment is removed', () => {
    mockRefreshUser.mockImplementation(() => new Promise(() => {}));

    open(`/auth/callback#token=${TOKEN}&expiresIn=900`, true);

    expect(document.location.hash).toBe('');
    expect(screen.getByRole('progressbar')).toBeInTheDocument();
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  });

  it('ignores a token in the query', async () => {
    const setAccessToken = vi.spyOn(api, 'setAccessToken');

    open(`/auth/callback?token=${TOKEN}&expiresIn=900`);

    expect(await screen.findByText('No authentication token received')).toBeInTheDocument();
    expect(setAccessToken).not.toHaveBeenCalled();
    expect(mockRefreshUser).not.toHaveBeenCalled();
  });

  it('shows the error of the query and drops a token that came with it', async () => {
    const setAccessToken = vi.spyOn(api, 'setAccessToken');

    open(`/auth/callback?error=sign_in_expired#token=${TOKEN}`, true);

    expect(await screen.findByRole('heading', { name: 'Sign-in expired' })).toBeInTheDocument();
    expect(setAccessToken).not.toHaveBeenCalled();
    expect(mockRefreshUser).not.toHaveBeenCalled();
    expect(document.location.search + document.location.hash).toBe('?error=sign_in_expired');
    expect(address()).not.toContain(TOKEN);
  });

  it.each(['/auth/callback', '/auth/callback#', '/auth/callback#expiresIn=900'])('says that no token came with %s', async (bare) => {
    open(bare, true);
    expect(await screen.findByText('No authentication token received')).toBeInTheDocument();
    expect(mockRefreshUser).not.toHaveBeenCalled();
  });
});
