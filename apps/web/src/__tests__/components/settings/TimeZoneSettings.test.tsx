// The time zone part of Settings, Profile (#1153), on the real page and hook
// with the API mocked: the notice, saving, the preview and the error sentences.
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, waitFor } from '@testing-library/react';
import { http, HttpResponse } from 'msw';

import ProfileSettingsPage from '../../../pages/settings/ProfileSettingsPage';
import { setPreferredTimeZone } from '../../../ui';
import { server } from '../../mocks/server';
import { render, screen } from '../../utils/test-utils';

const NOW = new Date('2026-12-26T18:14:00Z');
const NOTICE = "Knecta is using your browser's time zone";

interface Patch {
  body: Record<string, unknown>;
  ifMatch: string | null;
}

/** `/user-settings` with a version; `refuse` answers every PATCH with that status. */
function serveSettings(options: { timeZone?: string; refuse?: number } = {}) {
  let settings: Record<string, unknown> = {
    theme: 'system',
    profile: { useProviderImage: true },
    ...(options.timeZone ? { timeZone: options.timeZone } : {}),
    updatedAt: NOW.toISOString(),
    version: 7,
  };
  const patches: Patch[] = [];
  server.use(
    http.get('*/api/user-settings', () => HttpResponse.json({ data: settings })),
    http.patch('*/api/user-settings', async ({ request }) => {
      const body = (await request.json()) as Record<string, unknown>;
      patches.push({ body, ifMatch: request.headers.get('If-Match') });
      if (options.refuse) {
        return HttpResponse.json({ code: 'REFUSED', message: 'Raw server message' }, { status: options.refuse });
      }
      settings = { ...settings, ...body, version: (settings.version as number) + 1 };
      return HttpResponse.json({ data: settings });
    }),
  );
  return patches;
}

async function renderPage() {
  const refreshUser = vi.fn().mockResolvedValue(undefined);
  render(<ProfileSettingsPage />, { wrapperOptions: { authOverrides: { refreshUser } } });
  await screen.findByRole('heading', { level: 2, name: 'Time zone' });
  return { refreshUser };
}

const save = () => screen.getByRole('button', { name: 'Save' });
const choose = (zone: string) => {
  fireEvent.change(screen.getByRole('combobox', { name: 'Search a city or a zone' }), { target: { value: zone } });
  fireEvent.click(screen.getByRole('option', { name: new RegExp(zone) }));
};

beforeAll(() => vi.stubEnv('TZ', 'America/Mexico_City'));
afterAll(() => vi.unstubAllEnvs());
beforeEach(() => vi.useFakeTimers({ now: NOW, toFake: ['Date'] }));
afterEach(() => {
  setPreferredTimeZone(null);
  vi.useRealTimers();
});

describe('time zone notice', () => {
  it('names the detected zone while no zone is saved', async () => {
    serveSettings();
    await renderPage();
    expect(screen.getByText(NOTICE)).toBeInTheDocument();
    expect(screen.getByText('You have not chosen one yet. Detected: America/Mexico_City (UTC\u22126).')).toBeInTheDocument();
  });

  it('is not shown once a zone is saved', async () => {
    serveSettings({ timeZone: 'Asia/Tokyo' });
    await renderPage();
    expect(screen.queryByText(NOTICE)).toBeNull();
    expect(screen.queryByRole('button', { name: 'Use this time zone' })).toBeNull();
    expect(save()).toBeDisabled();
  });

  it('saves the detected zone at once, reads the user again and goes away', async () => {
    const patches = serveSettings();
    const { refreshUser } = await renderPage();
    fireEvent.click(screen.getByRole('button', { name: 'Use this time zone' }));
    expect(await screen.findByText('Time zone saved')).toBeInTheDocument();
    expect(patches).toEqual([{ body: { timeZone: 'America/Mexico_City' }, ifMatch: '7' }]);
    expect(refreshUser).toHaveBeenCalledTimes(1);
    expect(screen.queryByText(NOTICE)).toBeNull();
    expect(save()).toBeDisabled();
  });
});

describe('saving a chosen zone', () => {
  it('saves the selection with Save', async () => {
    const patches = serveSettings({ timeZone: 'America/Mexico_City' });
    const { refreshUser } = await renderPage();
    choose('Asia/Tokyo');
    expect(patches).toEqual([]);
    fireEvent.click(save());
    await waitFor(() => expect(save()).toBeDisabled());
    expect(patches).toEqual([{ body: { timeZone: 'Asia/Tokyo' }, ifMatch: '7' }]);
    expect(refreshUser).toHaveBeenCalledTimes(1);
  });

  it('keeps a typed display name that was not saved', async () => {
    serveSettings();
    await renderPage();
    fireEvent.change(screen.getByLabelText('Display Name'), { target: { value: 'Lucia Herrera' } });
    choose('Asia/Tokyo');
    fireEvent.click(save());
    expect(await screen.findByText('Time zone saved')).toBeInTheDocument();
    expect(screen.getByLabelText('Display Name')).toHaveValue('Lucia Herrera');
    expect(screen.getByRole('button', { name: 'Save Changes' })).toBeEnabled();
  });

  it('keeps what was typed and selected when a 409 reads the settings again', async () => {
    serveSettings({ refuse: 409 });
    await renderPage();
    fireEvent.change(screen.getByLabelText('Display Name'), { target: { value: 'Lucia Herrera' } });
    choose('Asia/Tokyo');
    fireEvent.click(save());
    expect(await screen.findByText('Settings were updated elsewhere. Please try again.')).toBeInTheDocument();
    expect(screen.getByLabelText('Display Name')).toHaveValue('Lucia Herrera');
    expect(screen.getByRole('option', { name: /Asia\/Tokyo/ })).toHaveAttribute('aria-selected', 'true');
  });

  it.each([
    [409, 'Settings were updated elsewhere. Please try again.'],
    [400, 'Knecta does not know that time zone. Choose another one from the list.'],
  ])('shows the plain sentence for a %i', async (status, sentence) => {
    serveSettings({ refuse: status });
    const { refreshUser } = await renderPage();
    fireEvent.click(screen.getByRole('button', { name: 'Use this time zone' }));
    expect(await screen.findByText(sentence)).toBeInTheDocument();
    expect(screen.queryByText('Raw server message')).toBeNull();
    expect(screen.queryByText('Time zone saved')).toBeNull();
    expect(refreshUser).not.toHaveBeenCalled();
    expect(await screen.findByText(NOTICE)).toBeInTheDocument();
  });
});

describe('preview', () => {
  const figure = (label: string) => screen.getByText(label).parentElement!;

  it('follows the selection before anything is saved', async () => {
    serveSettings();
    await renderPage();
    expect(figure('Your time')).toHaveTextContent('Dec 26, 2026, 12:14');
    expect(figure('UTC, as stored')).toHaveTextContent('Dec 26, 2026, 18:14 UTC');
    expect(figure('How a list shows it')).toHaveTextContent('3 h ago \u00b7 yesterday 17:40 \u00b7 Dec 22, 16:20');

    choose('Asia/Tokyo');

    expect(figure('Your time')).toHaveTextContent('Dec 27, 2026, 03:14');
    expect(figure('UTC, as stored')).toHaveTextContent('Dec 26, 2026, 18:14 UTC');
    expect(figure('How a list shows it')).toHaveTextContent('3 h ago \u00b7 yesterday 17:40 \u00b7 Dec 23, 16:20');
  });
});
