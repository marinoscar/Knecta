import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { render, mockUser, mockAdminUser, type MockUser } from '../../utils/test-utils';
import { mockViewportWidth } from '../../utils/viewport';
import { http, HttpResponse } from 'msw';
import { server } from '../../mocks/server';
import { forgetNavigationReach } from '../../../services/homeSummary';
import { ShellLayout, ShellNavigationRail, NAVIGATION, useShellMainVariant, RAIL_COLLAPSED_KEY } from '../../../components/shell';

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

const COUNTS = { connections: 2, semanticModels: 1, ontologies: 1, dataImports: 1 };
/** What `GET /api/home/summary` says; returns how often it was asked. */
function summaryIs(counts: Partial<typeof COUNTS>, canCreateConnections = false) {
  const asked = { times: 0 };
  server.use(
    http.get('*/api/home/summary', () => {
      asked.times += 1;
      return HttpResponse.json({ data: { state: 'ready', counts: { ...COUNTS, ...counts }, canCreateConnections } });
    }),
  );
  return asked;
}

describe('ShellLayout', () => {
  beforeEach(() => {
    window.localStorage.clear();
    forgetNavigationReach();
    // Known since an earlier visit, so the rail is complete at once
    const reach = { connections: true, semanticModels: true, dataImports: true, canCreateConnections: false };
    window.localStorage.setItem(`knecta.navigation.${mockUser.id}`, JSON.stringify(reach));
    summaryIs({});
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
      for (const name of ['Chats', 'Semantic models', 'Ontologies', 'Data import', 'Administration']) {
        expect(within(rail).queryByRole('link', { name })).toBeNull();
      }
    });

    it('shows Settings and the one Administration destination at the foot to an admin', () => {
      renderShell(1440, { user: mockAdminUser });
      const rail = screen.getByRole('navigation', { name: 'Main navigation' });
      const foot = within(rail).getByRole('list', { name: 'Settings and administration' });
      expect(within(foot).getAllByRole('link').map((l) => l.getAttribute('aria-label'))).toEqual(['Settings', 'Administration']);
      expect(within(foot).getByRole('link', { name: 'Administration' })).toHaveAttribute('href', '/admin/settings');
      expect(within(rail).queryByRole('link', { name: 'Users' })).toBeNull();
      expect(within(rail).queryByRole('link', { name: 'System Settings' })).toBeNull();
    });

    it('marks the destination that owns a nested route as the current page', () => {
      renderShell(1440, { user: fullUser, route: '/semantic-models/abc' });
      const rail = screen.getByRole('navigation', { name: 'Main navigation' });
      expect(within(rail).getByRole('link', { name: 'Semantic models' })).toHaveAttribute('aria-current', 'page');
      expect(within(rail).getByRole('link', { name: 'Home' })).not.toHaveAttribute('aria-current');
    });

    it('puts Home and Chats first, then the Build group under its label', () => {
      renderShell(1440, { user: fullUser });
      const rail = screen.getByRole('navigation', { name: 'Main navigation' });
      expect(within(rail).getByRole('link', { name: 'Home' })).toHaveAttribute('href', '/');
      expect(within(rail).getByRole('link', { name: 'Chats' })).toHaveAttribute('href', '/agent');
      // The label is a group label, not a link, and it names the list.
      expect(within(rail).getByText('Build')).toBeInTheDocument();
      expect(within(rail).queryByRole('link', { name: 'Build' })).toBeNull();
      const build = within(rail).getByRole('list', { name: 'Build' });
      expect(within(build).getAllByRole('link').map((l) => l.getAttribute('aria-label'))).toEqual([
        'Connections',
        'Semantic models',
        'Ontologies',
        'Data import',
      ]);
      expect(within(build).queryByRole('link', { name: 'Settings' })).toBeNull();
      expect(within(rail).getAllByRole('link').map((l) => l.getAttribute('aria-label'))).toEqual([
        'Home',
        'Chats',
        'Connections',
        'Semantic models',
        'Ontologies',
        'Data import',
        'Settings',
      ]);
    });

    it('hides Chats from a user without data_agent:read', () => {
      renderShell(1440, { user: { ...fullUser, permissions: fullUser.permissions.filter((p) => p !== 'data_agent:read') } });
      const rail = screen.getByRole('navigation', { name: 'Main navigation' });
      expect(within(rail).queryByRole('link', { name: 'Chats' })).toBeNull();
      expect(within(rail).getByRole('link', { name: 'Ontologies' })).toBeInTheDocument();
    });

    it('draws no Build label when no build destination is visible', () => {
      // Connections has no permission in the real table, so gate it here to leave the viewer no build destination.
      const navigation = {
        ...NAVIGATION,
        destinations: NAVIGATION.destinations.map((d) => (d.key === 'connections' ? { ...d, permission: 'connections:read' } : d)),
      };
      restore = mockViewportWidth(1440);
      render(<ShellNavigationRail navigation={navigation} />, {
        wrapperOptions: { user: { ...mockUser, permissions: mockUser.permissions.filter((p) => p !== 'connections:read') }, route: '/' },
      });
      const rail = screen.getByRole('navigation', { name: 'Main navigation' });
      expect(within(rail).getByRole('link', { name: 'Home' })).toBeInTheDocument();
      expect(within(rail).queryByRole('link', { name: 'Connections' })).toBeNull();
      expect(within(rail).queryByText('Build')).toBeNull();
      expect(within(rail).queryByRole('list', { name: 'Build' })).toBeNull();
    });

    it('draws a divider, not the Build label, in the collapsed rail', () => {
      renderShell(768, { user: fullUser });
      const rail = screen.getByRole('navigation', { name: 'Main navigation' });
      expect(within(rail).queryByText('Build')).toBeNull();
      expect(within(rail).getByTestId('rail-group-divider-build')).toBeInTheDocument();
      // The list is still announced as the Build group.
      expect(within(within(rail).getByRole('list', { name: 'Build' })).getAllByRole('link')).toHaveLength(4);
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

  describe('what a person reaches (#1385)', () => {
    const VIEWER = ['connections:read', 'semantic_models:read', 'ontologies:read', 'data_imports:read', 'data_agent:read', 'data_agent:write'];
    const CONTRIBUTOR = [...VIEWER, 'semantic_models:write', 'semantic_models:generate', 'ontologies:write', 'data_imports:write'];
    const NONE = { connections: 0, semanticModels: 0, ontologies: 0, dataImports: 0 };
    const as = (permissions: string[]): MockUser => ({ ...mockUser, permissions });
    const build = () => within(screen.getByRole('list', { name: 'Build' })).getAllByRole('link').map((l) => l.getAttribute('aria-label'));
    beforeEach(() => window.localStorage.clear());

    it.each([
      ['a Viewer with one ontology', VIEWER, { ...NONE, ontologies: 1 }, ['Ontologies']],
      ['a Viewer with nothing', VIEWER, NONE, ['Ontologies']],
      ['a Contributor with nothing', CONTRIBUTOR, NONE, ['Semantic models', 'Ontologies', 'Data import']],
      ['a Viewer with one connection', VIEWER, { ...NONE, connections: 1 }, ['Connections', 'Ontologies']],
    ])('%s', async (_who, permissions, counts, expected) => {
      const asked = summaryIs(counts);
      renderShell(1440, { user: as(permissions) });
      // Before the answer nothing is there that could go away again
      expect(expected).toEqual(expect.arrayContaining(build()));
      await waitFor(() => expect(window.localStorage.getItem(`knecta.navigation.${mockUser.id}`)).not.toBeNull());
      expect(build()).toEqual(expected);
      expect(asked.times).toBe(1);
    });

    it('someone who may create connections sees the place for them', async () => {
      summaryIs(NONE, true);
      renderShell(1440, { user: as([...CONTRIBUTOR, 'connections:write']) });
      expect(await screen.findByRole('link', { name: 'Connections' })).toBeInTheDocument();
    });

    it('an administrator sees everything at once, and nothing is asked', () => {
      const asked = summaryIs(NONE);
      renderShell(1440, { user: { ...mockAdminUser, permissions: [...mockAdminUser.permissions, ...CONTRIBUTOR] } });
      expect(build()).toEqual(['Connections', 'Semantic models', 'Ontologies', 'Data import']);
      expect(asked.times).toBe(0);
    });

    it('shows everything when the answer cannot be had', async () => {
      server.use(http.get('*/api/home/summary', () => HttpResponse.json({ message: 'down' }, { status: 500 })));
      renderShell(1440, { user: as(VIEWER) });
      await waitFor(() => expect(build()).toEqual(['Connections', 'Semantic models', 'Ontologies', 'Data import']));
    });

    it('keeps what was known when the next answer cannot be had', async () => {
      window.localStorage.setItem(`knecta.navigation.${mockUser.id}`, JSON.stringify({ connections: false, semanticModels: false, dataImports: false, canCreateConnections: false }));
      let asked = false;
      server.use(http.get('*/api/home/summary', () => { asked = true; return HttpResponse.json({ message: 'down' }, { status: 500 }); }));
      renderShell(1440, { user: as(VIEWER) });
      expect(build()).toEqual(['Ontologies']);
      await waitFor(() => expect(asked).toBe(true));
      await new Promise((r) => setTimeout(r, 20));
      expect(build()).toEqual(['Ontologies']);
    });
  });

  describe('phone bar', () => {
    it('draws three destinations and More, with the rest in the sheet', async () => {
      const user = userEvent.setup();
      renderShell(390, { user: fullUser });
      const bar = screen.getByRole('navigation', { name: 'Main navigation' });
      const actions = within(bar).getAllByRole('button');
      expect(actions.map((a) => a.getAttribute('aria-label'))).toEqual(['Home', 'Chats', 'Ontologies', 'More destinations']);
      expect(within(bar).getByText('Chats')).toBeInTheDocument();

      await user.click(within(bar).getByRole('button', { name: 'More destinations' }));
      const sheet = await screen.findByRole('navigation', { name: 'More destinations' });
      const build = within(sheet).getByRole('list', { name: 'Build' });
      expect(within(build).getAllByRole('link').map((l) => l.textContent)).toEqual(['Connections', 'Semantic models', 'Data import']);
      expect(within(build).queryByRole('link', { name: 'Settings' })).toBeNull();
      expect(within(sheet).getByRole('link', { name: 'Settings' })).toBeInTheDocument();
      expect(within(sheet).queryByRole('link', { name: 'Ontologies' })).toBeNull();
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
