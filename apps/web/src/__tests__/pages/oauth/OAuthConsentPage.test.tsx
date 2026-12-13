// The OAuth consent page (issue #95, contract §7).
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { render } from '../../utils/test-utils';
import { ApiError } from '../../../services/api';
import type { OAuthConsentRequest } from '../../../types/oauth';

vi.mock('../../../services/oauth', () => ({
  getConsentRequest: vi.fn(),
  decideConsentRequest: vi.fn(),
}));
vi.mock('../../../utils/leavePage', () => ({ leavePage: vi.fn(() => true) }));

import { decideConsentRequest, getConsentRequest } from '../../../services/oauth';
import { leavePage } from '../../../utils/leavePage';
import OAuthConsentPage from '../../../pages/oauth/OAuthConsentPage';

const getReq = vi.mocked(getConsentRequest);
const decide = vi.mocked(decideConsentRequest);

function request(overrides: Partial<OAuthConsentRequest> = {}): OAuthConsentRequest {
  return {
    id: 'req-1',
    expiresAt: new Date(Date.now() + 600_000).toISOString(),
    client: { name: 'ChatGPT', clientId: 'kn_abc', source: 'admin', redirectHost: 'chatgpt.com' },
    account: { email: 'maria@example.com', displayName: 'Maria' },
    scopes: [
      { scope: 'ontologies:read', label: 'See your ontologies and their datasets', previouslyGranted: false },
      { scope: 'data_agent:read', label: 'Read your Data Agent chats', previouslyGranted: false },
      { scope: 'data_agent:write', label: 'Ask the Data Agent questions (creates chats)', previouslyGranted: false },
    ],
    coveredByExistingGrant: false,
    ...overrides,
  };
}

const visit = (route = '/oauth/consent?request=req-1') => render(<OAuthConsentPage />, { wrapperOptions: { route } });

