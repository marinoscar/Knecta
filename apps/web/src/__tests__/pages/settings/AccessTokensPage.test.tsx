// Settings → Access tokens (issue #153).
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { http, HttpResponse } from 'msw';
import { server } from '../../mocks/server';
import { render } from '../../utils/test-utils';
import type { PersonalAccessToken } from '../../../types/pat';
import { setPreferredTimeZone } from '../../../ui';

vi.mock('../../../services/pat', () => ({
  getPersonalAccessTokens: vi.fn(),
  createPersonalAccessToken: vi.fn(),
  revokePersonalAccessToken: vi.fn(),
  deletePersonalAccessToken: vi.fn(),
}));

import {
  createPersonalAccessToken,
  deletePersonalAccessToken,
  getPersonalAccessTokens,
  revokePersonalAccessToken,
} from '../../../services/pat';
import AccessTokensPage from '../../../pages/settings/AccessTokensPage';

const DAY = 86_400_000;
const NOW = Date.parse('2026-12-26T12:00:00Z');
const iso = (offsetMs: number) => new Date(NOW + offsetMs).toISOString();

const active: PersonalAccessToken = {
  id: 't-active',
  name: 'CI pipeline',
  tokenPrefix: 'pat_ab12',
  durationValue: 30,
  durationUnit: 'days',
  expiresAt: iso(20 * DAY),
  lastUsedAt: iso(-5 * 60_000),
  createdAt: iso(-10 * DAY),
  revokedAt: null,
};
const expired: PersonalAccessToken = {
  ...active,
  id: 't-expired',
  name: 'Old laptop',
  tokenPrefix: 'pat_cd34',
  expiresAt: iso(-DAY),
  lastUsedAt: null,
};
const revoked: PersonalAccessToken = {
  ...active,
  id: 't-revoked',
  name: 'Leaked script',
  tokenPrefix: 'pat_ef56',
  revokedAt: iso(-2 * DAY),
};

const RAW = `pat_${'a'.repeat(64)}`;

