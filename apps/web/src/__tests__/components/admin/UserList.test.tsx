// Administration → Users (mock 07, issue #391): sign-in methods, status chips,
// Add user, and the row menu, with password sign-in on and off.
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { useLocation } from 'react-router-dom';

import { render, mockAdminUser } from '../../utils/test-utils';
import { mockViewportWidth } from '../../utils/viewport';
import type { UserListItem } from '../../../types';
import type { SignInMethods } from '../../../types/account-security';

vi.mock('../../../hooks/useUsers', () => ({ useUsers: vi.fn() }));
vi.mock('../../../services/api', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../../services/api')>()),
  removeFromAllowlist: vi.fn(),
  updateUser: vi.fn(),
}));
vi.mock('../../../services/accountSecurity', () => ({ getSignInMethods: vi.fn() }));
vi.mock('../../../services/adminAuth', () => ({
  generatePassword: vi.fn(),
  createPasswordUser: vi.fn(),
  inviteUser: vi.fn(),
  setUserPassword: vi.fn(),
  unlockUser: vi.fn(),
  requirePasswordChange: vi.fn(),
  revokeUserSessions: vi.fn(),
}));

import { useUsers } from '../../../hooks/useUsers';
import { getSignInMethods } from '../../../services/accountSecurity';
import { requirePasswordChange, revokeUserSessions, unlockUser } from '../../../services/adminAuth';
import { api, removeFromAllowlist, updateUser as patchUser } from '../../../services/api';
import { UserList, userState } from '../../../components/admin/UserList';
import { EVENING_BEFORE, useFixedZone } from '../../utils/zone';

const BOTH: SignInMethods = { password: true, sso: ['google', 'microsoft'] };
const SSO_ONLY: SignInMethods = { password: false, sso: ['google'] };

const base = {
  providerDisplayName: null,
  profileImageUrl: null,
  providerProfileImageUrl: null,
  isActive: true,
  createdAt: '2026-01-10T10:00:00Z',
  updatedAt: '2026-01-10T10:00:00Z',
  status: 'active' as const,
  lockedUntil: null,
};
const maria: UserListItem = { ...base, id: 'u-1', email: 'maria.lopez@example.com', displayName: 'María López', roles: ['admin'], signInMethods: ['local', 'google'], passwordStatus: 'set' };
const daniel: UserListItem = { ...base, id: 'u-2', email: 'daniel.rojas@example.com', displayName: 'Daniel Rojas', roles: ['contributor'], signInMethods: ['local'], passwordStatus: 'set' };
const ana: UserListItem = { ...base, id: 'u-3', email: 'ana.jimenez@example.com', displayName: 'Ana Jiménez', roles: ['contributor'], signInMethods: ['local'], passwordStatus: 'must_change' };
const lucas: UserListItem = { ...base, id: 'invite:a-9', email: 'lucas.herrera@example.com', displayName: null, roles: ['viewer'], signInMethods: [], passwordStatus: 'none', status: 'invited' };
const javier: UserListItem = { ...base, id: 'u-5', email: 'javier.castillo@example.com', displayName: 'Javier Castillo', roles: ['viewer'], signInMethods: ['google'], passwordStatus: 'none' };
const paola: UserListItem = { ...base, id: 'u-6', email: 'paola.vargas@example.com', displayName: 'Paola Vargas', roles: ['contributor'], signInMethods: ['local'], passwordStatus: 'locked', lockedUntil: new Date(Date.now() + 3 * 60_000).toISOString() };
const tomas: UserListItem = { ...base, id: 'u-7', email: 'tomas.guerrero@example.com', displayName: 'Tomás Guerrero', roles: ['viewer'], signInMethods: ['microsoft', 'local'], passwordStatus: 'set', isActive: false, status: 'disabled' };
const ALL = [maria, daniel, ana, lucas, javier, paola, tomas];

const fetchUsers = vi.fn();
const updateUser = vi.fn();
const updateUserRoles = vi.fn();

function mockUsers(users: UserListItem[], over: Partial<ReturnType<typeof useUsers>> = {}) {
  vi.mocked(useUsers).mockReturnValue({
    users,
    total: users.length,
    page: 1,
    pageSize: 10,
    totalPages: 1,
    isLoading: false,
    error: null,
    fetchUsers,
    updateUser,
    updateUserRoles,
    ...over,
  });
}

