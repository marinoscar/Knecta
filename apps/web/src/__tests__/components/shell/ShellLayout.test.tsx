import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { render, mockUser, mockAdminUser, type MockUser } from '../../utils/test-utils';
import { mockViewportWidth } from '../../utils/viewport';
import { ShellLayout, useShellMainVariant, RAIL_COLLAPSED_KEY } from '../../../components/shell';

const fullUser: MockUser = {
  ...mockUser,
  permissions: [...mockUser.permissions, 'data_agent:read', 'semantic_models:read', 'ontologies:read', 'data_imports:read'],
};

function renderShell(width: number, options: { user?: MockUser; route?: string; children?: React.ReactNode } = {}) {
  restore = mockViewportWidth(width);
  return render(<ShellLayout>{options.children ?? <div>Page body</div>}</ShellLayout>, {
    wrapperOptions: { user: options.user ?? mockUser, route: options.route ?? '/' },
  });
}

let restore: (() => void) | null = null;

describe('ShellLayout', () => {
  beforeEach(() => {
    window.localStorage.clear();
  });
  afterEach(() => {
    restore?.();
    restore = null;
  });

  describe('navigation surface per width', () => {
    it('shows the rail and no bottom bar on a desktop', () => {
      const { container } = renderShell(1440);
      expect(screen.getByText('Page body')).toBeInTheDocument();
      const navs = screen.getAllByRole('navigation', { name: 'Main navigation' });
      expect(navs).toHaveLength(1);
      expect(container.querySelector('.MuiBottomNavigation-root')).toBeNull();
      // Expanded at lg: full labels and the collapse toggle.
      expect(within(navs[0]).getByRole('link', { name: 'Home' })).toBeInTheDocument();
      expect(screen.getByRole('button', { name: 'Collapse navigation' })).toBeInTheDocument();
    });

    it('shows the collapsed rail on a tablet, with no collapse toggle', () => {
      const { container } = renderShell(768);
      expect(screen.getAllByRole('navigation', { name: 'Main navigation' })).toHaveLength(1);
      expect(container.querySelector('.MuiBottomNavigation-root')).toBeNull();
      expect(screen.queryByRole('button', { name: /collapse navigation/i })).toBeNull();
    });

    it('shows the bottom bar and no rail on a phone', () => {
      const { container } = renderShell(390);
      const navs = screen.getAllByRole('navigation', { name: 'Main navigation' });
      expect(navs).toHaveLength(1);
      expect(container.querySelector('.MuiBottomNavigation-root')).not.toBeNull();
      expect(navs[0]).toHaveClass('MuiBottomNavigation-root');
    });

    it('pads main on the phone so content clears the bar', () => {
      renderShell(390);
      expect(screen.getByRole('main')).toHaveAttribute('data-main-variant', 'padded');
    });
  });

  describe('rail destinations', () => {
    it('hides permission-gated and admin destinations from a plain viewer', () => {
      renderShell(1440);
      const rail = screen.getByRole('navigation', { name: 'Main navigation' });
      expect(within(rail).getByRole('link', { name: 'Home' })).toBeInTheDocument();
      expect(within(rail).getByRole('link', { name: 'Connections' })).toBeInTheDocument();
      expect(within(rail).getByRole('link', { name: 'Settings' })).toBeInTheDocument();
      for (const name of ['Data Agent', 'Semantic Models', 'Ontologies', 'Data Import', 'Administration']) {
        expect(within(rail).queryByRole('link', { name })).toBeNull();
      }
    });

    it('shows the one pinned Administration destination to an admin', () => {
      renderShell(1440, { user: mockAdminUser });
      const rail = screen.getByRole('navigation', { name: 'Main navigation' });
      const admin = within(rail).getByRole('list', { name: 'Administration' });
      expect(within(admin).getAllByRole('link')).toHaveLength(1);
      expect(within(admin).getByRole('link', { name: 'Administration' })).toHaveAttribute('href', '/admin/settings');
      expect(within(rail).queryByRole('link', { name: 'Users' })).toBeNull();
      expect(within(rail).queryByRole('link', { name: 'System Settings' })).toBeNull();
    });

    it('marks the destination that owns a nested route as the current page', () => {
      renderShell(1440, { user: fullUser, route: '/semantic-models/abc' });
      const rail = screen.getByRole('navigation', { name: 'Main navigation' });
      expect(within(rail).getByRole('link', { name: 'Semantic Models' })).toHaveAttribute('aria-current', 'page');
      expect(within(rail).getByRole('link', { name: 'Home' })).not.toHaveAttribute('aria-current');
    });

    it('collapses on the toggle and remembers it', async () => {
      const user = userEvent.setup();
      renderShell(1440);
      await user.click(screen.getByRole('button', { name: 'Collapse navigation' }));
      expect(screen.getByRole('button', { name: 'Expand navigation' })).toBeInTheDocument();
      expect(window.localStorage.getItem(RAIL_COLLAPSED_KEY)).toBe('true');
    });

    it('starts collapsed when the preference says so', () => {
      window.localStorage.setItem(RAIL_COLLAPSED_KEY, 'true');
      renderShell(1440);
      expect(screen.getByRole('button', { name: 'Expand navigation' })).toBeInTheDocument();
    });
  });

  describe('phone bar', () => {
    it('draws three destinations and More, with the rest in the sheet', async () => {
      const user = userEvent.setup();
      renderShell(390, { user: fullUser });
      const bar = screen.getByRole('navigation', { name: 'Main navigation' });
      const actions = within(bar).getAllByRole('button');
      expect(actions.map((a) => a.getAttribute('aria-label'))).toEqual(['Home', 'Data Agent', 'Semantic Models', 'More destinations']);

      await user.click(within(bar).getByRole('button', { name: 'More destinations' }));
      const sheet = await screen.findByRole('navigation', { name: 'More destinations' });
      for (const name of ['Ontologies', 'Connections', 'Data Import', 'Settings']) {
        expect(within(sheet).getByRole('link', { name })).toBeInTheDocument();
      }
    });

    it('draws every destination without More when they fit', () => {
      renderShell(390);
      const bar = screen.getByRole('navigation', { name: 'Main navigation' });
      expect(within(bar).getAllByRole('button').map((a) => a.getAttribute('aria-label'))).toEqual(['Home', 'Connections', 'Settings']);
    });
  });

  describe('app bar', () => {
    it('shows the brand, the theme toggle and the account menu', async () => {
      const user = userEvent.setup();
      renderShell(1440);
      expect(screen.getByRole('img', { name: 'Knecta' })).toBeInTheDocument();
      expect(screen.getByRole('button', { name: 'toggle theme' })).toBeInTheDocument();
      await user.click(screen.getByRole('button', { name: 'Account menu' }));
      const menu = await screen.findByRole('menu');
      expect(within(menu).getByText('test@example.com')).toBeInTheDocument();
      expect(within(menu).getByRole('menuitem', { name: 'Settings' })).toBeInTheDocument();
      expect(within(menu).queryByRole('menuitem', { name: 'Home' })).toBeNull();
      expect(within(menu).getByRole('menuitem', { name: 'Logout' })).toBeInTheDocument();
    });
  });

  describe('main variant', () => {
    function FullBleedPage() {
      useShellMainVariant('full-bleed');
      return <div>Canvas</div>;
    }

    it('lets a page ask for a full-bleed main', () => {
      renderShell(1440, { children: <FullBleedPage /> });
      expect(screen.getByRole('main')).toHaveAttribute('data-main-variant', 'full-bleed');
    });
  });
});
