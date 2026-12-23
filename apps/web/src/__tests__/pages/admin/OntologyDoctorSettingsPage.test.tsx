// The Ontology Doctor card's page (OD.13, #581) on the real settings hook: the
// PATCH body and its If-Match, a stale version, and the read-only view.
import { describe, it, expect, beforeEach } from 'vitest';
import { fireEvent, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { http, HttpResponse } from 'msw';
import { server } from '../../mocks/server';
import { render, mockAdminUser } from '../../utils/test-utils';
import OntologyDoctorSettingsPage from '../../../pages/admin/OntologyDoctorSettingsPage';
import { DOCTOR_DEFAULTS } from '../../../components/admin/OntologyDoctorSettingsForm';
import { ADMIN_SECTIONS } from '../../../config/adminSections';

const settings = (version: number, concurrency = 2) => ({
  ui: { allowUserThemeOverride: true },
  features: {},
  ontologyDoctor: { ...DOCTOR_DEFAULTS, full: { ...DOCTOR_DEFAULTS.full, concurrency } },
  updatedAt: '2026-12-20T10:30:00Z',
  updatedBy: null,
  version,
});

let current: ReturnType<typeof settings>;
let patches: { body: unknown; ifMatch: string | null }[];

beforeEach(() => {
  current = settings(4);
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

async function setup(permissions = ['system_settings:read', 'system_settings:write']) {
  render(<OntologyDoctorSettingsPage />, { wrapperOptions: { user: { ...mockAdminUser, permissions } } });
  await screen.findByRole('spinbutton', { name: 'Warehouse checks at once' });
  return userEvent.setup();
}

const concurrency = () => screen.getByRole('spinbutton', { name: 'Warehouse checks at once' });
const save = () => screen.getByRole('button', { name: 'Save Changes' });
const change = (value: string) => fireEvent.change(concurrency(), { target: { value } });

describe('OntologyDoctorSettingsPage', () => {
  it('is an AI card in Administration, readable with system_settings:read', async () => {
    const card = ADMIN_SECTIONS.find((s) => s.label === 'AI')!.cards.find((c) => c.title === 'Ontology Doctor');
    expect(card).toMatchObject({ path: '/admin/settings/ontology-doctor', permission: 'system_settings:read' });
    await setup();
    expect(screen.getByRole('heading', { level: 1, name: 'Ontology Doctor' })).toBeInTheDocument();
  });

  it('sends only ontologyDoctor, with the version in If-Match', async () => {
    const user = await setup();
    change('4');
    await user.click(save());
    expect(await screen.findByText('Settings saved')).toBeInTheDocument();
    expect(patches).toEqual([
      { ifMatch: '4', body: { ontologyDoctor: { ...DOCTOR_DEFAULTS, full: { ...DOCTOR_DEFAULTS.full, concurrency: 4 } } } },
    ]);
    await waitFor(() => expect(save()).toBeDisabled());
  });

  it('uses the new version for the next save', async () => {
    const user = await setup();
    change('4');
    await user.click(save());
    await waitFor(() => expect(patches).toHaveLength(1));
    change('5');
    await waitFor(() => expect(save()).toBeEnabled());
    await user.click(save());
    await waitFor(() => expect(patches).toHaveLength(2));
    expect(patches[1]!.ifMatch).toBe('5');
  });

  it('on a stale version says so and shows the settings as they are now', async () => {
    server.use(
      http.patch('*/api/system-settings', () => {
        current = settings(9, 7);
        return HttpResponse.json({ message: 'Version conflict' }, { status: 409 });
      }),
    );
    const user = await setup();
    change('4');
    await user.click(save());
    expect(await screen.findByText('Settings were updated elsewhere. Please review and try again.')).toBeInTheDocument();
    await waitFor(() => expect(concurrency()).toHaveValue(7));
    expect(save()).toBeDisabled();
  });

  it('shows the API message and keeps the typed value when the save is refused', async () => {
    server.use(http.patch('*/api/system-settings', () => HttpResponse.json({ message: 'Value out of range' }, { status: 400 })));
    const user = await setup();
    change('4');
    await user.click(save());
    expect((await screen.findAllByText('Value out of range')).length).toBeGreaterThan(0);
    expect(concurrency()).toHaveValue(4);
    expect(screen.queryByText('Settings saved')).not.toBeInTheDocument();
  });

  it('is read-only without system_settings:write', async () => {
    await setup(['system_settings:read']);
    expect(screen.getByText('Read-only: you can view these settings but not change them.')).toBeInTheDocument();
    expect(concurrency()).toBeDisabled();
    for (const control of screen.getAllByRole('switch')) expect(control).toBeDisabled();
    expect(save()).toBeDisabled();
    expect(patches).toEqual([]);
  });
});
