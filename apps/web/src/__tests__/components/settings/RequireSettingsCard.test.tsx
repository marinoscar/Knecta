import { describe, it, expect } from 'vitest';
import { screen } from '@testing-library/react';
import { Route, Routes, useLocation } from 'react-router-dom';
import SettingsIcon from '@mui/icons-material/Settings';
import { render, mockUser, mockAdminUser, type MockUser } from '../../utils/test-utils';
import { RequireSettingsCard } from '../../../components/settings/RequireSettingsCard';
import type { SettingsSectionDef } from '../../../components/settings/registry';
import { ADMIN_SECTIONS } from '../../../config/adminSections';

const SECTIONS: SettingsSectionDef[] = [
  {
    label: 'Group',
    cards: [
      { title: 'Open', description: 'o', Icon: SettingsIcon, path: '/hub/open', permission: 'open:read' },
      { title: 'Closed', description: 'c', Icon: SettingsIcon, path: '/hub/closed', permission: 'closed:read' },
      { title: 'Soon', description: 's', Icon: SettingsIcon, path: '/hub/soon', disabled: true },
    ],
  },
];

function Where({ label }: { label: string }) {
  return (
    <div>
      {label} at {useLocation().pathname}
    </div>
  );
}

function renderAt(route: string, user: MockUser, sections = SECTIONS, hubPath = '/hub') {
  return render(
    <Routes>
      <Route element={<RequireSettingsCard sections={sections} hubPath={hubPath} />}>
        <Route path={`${hubPath}/*`} element={<Where label="page" />} />
        <Route path={hubPath} element={<Where label="hub" />} />
      </Route>
      <Route path="/" element={<Where label="home" />} />
    </Routes>,
    { wrapperOptions: { route, user } },
  );
}

/** Without the always-visible "Coming soon" card, so a viewer can see nothing at all. */
const GATED_ONLY: SettingsSectionDef[] = [{ label: 'Group', cards: SECTIONS[0].cards.filter((c) => !c.disabled) }];

const withPermissions = (...permissions: string[]): MockUser => ({ ...mockUser, permissions });

describe('RequireSettingsCard', () => {
  it('renders a card page the viewer may see', () => {
    renderAt('/hub/open', withPermissions('open:read'));
    expect(screen.getByText('page at /hub/open')).toBeInTheDocument();
  });

  it('sends a viewer back to the hub from a card they may not see', () => {
    renderAt('/hub/closed', withPermissions('open:read'));
    expect(screen.getByText('hub at /hub')).toBeInTheDocument();
  });

  it('never renders a disabled card page', () => {
    renderAt('/hub/soon', withPermissions('open:read'));
    expect(screen.getByText('hub at /hub')).toBeInTheDocument();
  });

  it('renders the hub while it shows at least one card', () => {
    renderAt('/hub', withPermissions('open:read'));
    expect(screen.getByText('hub at /hub')).toBeInTheDocument();
  });

  it('sends a viewer who sees no card home from the hub', () => {
    renderAt('/hub', withPermissions(), GATED_ONLY);
    expect(screen.getByText('home at /')).toBeInTheDocument();
  });

  it('sends a viewer who sees no card home from a card page too', () => {
    renderAt('/hub/closed', withPermissions(), GATED_ONLY);
    expect(screen.getByText('home at /')).toBeInTheDocument();
  });

  describe('with the administration registry', () => {
    it('denies a viewer without system_settings:read every system page and the hub', () => {
      renderAt('/admin/settings/web-search', mockUser, ADMIN_SECTIONS, '/admin/settings');
      expect(screen.getByText('home at /')).toBeInTheDocument();
    });

    it('opens About for a viewer with system_settings:read', () => {
      renderAt('/admin/settings/about', withPermissions('system_settings:read'), ADMIN_SECTIONS, '/admin/settings');
      expect(screen.getByText('page at /admin/settings/about')).toBeInTheDocument();
    });

    it('denies About to a viewer without system_settings:read', () => {
      renderAt('/admin/settings/about', mockUser, ADMIN_SECTIONS, '/admin/settings');
      expect(screen.getByText('home at /')).toBeInTheDocument();
    });

    it('opens Diagnostics with data_agent:diagnostics', () => {
      renderAt('/admin/settings/diagnostics', withPermissions('data_agent:diagnostics'), ADMIN_SECTIONS, '/admin/settings');
      expect(screen.getByText('page at /admin/settings/diagnostics')).toBeInTheDocument();
    });

    it('sends an administrator without data_agent:diagnostics from Diagnostics to the hub', () => {
      renderAt('/admin/settings/diagnostics', mockAdminUser, ADMIN_SECTIONS, '/admin/settings');
      expect(screen.getByText('hub at /admin/settings')).toBeInTheDocument();
    });

    it.each(['/admin/settings/ai-usage', '/admin/settings/ai-usage/users/u-1'])('opens %s only with ai_usage:read', (path) => {
      const { unmount } = renderAt(path, withPermissions('ai_usage:read'), ADMIN_SECTIONS, '/admin/settings');
      expect(screen.getByText(`page at ${path}`)).toBeInTheDocument();
      unmount();
      renderAt(path, mockAdminUser, ADMIN_SECTIONS, '/admin/settings');
      expect(screen.getByText('hub at /admin/settings')).toBeInTheDocument();
    });

    it('opens Token budgets with system_settings:read only', () => {
      const { unmount } = renderAt('/admin/settings/token-budgets', withPermissions('system_settings:read'), ADMIN_SECTIONS, '/admin/settings');
      expect(screen.getByText('page at /admin/settings/token-budgets')).toBeInTheDocument();
      unmount();
      renderAt('/admin/settings/token-budgets', withPermissions('users:write'), ADMIN_SECTIONS, '/admin/settings');
      expect(screen.getByText('home at /')).toBeInTheDocument();
    });

    it('denies a viewer without users:read the users page', () => {
      renderAt('/admin/settings/users', withPermissions('user_settings:read'), ADMIN_SECTIONS, '/admin/settings');
      expect(screen.getByText('home at /')).toBeInTheDocument();
    });

    it('lets an admin with users:read open the users page', () => {
      renderAt('/admin/settings/users', mockAdminUser, ADMIN_SECTIONS, '/admin/settings');
      expect(screen.getByText('page at /admin/settings/users')).toBeInTheDocument();
    });

    it('lets a non-admin with system_settings:read open the system pages, read-only roles included', () => {
      renderAt('/admin/settings/interface', withPermissions('system_settings:read'), ADMIN_SECTIONS, '/admin/settings');
      expect(screen.getByText('page at /admin/settings/interface')).toBeInTheDocument();
    });

    it('sends that viewer to the hub from the users page, which needs the admin role', () => {
      renderAt('/admin/settings/users', withPermissions('system_settings:read', 'users:read'), ADMIN_SECTIONS, '/admin/settings');
      expect(screen.getByText('hub at /admin/settings')).toBeInTheDocument();
    });

    it('keeps a contributor with llm_providers:read out of the admin LLM providers page', () => {
      renderAt('/admin/settings/llm-providers', withPermissions('llm_providers:read'), ADMIN_SECTIONS, '/admin/settings');
      expect(screen.getByText('home at /')).toBeInTheDocument();
    });
  });
});
