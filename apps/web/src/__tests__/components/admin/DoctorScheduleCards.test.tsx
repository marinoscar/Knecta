// The schedule part of Administration > Ontology Doctor (TZ.9, #1159), on the
// real settings hook, for readers in Mexico City and Madrid.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { http, HttpResponse } from 'msw';
import { server } from '../../mocks/server';
import { globalSchedule, SCHEDULE_NOW, serveDoctorSchedule } from '../../mocks/doctorSchedule';
import { mockAdminUser, render } from '../../utils/test-utils';
import OntologyDoctorSettingsPage from '../../../pages/admin/OntologyDoctorSettingsPage';
import { DOCTOR_DEFAULTS } from '../../../components/admin/OntologyDoctorSettingsForm';
import type { DoctorGlobalSchedule } from '../../../services/ontologyDoctor';
import type { OntologyDoctorSystemSettings } from '../../../types';
import { setPreferredTimeZone } from '../../../ui';

const MEXICO = 'America/Mexico_City';
const MADRID = 'Europe/Madrid';

let stored: OntologyDoctorSystemSettings['schedule'];
let info: DoctorGlobalSchedule;
let patches: unknown[];
let asked: string[];

/** Store the schedule, with what the API says about it. */
function given(schedule: Partial<OntologyDoctorSystemSettings['schedule']>, about: Parameters<typeof globalSchedule>[0] = {}) {
  stored = { ...DOCTOR_DEFAULTS.schedule, ...schedule };
  info = globalSchedule({
    quick: { time: stored.quickTime, timeZone: stored.quickTimeZone, ...about.quick },
    full: { time: stored.fullTime, timeZone: stored.fullTimeZone, weekday: stored.fullWeekday, ...about.full },
  });
}

/** Both set: the quick one in Mexico City by nobody on record, the full one in Madrid by a person. */
const bothSet = () =>
  given(
    { quickTimeZone: MEXICO, fullTimeZone: MADRID },
    {
      quick: { source: 'set' },
      full: { source: 'set', changedBy: { id: 'u-2', displayName: 'Lucía Fernández' }, changedAt: '2026-12-03T15:00:00Z' },
    },
  );

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(SCHEDULE_NOW);
  patches = [];
  given({});
  asked = serveDoctorSchedule(() => info);
  let version = 3;
  server.use(
    http.get('*/api/system-settings', () =>
      HttpResponse.json({ data: { ui: {}, features: {}, ontologyDoctor: { ...DOCTOR_DEFAULTS, schedule: stored }, updatedAt: '2026-12-20T10:30:00Z', updatedBy: null, version } }),
    ),
    http.patch('*/api/system-settings', async ({ request }) => {
      const body = (await request.json()) as { ontologyDoctor: { schedule?: Partial<typeof stored> } };
      patches.push(body.ontologyDoctor.schedule);
      stored = { ...stored, ...body.ontologyDoctor.schedule };
      version += 1;
      return HttpResponse.json({ data: { ui: {}, features: {}, ontologyDoctor: { ...DOCTOR_DEFAULTS, schedule: stored }, updatedAt: '2026-12-26T18:00:00Z', updatedBy: null, version } });
    }),
  );
});

afterEach(() => {
  setPreferredTimeZone(null);
  vi.useRealTimers();
});

async function open(zone: string, permissions = ['system_settings:read', 'system_settings:write']) {
  setPreferredTimeZone(zone);
  render(<OntologyDoctorSettingsPage />, { wrapperOptions: { user: { ...mockAdminUser, permissions } } });
  await screen.findByRole('region', { name: 'Daily quick check-up' });
  return userEvent.setup({ advanceTimers: () => {} });
}