const Where = () => {
  const { pathname, search } = useLocation();
  return <output data-testid="address">{pathname + search}</output>;
};
const renderList = () => render(<UserList />, { wrapperOptions: { user: { ...mockAdminUser, id: 'u-1' } } });
const row = (email: string) => screen.getByText(email).closest('tr')!;

// Until the sign-in methods load, password is off and no method is named, so
// wait for what depends on them: "Add user" (users:write and any method on).
// Call it before a menu opens: an open menu hides the button from queries.
const methodsLoaded = () => screen.findByRole('button', { name: 'Add user' });

async function openMenu(email: string) {
  const user = userEvent.setup();
  await methodsLoaded();
  await user.click(await screen.findByRole('button', { name: `Actions for ${email}` }));
  return { user, menu: await screen.findByRole('menu') };
}

describe('UserList', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    fetchUsers.mockResolvedValue(undefined);
    updateUser.mockResolvedValue(undefined);
    updateUserRoles.mockResolvedValue(undefined);
    vi.mocked(getSignInMethods).mockResolvedValue(BOTH);
    vi.mocked(unlockUser).mockResolvedValue(undefined);
    vi.mocked(requirePasswordChange).mockResolvedValue(undefined);
    vi.mocked(revokeUserSessions).mockResolvedValue(undefined);
    vi.spyOn(api, 'get').mockResolvedValue({ auth: { password: { minLength: 12 } } });
    mockUsers(ALL);
  });

  describe('the table', () => {
    it('shows each user with role, sign-in methods and status', async () => {
      renderList();
      await screen.findByRole('table', { name: 'Users' });
      expect(within(row('maria.lopez@example.com')).getByText('María López')).toBeInTheDocument();
      expect(within(row('maria.lopez@example.com')).getByText('Admin')).toBeInTheDocument();
      expect(within(row('maria.lopez@example.com')).getByText('Password')).toBeInTheDocument();
      expect(within(row('maria.lopez@example.com')).getByText('Google')).toBeInTheDocument();
      expect(within(row('tomas.guerrero@example.com')).getByText('Microsoft')).toBeInTheDocument();
    });

    it('labels each status with a chip and its note', async () => {
      renderList();
      await screen.findByRole('table', { name: 'Users' });
      const chip = (email: string) => within(row(email)).getByText(/^(Active|New|Locked|Disabled|Invited)$/);
      expect(chip('maria.lopez@example.com')).toHaveTextContent('Active');
      expect(chip('ana.jimenez@example.com')).toHaveTextContent('New');
      expect(within(row('ana.jimenez@example.com')).getByText('Must change password at next sign-in')).toBeInTheDocument();
      expect(chip('paola.vargas@example.com')).toHaveTextContent('Locked');
      expect(within(row('paola.vargas@example.com')).getByText(/unlocks in 3 min/)).toBeInTheDocument();
      expect(chip('tomas.guerrero@example.com')).toHaveTextContent('Disabled');
      expect(chip('lucas.herrera@example.com')).toHaveTextContent('Invited');
      expect(within(row('lucas.herrera@example.com')).getByText('Has not signed in yet')).toBeInTheDocument();
      expect(await within(row('lucas.herrera@example.com')).findByText('Google or Microsoft, at first sign-in')).toBeInTheDocument();
    });

    it('derives the state in a fixed order', () => {
      expect(userState(lucas)).toBe('invited');
      expect(userState({ ...paola, isActive: false })).toBe('disabled');
      expect(userState(paola)).toBe('locked');
      expect(userState(ana)).toBe('new');
      expect(userState(javier)).toBe('active');
    });

    it('shows the empty state, the error and the search', async () => {
      mockUsers([], { error: 'Failed to load users' });
      renderList();
      expect(await screen.findByText('Failed to load users')).toBeInTheDocument();
      expect(screen.getByText('No users found')).toBeInTheDocument();
      await userEvent.setup().type(screen.getByLabelText('Search by email or name'), 'ana');
      await waitFor(() => expect(fetchUsers).toHaveBeenLastCalledWith({ page: 1, pageSize: 10, search: 'ana' }));
    });
  });

  describe('the row menu with password on', () => {
    it('offers the password help for a locked user', async () => {
      renderList();
      const { menu } = await openMenu('paola.vargas@example.com');
      expect(within(menu).getByRole('menuitem', { name: 'Edit roles' })).toBeInTheDocument();
      expect(within(menu).getByRole('menuitem', { name: 'Set a new password' })).toBeInTheDocument();
      expect(within(menu).getByRole('menuitem', { name: 'Unlock account' })).toBeInTheDocument();
      expect(within(menu).getByRole('menuitem', { name: 'Require a new password at next sign-in' })).toBeInTheDocument();
      expect(within(menu).getByRole('menuitem', { name: 'Sign out of all devices' })).toBeInTheDocument();
      expect(within(menu).getByRole('menuitem', { name: 'Disable user' })).toBeInTheDocument();
    });

    it('unlocks an account', async () => {
      renderList();
      const { user, menu } = await openMenu('paola.vargas@example.com');
      await user.click(within(menu).getByRole('menuitem', { name: 'Unlock account' }));
      await waitFor(() => expect(unlockUser).toHaveBeenCalledWith('u-6'));
      expect(await screen.findByText('Account unlocked')).toBeInTheDocument();
    });

    it('requires a new password only after confirmation', async () => {
      renderList();
      const { user, menu } = await openMenu('daniel.rojas@example.com');
      expect(within(menu).queryByRole('menuitem', { name: 'Unlock account' })).not.toBeInTheDocument();
      await user.click(within(menu).getByRole('menuitem', { name: 'Require a new password at next sign-in' }));
      const dialog = await screen.findByRole('dialog', { name: 'Require a new password from Daniel Rojas?' });
      await user.click(within(dialog).getByRole('button', { name: 'Require a new password' }));
      await waitFor(() => expect(requirePasswordChange).toHaveBeenCalledWith('u-2'));
    });

    it('signs a user out of all devices only after confirmation', async () => {
      renderList();
      const { user, menu } = await openMenu('javier.castillo@example.com');
      // A single sign-on user has no password to require.
      expect(within(menu).queryByRole('menuitem', { name: 'Require a new password at next sign-in' })).not.toBeInTheDocument();
      await user.click(within(menu).getByRole('menuitem', { name: 'Sign out of all devices' }));
      const dialog = await screen.findByRole('dialog', { name: 'Sign Javier Castillo out of all devices?' });
      await user.click(within(dialog).getByRole('button', { name: 'Cancel' }));
      expect(revokeUserSessions).not.toHaveBeenCalled();
      const again = await openMenu('javier.castillo@example.com');
      await again.user.click(within(again.menu).getByRole('menuitem', { name: 'Sign out of all devices' }));
      await again.user.click(within(await screen.findByRole('dialog')).getByRole('button', { name: 'Sign out of all devices' }));
      await waitFor(() => expect(revokeUserSessions).toHaveBeenCalledWith('u-5'));
    });

    it('opens Set a new password for the user', async () => {
      renderList();
      const { user, menu } = await openMenu('paola.vargas@example.com');
      await user.click(within(menu).getByRole('menuitem', { name: 'Set a new password' }));
      expect(await screen.findByRole('dialog', { name: 'Set a new password for Paola Vargas' })).toBeInTheDocument();
    });

    it('disables a user after confirmation and enables one without', async () => {
      renderList();
      const { user, menu } = await openMenu('daniel.rojas@example.com');
      await user.click(within(menu).getByRole('menuitem', { name: 'Disable user' }));
      await user.click(within(await screen.findByRole('dialog')).getByRole('button', { name: 'Disable user' }));
      await waitFor(() => expect(updateUser).toHaveBeenCalledWith('u-2', { isActive: false }));
      const again = await openMenu('tomas.guerrero@example.com');
      await again.user.click(within(again.menu).getByRole('menuitem', { name: 'Enable user' }));
      await waitFor(() => expect(updateUser).toHaveBeenCalledWith('u-7', { isActive: true }));
    });

    it('never offers to set, require or disable for the signed-in administrator', async () => {
      renderList();
      const { menu } = await openMenu('maria.lopez@example.com');
      expect(within(menu).queryByRole('menuitem', { name: 'Set a new password' })).not.toBeInTheDocument();
      expect(within(menu).queryByRole('menuitem', { name: 'Disable user' })).not.toBeInTheDocument();
    });

    it('changes roles from the roles menu', async () => {
      renderList();
      const { user, menu } = await openMenu('daniel.rojas@example.com');
      await user.click(within(menu).getByRole('menuitem', { name: 'Edit roles' }));
      await user.click(await screen.findByRole('menuitem', { name: 'Viewer' }));
      await waitFor(() => expect(updateUserRoles).toHaveBeenCalledWith('u-2', ['contributor', 'viewer']));
    });

    it('offers only Remove invitation for an invited person', async () => {
      const remove = vi.mocked(removeFromAllowlist).mockResolvedValue(undefined);
      renderList();
      const { user, menu } = await openMenu('lucas.herrera@example.com');
      expect(within(menu).getAllByRole('menuitem').map((m) => m.textContent)).toEqual(['Remove invitation']);
      await user.click(within(menu).getByRole('menuitem', { name: 'Remove invitation' }));
      await user.click(within(await screen.findByRole('dialog')).getByRole('button', { name: 'Remove invitation' }));
      await waitFor(() => expect(remove).toHaveBeenCalledWith('a-9'));
    });
  });

  describe('the daily token cap', () => {
    it('shows each cap with separators, "No limit" without one, and none for an invitation', async () => {
      mockUsers([{ ...maria, dailyTokenCap: 1_000_000 }, { ...daniel, dailyTokenCap: null }, lucas]);
      renderList();
      const headers = within(await screen.findByRole('table', { name: 'Users' })).getAllByRole('columnheader').map((h) => h.textContent);
      expect(headers.slice(3, 6)).toEqual(['Status', 'Daily token cap', 'Added']);
      expect(within(row('maria.lopez@example.com')).getByText('1,000,000')).toBeInTheDocument();
      expect(within(row('daniel.rojas@example.com')).getByText('No limit')).toBeInTheDocument();
      expect(within(row('lucas.herrera@example.com')).queryByText('No limit')).not.toBeInTheDocument();
    });

    it('shows the default cap for a person without a cap of their own', async () => {
      vi.mocked(api.get).mockResolvedValue({ aiUsage: { defaultDailyTokenCap: 500_000 } });
      mockUsers([{ ...maria, dailyTokenCap: 1_000_000 }, { ...daniel, dailyTokenCap: null }, lucas]);
      renderList();
      await waitFor(() => expect(within(row('daniel.rojas@example.com')).getByText('500,000 (default)')).toBeInTheDocument());
      expect(within(row('maria.lopez@example.com')).getByText('1,000,000')).toBeInTheDocument();
      expect(within(row('lucas.herrera@example.com')).queryByText(/default/)).not.toBeInTheDocument();
    });

    it('is a line of the card on a phone', async () => {
      const restore = mockViewportWidth(390);
      try {
        mockUsers([{ ...maria, dailyTokenCap: 1_000_000 }, daniel, lucas]);
        renderList();
        expect(await screen.findByText('Daily token cap: 1,000,000')).toBeInTheDocument();
        expect(screen.getAllByText(/^Daily token cap: /)).toHaveLength(2);
      } finally {
        restore();
      }
    });

    it('sets a cap from the row menu and reloads the list', async () => {
      vi.mocked(patchUser).mockResolvedValue(daniel);
      renderList();
      const { user, menu } = await openMenu('daniel.rojas@example.com');
      expect(within(menu).getAllByRole('menuitem').slice(0, 2).map((m) => m.textContent)).toEqual(['Edit roles', 'Set daily token cap']);
      await user.click(within(menu).getByRole('menuitem', { name: 'Set daily token cap' }));
      const dialog = await screen.findByRole('dialog', { name: 'Daily token cap for Daniel Rojas' });
      await user.type(within(dialog).getByRole('textbox', { name: 'Tokens per day' }), '2000000');
      fetchUsers.mockClear();
      await user.click(within(dialog).getByRole('button', { name: 'Save' }));
      expect(await screen.findByText('Daily token cap saved')).toBeInTheDocument();
      expect(patchUser).toHaveBeenCalledExactlyOnceWith('u-2', { dailyTokenCap: 2_000_000 });
      expect(fetchUsers).toHaveBeenCalledOnce();
      await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    });
  });

  describe('what a person can access and owns', () => {
    const REVIEW = '/admin/settings/access-review';

    it('links to the access review of the person', async () => {
      renderList();
      const { menu } = await openMenu('daniel.rojas@example.com');
      expect(within(menu).getByRole('menuitem', { name: 'What this person can access' })).toHaveAttribute('href', `${REVIEW}?subjectKind=user&subjectId=u-2`);
    });

    it('does not offer it without rbac:manage, or for an invitation', async () => {
      render(<UserList />, { wrapperOptions: { user: { ...mockAdminUser, permissions: ['users:read', 'users:write'] } } });
      const { user, menu } = await openMenu('daniel.rojas@example.com');
      expect(within(menu).queryByRole('menuitem', { name: 'What this person can access' })).toBeNull();
      await user.keyboard('{Escape}');
      expect(within((await openMenu('lucas.herrera@example.com')).menu).queryByRole('menuitem', { name: 'What this person can access' })).toBeNull();
    });

    it('says how many items a person owns before they are disabled, and leads to them', async () => {
      mockUsers([maria, { ...daniel, ownedItemCount: 3 }]);
      render(
        <>
          <UserList />
          <Where />
        </>,
        { wrapperOptions: { user: { ...mockAdminUser, id: 'u-1' } } },
      );
      const { user, menu } = await openMenu('daniel.rojas@example.com');
      await user.click(within(menu).getByRole('menuitem', { name: 'Disable user' }));
      const dialog = within(await screen.findByRole('dialog'));
      expect(dialog.getByText(/They own 3 items, which keep working for the people they are shared with\./)).toBeInTheDocument();
      await user.click(dialog.getByRole('button', { name: 'Show the 3 items' }));
      await waitFor(() => expect(screen.getByTestId('address')).toHaveTextContent(`${REVIEW}?ownerId=u-2`));
      expect(updateUser).not.toHaveBeenCalled();
    });

    it('says nothing about items when a person owns none', async () => {
      mockUsers([maria, { ...daniel, ownedItemCount: 0 }]);
      renderList();
      const { user, menu } = await openMenu('daniel.rojas@example.com');
      await user.click(within(menu).getByRole('menuitem', { name: 'Disable user' }));
      expect(await screen.findByText('They can no longer sign in, with any method, until an administrator enables them again.')).toBeInTheDocument();
      expect(screen.queryByRole('button', { name: /^Show the/ })).toBeNull();
    });
  });

  describe('with password off', () => {
    beforeEach(() => vi.mocked(getSignInMethods).mockResolvedValue(SSO_ONLY));

    it('hides every password action', async () => {
      renderList();
      await screen.findByRole('table', { name: 'Users' });
      // Let the sign-in methods settle.
      await waitFor(() => expect(getSignInMethods).toHaveBeenCalled());
      const { menu } = await openMenu('paola.vargas@example.com');
      expect(within(menu).queryByRole('menuitem', { name: 'Set a new password' })).not.toBeInTheDocument();
      expect(within(menu).queryByRole('menuitem', { name: 'Unlock account' })).not.toBeInTheDocument();
      expect(within(menu).queryByRole('menuitem', { name: 'Require a new password at next sign-in' })).not.toBeInTheDocument();
      expect(within(menu).getByRole('menuitem', { name: 'Sign out of all devices' })).toBeInTheDocument();
    });

    it('opens Add user straight on the invitation', async () => {
      const user = userEvent.setup();
      renderList();
      await user.click(await screen.findByRole('button', { name: 'Add user' }));
      const dialog = await screen.findByRole('dialog', { name: 'Add user' });
      expect(within(dialog).queryByText('How will this person sign in?')).not.toBeInTheDocument();
      expect(within(dialog).getByRole('button', { name: 'Invite' })).toBeInTheDocument();
    });
  });

  it('hides Add user and the row menus without users:write', async () => {
    render(<UserList />, { wrapperOptions: { user: { ...mockAdminUser, permissions: ['users:read'] } } });
    await screen.findByRole('table', { name: 'Users' });
    await waitFor(() => expect(getSignInMethods).toHaveBeenCalled());
    // No "Add user" to wait for here; the invited row names the methods once they load.
    expect(await screen.findByText('Google or Microsoft, at first sign-in')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Add user' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /^Actions for/ })).not.toBeInTheDocument();
  });
});

describe('times in the profile zone', () => {
  useFixedZone();

  it('shows when a user was added', async () => {
    vi.mocked(getSignInMethods).mockResolvedValue(BOTH);
    vi.spyOn(api, 'get').mockResolvedValue({ auth: { password: { minLength: 12 } } });
    mockUsers([{ ...maria, createdAt: EVENING_BEFORE }]);
    const restore = mockViewportWidth(1600);
    renderList();
    await screen.findByRole('table', { name: 'Users' });
    expect(within(row('maria.lopez@example.com')).getByText('Dec 19, 20:00')).toBeInTheDocument();
    restore();
  });
});
