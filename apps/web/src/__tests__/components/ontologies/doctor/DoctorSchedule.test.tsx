/**
 * The Schedule section of the Doctor tab and "Next check-up" on the verdict
 * card (OD.13).
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { http, HttpResponse } from 'msw';
import { useLocation } from 'react-router-dom';
import { server } from '../../../mocks/server';
import { render } from '../../../utils/test-utils';
import OntologyDetailPage from '../../../../pages/OntologyDetailPage';
import { ConfirmProvider, formatDayTime, setPreferredTimeZone } from '../../../../ui';
import { formatWhen } from '../../../../components/ontologies/doctor/doctorTime';
import type { DoctorOverview, DoctorSchedule } from '../../../../services/ontologyDoctor';
import { overview } from './fixtures';

let denied: string[] = [];

vi.mock('react-router-dom', async () => {
  const actual = await vi.importActual('react-router-dom');
  return { ...actual, useNavigate: () => vi.fn(), useParams: () => ({ id: 'onto-1' }) };
});
vi.mock('../../../../hooks/usePermissions', () => ({
  usePermissions: () => ({ hasPermission: (perm: string) => !denied.includes(perm) }),
}));
vi.mock('cytoscape', () => import('../../../helpers/cytoscapeMock').then((m) => m.cytoscapeModule()));
vi.mock('cytoscape-dagre', () => import('../../../helpers/cytoscapeMock').then((m) => m.dagreModule()));

const NEXT_QUICK = '2026-12-24T06:00:00Z';
const NEXT_FULL = '2026-12-27T02:00:00Z';

const schedule = (over: Partial<DoctorSchedule> = {}): DoctorSchedule => ({
  quickEnabled: true,
  fullEnabled: false,
  onChangeEnabled: true,
  emailEnabled: false,
  emailAvailable: false,
  quickTime: '06:00',
  quickTimeZone: 'UTC',
  fullWeekday: 0,
  fullTime: '02:00',
  fullTimeZone: 'UTC',
  nextQuickAt: NEXT_QUICK,
  nextFullAt: null,
  ...over,
});

let stored: DoctorSchedule;
let state: DoctorOverview;
let puts: unknown[];
let overviewReads: number;

beforeEach(() => {
  denied = [];
  stored = schedule();
  state = overview();
  puts = [];
  overviewReads = 0;
  server.use(
    http.get('*/api/ontologies/:id/doctor', () => {
      overviewReads += 1;
      return HttpResponse.json({ data: state });
    }),
    http.get('*/api/ontologies/:id/doctor/schedule', () => HttpResponse.json({ data: stored })),
    http.put('*/api/ontologies/:id/doctor/schedule', async ({ request }) => {
      const body = (await request.json()) as Partial<DoctorSchedule>;
      puts.push(body);
      stored = { ...stored, ...body };
      return HttpResponse.json({ data: stored });
    }),
    http.get('*/api/ontologies/:id/doctor/runs/:runId/findings', () =>
      HttpResponse.json({ data: { items: [], total: 0, page: 1, pageSize: 50, counts: { breaking: 0, degraded: 0, inconclusive: 0, info: 0 }, groups: [] } }),
    ),
  );
});

function Address() {
  return <output data-testid="address">{useLocation().search}</output>;
}

function renderTab(route = '/ontologies/onto-1?section=doctor&view=schedule') {
  const user = userEvent.setup();
  render(
    <ConfirmProvider>
      <OntologyDetailPage />
      <Address />
    </ConfirmProvider>,
    { wrapperOptions: { route } },
  );
  return { user };
}

const section = () => screen.findByRole('region', { name: 'Schedule' });
const sw = (name: RegExp) => screen.getByRole('switch', { name });
const quick = () => sw(/^Quick check-up, /);
const full = () => sw(/^Full examination, /);
const onChange = () => sw(/^Quick check-up after a model edit/);
const email = () => sw(/^Email administrators/);

