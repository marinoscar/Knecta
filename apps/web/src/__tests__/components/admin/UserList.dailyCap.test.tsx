// Administration → Users: the Daily token cap cell after a cap is set or
// cleared (#995), with the real list hook and dialog.
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';

import { render, mockAdminUser } from '../../utils/test-utils';
import type { UserListItem } from '../../../types';

vi.mock('../../../services/api', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../../services/api')>()),
  getUsers: vi.fn(),
  updateUser: vi.fn(),
}));
vi.mock('../../../services/accountSecurity', () => ({ getSignInMethods: vi.fn() }));

import { getSignInMethods } from '../../../services/accountSecurity';
import { api, getUsers, updateUser } from '../../../services/api';
import { UserList } from '../../../components/admin/UserList';

let stored: UserListItem;

beforeEach(() => {
  vi.clearAllMocks();
  stored = {
    id: 'u-2',
    email: 'daniel.rojas@example.com',
    displayName: 'Daniel Rojas',
    providerDisplayName: null,
    profileImageUrl: null,
    providerProfileImageUrl: null,
    isActive: true,
    createdAt: '2026-01-10T10:00:00Z',
    updatedAt: '2026-01-10T10:00:00Z',
    roles: ['contributor'],
    signInMethods: ['google'],
    passwordStatus: 'none',
    status: 'active',
    lockedUntil: null,
    dailyTokenCap: null,
  };
  vi.mocked(getSignInMethods).mockResolvedValue({ password: false, sso: ['google'] });
  vi.spyOn(api, 'get').mockResolvedValue({});
  vi.mocked(getUsers).mockImplementation(async () => ({ items: [{ ...stored }], total: 1, page: 1, pageSize: 10, totalPages: 1 }));
  vi.mocked(updateUser).mockImplementation(async (_id, data) => (stored = { ...stored, ...data } as UserListItem));
});

describe('the Daily token cap cell', () => {
  it('changes when a cap is set and when it is cleared, without a reload of the page', async () => {
    render(<UserList />, { wrapperOptions: { user: { ...mockAdminUser, id: 'u-1' } } });
    const user = userEvent.setup();
    const row = () => screen.getByText('daniel.rojas@example.com').closest('tr')!;
    await screen.findByText('daniel.rojas@example.com');
    expect(within(row()).getByText('No limit')).toBeInTheDocument();
    await screen.findByRole('button', { name: 'Add user' });

    const saveCap = async (value: string) => {
      await user.click(screen.getByRole('button', { name: 'Actions for daniel.rojas@example.com' }));
      await user.click(await screen.findByRole('menuitem', { name: 'Set daily token cap' }));
      const dialog = await screen.findByRole('dialog', { name: 'Daily token cap for Daniel Rojas' });
      const field = within(dialog).getByRole('textbox', { name: 'Tokens per day' });
      await user.clear(field);
      if (value) await user.type(field, value);
      await user.click(within(dialog).getByRole('button', { name: 'Save' }));
      await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    };

    await saveCap('3000000');
    await waitFor(() => expect(within(row()).getByText('3,000,000')).toBeInTheDocument());
    await saveCap('');
    await waitFor(() => expect(within(row()).getByText('No limit')).toBeInTheDocument());
    expect(within(row()).queryByText('3,000,000')).not.toBeInTheDocument();
    expect(updateUser).toHaveBeenLastCalledWith('u-2', { dailyTokenCap: null });
  });
});
