// Administration → AI clients (MCP) (issue #101, contract §7 and §10).
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { render, mockAdminUser, type MockUser } from '../../utils/test-utils';
import type { McpInfo, OAuthClient } from '../../../types/oauth';
import type { SystemSettings } from '../../../types';

vi.mock('../../../services/oauth', () => ({
  getMcpInfo: vi.fn(),
  getOAuthClients: vi.fn(),
  createOAuthClient: vi.fn(),
  updateOAuthClient: vi.fn(),
  rotateOAuthClientSecret: vi.fn(),
}));

const sys = vi.hoisted(() => ({ updateSettings: vi.fn(), settings: null as unknown }));
vi.mock('../../../hooks/useSystemSettings', () => ({
  useSystemSettings: () => ({
    settings: sys.settings,
    isLoading: false,
    error: null,
    isSaving: false,
    updateSettings: sys.updateSettings,
    replaceSettings: vi.fn(),
    refresh: vi.fn(),
  }),
}));

import { createOAuthClient, getMcpInfo, getOAuthClients, rotateOAuthClientSecret, updateOAuthClient } from '../../../services/oauth';
import AiClientsPage, { connectFields, KNOWN_REDIRECT_URIS } from '../../../pages/admin/AiClientsPage';
import { EVENING_BEFORE, useFixedZone } from '../../utils/zone';

const admin: MockUser = {
  ...mockAdminUser,
  permissions: [...mockAdminUser.permissions, 'oauth_clients:read', 'oauth_clients:write'],
};
const readOnly: MockUser = {
  ...mockAdminUser,
  permissions: ['system_settings:read', 'oauth_clients:read'],
};

const info: McpInfo = {
  enabled: true,
  mcpUrl: 'https://knecta.example.com/api/data-agent/mcp',
  scopes: [
    { scope: 'ontologies:read', label: 'a' },
    { scope: 'data_agent:read', label: 'b' },
    { scope: 'data_agent:write', label: 'c' },
  ],
  allowDynamicRegistration: true,
  acceptClientMetadataDocuments: true,
};

const settings = {
  ui: { allowUserThemeOverride: true },
  features: {},
  mcp: {
    enabled: true,
    allowDynamicRegistration: true,
    acceptClientMetadataDocuments: false,
    redirectHostAllowlist: ['chatgpt.com'],
    sessionIdleMinutes: 30,
    askQuestionTimeoutSeconds: 120,
  },
  updatedAt: new Date().toISOString(),
  updatedBy: null,
  version: 3,
} satisfies SystemSettings;

const clients: OAuthClient[] = [
  {
    id: 'c-1', clientId: 'kn_copilot000000000000000', name: 'Copilot Studio', type: 'confidential', source: 'admin',
    redirectUris: ['https://global.consent.azure-apim.net/redirect/abc'], createdAt: new Date().toISOString(),
    lastUsedAt: null, disabledAt: null, activeGrantCount: 2,
  },
  {
    id: 'c-2', clientId: 'kn_claude', name: 'Claude', type: 'public', source: 'dynamic',
    redirectUris: ['https://claude.ai/api/mcp/auth_callback'], createdAt: new Date().toISOString(),
    lastUsedAt: new Date().toISOString(), disabledAt: null, activeGrantCount: 1,
  },
];

const visit = (user: MockUser = admin) => render(<AiClientsPage />, { wrapperOptions: { user } });