describe('the Schedule section', () => {
  it('shows the four switches as stored, with their words', async () => {
    renderTab();
    const region = await section();
    expect(within(region).getAllByRole('switch')).toHaveLength(4);
    expect(quick()).toBeChecked();
    expect(full()).not.toBeChecked();
    expect(onChange()).toBeChecked();
    expect(email()).not.toBeChecked();
    expect(quick()).toHaveAccessibleDescription(/Runs no query on your data\./);
    expect(full()).toHaveAccessibleDescription(/Read-only, but it uses warehouse compute\./);
  });

  it('shows the next quick check-up in local and UTC time', async () => {
    renderTab();
    await section();
    expect(quick()).toHaveAccessibleDescription(new RegExp(`Next: ${formatDayTime(NEXT_QUICK)} \\(06:00 UTC\\)\\.`));
  });

  it('says why there is no next time when the API gives none', async () => {
    stored = schedule({ nextQuickAt: null, fullEnabled: true });
    renderTab();
    await section();
    expect(quick()).toHaveAccessibleDescription(/No next time: scheduled check-ups are switched off/);
    expect(full()).toHaveAccessibleDescription(/No next time: scheduled check-ups are switched off/);
  });

  it('shows no next time for a switch that is off', async () => {
    stored = schedule({ quickEnabled: false });
    renderTab();
    await section();
    for (const control of [quick(), full()]) expect(control).not.toHaveAccessibleDescription(/next time|Next:/i);
  });

  it('shows the next full examination when the API plans one', async () => {
    stored = schedule({ fullEnabled: true, nextFullAt: NEXT_FULL });
    renderTab();
    await section();
    expect(full()).toHaveAccessibleDescription(new RegExp(`Next: ${formatDayTime(NEXT_FULL)} \\(02:00 UTC\\)\\.`));
  });

  it('shows the next full examination once its switch is saved', async () => {
    server.use(
      http.put('*/api/ontologies/:id/doctor/schedule', async ({ request }) => {
        stored = { ...stored, ...((await request.json()) as Partial<DoctorSchedule>), nextFullAt: NEXT_FULL };
        return HttpResponse.json({ data: stored });
      }),
    );
    const { user } = renderTab();
    await section();
    expect(full()).not.toHaveAccessibleDescription(/Next/);
    await user.click(full());
    await waitFor(() => expect(full()).toHaveAccessibleDescription(/Next: .* \(02:00 UTC\)\./));
    expect(full()).toBeChecked();
  });

  it('shows no next full examination while the Doctor is off', async () => {
    state = overview({ enabled: false });
    stored = schedule({ fullEnabled: true, nextQuickAt: null });
    renderTab();
    await screen.findByText(/The Doctor is switched off in Administration/);
    expect(full()).toBeChecked();
    expect(full()).not.toHaveAccessibleDescription(/next time|Next:/i);
  });

  it.each([
    ['quickEnabled', quick, false],
    ['fullEnabled', full, true],
    ['onChangeEnabled', onChange, false],
  ] as const)('sends all four switches when %s changes', async (key, control, value) => {
    const { user } = renderTab();
    await section();
    await user.click(control());
    expect(await screen.findByText('Schedule saved')).toBeInTheDocument();
    expect(puts).toEqual([{ quickEnabled: true, fullEnabled: false, onChangeEnabled: true, emailEnabled: false, [key]: value }]);
    await waitFor(() => expect(control()).toBeEnabled());
    expect((control() as HTMLInputElement).checked).toBe(value);
  });

  it('reads the Doctor again after a save, so the next check-up is current', async () => {
    const { user } = renderTab();
    await section();
    const before = overviewReads;
    await user.click(onChange());
    await waitFor(() => expect(overviewReads).toBeGreaterThan(before));
  });

  it('flips at once, locks the switches while saving, and reverts with the error when the save fails', async () => {
    let fail!: () => void;
    const gate = new Promise<void>((resolve) => (fail = resolve));
    server.use(
      http.put('*/api/ontologies/:id/doctor/schedule', async () => {
        await gate;
        return HttpResponse.json({ message: 'The schedule could not be stored' }, { status: 500 });
      }),
    );
    const { user } = renderTab();
    await section();
    await user.click(quick());
    expect(quick()).not.toBeChecked();
    for (const control of [quick(), full(), onChange(), email()]) expect(control).toBeDisabled();
    fail();
    expect(await screen.findByText('The schedule could not be stored')).toBeInTheDocument();
    await waitFor(() => expect(quick()).toBeChecked());
    expect(quick()).toBeEnabled();
    expect(screen.queryByText('Schedule saved')).not.toBeInTheDocument();
  });

  it('shows a load error and reads again on retry', async () => {
    let calls = 0;
    server.use(
      http.get('*/api/ontologies/:id/doctor/schedule', () => {
        calls += 1;
        return calls === 1 ? HttpResponse.json({ message: 'Schedule unreadable' }, { status: 500 }) : HttpResponse.json({ data: stored });
      }),
    );
    const { user } = renderTab();
    expect(await screen.findByText('Schedule unreadable')).toBeInTheDocument();
    expect(screen.queryByRole('region', { name: 'Schedule' })).not.toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: /retry/i }));
    expect(await section()).toBeInTheDocument();
    expect(screen.queryByText('Schedule unreadable')).not.toBeInTheDocument();
  });

  it('is read-only without ontologies:write', async () => {
    denied = ['ontologies:write'];
    renderTab();
    const region = await section();
    for (const control of within(region).getAllByRole('switch')) expect(control).toBeDisabled();
    expect(within(region).getByText(/Read-only: only someone who may edit ontologies/)).toBeInTheDocument();
  });

  it('keeps the email switch disabled with its reason while email cannot be sent', async () => {
    renderTab();
    await section();
    expect(email()).toBeDisabled();
    expect(email()).toHaveAccessibleDescription(/Email is not configured on this deployment/);
  });

  it('keeps a stored email choice when another switch is saved while email cannot be sent', async () => {
    stored = schedule({ emailEnabled: true });
    const { user } = renderTab();
    await section();
    expect(email()).toBeDisabled();
    await user.click(quick());
    await waitFor(() => expect(puts).toEqual([{ quickEnabled: false, fullEnabled: false, onChangeEnabled: true, emailEnabled: true }]));
  });

  it('enables the email switch once email can be sent', async () => {
    stored = schedule({ emailAvailable: true });
    const { user } = renderTab();
    await section();
    expect(email()).toBeEnabled();
    expect(email()).not.toHaveAccessibleDescription(/not configured/);
    await user.click(email());
    await waitFor(() => expect(puts).toEqual([{ quickEnabled: true, fullEnabled: false, onChangeEnabled: true, emailEnabled: true }]));
  });

  it('says that nothing starts while the Doctor is off, keeps the choices editable and shows no next time', async () => {
    state = overview({ enabled: false });
    renderTab();
    expect(await screen.findByText(/The Doctor is switched off in Administration, so no check-up starts/)).toBeInTheDocument();
    expect(quick()).toBeChecked();
    expect(quick()).toBeEnabled();
    expect(quick()).not.toHaveAccessibleDescription(/Next/);
  });

  it('links to the system settings only for someone who may read them', async () => {
    renderTab();
    const region = await section();
    expect(within(region).getByRole('link', { name: 'Open the settings' })).toHaveAttribute('href', '/admin/settings/ontology-doctor');
  });

  it('has no settings link without system_settings:read', async () => {
    denied = ['system_settings:read'];
    renderTab();
    const region = await section();
    expect(within(region).queryByRole('link', { name: 'Open the settings' })).not.toBeInTheDocument();
  });
});

