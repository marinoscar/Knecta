// Administration > Change history (#1172) on the real settings hook: the limits,
// the save, the question before a shorter history, the numbers, read-only.
import { beforeEach, describe, expect, it } from 'vitest';
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { http, HttpResponse } from 'msw';

import { fullCopyError, historyRetentionError } from '../../../config/changeHistoryLimits';
import ChangeHistoryPage from '../../../pages/admin/ChangeHistoryPage';
import { formatBytes } from '../../../utils/formatBytes';
import { server } from '../../mocks/server';
import { mockAdminUser, render } from '../../utils/test-utils';

const RETENTION_ERROR = '0 to keep everything, or a whole number from 30 to 3,650';
const COPY_ERROR = 'A whole number from 5 to 200';
const STATS = { versions: 1284, semanticModels: 6, ontologies: 4, bytes: 38 * 1024 * 1024, pinnedVersions: 17 };

let current: Record<string, unknown> & { version: number };
let patches: { body: unknown; ifMatch: string | null }[];

beforeEach(() => {
  current = { ui: {}, features: {}, changeHistory: { retentionDays: 365, fullCopyEvery: 25 }, updatedAt: '2026-12-26T10:30:00Z', updatedBy: null, version: 4 };
  patches = [];
  server.use(
    http.get('*/api/system-settings', () => HttpResponse.json({ data: current })),
    http.patch('*/api/system-settings', async ({ request }) => {
      const body = (await request.json()) as object;
      patches.push({ body, ifMatch: request.headers.get('If-Match') });
      current = { ...current, ...body, version: current.version + 1 };
      return HttpResponse.json({ data: current });
    }),
    http.get('*/api/change-history/stats', () => HttpResponse.json({ data: STATS })),
  );
});

const days = () => screen.getByRole('textbox', { name: 'Keep history for (days)' });
const copyEvery = () => screen.getByRole('textbox', { name: 'Full copy every (versions)' });
const save = () => screen.getByRole('button', { name: 'Save Changes' });

async function setup(permissions = ['system_settings:read', 'system_settings:write']) {
  render(<ChangeHistoryPage />, { wrapperOptions: { user: { ...mockAdminUser, permissions } } });
  await screen.findByRole('textbox', { name: 'Keep history for (days)' });
  return userEvent.setup();
}

async function retype(user: ReturnType<typeof userEvent.setup>, field: HTMLElement, value: string) {
  await user.clear(field);
  if (value) await user.type(field, value);
}

describe('the limits', () => {
  it('accept the ends of each range and 0 days', () => {
    for (const text of ['0', '30', '3650', '3,650']) expect(historyRetentionError(text)).toBeNull();
    for (const text of ['', '1', '29', '3651', '45.5', '-30']) expect(historyRetentionError(text)).toBe(RETENTION_ERROR);
    for (const text of ['5', '200']) expect(fullCopyError(text)).toBeNull();
    for (const text of ['', '0', '4', '201']) expect(fullCopyError(text)).toBe(COPY_ERROR);
  });
});

describe('formatBytes', () => {
  it.each([
    [0, '0 B'],
    [512, '512 B'],
    [1536, '1.5 KB'],
    [38 * 1024 ** 2, '38 MB'],
    [1024 ** 3 - 1, '1 GB'],
    [1.4 * 1024 ** 3, '1.4 GB'],
  ])('writes %d as %s', (bytes, text) => {
    expect(formatBytes(bytes)).toBe(text);
  });
});

