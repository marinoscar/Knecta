// Set a new password for a locked-out user (mock 09, issue #391).
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { useState } from 'react';

import { render } from '../../../utils/test-utils';
import type { UserListItem } from '../../../../types';

vi.mock('../../../../services/adminAuth', () => ({
  generatePassword: vi.fn(),
  setUserPassword: vi.fn(),
}));

import { generatePassword, setUserPassword } from '../../../../services/adminAuth';
import { ApiError } from '../../../../services/api';
import { SetPasswordDialog } from '../../../../components/admin/users/SetPasswordDialog';

const paola: UserListItem = {
  id: 'u-6',
  email: 'paola.vargas@example.com',
  displayName: 'Paola Vargas',
  providerDisplayName: null,
  profileImageUrl: null,
  isActive: true,
  roles: ['contributor'],
  createdAt: '2026-01-10T10:00:00Z',
  updatedAt: '2026-01-10T10:00:00Z',
  signInMethods: ['local'],
  passwordStatus: 'locked',
  status: 'active',
  lockedUntil: new Date(Date.now() + 3 * 60_000).toISOString(),
};

function Harness({ onDone = vi.fn() }: { onDone?: (m: string) => void }) {
  const [user, setUser] = useState<UserListItem | null>(paola);
  return (
    <>
      <button onClick={() => setUser(paola)}>Open dialog</button>
      <SetPasswordDialog user={user} minLength={12} onClose={() => setUser(null)} onDone={onDone} />
    </>
  );
}

describe('SetPasswordDialog', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(generatePassword).mockResolvedValue('harbor-Violet-77-compass');
    vi.mocked(setUserPassword).mockResolvedValue(undefined);
  });

  it('names the user and says what happens', () => {
    render(<Harness />);
    expect(screen.getByRole('heading', { name: 'Set a new password for Paola Vargas' })).toBeInTheDocument();
    expect(screen.getByText('paola.vargas@example.com · Contributor · locked after failed attempts')).toBeInTheDocument();
    expect(screen.getByText('The account is unlocked.')).toBeInTheDocument();
    expect(screen.getByText('Paola is signed out of every device.')).toBeInTheDocument();
    expect(screen.getByText(/You see this password only now\./)).toBeInTheDocument();
  });

  it('generates a password and sets it with "require a new password" on by default', async () => {
    const user = userEvent.setup();
    const onDone = vi.fn();
    render(<Harness onDone={onDone} />);
    expect(screen.getByRole('checkbox', { name: /Require a new password at next sign-in/ })).toBeChecked();
    await user.click(screen.getByRole('button', { name: 'Generate' }));
    await waitFor(() => expect(screen.getByLabelText('Password')).toHaveValue('harbor-Violet-77-compass'));
    await user.click(screen.getByRole('button', { name: 'Set password' }));
    expect(setUserPassword).toHaveBeenCalledWith('u-6', { password: 'harbor-Violet-77-compass', mustChange: true });
    await waitFor(() => expect(onDone).toHaveBeenCalledWith('New password set for Paola Vargas'));
  });

  it('can switch "require a new password" off', async () => {
    const user = userEvent.setup();
    render(<Harness />);
    await user.type(screen.getByLabelText('Password'), 'harbor-Violet-77-compass');
    await user.click(screen.getByRole('checkbox', { name: /Require a new password at next sign-in/ }));
    await user.click(screen.getByRole('button', { name: 'Set password' }));
    expect(setUserPassword).toHaveBeenCalledWith('u-6', { password: 'harbor-Violet-77-compass', mustChange: false });
  });

  it('shows a policy refusal', async () => {
    vi.mocked(setUserPassword).mockRejectedValue(new ApiError('Policy', 400, 'PASSWORD_POLICY', { failures: ['too_short'], minLength: 16 }));
    const user = userEvent.setup();
    render(<Harness />);
    await user.type(screen.getByLabelText('Password'), 'harbor-Violet-7');
    await user.click(screen.getByRole('button', { name: 'Set password' }));
    expect(await screen.findByText('This password is not allowed: use at least 16 characters.')).toBeInTheDocument();
    expect(screen.getByText(/At least 16 characters/)).toBeInTheDocument();
  });

  it('clears the password when it closes', async () => {
    const user = userEvent.setup();
    render(<Harness />);
    await user.type(screen.getByLabelText('Password'), 'harbor-Violet-77-compass');
    await user.click(screen.getByRole('button', { name: 'Cancel' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    await user.click(screen.getByRole('button', { name: 'Open dialog' }));
    expect(screen.getByLabelText('Password')).toHaveValue('');
  });
});
