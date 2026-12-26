// The About page: which commit of the source code is deployed. The API's facts
// come from GET /api/admin/about (mocked with MSW); the web bundle's from
// config/buildInfo (mocked here so each test picks its own commit).
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { http, HttpResponse } from 'msw';
import { server } from '../../mocks/server';
import { render, mockAdminUser } from '../../utils/test-utils';
import { mockViewportWidth } from '../../utils/viewport';
import type { BuildInfo } from '../../../config/buildInfo';

const web = vi.hoisted(() => ({
  info: { commit: null, commitShort: null, ref: null, builtAt: null } as {
    commit: string | null;
    commitShort: string | null;
    ref: string | null;
    builtAt: string | null;
  },
}));

vi.mock('../../../config/buildInfo', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../../config/buildInfo')>();
  return {
    ...actual,
    get buildInfo(): BuildInfo {
      return web.info;
    },
  };
});

import AboutPage, { MISMATCH_MESSAGE, formatUptime, sameCommit } from '../../../pages/admin/AboutPage';
import { useFixedZone } from '../../utils/zone';

const API_SHA = 'abcdef1234567890abcdef1234567890abcdef12';
const OTHER_SHA = '0123456789abcdef0123456789abcdef01234567';

function aboutBody(overrides: Record<string, unknown> = {}) {
  return {
    api: {
      commit: API_SHA,
      commitShort: API_SHA.slice(0, 7),
      ref: 'main',
      builtAt: '2026-12-12T10:00:00.000Z',
      startedAt: '2026-12-12T11:00:00.000Z',
      uptimeSeconds: 93784,
      nodeVersion: 'v24.1.0',
      environment: 'production',
    },
    database: { status: 'up', latestMigration: '20261201000000_add_about', appliedMigrations: 42 },
    repository: { url: 'https://github.com/marinoscar/Knecta', commitUrl: `https://github.com/marinoscar/Knecta/commit/${API_SHA}` },
    ...overrides,
  };
}

function serveAbout(body: unknown, status = 200) {
  server.use(
    http.get('*/api/admin/about', () =>
      status === 200 ? HttpResponse.json({ data: body }) : HttpResponse.json({ message: 'boom' }, { status }),
    ),
  );
}

function setWeb(commit: string | null, ref: string | null = 'main', builtAt: string | null = '2026-12-12T09:00:00.000Z') {
  web.info = { commit, commitShort: commit ? commit.slice(0, 7) : null, ref, builtAt };
}

function renderPage() {
  return render(<AboutPage />, { wrapperOptions: { user: mockAdminUser, route: '/admin/settings/about' } });
}

const card = (name: string) => screen.getByRole('region', { name });

let restore: (() => void) | null = null;

