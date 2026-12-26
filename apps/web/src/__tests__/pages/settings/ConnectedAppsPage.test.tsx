// Settings → Connected apps (issue #101, contract §7).
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { render } from '../../utils/test-utils';
import { setPreferredTimeZone } from '../../../ui';
import type { McpInfo, OAuthGrant } from '../../../types/oauth';

vi.mock('../../../services/oauth', () => ({
  getMcpInfo: vi.fn(),
  getMyGrants: vi.fn(),
  revokeMyGrant: vi.fn(),
}));

import { getMcpInfo, getMyGrants, revokeMyGrant } from '../../../services/oauth';
import ConnectedAppsPage from '../../../pages/settings/ConnectedAppsPage';

const info: McpInfo = {
  enabled: true,
  mcpUrl: 'https://knecta.example.com/api/data-agent/mcp',
  scopes: [{ scope: 'ontologies:read', label: 'See your ontologies and their datasets' }],
  allowDynamicRegistration: true,
  acceptClientMetadataDocuments: true,
};

const NOW = Date.parse('2026-12-26T12:00:00Z');

const grants: OAuthGrant[] = [
  {
    id: 'g-1',
    client: { name: 'ChatGPT', clientId: 'https://chatgpt.com/oauth/client.json', redirectHost: 'chatgpt.com', source: 'metadata_document' },
    scopes: ['ontologies:read', 'data_agent:write'],
    createdAt: new Date(NOW - 3 * 86_400_000).toISOString(),
    lastUsedAt: new Date(NOW - 5 * 60_000).toISOString(),
  },
  {
    id: 'g-2',
    client: { name: 'Claude', clientId: 'kn_x', redirectHost: 'claude.ai', source: 'dynamic' },
    scopes: ['ontologies:read'],
    createdAt: new Date(NOW - 86_400_000).toISOString(),
    lastUsedAt: null,
  },
];

describe('ConnectedAppsPage', () => {
  afterEach(() => {
    vi.useRealTimers();
    setPreferredTimeZone(null);
  });

  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(NOW);
    vi.clearAllMocks();
    vi.mocked(getMcpInfo).mockResolvedValue(info);
    vi.mocked(getMyGrants).mockResolvedValue(grants);
    vi.mocked(revokeMyGrant).mockResolvedValue(undefined);
  });

  it('heads the page with its card, and shows the MCP URL with a copy button', async () => {
    render(<ConnectedAppsPage />);
    expect(screen.getByRole('heading', { level: 1, name: 'Connected apps' })).toBeInTheDocument();
    expect(await screen.findByText(info.mcpUrl)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Copy MCP server URL' })).toBeInTheDocument();
  });

  it('copies the MCP URL', async () => {
    const user = userEvent.setup();
    const writeText = vi.spyOn(navigator.clipboard, 'writeText').mockResolvedValue(undefined);
    render(<ConnectedAppsPage />);
    await user.click(await screen.findByRole('button', { name: 'Copy MCP server URL' }));
    expect(writeText).toHaveBeenCalledWith(info.mcpUrl);
  });

  it('lists each app with its return host, scopes and dates', async () => {
    render(<ConnectedAppsPage />);
    const list = await screen.findByRole('table', { name: 'Connected apps' });
    expect(within(list).getByText('ChatGPT')).toBeInTheDocument();
    expect(within(list).getByText('chatgpt.com')).toBeInTheDocument();
    expect(within(list).getByLabelText('Ask the Data Agent questions (creates chats)')).toBeInTheDocument();
    expect(within(list).getByText('Dec 23, 12:00')).toBeInTheDocument();
    expect(within(list).getByText('5 min ago')).toBeInTheDocument();
    expect(within(list).getByText('Never')).toBeInTheDocument();
  });

  it('tells when an app was connected on the clock of the profile zone', async () => {
    setPreferredTimeZone('Asia/Tokyo');
    render(<ConnectedAppsPage />);
    const list = await screen.findByRole('table', { name: 'Connected apps' });
    // 12:00 UTC is 21:00 in Tokyo.
    expect(within(list).getByText('Dec 23, 21:00')).toBeInTheDocument();
    expect(within(list).getByText('yesterday 21:00')).toBeInTheDocument();
  });

  it('shows the empty state when nothing is connected', async () => {
    vi.mocked(getMyGrants).mockResolvedValue([]);
    render(<ConnectedAppsPage />);
    expect(await screen.findByText('No connected apps')).toBeInTheDocument();
    expect(screen.queryByRole('table')).toBeNull();
  });

  it('says when MCP is off instead of showing the URL', async () => {
    vi.mocked(getMcpInfo).mockResolvedValue({ ...info, enabled: false });
    render(<ConnectedAppsPage />);
    expect(await screen.findByText('An administrator has turned off connections from AI apps.')).toBeInTheDocument();
    expect(screen.queryByText(info.mcpUrl)).toBeNull();
  });

  it('disconnects an app after the confirm dialog', async () => {
    const user = userEvent.setup();
    render(<ConnectedAppsPage />);
    await user.click(await screen.findByRole('button', { name: 'Disconnect ChatGPT' }));
    const dialog = await screen.findByRole('dialog');
    expect(within(dialog).getByText('Disconnect ChatGPT?')).toBeInTheDocument();
    await user.click(within(dialog).getByRole('button', { name: 'Disconnect' }));
    await waitFor(() => expect(revokeMyGrant).toHaveBeenCalledWith('g-1'));
    await waitFor(() => expect(screen.queryByText('ChatGPT')).toBeNull());
    expect(screen.getByText('Claude')).toBeInTheDocument();
    expect(await screen.findByText('App disconnected')).toBeInTheDocument();
  });

  it('keeps the app when the confirm dialog is cancelled', async () => {
    const user = userEvent.setup();
    render(<ConnectedAppsPage />);
    await user.click(await screen.findByRole('button', { name: 'Disconnect ChatGPT' }));
    await user.click(within(await screen.findByRole('dialog')).getByRole('button', { name: 'Cancel' }));
    expect(revokeMyGrant).not.toHaveBeenCalled();
    expect(screen.getByText('ChatGPT')).toBeInTheDocument();
  });

  it('shows a failed load with Retry', async () => {
    vi.mocked(getMyGrants).mockRejectedValueOnce(new Error('boom'));
    const user = userEvent.setup();
    render(<ConnectedAppsPage />);
    expect(await screen.findByText("Couldn't load your connected apps.")).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Retry' }));
    expect(await screen.findByRole('table', { name: 'Connected apps' })).toBeInTheDocument();
  });
});
