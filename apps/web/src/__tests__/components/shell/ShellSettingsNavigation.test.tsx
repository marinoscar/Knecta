// The shell's settings behaviour (ported from the Hexactra Console): the
// compact app bar's drill-down on a settings route, and the expanded rail's
// console mode on an administration route.
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { Route, Routes, useLocation } from 'react-router-dom';
import { render, mockUser, mockAdminUser, type MockUser } from '../../utils/test-utils';
import { mockViewportWidth } from '../../utils/viewport';
import { ShellLayout, RAIL_COLLAPSED_KEY } from '../../../components/shell';

const fullAdmin: MockUser = {
  ...mockAdminUser,
  permissions: [...mockAdminUser.permissions, 'allowlist:read', 'llm_providers:read'],
};

function Where() {
  return <div data-testid="where">{useLocation().pathname}</div>;
}

let restore: (() => void) | null = null;

function renderShell(width: number, route: string, user: MockUser = mockUser) {
  restore = mockViewportWidth(width);
  return render(
    <Routes>
      <Route
        path="*"
        element={
          <ShellLayout>
            <Where />
          </ShellLayout>
        }
      />
    </Routes>,
    { wrapperOptions: { route, user } },
  );
}

describe('app bar drill-down', () => {
  afterEach(() => {
    restore?.();
    restore = null;
  });

  it('replaces the brand with a back arrow to the hub and the card title on a phone', async () => {
    const user = userEvent.setup();
    renderShell(390, '/settings/profile');
    const bar = screen.getByRole('banner');
    expect(within(bar).getByText('Profile')).toBeInTheDocument();
    expect(within(bar).queryByRole('button', { name: 'Knecta home' })).toBeNull();
    expect(within(bar).queryByRole('button', { name: 'toggle theme' })).toBeNull();
    expect(within(bar).getByRole('button', { name: 'Account menu' })).toBeInTheDocument();
    await user.click(within(bar).getByRole('button', { name: 'Back' }));
    expect(screen.getByTestId('where')).toHaveTextContent(/^\/settings$/);
  });

  it('titles the hub and goes back home from it on a phone', async () => {
    const user = userEvent.setup();
    renderShell(390, '/settings');
    const bar = screen.getByRole('banner');
    expect(within(bar).getByText('Settings')).toBeInTheDocument();
    await user.click(within(bar).getByRole('button', { name: 'Back' }));
    expect(screen.getByTestId('where')).toHaveTextContent(/^\/$/);
  });

  it('drills down on the administration surface too', async () => {
    const user = userEvent.setup();
    renderShell(390, '/admin/settings/users', fullAdmin);
    const bar = screen.getByRole('banner');
    expect(within(bar).getByText('Users')).toBeInTheDocument();
    await user.click(within(bar).getByRole('button', { name: 'Back' }));
    expect(screen.getByTestId('where')).toHaveTextContent(/^\/admin\/settings$/);
  });

  it('keeps the brand and theme toggle off the settings surfaces on a phone', () => {
    renderShell(390, '/connections');
    const bar = screen.getByRole('banner');
    expect(within(bar).getByRole('button', { name: 'Knecta home' })).toBeInTheDocument();
    expect(within(bar).getByRole('button', { name: 'toggle theme' })).toBeInTheDocument();
    expect(within(bar).queryByRole('button', { name: 'Back' })).toBeNull();
  });

  it('keeps the brand on a settings route from sm up', () => {
    renderShell(768, '/settings/profile');
    const bar = screen.getByRole('banner');
    expect(within(bar).getByRole('button', { name: 'Knecta home' })).toBeInTheDocument();
    expect(within(bar).queryByRole('button', { name: 'Back' })).toBeNull();
  });
});

