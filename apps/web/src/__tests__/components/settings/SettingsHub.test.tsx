import { describe, it, expect, afterEach } from 'vitest';
import { screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { Route, Routes, useLocation } from 'react-router-dom';
import SettingsIcon from '@mui/icons-material/Settings';
import { render, mockUser, mockAdminUser, type MockUser } from '../../utils/test-utils';
import { mockViewportWidth } from '../../utils/viewport';
import { SettingsHub } from '../../../components/settings/SettingsHub';
import type { SettingsSectionDef } from '../../../components/settings/registry';
import { ADMIN_SECTIONS } from '../../../config/adminSections';

const SECTIONS: SettingsSectionDef[] = [
  {
    label: 'Account',
    cards: [
      { title: 'Profile', description: 'Your name and image.', Icon: SettingsIcon, path: '/hub/profile' },
      { title: 'Appearance', description: 'Light or dark.', Icon: SettingsIcon, path: '/hub/appearance' },
    ],
  },
  {
    label: 'Secret',
    cards: [{ title: 'Jobs', description: 'Background jobs.', Icon: SettingsIcon, path: '/hub/jobs', permission: 'jobs:read' }],
  },
  {
    label: 'Later',
    cards: [{ title: 'Billing', description: 'Invoices.', Icon: SettingsIcon, path: '/hub/billing', disabled: true }],
  },
];

function Where() {
  return <div data-testid="where">{useLocation().pathname}</div>;
}

let restore: (() => void) | null = null;

function renderHub(width: number, user: MockUser = mockUser, sections = SECTIONS) {
  restore = mockViewportWidth(width);
  return render(
    <Routes>
      <Route path="/hub" element={<SettingsHub sections={sections} title="Settings" subtitle="Your preferences." />} />
      <Route path="*" element={<Where />} />
    </Routes>,
    { wrapperOptions: { route: '/hub', user } },
  );
}

describe('SettingsHub', () => {
  afterEach(() => {
    restore?.();
    restore = null;
  });

  it('renders the title as the page heading, the subtitle and the search field', () => {
    renderHub(1024);
    expect(screen.getByRole('heading', { level: 1, name: 'Settings' })).toBeInTheDocument();
    expect(screen.getByText('Your preferences.')).toBeInTheDocument();
    expect(screen.getByRole('textbox', { name: 'Search settings' })).toHaveAttribute('placeholder', 'Search settings');
  });

  it('draws a card grid with overline group labels from sm up', () => {
    const { container } = renderHub(1024);
    expect(screen.getByRole('heading', { level: 2, name: 'Account' })).toBeInTheDocument();
    expect(container.querySelectorAll('.MuiCard-root')).toHaveLength(3);
    expect(container.querySelector('.MuiList-root')).toBeNull();
    const profile = screen.getByRole('button', { name: /Profile/ });
    expect(within(profile).getByText('Your name and image.')).toBeInTheDocument();
  });

  it('draws a drill-down list below sm, with chevrons and no descriptions', () => {
    const { container } = renderHub(390);
    expect(container.querySelectorAll('.MuiCard-root')).toHaveLength(0);
    expect(container.querySelectorAll('.MuiListItemButton-root')).toHaveLength(3);
    expect(screen.queryByText('Your name and image.')).toBeNull();
    expect(screen.getAllByTestId('ChevronRightIcon')).toHaveLength(2);
  });

  it('navigates to the card page from the grid', async () => {
    const user = userEvent.setup();
    renderHub(1024);
    await user.click(screen.getByRole('button', { name: /Appearance/ }));
    expect(screen.getByTestId('where')).toHaveTextContent('/hub/appearance');
  });

  it('navigates to the card page from the list', async () => {
    const user = userEvent.setup();
    renderHub(390);
    await user.click(screen.getByRole('button', { name: 'Profile' }));
    expect(screen.getByTestId('where')).toHaveTextContent('/hub/profile');
  });

  it('marks a disabled card "Coming soon" and never makes it clickable', () => {
    renderHub(1024);
    expect(screen.getByText('Coming soon')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /Billing/ })).toBeNull();
  });

  it('marks a disabled row "Coming soon" and disables it below sm', () => {
    renderHub(390);
    expect(screen.getByRole('button', { name: /Billing/ })).toHaveAttribute('aria-disabled', 'true');
    expect(screen.getByText('Coming soon')).toBeInTheDocument();
  });

  it('hides cards the viewer may not see, and their empty group', () => {
    renderHub(1024);
    expect(screen.queryByText('Jobs')).toBeNull();
    expect(screen.queryByText('Secret')).toBeNull();
  });

  it('shows permitted cards', () => {
    renderHub(1024, { ...mockUser, permissions: [...mockUser.permissions, 'jobs:read'] });
    expect(screen.getByRole('button', { name: /Jobs/ })).toBeInTheDocument();
  });

  it('filters by title as the user types and clears with the clear button', async () => {
    const user = userEvent.setup();
    renderHub(1024);
    const search = screen.getByRole('textbox', { name: 'Search settings' });
    expect(screen.queryByRole('button', { name: 'Clear settings search' })).toBeNull();
    await user.type(search, 'prof');
    expect(screen.getByRole('button', { name: /Profile/ })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /Appearance/ })).toBeNull();
    await user.click(screen.getByRole('button', { name: 'Clear settings search' }));
    expect(search).toHaveValue('');
    expect(screen.getByRole('button', { name: /Appearance/ })).toBeInTheDocument();
  });

  it('says so when nothing matches', async () => {
    const user = userEvent.setup();
    renderHub(1024);
    await user.type(screen.getByRole('textbox', { name: 'Search settings' }), '  nothing  ');
    expect(screen.getByText('No settings match “nothing”.')).toBeInTheDocument();
    expect(screen.queryByText('Account')).toBeNull();
  });

  it('shows a plain viewer no administration card', () => {
    renderHub(1024, mockUser, ADMIN_SECTIONS);
    expect(document.querySelectorAll('.MuiCard-root')).toHaveLength(0);
  });

  it('shows an admin the administration cards their permissions allow', () => {
    renderHub(1024, mockAdminUser, ADMIN_SECTIONS);
    for (const name of ['Users', 'Groups', 'Access review', 'Agent configuration', 'Web search', 'Interface', 'API reference', 'About']) {
      expect(screen.getByRole('button', { name: new RegExp(name.replace(/[()]/g, '\\$&')) })).toBeInTheDocument();
    }
    expect(screen.queryByText('Feature flags')).toBeNull();
    expect(screen.queryByText('Advanced (JSON)')).toBeNull();
    // mockAdminUser has neither allowlist:read nor llm_providers:read.
    expect(screen.queryByText('Allowlist')).toBeNull();
    expect(screen.queryByText('LLM providers')).toBeNull();
  });
});
