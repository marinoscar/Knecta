// The settings and administration routes of the real route table (App.tsx):
// every hub and card page is routed, the admin pages are guarded by their
// cards, and the old addresses redirect to the new pages.
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen } from '@testing-library/react';
import { MemoryRouter, useLocation } from 'react-router-dom';
import type { ReactNode } from 'react';
import { mockUser, mockAdminUser, type MockUser } from './utils/test-utils';

const auth = vi.hoisted(() => ({ user: null as unknown }));

vi.mock('../contexts/AuthContext', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../contexts/AuthContext')>();
  return {
    ...actual,
    AuthProvider: ({ children }: { children: ReactNode }) => (
      <actual.AuthContext.Provider
        value={{
          user: auth.user as never,
          isLoading: false,
          isAuthenticated: auth.user !== null,
          providers: [],
          login: vi.fn(),
          logout: vi.fn(),
          refreshUser: vi.fn(),
        } as never}
      >
        {children}
      </actual.AuthContext.Provider>
    ),
  };
});

vi.mock('../contexts/NotificationContext', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../contexts/NotificationContext')>();
  return { ...actual, NotificationProvider: ({ children }: { children: ReactNode }) => <>{children}</> };
});

// Each page is a stub that names itself and the path it rendered at.
function stub(name: string) {
  return {
    default: function Stub() {
      const { pathname, search } = useLocation();
      return <div data-testid="page" data-search={search}>{`${name} ${pathname}`}</div>;
    },
  };
}
vi.mock('../pages/HomePage', () => stub('home'));
vi.mock('../pages/settings/ProfileSettingsPage', () => stub('profile'));
vi.mock('../pages/settings/AppearanceSettingsPage', () => stub('appearance'));
vi.mock('../pages/settings/AiModelSettingsPage', () => stub('ai-model'));
vi.mock('../pages/settings/AiUsageSettingsPage', () => stub('my-ai-usage'));
vi.mock('../pages/settings/ConnectedAppsPage', () => stub('connected-apps'));
vi.mock('../pages/settings/AccessTokensPage', () => stub('tokens'));
vi.mock('../pages/admin/AiClientsPage', () => stub('ai-clients'));
vi.mock('../pages/oauth/OAuthConsentPage', () => stub('consent'));
vi.mock('../pages/oauth/OAuthErrorPage', () => stub('oauth-error'));
vi.mock('../pages/LoginPage', () => stub('login'));
vi.mock('../pages/admin/AdminSettingsHubPage', () => stub('admin-hub'));
vi.mock('../pages/admin/UsersPage', () => stub('users'));
vi.mock('../pages/admin/GroupsPage', () => stub('groups'));
vi.mock('../pages/admin/AccessReviewPage', () => stub('access-review'));
vi.mock('../pages/admin/AllowlistPage', () => stub('allowlist'));
vi.mock('../pages/admin/LlmProvidersPage', () => stub('llm-providers'));
vi.mock('../pages/admin/AgentConfigPage', () => stub('agents'));
vi.mock('../pages/admin/InterfaceSettingsPage', () => stub('interface'));
vi.mock('../pages/admin/WebSearchSettingsPage', () => stub('web-search'));
vi.mock('../pages/admin/TokenBudgetsPage', () => stub('token-budgets'));
vi.mock('../pages/admin/AiUsagePage', () => stub('ai-usage'));
vi.mock('../pages/admin/AiUsagePersonPage', () => stub('ai-usage-person'));
vi.mock('../pages/admin/ChangeHistoryPage', () => stub('change-history'));
vi.mock('../pages/admin/ApiReferenceSettingsPage', () => stub('api-reference'));
vi.mock('../pages/admin/AnswersPage', () => stub('answers'));
vi.mock('../pages/admin/AnswerPage', () => stub('answer'));
vi.mock('../components/answers/AnswerDetail', () => ({ AnswerDetail: (p: { ontologyId: string; messageId: string; back: { to: string } }) => <div data-testid="page">{`detail ${p.ontologyId} ${p.messageId} ${p.back.to}`}</div> }));

import App from '../App';

const fullAdmin: MockUser = {
  ...mockAdminUser,
  permissions: [...mockAdminUser.permissions, 'allowlist:read', 'llm_providers:read', 'oauth_clients:read', 'data_agent:diagnostics'],
};

async function visit(route: string, user: MockUser) {
  auth.user = user;
  render(
    <MemoryRouter initialEntries={[route]}>
      <App />
    </MemoryRouter>,
  );
}