describe('rail console mode', () => {
  beforeEach(() => {
    window.localStorage.clear();
  });
  afterEach(() => {
    restore?.();
    restore = null;
  });

  it('swaps the expanded rail for Back to Knecta and the admin cards, with the current card active', () => {
    renderShell(1440, '/admin/settings/users', fullAdmin);
    expect(screen.queryByRole('navigation', { name: 'Main navigation' })).toBeNull();
    const rail = screen.getByRole('navigation', { name: 'Console navigation' });
    expect(within(rail).getByRole('link', { name: 'Back to Knecta' })).toHaveAttribute('href', '/');
    for (const group of ['People & access', 'AI', 'Platform']) {
      expect(within(rail).getByRole('list', { name: group })).toBeInTheDocument();
      expect(within(rail).getByText(group)).toBeInTheDocument();
    }
    const people = within(rail).getByRole('list', { name: 'People & access' });
    expect(within(people).getByRole('link', { name: 'Users' })).toHaveAttribute('aria-current', 'page');
    expect(within(people).getByRole('link', { name: 'Allowlist' })).not.toHaveAttribute('aria-current');
    for (const name of ['LLM providers', 'Agent configuration', 'Web search', 'Interface', 'API reference']) {
      expect(within(rail).getByRole('link', { name })).toBeInTheDocument();
    }
    for (const name of ['Feature flags', 'Advanced (JSON)']) {
      expect(within(rail).queryByRole('link', { name })).toBeNull();
    }
    // The everyday destinations are gone in console mode.
    expect(within(rail).queryByRole('link', { name: 'Home' })).toBeNull();
    expect(within(rail).queryByRole('link', { name: 'Administration' })).toBeNull();
  });

  it('marks no card active on the hub itself', () => {
    renderShell(1440, '/admin/settings', fullAdmin);
    const rail = screen.getByRole('navigation', { name: 'Console navigation' });
    expect(within(rail).queryAllByRole('link').filter((l) => l.getAttribute('aria-current') === 'page')).toHaveLength(0);
  });

  it('lists only the cards the viewer may see, the hub filter', () => {
    renderShell(1440, '/admin/settings/interface', mockAdminUser);
    const rail = screen.getByRole('navigation', { name: 'Console navigation' });
    expect(within(rail).getByRole('link', { name: 'Interface' })).toHaveAttribute('aria-current', 'page');
    expect(within(rail).queryByRole('link', { name: 'Allowlist' })).toBeNull();
    expect(within(rail).queryByRole('link', { name: 'LLM providers' })).toBeNull();
  });

  it('keeps the normal collapsed rail on a tablet, with Administration active', () => {
    renderShell(768, '/admin/settings/users', fullAdmin);
    expect(screen.queryByRole('navigation', { name: 'Console navigation' })).toBeNull();
    const rail = screen.getByRole('navigation', { name: 'Main navigation' });
    expect(within(rail).getByRole('link', { name: 'Administration' })).toHaveAttribute('aria-current', 'page');
    expect(within(rail).queryByRole('link', { name: 'Back to Knecta' })).toBeNull();
  });

  it('keeps the normal rail when a desktop user collapsed it', () => {
    window.localStorage.setItem(RAIL_COLLAPSED_KEY, 'true');
    renderShell(1440, '/admin/settings/users', fullAdmin);
    expect(screen.queryByRole('navigation', { name: 'Console navigation' })).toBeNull();
    expect(screen.getByRole('navigation', { name: 'Main navigation' })).toBeInTheDocument();
  });

  it('is the normal rail off the admin routes', () => {
    renderShell(1440, '/settings/profile', fullAdmin);
    const rail = screen.getByRole('navigation', { name: 'Main navigation' });
    expect(within(rail).getByRole('link', { name: 'Settings' })).toHaveAttribute('aria-current', 'page');
  });
});

describe('administration for a non-admin', () => {
  afterEach(() => {
    restore?.();
    restore = null;
  });

  it.each([1440, 768])('shows no Administration destination on the rail at %ipx', (width) => {
    renderShell(width, '/', mockUser);
    expect(screen.queryByRole('link', { name: 'Administration' })).toBeNull();
    expect(screen.queryByRole('list', { name: 'Administration' })).toBeNull();
  });

  it('shows no Administration in the user menu or the phone bar', async () => {
    const user = userEvent.setup();
    renderShell(390, '/', mockUser);
    expect(screen.queryByRole('button', { name: 'Administration' })).toBeNull();
    await user.click(screen.getByRole('button', { name: 'Account menu' }));
    const menu = await screen.findByRole('menu');
    expect(within(menu).getByRole('menuitem', { name: 'Settings' })).toBeInTheDocument();
    expect(within(menu).queryByRole('menuitem', { name: 'Administration' })).toBeNull();
  });

  it('lists Settings and Administration in an admin user menu', async () => {
    const user = userEvent.setup();
    renderShell(1440, '/', mockAdminUser);
    await user.click(screen.getByRole('button', { name: 'Account menu' }));
    const menu = await screen.findByRole('menu');
    expect(within(menu).getByRole('menuitem', { name: 'Settings' })).toBeInTheDocument();
    expect(within(menu).getByRole('menuitem', { name: 'Administration' })).toBeInTheDocument();
  });
});