describe('AboutPage', () => {
  beforeEach(() => {
    setWeb(API_SHA);
  });
  afterEach(() => {
    restore?.();
    restore = null;
  });

  it('shows the card title as the one heading, and its description', async () => {
    serveAbout(aboutBody());
    renderPage();
    expect(screen.getAllByRole('heading', { level: 1 })).toHaveLength(1);
    expect(screen.getByRole('heading', { level: 1, name: 'About' })).toBeInTheDocument();
    expect(screen.getByText('Which commit of the source code is deployed here.')).toBeInTheDocument();
    await screen.findByRole('region', { name: 'This deployment' });
  });

  it('renders the deployment, web bundle, API process and database facts', async () => {
    serveAbout(aboutBody());
    renderPage();

    const deployment = await screen.findByRole('region', { name: 'This deployment' });
    const link = within(deployment).getByRole('link', { name: API_SHA.slice(0, 7) });
    expect(link).toHaveAttribute('href', `https://github.com/marinoscar/Knecta/commit/${API_SHA}`);
    expect(within(deployment).getByText('main')).toBeInTheDocument();
    expect(within(deployment).getByRole('button', { name: 'Copy full commit sha' })).toBeInTheDocument();

    const bundle = card('This page (web bundle)');
    expect(within(bundle).getByRole('link', { name: API_SHA.slice(0, 7) })).toBeInTheDocument();

    const process = card('API process');
    expect(within(process).getByText('1d 2h 3m')).toBeInTheDocument();
    expect(within(process).getByText('v24.1.0')).toBeInTheDocument();
    expect(within(process).getByText('production')).toBeInTheDocument();

    const database = card('Database');
    expect(within(database).getByText('Up')).toBeInTheDocument();
    expect(within(database).getByText('20261201000000_add_about')).toBeInTheDocument();
    expect(within(database).getByText('42')).toBeInTheDocument();
  });

  it('copies the full sha', async () => {
    const user = userEvent.setup();
    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, 'clipboard', { value: { writeText }, configurable: true });
    serveAbout(aboutBody());
    renderPage();
    const deployment = await screen.findByRole('region', { name: 'This deployment' });
    await user.click(within(deployment).getByRole('button', { name: 'Copy full commit sha' }));
    expect(writeText).toHaveBeenCalledWith(API_SHA);
  });

  it('shows "Web and API match" when the commits are the same', async () => {
    serveAbout(aboutBody());
    renderPage();
    expect(await screen.findByText('Web and API match')).toBeInTheDocument();
    expect(screen.queryByText(MISMATCH_MESSAGE)).toBeNull();
  });

  it('warns when the page and the API come from different commits', async () => {
    setWeb(OTHER_SHA);
    serveAbout(aboutBody());
    renderPage();
    expect(await screen.findByText(MISMATCH_MESSAGE)).toBeInTheDocument();
    expect(screen.queryByText('Web and API match')).toBeNull();
  });

  it('neither warns nor matches when a commit is unknown', async () => {
    setWeb(null, null, null);
    serveAbout(aboutBody());
    renderPage();
    const bundle = await screen.findByRole('region', { name: 'This page (web bundle)' });
    await screen.findByRole('region', { name: 'This deployment' });
    expect(within(bundle).getAllByText('Not recorded')).toHaveLength(3);
    expect(screen.queryByText(MISMATCH_MESSAGE)).toBeNull();
    expect(screen.queryByText('Web and API match')).toBeNull();
  });

  it('renders unknown API values as "Not recorded"', async () => {
    serveAbout({
      api: { commit: null, commitShort: null, ref: null, builtAt: null, startedAt: null, uptimeSeconds: null, nodeVersion: null, environment: null },
      database: { status: null, latestMigration: null, appliedMigrations: null },
      repository: { url: null, commitUrl: null },
    });
    renderPage();
    const deployment = await screen.findByRole('region', { name: 'This deployment' });
    expect(within(deployment).getAllByText('Not recorded')).toHaveLength(3);
    expect(within(card('API process')).getAllByText('Not recorded')).toHaveLength(4);
    expect(within(card('Database')).getAllByText('Not recorded')).toHaveLength(3);
    expect(screen.queryByText(MISMATCH_MESSAGE)).toBeNull();
  });

  it('shows a down database as Down', async () => {
    serveAbout(aboutBody({ database: { status: 'down', latestMigration: null, appliedMigrations: null } }));
    renderPage();
    const database = await screen.findByRole('region', { name: 'Database' });
    expect(within(database).getByText('Down')).toBeInTheDocument();
  });

  it('shows a loading skeleton first', async () => {
    serveAbout(aboutBody());
    renderPage();
    expect(screen.getAllByRole('status', { name: 'Loading' }).length).toBeGreaterThan(0);
    await screen.findByRole('region', { name: 'This deployment' });
    expect(screen.queryByRole('status', { name: 'Loading' })).toBeNull();
  });

  it('on an API failure keeps the web card and retries', async () => {
    const user = userEvent.setup();
    serveAbout(null, 500);
    renderPage();
    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent("Couldn't load this deployment's details.");
    expect(card('This page (web bundle)')).toBeInTheDocument();
    expect(screen.queryByRole('region', { name: 'This deployment' })).toBeNull();

    serveAbout(aboutBody());
    await user.click(within(alert).getByRole('button', { name: 'Retry' }));
    expect(await screen.findByRole('region', { name: 'This deployment' })).toBeInTheDocument();
    await waitFor(() => expect(screen.queryByRole('alert')).toBeNull());
  });

  it('refreshes from the header', async () => {
    const user = userEvent.setup();
    let calls = 0;
    server.use(
      http.get('*/api/admin/about', () => {
        calls += 1;
        return HttpResponse.json({ data: aboutBody() });
      }),
    );
    renderPage();
    await screen.findByRole('region', { name: 'This deployment' });
    await user.click(screen.getByRole('button', { name: 'Refresh' }));
    await waitFor(() => expect(calls).toBe(2));
  });

  it('stacks on a phone and still shows every card', async () => {
    restore = mockViewportWidth(390);
    serveAbout(aboutBody());
    renderPage();
    for (const name of ['This deployment', 'This page (web bundle)', 'API process', 'Database']) {
      expect(await screen.findByRole('region', { name })).toBeInTheDocument();
    }
  });
});

describe('About helpers', () => {
  it('formats uptime', () => {
    expect(formatUptime(null)).toBeNull();
    expect(formatUptime(-1)).toBeNull();
    expect(formatUptime(42)).toBe('42s');
    expect(formatUptime(3600)).toBe('1h');
    expect(formatUptime(93784)).toBe('1d 2h 3m');
  });

  it('matches a short sha to the full one it starts', () => {
    expect(sameCommit(API_SHA.slice(0, 7), API_SHA)).toBe(true);
    expect(sameCommit(API_SHA, OTHER_SHA)).toBe(false);
  });
});

describe('times in the profile zone', () => {
  useFixedZone();

  it('shows the build and start times', async () => {
    setWeb(API_SHA);
    serveAbout(aboutBody());
    renderPage();
    const process = await screen.findByRole('region', { name: 'API process' });
    expect(within(process).getByText('Dec 12, 2026, 05:00')).toBeInTheDocument();
    expect(within(card('This deployment')).getByText('Dec 12, 2026, 04:00')).toBeInTheDocument();
  });
});