describe('AccessTokensPage', () => {
  afterEach(() => {
    vi.useRealTimers();
    setPreferredTimeZone(null);
  });

  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(NOW);
    vi.clearAllMocks();
    vi.mocked(getPersonalAccessTokens).mockResolvedValue([active, expired, revoked]);
    vi.mocked(revokePersonalAccessToken).mockResolvedValue(undefined);
    vi.mocked(deletePersonalAccessToken).mockResolvedValue(undefined);
    vi.mocked(createPersonalAccessToken).mockResolvedValue({
      token: RAW,
      id: 't-new',
      name: 'New one',
      tokenPrefix: 'pat_aaaa',
      expiresAt: iso(30 * DAY),
      createdAt: iso(0),
    });
  });

  it('heads the page with its card and the intro text', async () => {
    render(<AccessTokensPage />);
    expect(screen.getByRole('heading', { level: 1, name: 'Access tokens' })).toBeInTheDocument();
    expect(
      screen.getByText('Create tokens to call the Knecta API from scripts, the CLI or CI. A token has your full permissions.'),
    ).toBeInTheDocument();
    await screen.findByRole('table', { name: 'Access tokens' });
  });

  describe('the link to the API reference (#808)', () => {
    const answered = vi.fn();
    const status = (answer: () => Response) =>
      server.use(
        http.get('*/api/api-docs/status', () => {
          answered();
          return answer();
        }),
      );
    const link = () => screen.queryByRole('link', { name: 'Open the API reference' });

    it('shows it, in a new tab, while the reference is on', async () => {
      status(() => HttpResponse.json({ data: { enabled: true } }));
      render(<AccessTokensPage />);
      const shown = await screen.findByRole('link', { name: 'Open the API reference' });
      expect(shown).toHaveAttribute('href', '/api/docs');
      expect(shown).toHaveAttribute('target', '_blank');
      expect(shown).toHaveAttribute('rel', 'noopener noreferrer');
    });

    it.each([
      ['the reference is off', () => HttpResponse.json({ data: { enabled: false } })],
      ['the status call fails', () => HttpResponse.json({ message: 'Boom' }, { status: 500 })],
    ])('shows no link and no error when %s', async (_case, answer) => {
      status(answer);
      render(<AccessTokensPage />);
      await screen.findByRole('table', { name: 'Access tokens' });
      await waitFor(() => expect(answered).toHaveBeenCalled());
      await new Promise((resolve) => setTimeout(resolve, 50));
      expect(link()).not.toBeInTheDocument();
      expect(screen.queryByRole('alert')).not.toBeInTheDocument();
    });
  });

  it('lists each token with its status, prefix and last use', async () => {
    render(<AccessTokensPage />);
    const table = await screen.findByRole('table', { name: 'Access tokens' });
    const row = (name: string) => within(table).getByText(name).closest('tr')!;
    expect(within(row('CI pipeline')).getByText('Active')).toBeInTheDocument();
    expect(within(row('CI pipeline')).getByText('pat_ab12…')).toBeInTheDocument();
    expect(within(row('CI pipeline')).getByText('5 min ago')).toBeInTheDocument();
    expect(within(row('Old laptop')).getByText('Expired')).toBeInTheDocument();
    expect(within(row('Old laptop')).getByText('Never')).toBeInTheDocument();
    expect(within(row('Leaked script')).getByText('Revoked')).toBeInTheDocument();
  });

  it('dates a token on the calendar of the profile zone', async () => {
    setPreferredTimeZone('Asia/Tokyo');
    vi.mocked(getPersonalAccessTokens).mockResolvedValue([
      { ...active, createdAt: '2026-12-20T20:00:00Z', expiresAt: '2027-01-19T20:00:00Z', lastUsedAt: '2026-12-25T14:30:00Z' },
    ]);
    render(<AccessTokensPage />);
    const table = await screen.findByRole('table', { name: 'Access tokens' });
    expect(within(table).getByText('Dec 21, 2026')).toBeInTheDocument();
    expect(within(table).getByText('Jan 20, 2027')).toBeInTheDocument();
    expect(within(table).getByText('yesterday 23:30')).toBeInTheDocument();
  });

  it('enables Revoke only for an active token and Delete only for a revoked or expired one', async () => {
    render(<AccessTokensPage />);
    await screen.findByRole('table', { name: 'Access tokens' });
    expect(screen.getByRole('button', { name: 'Revoke CI pipeline' })).toBeEnabled();
    expect(screen.getByRole('button', { name: 'Delete CI pipeline' })).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Revoke Old laptop' })).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Delete Old laptop' })).toBeEnabled();
    expect(screen.getByRole('button', { name: 'Revoke Leaked script' })).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Delete Leaked script' })).toBeEnabled();
  });

  it('revokes a token after the confirm dialog and refetches', async () => {
    const user = userEvent.setup();
    render(<AccessTokensPage />);
    await user.click(await screen.findByRole('button', { name: 'Revoke CI pipeline' }));
    const dialog = await screen.findByRole('dialog');
    expect(within(dialog).getByText('Revoke CI pipeline?')).toBeInTheDocument();
    vi.mocked(getPersonalAccessTokens).mockResolvedValue([{ ...active, revokedAt: iso(0) }, expired, revoked]);
    await user.click(within(dialog).getByRole('button', { name: 'Revoke' }));
    await waitFor(() => expect(revokePersonalAccessToken).toHaveBeenCalledWith('t-active'));
    expect(await screen.findByText('Token revoked')).toBeInTheDocument();
    expect(getPersonalAccessTokens).toHaveBeenCalledTimes(2);
    await waitFor(() => expect(screen.getByRole('button', { name: 'Delete CI pipeline' })).toBeEnabled());
  });

  it('does not revoke when the confirm dialog is cancelled', async () => {
    const user = userEvent.setup();
    render(<AccessTokensPage />);
    await user.click(await screen.findByRole('button', { name: 'Revoke CI pipeline' }));
    await user.click(within(await screen.findByRole('dialog')).getByRole('button', { name: 'Cancel' }));
    expect(revokePersonalAccessToken).not.toHaveBeenCalled();
  });

  it('deletes an expired token after the confirm dialog and drops it from the list', async () => {
    const user = userEvent.setup();
    render(<AccessTokensPage />);
    await user.click(await screen.findByRole('button', { name: 'Delete Old laptop' }));
    const dialog = await screen.findByRole('dialog');
    expect(within(dialog).getByText('Delete Old laptop?')).toBeInTheDocument();
    await user.click(within(dialog).getByRole('button', { name: 'Delete' }));
    await waitFor(() => expect(deletePersonalAccessToken).toHaveBeenCalledWith('t-expired'));
    await waitFor(() => expect(screen.queryByText('Old laptop')).toBeNull());
    expect(await screen.findByText('Token deleted')).toBeInTheDocument();
  });

  it("disables a row's buttons while its request is in flight", async () => {
    let finish!: () => void;
    vi.mocked(deletePersonalAccessToken).mockReturnValue(new Promise<void>((resolve) => (finish = resolve)));
    const user = userEvent.setup();
    render(<AccessTokensPage />);
    await user.click(await screen.findByRole('button', { name: 'Delete Leaked script' }));
    await user.click(within(await screen.findByRole('dialog')).getByRole('button', { name: 'Delete' }));
    await waitFor(() => expect(screen.getByRole('button', { name: 'Delete Leaked script' })).toBeDisabled());
    expect(screen.getByRole('button', { name: 'Delete Old laptop' })).toBeEnabled();
    finish();
    await waitFor(() => expect(screen.queryByText('Leaked script')).toBeNull());
  });

  it('shows a failed revoke as an error', async () => {
    vi.mocked(revokePersonalAccessToken).mockRejectedValueOnce(new Error('Token not found'));
    const user = userEvent.setup();
    render(<AccessTokensPage />);
    await user.click(await screen.findByRole('button', { name: 'Revoke CI pipeline' }));
    await user.click(within(await screen.findByRole('dialog')).getByRole('button', { name: 'Revoke' }));
    expect(await screen.findByText('Token not found')).toBeInTheDocument();
  });

  it('creates a token and reveals it once; Done forgets it', async () => {
    const user = userEvent.setup();
    render(<AccessTokensPage />);
    await screen.findByRole('table', { name: 'Access tokens' });
    await user.click(screen.getByRole('button', { name: 'Create token' }));
    const form = await screen.findByRole('dialog', { name: 'Create access token' });
    await user.type(within(form).getByRole('textbox', { name: /name/i }), '  New one  ');
    await user.click(within(form).getByRole('button', { name: 'Create token' }));
    await waitFor(() =>
      expect(createPersonalAccessToken).toHaveBeenCalledWith({ name: 'New one', durationValue: 30, durationUnit: 'days' }),
    );
    const reveal = await screen.findByRole('dialog', { name: 'Your new access token' });
    expect(within(reveal).getByText("Copy your token now. You won't be able to see it again.")).toBeInTheDocument();
    expect(within(reveal).getByDisplayValue(RAW)).toBeInTheDocument();
    await user.click(within(reveal).getByRole('button', { name: 'Done' }));
    await waitFor(() => expect(screen.queryByDisplayValue(RAW)).toBeNull());
    expect(screen.queryByText(RAW)).toBeNull();
  });

  it('shows the empty state when there are no tokens', async () => {
    vi.mocked(getPersonalAccessTokens).mockResolvedValue([]);
    render(<AccessTokensPage />);
    expect(await screen.findByText('No access tokens')).toBeInTheDocument();
    expect(screen.queryByRole('table')).toBeNull();
  });

  it('shows a failed load with Retry', async () => {
    vi.mocked(getPersonalAccessTokens).mockRejectedValueOnce(new Error('boom'));
    const user = userEvent.setup();
    render(<AccessTokensPage />);
    expect(await screen.findByText("Couldn't load your access tokens.")).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Retry' }));
    expect(await screen.findByRole('table', { name: 'Access tokens' })).toBeInTheDocument();
  });
});