describe('settings routes', () => {
  beforeEach(() => {
    auth.user = null;
  });

  it.each([
    ['/settings/profile', 'profile'],
    ['/settings/appearance', 'appearance'],
    ['/settings/ai-model', 'ai-model'],
    ['/settings/ai-usage', 'my-ai-usage'],
    ['/settings/connected-apps', 'connected-apps'],
    ['/settings/tokens', 'tokens'],
  ])('routes %s to its card page', async (route, name) => {
    await visit(route, mockUser);
    expect(await screen.findByTestId('page')).toHaveTextContent(`${name} ${route}`);
  });

  it('routes /connections/new to the New connection page, for who may write connections (#895)', async () => {
    await visit('/connections/new', { ...mockUser, permissions: ['connections:read', 'connections:write'] });
    expect(await screen.findByRole('form', { name: 'New connection' })).toBeInTheDocument();
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  });

  it('refuses /connections/new without connections:write', async () => {
    await visit('/connections/new', { ...mockUser, permissions: ['connections:read'] });
    expect(await screen.findByText(/Only an administrator can add connections/)).toBeInTheDocument();
    expect(screen.queryByRole('form', { name: 'New connection' })).not.toBeInTheDocument();
  });

  it('sends the old address of the AI model page to the new one (#1394)', async () => {
    await visit('/settings/ai-provider', mockUser);
    expect(await screen.findByTestId('page')).toHaveTextContent('ai-model /settings/ai-model');
  });

  it('routes /settings to the settings hub', async () => {
    await visit('/settings', mockUser);
    expect(await screen.findByRole('heading', { level: 1, name: 'Settings' })).toBeInTheDocument();
    expect(screen.getByRole('textbox', { name: 'Search settings' })).toBeInTheDocument();
  });

  it('redirects the old /settings#theme anchor to the appearance page', async () => {
    await visit('/settings#theme', mockUser);
    expect(await screen.findByTestId('page')).toHaveTextContent('appearance /settings/appearance');
  });

  it.each([
    ['/admin/settings', 'admin-hub'],
    ['/admin/settings/users', 'users'],
    ['/admin/settings/groups', 'groups'],
    ['/admin/settings/access-review', 'access-review'],
    ['/admin/settings/allowlist', 'allowlist'],
    ['/admin/settings/llm-providers', 'llm-providers'],
    ['/admin/settings/agents', 'agents'],
    ['/admin/settings/ai-clients', 'ai-clients'],
    ['/admin/settings/answers', 'answers'],
    ['/admin/settings/answers/o1/m1', 'answer'],
    ['/admin/settings/interface', 'interface'],
    ['/admin/settings/web-search', 'web-search'],
    ['/admin/settings/token-budgets', 'token-budgets'],
    ['/admin/settings/api-reference', 'api-reference'],
    ['/admin/settings/change-history', 'change-history'],
  ])('routes %s for an admin', async (route, name) => {
    await visit(route, fullAdmin);
    expect(await screen.findByTestId('page')).toHaveTextContent(`${name} ${route}`);
  });

  it('redirects the old /admin/users to the users page', async () => {
    await visit('/admin/users', fullAdmin);
    expect(await screen.findByTestId('page')).toHaveTextContent('users /admin/settings/users');
  });

  it('redirects the old diagnostics address to Answers, with its filters (#976)', async () => {
    await visit('/admin/settings/diagnostics?ontology=o1&outcome=error&page=2', fullAdmin);
    const page = await screen.findByTestId('page');
    expect(page).toHaveTextContent('answers /admin/settings/answers');
    expect(page).toHaveAttribute('data-search', '?ontology=o1&outcome=error&page=2');
  });

  it('guards the answer page in Administration with data_agent:diagnostics (#977)', async () => {
    await visit('/admin/settings/answers/o1/m1', { ...mockUser, permissions: ['ontologies:read', 'ontologies:write'] });
    expect(await screen.findByTestId('page')).toHaveTextContent('home /');
  });

  it('routes the answer page of an ontology for who may manage it, and refuses others (#977)', async () => {
    await visit('/ontologies/o1/answers/m1', { ...mockUser, permissions: ['ontologies:read', 'ontologies:write'] });
    expect(await screen.findByTestId('page')).toHaveTextContent('detail o1 m1 /ontologies/o1?section=review');
  });

  it('refuses the answer page of an ontology without ontologies:write (#977)', async () => {
    await visit('/ontologies/o1/answers/m1', { ...mockUser, permissions: ['ontologies:read', 'data_agent:read'] });
    expect(await screen.findByText('You need permission to manage this ontology.')).toBeInTheDocument();
    expect(screen.queryByTestId('page')).not.toBeInTheDocument();
  });

  it('redirects the old /admin/settings/feature-flags to the web search page', async () => {
    await visit('/admin/settings/feature-flags', fullAdmin);
    expect(await screen.findByTestId('page')).toHaveTextContent('web-search /admin/settings/web-search');
  });

  it('redirects the old /admin/settings/advanced to the administration hub', async () => {
    await visit('/admin/settings/advanced', fullAdmin);
    expect(await screen.findByTestId('page')).toHaveTextContent('admin-hub /admin/settings');
  });

  it('redirects /admin to the administration hub', async () => {
    await visit('/admin', fullAdmin);
    expect(await screen.findByTestId('page')).toHaveTextContent('admin-hub /admin/settings');
  });

  it.each([
    '/admin/settings',
    '/admin/settings/users',
    '/admin/settings/web-search',
    '/admin/settings/token-budgets',
    '/admin/settings/change-history',
    '/admin/settings/feature-flags',
    '/admin/settings/advanced',
    '/admin/users',
  ])(
    'sends a non-admin home from %s',
    async (route) => {
      await visit(route, mockUser);
      expect(await screen.findByTestId('page')).toHaveTextContent('home /');
    },
  );

  it.each(['/admin/settings/groups', '/admin/settings/access-review'])('sends a Contributor home from %s', async (route) => {
    const permissions = ['connections', 'semantic_models', 'ontologies', 'data_agent'].flatMap((area) => [`${area}:read`, `${area}:write`, `${area}:delete`]);
    await visit(route, { ...mockUser, roles: [{ name: 'contributor' }], permissions: [...permissions, 'data_agent:share', 'llm_providers:read'] });
    expect(await screen.findByTestId('page')).toHaveTextContent('home /');
  });

  it('sends an admin without rbac:manage from the access review to the hub', async () => {
    await visit('/admin/settings/access-review', { ...mockAdminUser, permissions: ['users:read', 'system_settings:read'] });
    expect(await screen.findByTestId('page')).toHaveTextContent('admin-hub /admin/settings');
  });

  const AI_USAGE_ROUTES = [
    ['/admin/settings/ai-usage', 'ai-usage'],
    ['/admin/settings/ai-usage/users/u-6', 'ai-usage-person'],
  ];

  it.each(AI_USAGE_ROUTES)('routes %s with ai_usage:read', async (route, name) => {
    await visit(route, { ...mockAdminUser, permissions: [...mockAdminUser.permissions, 'ai_usage:read'] });
    expect(await screen.findByTestId('page')).toHaveTextContent(`${name} ${route}`);
  });

  it.each(AI_USAGE_ROUTES)('refuses %s without ai_usage:read', async (route) => {
    await visit(route, mockAdminUser);
    expect(await screen.findByTestId('page')).toHaveTextContent('admin-hub /admin/settings');
  });

  it('sends an admin without allowlist:read from the allowlist page to the hub', async () => {
    await visit('/admin/settings/allowlist', mockAdminUser);
    expect(await screen.findByTestId('page')).toHaveTextContent('admin-hub /admin/settings');
  });
});