describe('the Change history page', () => {
  it('shows the settings, what is kept and what is stored', async () => {
    await setup();
    expect(screen.getByRole('heading', { level: 1, name: 'Change history' })).toBeInTheDocument();
    expect(days()).toHaveValue('365');
    expect(days()).toHaveAccessibleDescription('0 keeps everything. Between 30 and 3,650 otherwise.');
    expect(copyEvery()).toHaveValue('25');
    expect(save()).toBeDisabled();
    const kept = screen.getByRole('region', { name: 'Always kept, whatever the age' });
    expect(within(kept).getAllByRole('listitem')).toHaveLength(4);
    const stored = screen.getByRole('region', { name: 'Stored today' });
    for (const text of ['1,284', '6', '4', '38 MB', '17']) expect(await within(stored).findByText(text)).toBeInTheDocument();
    for (const name of ['Dates and times', 'Who can do what']) expect(screen.getByRole('region', { name })).toBeInTheDocument();
  });

  it('shows the defaults when the API sends no changeHistory group', async () => {
    delete current.changeHistory;
    await setup();
    expect(days()).toHaveValue('365');
    expect(copyEvery()).toHaveValue('25');
  });

  it('saves a longer history without a question, and only its own group', async () => {
    const user = await setup();
    await retype(user, days(), '730');
    await retype(user, copyEvery(), '50');
    await user.click(save());
    expect(await screen.findByText('Settings saved')).toBeInTheDocument();
    expect(patches).toEqual([{ body: { changeHistory: { retentionDays: 730, fullCopyEvery: 50 } }, ifMatch: '4' }]);
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(save()).toBeDisabled();
  });

  it('says that 0 keeps everything, and saves it without a question', async () => {
    const user = await setup();
    await retype(user, days(), '0');
    expect(days()).toHaveAccessibleDescription('Everything is kept: no version is deleted because of its age.');
    await user.click(save());
    await waitFor(() => expect(patches).toHaveLength(1));
    expect(patches[0].body).toEqual({ changeHistory: { retentionDays: 0, fullCopyEvery: 25 } });
  });

  it.each([365, 0])('asks before it shortens a history of %d days', async (stored) => {
    current.changeHistory = { retentionDays: stored, fullCopyEvery: 25 };
    const user = await setup();
    await retype(user, days(), '90');
    await user.click(save());
    let dialog = await screen.findByRole('dialog', { name: 'Keep history for 90 days only?' });
    expect(dialog).toHaveTextContent('Versions older than 90 days are deleted at the next daily run. This cannot be undone.');
    await user.click(within(dialog).getByRole('button', { name: 'Cancel' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    expect(patches).toEqual([]);
    expect(days()).toHaveValue('90');

    await user.click(save());
    dialog = await screen.findByRole('dialog');
    await user.click(within(dialog).getByRole('button', { name: 'Shorten the history' }));
    await waitFor(() => expect(patches).toHaveLength(1));
    expect(patches[0].body).toEqual({ changeHistory: { retentionDays: 90, fullCopyEvery: 25 } });
  });

  it.each([
    ['days', '29', days, RETENTION_ERROR],
    ['days', '3651', days, RETENTION_ERROR],
    ['days', '', days, RETENTION_ERROR],
    ['full copy', '4', copyEvery, COPY_ERROR],
    ['full copy', '201', copyEvery, COPY_ERROR],
  ])('refuses %s: "%s"', async (_name, value, field, message) => {
    const user = await setup();
    // Another field changed well does not make up for a wrong one.
    await retype(user, field === days ? copyEvery() : days(), '100');
    await retype(user, field(), value);
    expect(field()).toHaveAttribute('aria-invalid', 'true');
    expect(field()).toHaveAccessibleDescription(message);
    expect(save()).toBeDisabled();
  });

  it('is read-only without system_settings:write, and still shows the numbers', async () => {
    await setup(['system_settings:read']);
    expect(screen.getByText(/^Read-only/)).toBeInTheDocument();
    for (const field of [days(), copyEvery(), save()]) expect(field).toBeDisabled();
    expect(await screen.findByText('1,284')).toBeInTheDocument();
  });

  it('says when the numbers could not be read, reads them again, and still saves', async () => {
    let down = true;
    server.use(http.get('*/api/change-history/stats', () => (down ? HttpResponse.json({ code: 'INTERNAL', message: 'x' }, { status: 500 }) : HttpResponse.json({ data: STATS }))));
    const user = await setup();
    const alert = await screen.findByText('The numbers could not be read. The settings on this page still work.');
    expect(alert).toBeInTheDocument();
    await retype(user, copyEvery(), '10');
    await user.click(save());
    await waitFor(() => expect(patches).toHaveLength(1));

    down = false;
    await user.click(screen.getByRole('button', { name: 'Try again' }));
    expect(await screen.findByText('38 MB')).toBeInTheDocument();
    expect(screen.queryByText(/could not be read/)).not.toBeInTheDocument();
  });

  it('keeps what was typed when the save fails', async () => {
    server.use(http.patch('*/api/system-settings', () => HttpResponse.json({ code: 'INTERNAL', message: 'Could not save' }, { status: 500 })));
    const user = await setup();
    await retype(user, days(), '730');
    await user.click(save());
    await waitFor(() => expect(screen.getAllByRole('alert').length).toBeGreaterThan(0));
    expect(days()).toHaveValue('730');
    expect(save()).toBeEnabled();
  });
});