const quick = () => within(screen.getByRole('region', { name: 'Daily quick check-up' }));
const full = () => within(screen.getByRole('region', { name: 'Weekly full examination' }));
const figure = (card: ReturnType<typeof quick>, name: string) => card.getByRole('group', { name });
const zoneOf = (card: ReturnType<typeof quick>) => figure(card, 'Time zone of this schedule');
const time = (card: ReturnType<typeof quick>) => card.getByLabelText('Runs at');
const type = (card: ReturnType<typeof quick>, value: string) => fireEvent.change(time(card), { target: { value } });
const save = () => screen.getByRole('button', { name: 'Save Changes' });
const NOTICE = 'This schedule is not in your time zone';

describe('a reader in Mexico City', () => {
  beforeEach(bothSet);

  it('sees the clock time, the zone, the UTC time and the next run of each schedule', async () => {
    await open(MEXICO);
    expect(time(quick())).toHaveValue('06:00');
    expect(quick().getByText('A clock time in the zone beside it.')).toBeInTheDocument();
    expect(zoneOf(quick())).toHaveTextContent('America/Mexico_City (UTC\u22126)');
    expect(quick().getByText('Your profile time zone.')).toBeInTheDocument();
    await waitFor(() => expect(figure(quick(), 'In UTC, as stored')).toHaveTextContent('12:00 UTC, every day'));
    expect(figure(quick(), 'Next run, in your time')).toHaveTextContent('tomorrow 06:00');
    expect(quick().queryByText(NOTICE)).not.toBeInTheDocument();

    await waitFor(() => expect(figure(full(), 'In UTC, as stored')).toHaveTextContent('Sunday 01:00 UTC'));
    expect(figure(full(), 'Next run, in your time')).toHaveTextContent('today 19:00');
    expect(full().getByText('Set by Lucía Fernández on Dec 3.')).toBeInTheDocument();
    expect(full().getByRole('alert')).toHaveTextContent(
      `${NOTICE}It runs at 02:00 in Madrid, which is Saturday 19:00 for you. Changing your profile never moves a schedule.`,
    );
    expect(screen.getByRole('region', { name: 'How schedule times work' })).toHaveTextContent('Existing schedules are kept');
    expect(save()).toBeDisabled();
  });

  it('uses their zone with the same clock time, and sends only the zone', async () => {
    const user = await open(MEXICO);
    await user.click(full().getByRole('button', { name: 'Use my time zone' }));
    expect(time(full())).toHaveValue('02:00');
    expect(zoneOf(full())).toHaveTextContent(MEXICO);
    expect(full().queryByText(NOTICE)).not.toBeInTheDocument();
    await waitFor(() => expect(figure(full(), 'In UTC, as stored')).toHaveTextContent('Sunday 08:00 UTC'));
    expect(patches).toEqual([]);
    await user.click(save());
    await waitFor(() => expect(patches).toEqual([{ fullTimeZone: MEXICO }]));
  });

  it('sends only the day when only the day changes', async () => {
    const user = await open(MEXICO);
    await user.click(full().getByRole('combobox', { name: /Day/ }));
    await user.click(screen.getByRole('option', { name: 'Wednesday' }));
    await user.click(save());
    await waitFor(() => expect(patches).toEqual([{ fullWeekday: 3 }]));
  });

  it('keeps the zone of a set schedule when its time changes', async () => {
    const user = await open(MEXICO);
    type(full(), '02:30');
    expect(zoneOf(full())).toHaveTextContent(MADRID);
    expect(full().getByText('Not saved yet.')).toBeInTheDocument();
    await waitFor(() => expect(full().getByText(/the clocks go forward and 02:30 does not exist in Madrid/)).toBeInTheDocument());
    type(full(), '02:15');
    await waitFor(() => expect(full().getByText(/the clocks go back and 02:15 comes twice in Madrid: it runs once/)).toBeInTheDocument());
    await user.click(save());
    await waitFor(() => expect(patches).toEqual([{ fullTime: '02:15' }]));
  });

  it('changes a zone through the search, only after it is confirmed', async () => {
    const user = await open(MEXICO);
    await user.click(quick().getByRole('button', { name: 'Change' }));
    const dialog = within(await screen.findByRole('dialog', { name: 'Time zone of this schedule' }));
    await user.type(dialog.getByRole('combobox', { name: 'Search a city or a zone' }), 'madrid');
    await user.click(dialog.getByRole('option', { name: /Europe\/Madrid/ }));
    await user.click(dialog.getByRole('button', { name: 'Use this zone' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    expect(zoneOf(quick())).toHaveTextContent(MADRID);
    await user.click(save());
    await waitFor(() => expect(patches).toEqual([{ quickTimeZone: MADRID }]));
  });

  it('asks for a preview of the values in the fields, and waits for typing to stop', async () => {
    await open(MEXICO);
    await waitFor(() => expect(asked).toEqual(expect.arrayContaining([`06:00 ${MEXICO} `, `02:00 ${MADRID} 0`])));
    asked.length = 0;
    type(quick(), '07:00');
    type(quick(), '07:30');
    await waitFor(() => expect(figure(quick(), 'In UTC, as stored')).toHaveTextContent('13:30 UTC, every day'));
    expect(asked).toEqual([`07:30 ${MEXICO} `]);
    type(quick(), '');
    expect(figure(quick(), 'Next run, in your time')).toHaveTextContent('Enter a time');
    expect(save()).toBeDisabled();
  });

  it('shows why a preview cannot be worked out', async () => {
    await open(MEXICO);
    type(quick(), '09:00');
    await waitFor(() => expect(quick().getByRole('alert')).toHaveTextContent(`No preview for 09:00 ${MEXICO}`));
    expect(figure(quick(), 'Next run, in your time')).toHaveTextContent('Not available');
  });

  it('is read-only without system_settings:write', async () => {
    await open(MEXICO, ['system_settings:read']);
    expect(time(quick())).toBeDisabled();
    for (const card of [quick(), full()]) expect(card.getByRole('button', { name: 'Change' })).toBeDisabled();
    expect(screen.queryByRole('button', { name: 'Use my time zone' })).not.toBeInTheDocument();
  });
});

describe('a reader in Madrid', () => {
  it('is told that the Mexico City schedule is not in their zone, and that the Madrid one is theirs', async () => {
    bothSet();
    await open(MADRID);
    await waitFor(() => expect(figure(quick(), 'Next run, in your time')).toHaveTextContent('tomorrow 13:00'));
    expect(quick().getByRole('alert')).toHaveTextContent('It runs at 06:00 in Mexico City, which is 13:00 for you.');
    expect(quick().getByText('Set before time zones were added.')).toBeInTheDocument();
    expect(full().getByText('Your profile time zone.')).toBeInTheDocument();
    expect(full().queryByText(NOTICE)).not.toBeInTheDocument();
  });

  it('gets their zone when they change the time of a default schedule, and loses it when they change it back', async () => {
    const user = await open(MADRID);
    expect(quick().getByText('The default.')).toBeInTheDocument();
    type(quick(), '07:30');
    expect(zoneOf(quick())).toHaveTextContent(MADRID);
    expect(quick().getByText('Your profile time zone.')).toBeInTheDocument();
    type(quick(), '06:00');
    expect(zoneOf(quick())).toHaveTextContent('UTC (UTC+0)');
    expect(save()).toBeDisabled();
    type(quick(), '07:30');
    await user.click(save());
    await waitFor(() => expect(patches).toEqual([{ quickTime: '07:30', quickTimeZone: MADRID }]));
  });
});

describe('a reader whose zone is UTC', () => {
  it('sends the zone with the time of a default schedule, so the API does not choose another', async () => {
    const user = await open('UTC');
    type(quick(), '07:30');
    await user.click(save());
    await waitFor(() => expect(patches).toEqual([{ quickTime: '07:30', quickTimeZone: 'UTC' }]));
  });
});
