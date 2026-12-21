// Add user (mock 08, issue #391): both ways, one way, generate, and the password cleared on close.
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { useState } from 'react';

import { render } from '../../../utils/test-utils';
import type { SignInMethods } from '../../../../types/account-security';

vi.mock('../../../../services/adminAuth', () => ({
  generatePassword: vi.fn(),
  createPasswordUser: vi.fn(),
  inviteUser: vi.fn(),
}));

import { createPasswordUser, generatePassword, inviteUser } from '../../../../services/adminAuth';
import { ApiError } from '../../../../services/api';
import { AddUserDialog } from '../../../../components/admin/users/AddUserDialog';

const BOTH: SignInMethods = { password: true, sso: ['google'] };
const PASSWORD_ONLY: SignInMethods = { password: true, sso: [] };
const SSO_ONLY: SignInMethods = { password: false, sso: ['google', 'microsoft'] };
const GENERATED = 'quartz-Meadow-41-lantern';

function Harness({ methods, onAdded = vi.fn() }: { methods: SignInMethods; onAdded?: (m: string) => void }) {
  const [open, setOpen] = useState(true);
  return (
    <>
      <button onClick={() => setOpen(true)}>Open dialog</button>
      <AddUserDialog
        open={open}
        methods={methods}
        minLength={12}
        onClose={() => setOpen(false)}
        onAdded={(m) => {
          onAdded(m);
          setOpen(false);
        }}
      />
    </>
  );
}

async function chooseRole(user: ReturnType<typeof userEvent.setup>, role: string) {
  await user.click(screen.getByLabelText('Role'));
  await user.click(await screen.findByRole('option', { name: role }));
}

describe('AddUserDialog', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(generatePassword).mockResolvedValue(GENERATED);
    vi.mocked(inviteUser).mockResolvedValue({ id: 'a-9', email: 'lucas.herrera@example.com', role: 'viewer', status: 'invited' });
    vi.mocked(createPasswordUser).mockResolvedValue({} as never);
  });

  it('with both methods on, asks how the person signs in and invites a single sign-on user', async () => {
    const user = userEvent.setup();
    const onAdded = vi.fn();
    render(<Harness methods={BOTH} onAdded={onAdded} />);
    expect(screen.getByText('How will this person sign in?')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Single sign-on' })).toHaveAttribute('aria-pressed', 'true');
    expect(screen.getByText('On for this deployment')).toBeInTheDocument();
    expect(screen.getByText('Not configured')).toBeInTheDocument();
    expect(screen.getByText(/No password is created\./)).toBeInTheDocument();
    expect(screen.queryByLabelText('Password')).not.toBeInTheDocument();

    await user.type(screen.getByLabelText('Email'), 'lucas.herrera@example.com');
    await chooseRole(user, 'Viewer');
    await user.click(screen.getByRole('button', { name: 'Invite' }));
    expect(inviteUser).toHaveBeenCalledWith({ email: 'lucas.herrera@example.com', role: 'viewer' });
    await waitFor(() => expect(onAdded).toHaveBeenCalledWith('Invited lucas.herrera@example.com'));
  });

  it('adds an email and password user, with "require a new password" on by default', async () => {
    const user = userEvent.setup();
    render(<Harness methods={BOTH} />);
    await user.click(screen.getByRole('button', { name: 'Email and password' }));
    expect(screen.getByText(/You see this password only now\./)).toBeInTheDocument();
    const require = screen.getByRole('checkbox', { name: /Require a new password at next sign-in/ });
    expect(require).toBeChecked();

    await user.type(screen.getByLabelText('Email'), 'ana.jimenez@example.com');
    const submit = screen.getByRole('button', { name: 'Add user' });
    expect(submit).toBeDisabled();
    await user.type(screen.getByLabelText('Password'), 'harbor-Violet-77-compass');
    expect(submit).toBeEnabled();
    await user.click(submit);
    expect(createPasswordUser).toHaveBeenCalledWith({
      email: 'ana.jimenez@example.com',
      role: 'contributor',
      password: 'harbor-Violet-77-compass',
      mustChange: true,
    });
  });

  it('Generate fills the password field in clear, with a copy button', async () => {
    const user = userEvent.setup();
    render(<Harness methods={PASSWORD_ONLY} />);
    const field = screen.getByLabelText('Password');
    expect(field).toHaveAttribute('type', 'text');
    await user.click(screen.getByRole('button', { name: 'Generate' }));
    await waitFor(() => expect(field).toHaveValue(GENERATED));
    expect(screen.getByRole('button', { name: 'Copy password' })).toBeEnabled();
    expect(screen.getByText(/At least 12 characters/).closest('li')).toHaveAttribute('data-state', 'met');
  });

  it('with password only, offers no choice and no single sign-on part', async () => {
    render(<Harness methods={PASSWORD_ONLY} />);
    expect(screen.queryByText('How will this person sign in?')).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Single sign-on' })).not.toBeInTheDocument();
    expect(screen.getByLabelText('Password')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Add user' })).toBeInTheDocument();
  });

  it('with single sign-on only, offers no choice and no password', async () => {
    render(<Harness methods={SSO_ONLY} />);
    expect(screen.queryByText('How will this person sign in?')).not.toBeInTheDocument();
    expect(screen.queryByLabelText('Password')).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Generate' })).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Invite' })).toBeInTheDocument();
    expect(screen.getByText(/Google or Microsoft account that has this email/)).toBeInTheDocument();
  });

  it('marks the email when the user already exists', async () => {
    vi.mocked(inviteUser).mockRejectedValue(new ApiError('Exists', 409, 'USER_EXISTS'));
    const user = userEvent.setup();
    render(<Harness methods={SSO_ONLY} />);
    await user.type(screen.getByLabelText('Email'), 'lucas.herrera@example.com');
    await user.click(screen.getByRole('button', { name: 'Invite' }));
    expect(await screen.findByText('A user or an invitation with this email already exists.')).toBeInTheDocument();
  });

  it('clears the password when it closes', async () => {
    const user = userEvent.setup();
    render(<Harness methods={PASSWORD_ONLY} />);
    await user.click(screen.getByRole('button', { name: 'Generate' }));
    await waitFor(() => expect(screen.getByLabelText('Password')).toHaveValue(GENERATED));
    await user.click(screen.getByRole('button', { name: 'Cancel' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    await user.click(screen.getByRole('button', { name: 'Open dialog' }));
    expect(screen.getByLabelText('Password')).toHaveValue('');
    expect(screen.getByLabelText('Email')).toHaveValue('');
  });
});