describe('AiClientsPage', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    sys.settings = settings;
    sys.updateSettings.mockResolvedValue(undefined);
    vi.mocked(getMcpInfo).mockResolvedValue(info);
    vi.mocked(getOAuthClients).mockResolvedValue(clients);
  });

  it('heads the page with its card and three sections', async () => {
    visit();
    expect(screen.getByRole('heading', { level: 1, name: 'AI clients (MCP)' })).toBeInTheDocument();
    for (const name of ['Access', 'Clients', 'Connect a client']) {
      expect(screen.getByRole('heading', { level: 2, name })).toBeInTheDocument();
    }
    expect(await screen.findByRole('table', { name: 'OAuth clients' })).toBeInTheDocument();
    expect(getOAuthClients).toHaveBeenCalledWith({ includeDisabled: true });
  });

  it('switches PATCH the whole mcp block', async () => {
    const user = userEvent.setup();
    visit();
    const sw = screen.getByRole('checkbox', { name: /Accept client metadata documents/ });
    expect(sw).not.toBeChecked();
    await user.click(sw);
    await waitFor(() => expect(sys.updateSettings).toHaveBeenCalledWith({ mcp: { ...settings.mcp, acceptClientMetadataDocuments: true } }));
    await user.click(screen.getByRole('checkbox', { name: /MCP enabled/ }));
    await waitFor(() => expect(sys.updateSettings).toHaveBeenLastCalledWith({ mcp: { ...settings.mcp, enabled: false } }));
  });

  it('fills in the defaults when the settings have no mcp block yet', () => {
    sys.settings = { ...settings, mcp: undefined };
    visit();
    expect(screen.getByRole('checkbox', { name: /MCP enabled/ })).toBeChecked();
    expect(screen.getByRole('checkbox', { name: /Accept client metadata documents/ })).toBeChecked();
    expect(screen.getByLabelText('Session idle timeout (minutes)')).toHaveValue(30);
  });

  it('caps the ask-question timeout at 220 seconds', async () => {
    const user = userEvent.setup();
    visit();
    const input = screen.getByLabelText('Ask-question timeout (seconds)');
    expect(input).toHaveAttribute('max', '220');
    await user.clear(input);
    await user.type(input, '240');
    expect(screen.getByText('Between 10 and 220 seconds.')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Save' })).toBeDisabled();
    await user.clear(input);
    await user.type(input, '200');
    await user.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(sys.updateSettings).toHaveBeenCalledWith({ mcp: { ...settings.mcp, askQuestionTimeoutSeconds: 200 } }));
  });

  it('creates a confidential client and shows its secret once', async () => {
    const created: OAuthClient = { ...clients[0], id: 'c-9', clientId: 'kn_new', name: 'Copilot prod', activeGrantCount: 0 };
    vi.mocked(createOAuthClient).mockResolvedValue({ client: created, clientSecret: 'sec_ret_value' });
    const user = userEvent.setup();
    visit();
    await screen.findByRole('table', { name: 'OAuth clients' });
    await user.click(screen.getByRole('button', { name: 'New client' }));
    const dialog = await screen.findByRole('dialog', { name: 'New client' });
    await user.type(within(dialog).getByLabelText(/^Name/), 'Copilot prod');
    await user.type(within(dialog).getByLabelText(/^Redirect URIs/), 'https://global.consent.azure-apim.net/redirect/x{enter}http://localhost:3000/cb');
    await user.click(within(dialog).getByRole('button', { name: 'Create' }));
    await waitFor(() =>
      expect(createOAuthClient).toHaveBeenCalledWith({
        name: 'Copilot prod',
        redirectUris: ['https://global.consent.azure-apim.net/redirect/x', 'http://localhost:3000/cb'],
        type: 'confidential',
      }),
    );
    const secret = await screen.findByRole('dialog', { name: /Client secret for Copilot prod/ });
    expect(within(secret).getByText('sec_ret_value')).toBeInTheDocument();
    expect(within(secret).getByText(/shown only once/)).toBeInTheDocument();
    expect(within(secret).getByRole('button', { name: 'Copy Client secret' })).toBeInTheDocument();
    await user.click(within(secret).getByRole('button', { name: 'Done' }));
    await waitFor(() => expect(screen.queryByText('sec_ret_value')).toBeNull());
    expect(screen.getByText('Copilot prod')).toBeInTheDocument();
  });

  it('refuses a non-https redirect URI in the dialog', async () => {
    const user = userEvent.setup();
    visit();
    await screen.findByRole('table', { name: 'OAuth clients' });
    await user.click(screen.getByRole('button', { name: 'New client' }));
    const dialog = await screen.findByRole('dialog', { name: 'New client' });
    await user.type(within(dialog).getByLabelText(/^Name/), 'X');
    await user.type(within(dialog).getByLabelText(/^Redirect URIs/), 'http://evil.example/cb');
    await user.click(within(dialog).getByRole('button', { name: 'Create' }));
    expect(await within(dialog).findByRole('alert')).toHaveTextContent('must use https');
    expect(createOAuthClient).not.toHaveBeenCalled();
  });

  it('rotates a confidential client secret after confirming', async () => {
    vi.mocked(rotateOAuthClientSecret).mockResolvedValue({ clientSecret: 'new_secret' });
    const user = userEvent.setup();
    visit();
    await user.click(await screen.findByRole('button', { name: 'Rotate secret of Copilot Studio' }));
    await user.click(within(await screen.findByRole('dialog')).getByRole('button', { name: 'Rotate' }));
    await waitFor(() => expect(rotateOAuthClientSecret).toHaveBeenCalledWith('c-1'));
    expect(await screen.findByText('new_secret')).toBeInTheDocument();
    // A public client has no secret to rotate.
    expect(screen.queryByRole('button', { name: 'Rotate secret of Claude' })).toBeNull();
  });

  it('disables a client after confirming, and enables it again', async () => {
    vi.mocked(updateOAuthClient).mockImplementation(async (id, body) => ({
      ...clients.find((c) => c.id === id)!,
      disabledAt: body.disabled ? new Date().toISOString() : null,
    }));
    const user = userEvent.setup();
    visit();
    await user.click(await screen.findByRole('button', { name: 'Disable Claude' }));
    await user.click(within(await screen.findByRole('dialog')).getByRole('button', { name: 'Disable' }));
    await waitFor(() => expect(updateOAuthClient).toHaveBeenCalledWith('c-2', { disabled: true }));
    await user.click(await screen.findByRole('button', { name: 'Enable Claude' }));
    await waitFor(() => expect(updateOAuthClient).toHaveBeenLastCalledWith('c-2', { disabled: false }));
    expect(await screen.findByRole('button', { name: 'Disable Claude' })).toBeInTheDocument();
  });

  it('edits redirect URIs', async () => {
    vi.mocked(updateOAuthClient).mockImplementation(async (id, body) => ({ ...clients.find((c) => c.id === id)!, ...body } as OAuthClient));
    const user = userEvent.setup();
    visit();
    await user.click(await screen.findByRole('button', { name: 'Edit redirect URIs of Claude' }));
    const dialog = await screen.findByRole('dialog', { name: /Redirect URIs of Claude/ });
    const box = within(dialog).getByLabelText(/^Redirect URIs/);
    await user.clear(box);
    await user.type(box, 'https://claude.ai/api/mcp/auth_callback{enter}https://claude.com/api/mcp/auth_callback');
    await user.click(within(dialog).getByRole('button', { name: 'Save' }));
    await waitFor(() =>
      expect(updateOAuthClient).toHaveBeenCalledWith('c-2', {
        redirectUris: ['https://claude.ai/api/mcp/auth_callback', 'https://claude.com/api/mcp/auth_callback'],
      }),
    );
  });

  it('hides client write actions and disables the switches without the write permissions', async () => {
    visit(readOnly);
    await screen.findByRole('table', { name: 'OAuth clients' });
    expect(screen.queryByRole('button', { name: 'New client' })).toBeNull();
    expect(screen.queryByRole('button', { name: /^Disable / })).toBeNull();
    expect(screen.queryByRole('button', { name: /^Rotate secret/ })).toBeNull();
    expect(screen.queryByRole('button', { name: /^Edit redirect URIs/ })).toBeNull();
    expect(screen.getByRole('checkbox', { name: /MCP enabled/ })).toBeDisabled();
    expect(screen.getByText('Read-only: you can view the access settings but not change them.')).toBeInTheDocument();
  });

  it('lists the Copilot Studio fields and the known redirect URIs with copy buttons', async () => {
    visit();
    expect(await screen.findByText('https://knecta.example.com/api/oauth/authorize')).toBeInTheDocument();
    expect(screen.getAllByText('https://knecta.example.com/api/oauth/token')).toHaveLength(2);
    for (const label of ['MCP server URL', 'Authorization URL', 'Token URL', 'Refresh URL', 'Scopes']) {
      expect(screen.getByRole('button', { name: `Copy ${label}` })).toBeInTheDocument();
    }
    const known = screen.getByLabelText('Known redirect URIs');
    expect(within(known).getByText('https://chatgpt.com/connector_platform_oauth_redirect')).toBeInTheDocument();
    expect(within(known).getByText('https://claude.ai/api/mcp/auth_callback')).toBeInTheDocument();
    expect(within(known).getByText('http://127.0.0.1:<port>/callback')).toBeInTheDocument();
    expect(within(known).getByText('https://teams.microsoft.com/api/platform/v1.0/oAuthRedirect')).toBeInTheDocument();
    expect(within(known).getByText('https://global.consent.azure-apim.net/redirect/<id>')).toBeInTheDocument();
    expect(KNOWN_REDIRECT_URIS.map((k) => k.app)).toEqual(['ChatGPT', 'Claude', 'Claude Code', 'Microsoft 365 Copilot', 'Copilot Studio']);
  });

  it('derives the OAuth endpoints from the MCP URL', () => {
    expect(connectFields(info)).toEqual([
      { label: 'MCP server URL', value: info.mcpUrl },
      { label: 'Authorization URL', value: 'https://knecta.example.com/api/oauth/authorize' },
      { label: 'Token URL', value: 'https://knecta.example.com/api/oauth/token' },
      { label: 'Refresh URL', value: 'https://knecta.example.com/api/oauth/token' },
      { label: 'Scopes', value: 'ontologies:read data_agent:read data_agent:write' },
    ]);
  });
});

describe('times in the profile zone', () => {
  useFixedZone();

  it('shows when a client was last used', async () => {
    sys.settings = settings;
    vi.mocked(getMcpInfo).mockResolvedValue(info);
    vi.mocked(getOAuthClients).mockResolvedValue([{ ...clients[1], lastUsedAt: EVENING_BEFORE }]);
    visit();
    const table = await screen.findByRole('table', { name: 'OAuth clients' });
    expect(within(table).getByText('Dec 19, 20:00')).toBeInTheDocument();
  });
});