describe('the times of the schedule, for the reader', () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date'] });
    // Saturday, 2026-12-26.
    vi.setSystemTime(new Date('2026-12-26T18:00:00Z'));
    stored = schedule({ quickTimeZone: 'America/Mexico_City', fullTimeZone: 'Europe/Madrid' });
  });
  afterEach(() => {
    setPreferredTimeZone(null);
    vi.useRealTimers();
  });

  it('in Mexico City: their clock, the zone of a schedule that differs, and UTC', async () => {
    setPreferredTimeZone('America/Mexico_City');
    renderTab();
    await section();
    expect(screen.getByRole('switch', { name: 'Quick check-up, every day at 06:00 (your time)' })).toHaveAccessibleDescription(
      /^12:00 UTC\. /,
    );
    // Sunday 02:00 in Madrid is Saturday evening in Mexico City.
    expect(screen.getByRole('switch', { name: 'Full examination, every Saturday at 19:00 (your time)' })).toHaveAccessibleDescription(
      /^Schedule zone: Europe\/Madrid\. Sunday 01:00 UTC\. /,
    );
  });

  it('in Madrid: the same runs on their clock', async () => {
    setPreferredTimeZone('Europe/Madrid');
    renderTab();
    await section();
    expect(screen.getByRole('switch', { name: 'Quick check-up, every day at 13:00 (your time)' })).toHaveAccessibleDescription(
      /^Schedule zone: America\/Mexico_City\. 12:00 UTC\. /,
    );
    expect(screen.getByRole('switch', { name: 'Full examination, every Sunday at 02:00 (your time)' })).toHaveAccessibleDescription(
      /^Sunday 01:00 UTC\. /,
    );
  });
});

describe('Next check-up on the verdict card', () => {
  it('links to the Schedule section', async () => {
    state = overview({ nextRunAt: NEXT_QUICK });
    const { user } = renderTab('/ontologies/onto-1?section=doctor');
    const card = await screen.findByRole('region', { name: 'Verdict' });
    await user.click(within(card).getByRole('link', { name: `Next check-up ${formatWhen(NEXT_QUICK)}` }));
    expect(await section()).toBeInTheDocument();
    expect(new URLSearchParams(screen.getByTestId('address').textContent!).get('view')).toBe('schedule');
  });

  it.each([null, undefined])('is absent when nextRunAt is %s', async (nextRunAt) => {
    state = overview({ nextRunAt });
    renderTab('/ontologies/onto-1?section=doctor');
    const card = await screen.findByRole('region', { name: 'Verdict' });
    expect(within(card).queryByText(/Next check-up/)).not.toBeInTheDocument();
  });
});
