// The user menu's commit line: the web bundle's commit, linked to About for
// a viewer who may see that card, plain text for everyone else.
import { describe, it, expect, vi } from 'vitest';
import { screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { Route, Routes, useLocation } from 'react-router-dom';
import { render, mockUser, mockAdminUser } from '../../utils/test-utils';

vi.mock('../../../config/buildInfo', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../../config/buildInfo')>();
  return {
    ...actual,
    buildInfo: { commit: 'abc1234def5678abc1234def5678abc1234def56', commitShort: 'abc1234', ref: 'main', builtAt: null },
  };
});

import { ShellUserMenu } from '../../../components/shell/ShellUserMenu';

function Where() {
  return <div data-testid="where">{useLocation().pathname}</div>;
}

function renderMenu(user = mockUser) {
  return render(
    <>
      <ShellUserMenu />
      <Routes>
        <Route path="*" element={<Where />} />
      </Routes>
    </>,
    { wrapperOptions: { user } },
  );
}

async function openMenu() {
  const user = userEvent.setup();
  await user.click(screen.getByRole('button', { name: 'Account menu' }));
  return { user, menu: await screen.findByRole('menu') };
}

describe('ShellUserMenu commit line', () => {
  it('shows the commit as plain text, last, to a viewer without system_settings:read', async () => {
    renderMenu(mockUser);
    const { menu } = await openMenu();
    const line = within(menu).getByTestId('user-menu-commit-line');
    expect(line).toHaveTextContent('Commit abc1234');
    expect(within(menu).queryByRole('menuitem', { name: 'Commit abc1234' })).toBeNull();
    // The rest of the menu is unchanged: Logout is still there, and the commit comes after it.
    const logout = within(menu).getByRole('menuitem', { name: 'Logout' });
    expect(logout.compareDocumentPosition(line) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  it('links the commit to About for a viewer with system_settings:read', async () => {
    renderMenu(mockAdminUser);
    const { user, menu } = await openMenu();
    const item = within(menu).getByRole('menuitem', { name: 'Commit abc1234' });
    expect(within(item).getByText('abc1234')).toHaveStyle({ fontFamily: 'monospace' });
    await user.click(item);
    expect(screen.getByTestId('where')).toHaveTextContent('/admin/settings/about');
  });
});
