// The API reference card's page (#808) on the real settings hook: the switch,
// the links that follow the saved setting, the save and its errors, read-only.
import { describe, it, expect, beforeEach } from 'vitest';
import { screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { http, HttpResponse } from 'msw';
import { server } from '../../mocks/server';
import { render, mockAdminUser } from '../../utils/test-utils';
import ApiReferenceSettingsPage from '../../../pages/admin/ApiReferenceSettingsPage';
import { ADMIN_SECTIONS } from '../../../config/adminSections';

let current: Record<string, unknown> & { version: number };
let patches: { body: unknown; ifMatch: string | null }[];

beforeEach(() => {
  current = {
    ui: { allowUserThemeOverride: true },
    features: {},
    apiDocs: { enabled: true },
    updatedAt: '2026-12-20T10:30:00Z',
    updatedBy: null,
    version: 4,
  };
  patches = [];
  server.use(
    http.get('*/api/system-settings', () => HttpResponse.json({ data: current })),
    http.patch('*/api/system-settings', async ({ request }) => {
      const body = (await request.json()) as object;
      patches.push({ body, ifMatch: request.headers.get('If-Match') });
      current = { ...current, ...body, version: current.version + 1 };
      return HttpResponse.json({ data: current });
    }),
  );
});

const toggle = () => screen.getByRole('switch', { name: 'Show the API reference' });
const save = () => screen.getByRole('button', { name: 'Save Changes' });
const LINKS = [
  ['Open the API reference', '/api/docs'],
  ['Open the OpenAPI document', '/api/openapi.json'],
] as const;

async function setup(permissions = ['system_settings:read', 'system_settings:write']) {
  render(<ApiReferenceSettingsPage />, { wrapperOptions: { user: { ...mockAdminUser, permissions } } });
  await screen.findByRole('switch', { name: 'Show the API reference' });
  return userEvent.setup();
}

function expectLinksOn() {
  for (const [name, href] of LINKS) {
    const link = screen.getByRole('link', { name });
    expect(link).toHaveAttribute('href', href);
    expect(link).toHaveAttribute('target', '_blank');
    expect(link).toHaveAttribute('rel', 'noopener noreferrer');
  }
}

function expectLinksOff() {
  for (const [name] of LINKS) {
    expect(screen.queryByRole('link', { name })).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name })).toBeDisabled();
  }
}

describe('ApiReferenceSettingsPage', () => {
  it('is a Platform card in Administration, readable with system_settings:read', async () => {
    const card = ADMIN_SECTIONS.find((s) => s.label === 'Platform')!.cards.find((c) => c.title === 'API reference');
    expect(card).toMatchObject({ path: '/admin/settings/api-reference', permission: 'system_settings:read' });
    await setup();
    expect(screen.getByRole('heading', { level: 1, name: 'API reference' })).toBeInTheDocument();
  });

  it('shows the switch on, says who can read the reference, and opens both documents in a new tab', async () => {
    await setup();
    expect(toggle()).toBeChecked();
    expect(save()).toBeDisabled();
    expect(screen.getByText(/anyone who can reach this address can read the reference without signing in/)).toBeInTheDocument();
    expect(screen.getByText(/the API keeps working/)).toBeInTheDocument();
    expectLinksOn();
  });

  it('shows the switch off with both links disabled', async () => {
    current.apiDocs = { enabled: false };
    await setup();
    expect(toggle()).not.toBeChecked();
    expectLinksOff();
    expect(screen.getByText('The reference is off, so there is nothing to open.')).toBeInTheDocument();
  });

  it('shows how to use a personal access token, with a placeholder and this origin', async () => {
    await setup();
    const example = screen.getByLabelText('example request');
    expect(example).toHaveTextContent('Authorization: Bearer pat_YOUR_TOKEN');
    expect(example).toHaveTextContent(`${window.location.origin}/api/auth/me`);
    expect(screen.getByRole('link', { name: 'Manage your access tokens' })).toHaveAttribute('href', '/settings/tokens');
  });

  it('saves only apiDocs, with the version in If-Match, and the links follow the saved setting', async () => {
    const user = await setup();
    await user.click(toggle());
    expect(toggle()).not.toBeChecked();
    // Not saved yet: the reference is still served.
    expectLinksOn();
    await user.click(save());
    expect(await screen.findByText('Settings saved')).toBeInTheDocument();
    expect(patches).toEqual([{ ifMatch: '4', body: { apiDocs: { enabled: false } } }]);
    expectLinksOff();
    await waitFor(() => expect(save()).toBeDisabled());
  });

  it('shows the API message and leaves the links when the save is refused', async () => {
    server.use(http.patch('*/api/system-settings', () => HttpResponse.json({ message: 'Could not save now' }, { status: 500 })));
    const user = await setup();
    await user.click(toggle());
    await user.click(save());
    expect((await screen.findAllByText('Could not save now')).length).toBeGreaterThan(0);
    expect(screen.queryByText('Settings saved')).not.toBeInTheDocument();
    expect(toggle()).not.toBeChecked();
    expect(save()).toBeEnabled();
    expectLinksOn();
  });

  it('is read-only without system_settings:write', async () => {
    const user = await setup(['system_settings:read']);
    expect(screen.getByText('Read-only: you can view these settings but not change them.')).toBeInTheDocument();
    expect(toggle()).toBeDisabled();
    expect(save()).toBeDisabled();
    expectLinksOn();
    await user.click(screen.getByRole('button', { name: 'Copy example request' }));
    expect(patches).toEqual([]);
  });
});