describe('OAuthConsentPage', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(leavePage).mockReturnValue(true);
  });

  it('shows the app, the account, the return host and every scope ticked', async () => {
    getReq.mockResolvedValue(request());
    visit();
    expect(await screen.findByRole('heading', { level: 1, name: 'ChatGPT' })).toBeInTheDocument();
    expect(getReq).toHaveBeenCalledWith('req-1');
    expect(screen.getByText('wants to access your Knecta account')).toBeInTheDocument();
    expect(screen.getByText('maria@example.com')).toBeInTheDocument();
    expect(screen.getByText('chatgpt.com')).toBeInTheDocument();
    for (const label of ['See your ontologies and their datasets', 'Read your Data Agent chats', 'Ask the Data Agent questions (creates chats)']) {
      expect(screen.getByRole('checkbox', { name: new RegExp(label.replace(/[()]/g, '\\$&')) })).toBeChecked();
    }
    expect(screen.queryByText(/This app named itself/)).toBeNull();
  });

  it('Allow sends only the scopes left ticked, then leaves for the redirect', async () => {
    getReq.mockResolvedValue(request());
    decide.mockResolvedValue({ redirectTo: 'https://chatgpt.com/cb?code=c1&state=s' });
    const user = userEvent.setup();
    visit();
    await user.click(await screen.findByRole('checkbox', { name: /Ask the Data Agent questions/ }));
    await user.click(screen.getByRole('button', { name: 'Allow' }));
    await waitFor(() => expect(decide).toHaveBeenCalledWith('req-1', { approve: true, scopes: ['ontologies:read', 'data_agent:read'] }));
    expect(leavePage).toHaveBeenCalledWith('https://chatgpt.com/cb?code=c1&state=s');
  });

  it('Deny sends approve: false and leaves for the error redirect', async () => {
    getReq.mockResolvedValue(request());
    decide.mockResolvedValue({ redirectTo: 'https://chatgpt.com/cb?error=access_denied&state=s' });
    const user = userEvent.setup();
    visit();
    await user.click(await screen.findByRole('button', { name: 'Deny' }));
    await waitFor(() => expect(decide).toHaveBeenCalledWith('req-1', { approve: false }));
    expect(leavePage).toHaveBeenCalledWith('https://chatgpt.com/cb?error=access_denied&state=s');
  });

  it('approves automatically when an existing grant covers the request', async () => {
    getReq.mockResolvedValue(request({ coveredByExistingGrant: true }));
    let resolve: (v: { redirectTo: string }) => void = () => {};
    decide.mockReturnValue(new Promise((r) => (resolve = r)));
    visit();
    expect(await screen.findByText('Reconnecting…')).toBeInTheDocument();
    expect(decide).toHaveBeenCalledWith('req-1', { approve: true });
    expect(screen.queryByRole('button', { name: 'Allow' })).toBeNull();
    resolve({ redirectTo: 'https://claude.ai/api/mcp/auth_callback?code=c&state=s' });
    await waitFor(() => expect(leavePage).toHaveBeenCalledWith('https://claude.ai/api/mcp/auth_callback?code=c&state=s'));
    expect(decide).toHaveBeenCalledTimes(1);
  });

  it('shows an already-granted scope ticked, disabled and "Already allowed"', async () => {
    const r = request();
    r.scopes[0].previouslyGranted = true;
    r.scopes[1].previouslyGranted = true;
    getReq.mockResolvedValue(r);
    decide.mockResolvedValue({ redirectTo: 'https://chatgpt.com/cb?code=c' });
    const user = userEvent.setup();
    visit();
    const granted = await screen.findByRole('checkbox', { name: /See your ontologies/ });
    expect(granted).toBeChecked();
    expect(granted).toBeDisabled();
    expect(screen.getAllByText('Already allowed')).toHaveLength(2);
    const fresh = screen.getByRole('checkbox', { name: /Ask the Data Agent/ });
    expect(fresh).toBeEnabled();
    // Unticking the one new scope leaves nothing to allow.
    await user.click(fresh);
    expect(screen.getByRole('button', { name: 'Allow' })).toBeDisabled();
    await user.click(fresh);
    await user.click(screen.getByRole('button', { name: 'Allow' }));
    await waitFor(() => expect(decide).toHaveBeenCalledWith('req-1', { approve: true, scopes: ['ontologies:read', 'data_agent:read', 'data_agent:write'] }));
  });

  it.each(['dynamic', 'metadata_document'] as const)('warns that a %s client named itself', async (source) => {
    getReq.mockResolvedValue(request({ client: { name: 'Totally Claude', clientId: 'x', source, redirectHost: 'example.net' } }));
    visit();
    expect(await screen.findByText('This app named itself. Only continue if you started this connection.')).toBeInTheDocument();
  });

  it('explains an expired or used request', async () => {
    getReq.mockRejectedValue(new ApiError('Not found', 404));
    visit();
    expect(await screen.findByRole('alert')).toHaveTextContent('This connection request has expired or was already used.');
    expect(screen.getByText('Close this window and connect again from your AI app.')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Allow' })).toBeNull();
  });

  it('explains a request that expires while the person decides', async () => {
    getReq.mockResolvedValue(request());
    decide.mockRejectedValue(new ApiError('Not found', 404));
    const user = userEvent.setup();
    visit();
    await user.click(await screen.findByRole('button', { name: 'Allow' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('expired or was already used');
    expect(leavePage).not.toHaveBeenCalled();
  });

  it('keeps the form and shows the error when the decision fails otherwise', async () => {
    getReq.mockResolvedValue(request());
    decide.mockRejectedValue(new ApiError('Server error', 500));
    const user = userEvent.setup();
    visit();
    await user.click(await screen.findByRole('button', { name: 'Allow' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('Server error');
    expect(screen.getByRole('button', { name: 'Allow' })).toBeEnabled();
  });

  it('refuses a link without a request id, without calling the API', async () => {
    visit('/oauth/consent');
    expect(await screen.findByRole('alert')).toHaveTextContent('This link has no connection request.');
    expect(getReq).not.toHaveBeenCalled();
  });
});
