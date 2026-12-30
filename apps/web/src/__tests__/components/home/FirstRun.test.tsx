import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { useState, type ReactNode } from 'react';
import { act, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { http, HttpResponse } from 'msw';
import { server } from '../../mocks/server';
import { render, mockUser, type MockUser } from '../../utils/test-utils';
import { FirstRun, SETUP_POLL_HIDDEN_MS, SETUP_POLL_MS } from '../../../components/home/FirstRun';
import { NotificationContext, NotificationProvider } from '../../../contexts/NotificationContext';
import type { BrowserNotificationPermission, HomeSetup } from '../../../types';

// ---------------------------------------------------------------------------
// Fixtures
// ---------------------------------------------------------------------------

const builder: MockUser = {
  ...mockUser,
  displayName: 'María López',
  roles: [{ name: 'admin' }],
  permissions: [
    ...mockUser.permissions,
    'connections:write',
    'semantic_models:read',
    'semantic_models:generate',
    'ontologies:write',
  ],
};

const viewer: MockUser = { ...mockUser, roles: [{ name: 'viewer' }], permissions: [...mockUser.permissions, 'semantic_models:read'] };

const connection = { id: 'c-1', name: 'Sales warehouse' };

const SETUPS: Record<string, HomeSetup> = {
  connect: { step: 'connect', connection: null, run: null },
  model: { step: 'model', connection, run: null },
  running: {
    step: 'model',
    connection,
    run: { id: 'run-1', semanticModelName: 'Sales', status: 'executing', progress: { done: 14, total: 23 } },
  },
  planning: {
    step: 'model',
    connection,
    run: { id: 'run-1', semanticModelName: 'Sales', status: 'planning', progress: null },
  },
  ontology: { step: 'ontology', connection, run: null },
};

interface NotificationsMock {
  isSupported?: boolean;
  browserPermission?: BrowserNotificationPermission;
  requestBrowserPermission?: () => Promise<boolean>;
}

/** FirstRun with the opt-in state held the way HomePage holds it. */
function Harness({ setup, onRefresh }: { setup: HomeSetup | null; onRefresh: () => void }) {
  const [notify, setNotify] = useState(false);
  return (
    <FirstRun
      setup={setup}
      welcomeLine="Welcome, María"
      onRefresh={onRefresh}
      notifyWhenReady={notify}
      onNotifyWhenReadyChange={setNotify}
    />
  );
}

function WithNotifications({ value, children }: { value: NotificationsMock; children: ReactNode }) {
  return (
    <NotificationContext.Provider
      value={{
        notify: vi.fn().mockResolvedValue(undefined),
        isSupported: value.isSupported ?? true,
        browserPermission: value.browserPermission ?? 'default',
        requestBrowserPermission: value.requestBrowserPermission ?? vi.fn().mockResolvedValue(true),
      }}
    >
      {children}
    </NotificationContext.Provider>
  );
}

function renderFirstRun(
  setup: HomeSetup | null,
  { user = builder, notifications = {}, onRefresh = vi.fn() }: { user?: MockUser; notifications?: NotificationsMock; onRefresh?: () => void } = {},
) {
  const result = render(
    <WithNotifications value={notifications}>
      <Harness setup={setup} onRefresh={onRefresh} />
    </WithNotifications>,
    { wrapperOptions: { user } },
  );
  return { ...result, onRefresh };
}

const steps = () => within(screen.getByRole('list', { name: 'Setup steps' })).getAllByRole('listitem');
const stepStates = () => steps().map((li) => li.getAttribute('data-state'));

let hidden = false;
beforeEach(() => {
  hidden = false;
  Object.defineProperty(document, 'hidden', { configurable: true, get: () => hidden });
});
afterEach(() => {
  vi.useRealTimers();
});

function setHidden(value: boolean) {
  hidden = value;
  act(() => {
    document.dispatchEvent(new Event('visibilitychange'));
  });
}

// ---------------------------------------------------------------------------
// The steps
// ---------------------------------------------------------------------------

describe('FirstRun, steps', () => {
  it('step "connect": three steps left, the first current with its button, the others pending', () => {
    renderFirstRun(SETUPS.connect);

    expect(screen.getByRole('heading', { level: 1, name: 'Three steps before you can ask' })).toBeInTheDocument();
    expect(screen.getByText('Welcome, María')).toBeInTheDocument();
    expect(
      screen.getByText(/Knecta answers questions from a model of your business, not from raw tables/),
    ).toBeInTheDocument();
    expect(stepStates()).toEqual(['current', 'pending', 'pending']);
    expect(screen.getByRole('link', { name: 'Connect a database' })).toHaveAttribute('href', '/connections');
    expect(screen.queryByRole('link', { name: 'Generate the semantic model' })).not.toBeInTheDocument();
    expect(screen.getByText(/Starts when step 2 ends\./)).toBeInTheDocument();
  });

  it('offers the sample data on the first step only, to a person who may change system settings', () => {
    const name = 'Or try it with sample data';
    const admin: MockUser = { ...builder, permissions: [...builder.permissions, 'system_settings:write'] };
    const first = renderFirstRun(SETUPS.connect, { user: admin });
    expect(screen.getByRole('link', { name })).toHaveAttribute('href', '/admin/settings/sample-data');
    first.unmount();
    const second = renderFirstRun(SETUPS.model, { user: admin });
    expect(screen.queryByRole('link', { name })).toBeNull();
    second.unmount();
    renderFirstRun(SETUPS.connect);
    expect(screen.queryByRole('link', { name })).toBeNull();
  });

  it('states each step in words, never by colour alone', () => {
    renderFirstRun(SETUPS.model);

    expect(screen.getByRole('heading', { level: 2, name: /^Connect a database\W+Done$/ })).toBeInTheDocument();
    expect(screen.getByRole('heading', { level: 2, name: /^Describe what the data means\W+Current step$/ })).toBeInTheDocument();
    expect(screen.getByRole('heading', { level: 2, name: /^Review the business concepts\W+Not started$/ })).toBeInTheDocument();
    expect(steps()[1]).toHaveAttribute('aria-current', 'step');
  });

  it('step "model" with no run: step 1 done with the connection and "Add another", a button to generate', () => {
    renderFirstRun(SETUPS.model);

    expect(screen.getByRole('heading', { level: 1, name: 'Two steps left before you can ask' })).toBeInTheDocument();
    expect(stepStates()).toEqual(['done', 'current', 'pending']);
    expect(screen.getByText('Done. Sales warehouse.')).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Add another' })).toHaveAttribute('href', '/connections');
    expect(screen.getByRole('link', { name: 'Generate the semantic model' })).toHaveAttribute(
      'href',
      '/semantic-models/new',
    );
    expect(screen.queryByRole('progressbar')).not.toBeInTheDocument();
  });

  it('step "ontology": one step left and a button to create the ontology', () => {
    renderFirstRun(SETUPS.ontology);

    expect(screen.getByRole('heading', { level: 1, name: 'One step left before you can ask' })).toBeInTheDocument();
    expect(stepStates()).toEqual(['done', 'done', 'current']);
    expect(screen.getByRole('link', { name: 'Create the ontology' })).toHaveAttribute('href', '/ontologies');
    expect(screen.queryByRole('link', { name: 'Generate the semantic model' })).not.toBeInTheDocument();
  });

  it('assumes the first step when the setup block is missing', () => {
    renderFirstRun(null);

    expect(stepStates()).toEqual(['current', 'pending', 'pending']);
  });

  it('shows the disabled composer under "Then you ask the Data Agent" with when it unlocks', () => {
    renderFirstRun(SETUPS.model);

    expect(screen.getByRole('heading', { level: 2, name: 'Then you ask the Data Agent' })).toBeInTheDocument();
    expect(screen.getByText('Unlocks when your first ontology is ready')).toBeInTheDocument();
    expect(screen.getByRole('textbox')).toBeDisabled();
  });
});

// ---------------------------------------------------------------------------
// A running semantic model run
// ---------------------------------------------------------------------------

describe('FirstRun, a running run', () => {
  it('shows the real counts on the progress bar and in words, with "Watch it work"', () => {
    renderFirstRun(SETUPS.running);

    const bar = screen.getByRole('progressbar', { name: 'Semantic model progress' });
    expect(bar).toHaveAttribute('aria-valuenow', '14');
    expect(bar).toHaveAttribute('aria-valuemax', '23');
    expect(screen.getByText('14 of 23 tables described')).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Watch it work' })).toHaveAttribute('href', '/semantic-models');
    // The run replaces the button: a second run is not offered while one is going.
    expect(screen.queryByRole('link', { name: 'Generate the semantic model' })).not.toBeInTheDocument();
  });

  it('shows an indeterminate bar and no invented number when the run has no counts yet', () => {
    renderFirstRun(SETUPS.planning);

    const bar = screen.getByRole('progressbar', { name: 'Semantic model progress' });
    expect(bar).not.toHaveAttribute('aria-valuenow');
    expect(screen.queryByText(/tables described/)).not.toBeInTheDocument();
    expect(screen.getByText('Planning which tables to describe')).toBeInTheDocument();
  });
});

// ---------------------------------------------------------------------------
// Polling
// ---------------------------------------------------------------------------

describe('FirstRun, polling', () => {
  it('refreshes the summary every 10 seconds while a run is active', () => {
    vi.useFakeTimers();
    const { onRefresh } = renderFirstRun(SETUPS.running);

    expect(onRefresh).not.toHaveBeenCalled();
    act(() => {
      vi.advanceTimersByTime(SETUP_POLL_MS);
    });
    expect(onRefresh).toHaveBeenCalledTimes(1);
    act(() => {
      vi.advanceTimersByTime(SETUP_POLL_MS * 2);
    });
    expect(onRefresh).toHaveBeenCalledTimes(3);
  });

  it('stops while the tab is hidden and refreshes at once when it is shown again', () => {
    vi.useFakeTimers();
    const { onRefresh } = renderFirstRun(SETUPS.running);

    setHidden(true);
    act(() => {
      vi.advanceTimersByTime(SETUP_POLL_MS * 5);
    });
    expect(onRefresh).not.toHaveBeenCalled();

    setHidden(false);
    expect(onRefresh).toHaveBeenCalledTimes(1);
    act(() => {
      vi.advanceTimersByTime(SETUP_POLL_MS);
    });
    expect(onRefresh).toHaveBeenCalledTimes(2);
  });

  it('keeps polling every 60 seconds while hidden when the user opted in and the browser allows it', () => {
    vi.useFakeTimers();
    const { onRefresh } = renderFirstRun(SETUPS.running, { notifications: { browserPermission: 'granted' } });

    setHidden(true);
    act(() => {
      vi.advanceTimersByTime(SETUP_POLL_HIDDEN_MS - 1);
    });
    expect(onRefresh).not.toHaveBeenCalled();
    act(() => {
      vi.advanceTimersByTime(1);
    });
    expect(onRefresh).toHaveBeenCalledTimes(1);
    act(() => {
      vi.advanceTimersByTime(SETUP_POLL_HIDDEN_MS);
    });
    expect(onRefresh).toHaveBeenCalledTimes(2);

    // Back in view: one refresh at once, then the 10-second poll again.
    setHidden(false);
    expect(onRefresh).toHaveBeenCalledTimes(3);
    act(() => {
      vi.advanceTimersByTime(SETUP_POLL_MS);
    });
    expect(onRefresh).toHaveBeenCalledTimes(4);
  });

  it('pauses while hidden after a tick the browser refused (not opted in)', async () => {
    const requestBrowserPermission = vi.fn().mockResolvedValue(false);
    const { onRefresh } = renderFirstRun(SETUPS.running, { notifications: { requestBrowserPermission } });
    await userEvent.click(screen.getByRole('checkbox', { name: 'Notify me in this browser when it is ready' }));
    await waitFor(() => expect(screen.getByRole('checkbox')).not.toBeChecked());

    vi.useFakeTimers();
    setHidden(true);
    act(() => {
      vi.advanceTimersByTime(SETUP_POLL_HIDDEN_MS * 3);
    });
    expect(onRefresh).not.toHaveBeenCalled();
  });

  it('does not poll when no run is active, and stops when the run ends', () => {
    vi.useFakeTimers();
    const onRefresh = vi.fn();
    const { rerender } = render(
      <WithNotifications value={{}}>
        <Harness setup={SETUPS.running} onRefresh={onRefresh} />
      </WithNotifications>,
      { wrapperOptions: { user: builder } },
    );

    rerender(
      <WithNotifications value={{}}>
        <Harness setup={SETUPS.ontology} onRefresh={onRefresh} />
      </WithNotifications>,
    );
    act(() => {
      vi.advanceTimersByTime(SETUP_POLL_MS * 3);
    });
    expect(onRefresh).not.toHaveBeenCalled();
  });

  it('stops polling once unmounted (the page switched to the ready home)', () => {
    vi.useFakeTimers();
    const { onRefresh, unmount } = renderFirstRun(SETUPS.running);

    unmount();
    act(() => {
      vi.advanceTimersByTime(SETUP_POLL_MS * 3);
    });
    expect(onRefresh).not.toHaveBeenCalled();
  });
});

// ---------------------------------------------------------------------------
// Browser notifications
// ---------------------------------------------------------------------------

describe('FirstRun, notifications', () => {
  it('asks for the permission only after the box is ticked', async () => {
    const requestBrowserPermission = vi.fn().mockResolvedValue(true);
    renderFirstRun(SETUPS.running, { notifications: { requestBrowserPermission } });

    const box = screen.getByRole('checkbox', { name: 'Notify me in this browser when it is ready' });
    expect(box).not.toBeChecked();
    expect(requestBrowserPermission).not.toHaveBeenCalled();

    await userEvent.click(box);

    expect(requestBrowserPermission).toHaveBeenCalledTimes(1);
    await waitFor(() => expect(box).toBeChecked());
    expect(screen.queryByText(/blocked notifications/)).not.toBeInTheDocument();
  });

  it('unticks the box and says the browser blocked it when the permission is refused', async () => {
    const requestBrowserPermission = vi.fn().mockResolvedValue(false);
    renderFirstRun(SETUPS.running, { notifications: { requestBrowserPermission } });

    const box = screen.getByRole('checkbox', { name: 'Notify me in this browser when it is ready' });
    await userEvent.click(box);

    await waitFor(() => expect(box).not.toBeChecked());
    expect(screen.getByText(/Your browser blocked notifications for Knecta/)).toBeInTheDocument();
  });

  it('calls the browser only on the tick (real provider, mocked Notification)', async () => {
    // The setup file's mocked Notification: the provider asks it, and it refuses.
    const requestPermission = (window.Notification as unknown as { requestPermission: ReturnType<typeof vi.fn> })
      .requestPermission;
    requestPermission.mockClear();
    requestPermission.mockResolvedValueOnce('denied');
    render(
      <NotificationProvider>
        <Harness setup={SETUPS.running} onRefresh={vi.fn()} />
      </NotificationProvider>,
      { wrapperOptions: { user: builder } },
    );

    expect(requestPermission).not.toHaveBeenCalled();
    const box = screen.getByRole('checkbox', { name: 'Notify me in this browser when it is ready' });
    await userEvent.click(box);

    expect(requestPermission).toHaveBeenCalledTimes(1);
    await waitFor(() => expect(box).not.toBeChecked());
    expect(screen.getByText(/Your browser blocked notifications for Knecta/)).toBeInTheDocument();
  });

  it('replaces the box with a line when the permission is already granted', () => {
    const requestBrowserPermission = vi.fn();
    renderFirstRun(SETUPS.running, { notifications: { browserPermission: 'granted', requestBrowserPermission } });

    expect(screen.queryByRole('checkbox')).not.toBeInTheDocument();
    expect(screen.getByText('You will be notified here when it is ready.')).toBeInTheDocument();
    expect(requestBrowserPermission).not.toHaveBeenCalled();
  });

  it('hides the box when the browser has no notifications', () => {
    renderFirstRun(SETUPS.running, { notifications: { isSupported: false } });

    expect(screen.queryByRole('checkbox')).not.toBeInTheDocument();
    expect(screen.queryByText(/notified here/)).not.toBeInTheDocument();
  });
});

// ---------------------------------------------------------------------------
// Permissions
// ---------------------------------------------------------------------------

describe('FirstRun, a user who cannot build', () => {
  it.each(['connect', 'model', 'ontology'] as const)(
    'step "%s": a Viewer sees the steps, no action button, and who to ask',
    (step) => {
      renderFirstRun(SETUPS[step], { user: viewer });

      expect(steps()).toHaveLength(3);
      for (const name of ['Connect a database', 'Generate the semantic model', 'Create the ontology', 'Add another']) {
        expect(screen.queryByRole('link', { name })).not.toBeInTheDocument();
      }
      expect(screen.getByText('Ask an administrator to finish the setup.')).toBeInTheDocument();
    },
  );

  it('a user with the permission of the current step does not see "Ask an administrator"', () => {
    renderFirstRun(SETUPS.connect);

    expect(screen.queryByText('Ask an administrator to finish the setup.')).not.toBeInTheDocument();
  });

  it('a Viewer can still follow the progress of a running run', () => {
    renderFirstRun(SETUPS.running, { user: viewer });

    expect(screen.getByRole('progressbar', { name: 'Semantic model progress' })).toBeInTheDocument();
    expect(screen.getByText('14 of 23 tables described')).toBeInTheDocument();
  });
});

describe('FirstRun: who may create a connection (#1382)', () => {
  const contributor: MockUser = { ...builder, roles: [{ name: 'contributor' }] };

  it.each([true, false])('asks the API for a person who is no administrator: %s', async (canCreate) => {
    let asked = 0;
    server.use(
      http.get('*/api/connections', () => {
        asked += 1;
        return HttpResponse.json({ data: { items: [], canCreate } });
      }),
    );
    renderFirstRun(SETUPS.connect, { user: contributor });
    expect(screen.queryByRole('link', { name: 'Connect a database' })).not.toBeInTheDocument();
    await waitFor(() => expect(asked).toBe(1));
    if (canCreate) expect(await screen.findByRole('link', { name: 'Connect a database' })).toBeInTheDocument();
    else expect(await screen.findByText('Ask an administrator to finish the setup.')).toBeInTheDocument();
  });
});