describe('MCP hosted-clients routes (#95, #101)', () => {
  beforeEach(() => {
    auth.user = null;
    sessionStorage.clear();
  });

  it('sends an admin without oauth_clients:read from the AI clients page to the hub', async () => {
    await visit('/admin/settings/ai-clients', mockAdminUser);
    expect(await screen.findByTestId('page')).toHaveTextContent('admin-hub /admin/settings');
  });

  it('renders the consent page for a signed-in person, outside the shell', async () => {
    await visit('/oauth/consent?request=r1', mockUser);
    expect(await screen.findByTestId('page')).toHaveTextContent('consent /oauth/consent');
    expect(screen.queryByRole('navigation')).toBeNull();
  });

  it('sends a signed-out visitor of the consent page to login, keeping the path and query', async () => {
    await visit('/oauth/consent?request=r1', null as unknown as MockUser);
    expect(await screen.findByTestId('page')).toHaveTextContent('login /login');
    expect(sessionStorage.getItem('auth_return_url')).toBe('/oauth/consent?request=r1');
  });

  it('serves the OAuth error page signed out', async () => {
    await visit('/oauth/error?code=invalid_client', null as unknown as MockUser);
    expect(await screen.findByTestId('page')).toHaveTextContent('oauth-error /oauth/error');
  });
});
