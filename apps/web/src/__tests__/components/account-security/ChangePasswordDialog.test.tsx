// Change password dialog (mock 06, issue #391).
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { useState } from 'react';

import { render } from '../../utils/test-utils';

vi.mock('../../../services/accountSecurity', () => ({
  changePassword: vi.fn(),
}));

import { changePassword } from '../../../services/accountSecurity';
import { ApiError } from '../../../services/api';
import { ChangePasswordDialog } from '../../../components/account-security/ChangePasswordDialog';

const NEW = 'harbor-Violet-77-compass';

function Harness({ hasPassword = true, onChanged = vi.fn() }: { hasPassword?: boolean; onChanged?: () => void }) {
  const [open, setOpen] = useState(true);
  return (
    <>
      <button onClick={() => setOpen(true)}>Open dialog</button>
      <ChangePasswordDialog open={open} hasPassword={hasPassword} email="maria.lopez@example.com" onClose={() => setOpen(false)} onChanged={onChanged} />
    </>
  );
}

async function fill(user: ReturnType<typeof userEvent.setup>, { current, next, confirm }: { current?: string; next: string; confirm: string }) {
  if (current !== undefined) await user.type(screen.getByLabelText('Current password'), current);
  await user.type(screen.getByLabelText('New password'), next);
  await user.type(screen.getByLabelText('Confirm new password'), confirm);
}

describe('ChangePasswordDialog', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(changePassword).mockResolvedValue(undefined);
  });

  it('asks for the current password and keeps Change disabled until the checklist is met', async () => {
    const user = userEvent.setup();
    render(<Harness />);
    expect(screen.getByRole('heading', { name: 'Change password' })).toBeInTheDocument();
    expect(screen.getByText('You stay signed in here. Every other device is signed out.')).toBeInTheDocument();
    const submit = screen.getByRole('button', { name: 'Change password' });
    expect(submit).toBeDisabled();
    await fill(user, { current: 'old-password-1', next: NEW, confirm: 'different-one' });
    expect(screen.getByText(/Both entries match/).closest('li')).toHaveAttribute('data-state', 'unmet');
    expect(submit).toBeDisabled();
    await user.clear(screen.getByLabelText('Confirm new password'));
    await user.type(screen.getByLabelText('Confirm new password'), NEW);
    expect(screen.getByText(/At least 12 characters/).closest('li')).toHaveAttribute('data-state', 'met');
    expect(submit).toBeEnabled();
  });

  it('sends the current and new password, then reports the change', async () => {
    const user = userEvent.setup();
    const onChanged = vi.fn();
    render(<Harness onChanged={onChanged} />);
    await fill(user, { current: 'old-password-1', next: NEW, confirm: NEW });
    await user.click(screen.getByRole('button', { name: 'Change password' }));
    expect(changePassword).toHaveBeenCalledWith({ currentPassword: 'old-password-1', newPassword: NEW });
    await waitFor(() => expect(onChanged).toHaveBeenCalled());
  });

  it('sets a first password without asking for a current one', async () => {
    const user = userEvent.setup();
    render(<Harness hasPassword={false} />);
    expect(screen.getByRole('heading', { name: 'Set a password' })).toBeInTheDocument();
    expect(screen.queryByLabelText('Current password')).not.toBeInTheDocument();
    await fill(user, { next: NEW, confirm: NEW });
    await user.click(screen.getByRole('button', { name: 'Set a password' }));
    expect(changePassword).toHaveBeenCalledWith({ newPassword: NEW });
  });

  it('marks a wrong current password on its field', async () => {
    vi.mocked(changePassword).mockRejectedValue(new ApiError('Wrong', 401, 'INVALID_CURRENT_PASSWORD'));
    const user = userEvent.setup();
    render(<Harness />);
    await fill(user, { current: 'nope-nope-nope', next: NEW, confirm: NEW });
    await user.click(screen.getByRole('button', { name: 'Change password' }));
    expect(await screen.findByText('The current password is not correct.')).toBeInTheDocument();
  });

  it('asks to sign in again on REAUTH_REQUIRED', async () => {
    vi.mocked(changePassword).mockRejectedValue(new ApiError('Reauth', 401, 'REAUTH_REQUIRED'));
    const user = userEvent.setup();
    render(<Harness hasPassword={false} />);
    await fill(user, { next: NEW, confirm: NEW });
    await user.click(screen.getByRole('button', { name: 'Set a password' }));
    expect(await screen.findByText(/sign out and sign in again/)).toBeInTheDocument();
  });

  it('shows a policy refusal and marks the rule the server named', async () => {
    vi.mocked(changePassword).mockRejectedValue(
      new ApiError('Policy', 400, 'PASSWORD_POLICY', { failures: ['common'], minLength: 12 }),
    );
    const user = userEvent.setup();
    render(<Harness />);
    await fill(user, { current: 'old-password-1', next: 'passwordpassword', confirm: 'passwordpassword' });
    await user.click(screen.getByRole('button', { name: 'Change password' }));
    expect(await screen.findByText('This password is not allowed: choose one that is not commonly used.')).toBeInTheDocument();
    expect(screen.getByText(/Not a commonly used password/).closest('li')).toHaveAttribute('data-state', 'unmet');
  });

  it('clears every entry when it closes', async () => {
    const user = userEvent.setup();
    render(<Harness />);
    await fill(user, { current: 'old-password-1', next: NEW, confirm: NEW });
    await user.click(screen.getByRole('button', { name: 'Cancel' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    await user.click(screen.getByRole('button', { name: 'Open dialog' }));
    expect(screen.getByLabelText('Current password')).toHaveValue('');
    expect(screen.getByLabelText('New password')).toHaveValue('');
    expect(screen.getByLabelText('Confirm new password')).toHaveValue('');
  });
});
