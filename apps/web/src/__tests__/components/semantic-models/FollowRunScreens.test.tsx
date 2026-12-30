/** #816, #822: the wizard, the run page, the regeneration dialog and the lists around a run that works on the server. */
import { StrictMode } from 'react';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { act, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { Route, Routes, useLocation } from 'react-router-dom';
import { http, HttpResponse } from 'msw';
import { server } from '../../mocks/server';
import { render } from '../../utils/test-utils';
import NewSemanticModelPage from '../../../pages/NewSemanticModelPage';
import SemanticModelRunPage from '../../../pages/SemanticModelRunPage';
import SemanticModelsPage from '../../../pages/SemanticModelsPage';
import { useRegenerationFlow } from '../../../components/semantic-models/regeneration/useRegenerationFlow';
import type { RunEnd } from '../../../components/semantic-models/runs/useFollowRun';
import { liveRun, progressAt, stoppedRun } from '../../../components/semantic-models/runs/__tests__/fixtures';
import type { RunWithReport } from '../../../services/semanticModelRuns';
import { mockViewportWidth } from '../../utils/viewport';
import { ref, serveCatalog, userWith } from './wizard/fixtures';

const RUN = liveRun({ percent: 40 }, { id: 'r1', name: 'Ventas', connectionId: 'wh', databaseName: 'sales', selectedTables: ['public.orders'], selection: [ref('orders')], instructions: null });
const ENDED: Partial<RunWithReport> = { status: 'completed', semanticModelId: 'm1', progress: progressAt({ status: 'completed', at: 'done', percent: 100 }) };

let run: RunWithReport;
let gets: number;
let posts: number;
let getStatus: number;
const advance = (ms: number) => act(() => vi.advanceTimersByTimeAsync(ms));

beforeEach(() => {
  run = { ...RUN };
  gets = posts = 0;
  getStatus = 200;
  vi.useFakeTimers({ shouldAdvanceTime: true });
  // Without its log: the card needs none
  server.use(
    http.get('*/api/semantic-models/runs/r1', () => {
      gets += 1;
      return getStatus === 200 ? HttpResponse.json({ data: run }) : HttpResponse.json({ message: 'Run not found' }, { status: getStatus });
    }),
    http.post('*/api/semantic-models/runs/r1/stream', () => {
      posts += 1;
      return HttpResponse.json({ code: 'FORBIDDEN', message: 'x' }, { status: 403 });
    }),
  );
});
afterEach(() => vi.useRealTimers());

function Address() {
  const { pathname, search } = useLocation();
  return <i data-testid="address">{pathname + search}</i>;
}

function openWizard(route = '/semantic-models/new?run=r1') {
  const log = serveCatalog({ fromRun: { name: 'Ventas', selection: [ref('orders')], connectionIds: ['wh'] } });
  render(
    <StrictMode>
      <NewSemanticModelPage />
      <Address />
    </StrictMode>,
    { wrapperOptions: { user: userWith(), route } },
  );
  return log;
}

describe('the wizard and ?run=', () => {
  it('a reload shows the same run and creates none; Start again writes the next run to the address', async () => {
    const log = openWizard();
    expect(await screen.findByRole('list', { name: 'Steps of the run' })).toBeInTheDocument();
    expect(screen.getByText('Ventas')).toBeInTheDocument();
    expect(await screen.findByText(/You can leave this page/)).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Start again' })).not.toBeInTheDocument();
    await waitFor(() => expect(posts).toBe(1));

    run = stoppedRun('cancelled', {}, { id: 'r1', name: 'Ventas', selection: [ref('orders')], instructions: null });
    await advance(3300);
    expect(screen.getByTestId('address')).toHaveTextContent('/semantic-models/new?run=r1');
    expect(screen.queryByText(/You can leave this page/)).not.toBeInTheDocument();
    fireEvent.click(await screen.findByRole('button', { name: 'Start again' }));
    await screen.findByRole('region', { name: 'Summary' });
    // One draft of the run, also though effects run twice here
    expect(log.made).toEqual([{ fromRunId: 'r1' }]);
    expect(screen.getByTestId('address').textContent).toBe('/semantic-models/new?draft=d-new-1');
    expect(log.runs).toHaveLength(0);

    server.use(
      http.get('*/api/semantic-models/runs/run-new', () => HttpResponse.json({ data: { ...run, id: 'run-new', status: 'executing' } })),
      http.post('*/api/semantic-models/runs/run-new/stream', () => new Promise<Response>(() => {})),
    );
    const start = screen.getByRole('button', { name: 'Generate' });
    await waitFor(() => expect(start).toBeEnabled());
    fireEvent.click(start);
    await waitFor(() => expect(screen.getByTestId('address')).toHaveTextContent('?run=run-new'));
    expect(await screen.findByRole('list', { name: 'Steps of the run' })).toBeInTheDocument();
    expect(log.runs).toHaveLength(1);
  });

  it('opens the run report when the run that is followed saves its model', async () => {
    openWizard();
    await screen.findByRole('list', { name: 'Steps of the run' });
    run = { ...run, ...ENDED };
    await advance(3300);
    await waitFor(() => expect(screen.getByTestId('address')).toHaveTextContent('/semantic-models/m1/run-report'));
  });

  it('a completed run opens its run report', async () => {
    run = { ...run, ...ENDED };
    const log = openWizard();
    await waitFor(() => expect(screen.getByTestId('address')).toHaveTextContent('/semantic-models/m1/run-report'));
    expect(posts).toBe(0);
    expect(log.runs).toHaveLength(0);
  });

  it('a run that cannot be read offers to try again, not to start another', async () => {
    getStatus = 500;
    const log = openWizard();
    const retry = await screen.findByRole('button', { name: 'Try again' });
    expect(screen.queryByRole('button', { name: /^(Generate|Next: context)$/ })).not.toBeInTheDocument();
    getStatus = 200;
    fireEvent.click(retry);
    expect(await screen.findByRole('list', { name: 'Steps of the run' })).toBeInTheDocument();
    expect(log.runs).toHaveLength(0);
  });

  it('a deleted run offers a new model, which clears the address', async () => {
    getStatus = 404;
    const log = openWizard();
    expect(await screen.findByRole('alert')).toHaveTextContent('This run does not exist. It may have been deleted.');
    expect(screen.queryByRole('button', { name: 'Try again' })).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Start a new model' }));
    expect(await screen.findByRole('button', { name: 'Next: context' })).toBeInTheDocument();
    expect(screen.getByTestId('address').textContent).toBe('/semantic-models/new');
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
    expect(log.runs).toHaveLength(0);
  });
});

describe('a regeneration whose dialog is closed', () => {
  const onFinished = vi.fn();
  const onEnded = vi.fn<(title: string, end: RunEnd) => void>();

  function Harness() {
    const flow = useRegenerationFlow({ modelId: 'm1', modelVersion: 1, failedTables: [], onFinished, onEndedInBackground: onEnded });
    return (
      <>
        <button onClick={() => flow.start({ scope: 'datasets', datasets: ['orders'] })}>open</button>
        {flow.status}
        {flow.dialogs}
      </>
    );
  }

  async function startAndHide() {
    server.use(http.post('*/api/semantic-models/m1/runs', () => HttpResponse.json({ data: { id: 'r1', status: 'executing' } }, { status: 201 })));
    render(<Harness />, { wrapperOptions: { user: userWith() } });
    fireEvent.click(screen.getByText('open'));
    fireEvent.click(await screen.findByRole('button', { name: 'Regenerate' }));
    await advance(400);
    fireEvent.click(await screen.findByRole('button', { name: 'Hide' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
  }

  beforeEach(() => vi.clearAllMocks());

  it('shows the compact status, reopens the view, and reloads the model once when the run ends', async () => {
    await startAndHide();
    expect(await screen.findByText('Regenerate orders · Step 2 of 6 · Describe tables and fields')).toBeInTheDocument();
    expect(screen.getByRole('progressbar')).toHaveAttribute('aria-valuenow', '40');
    // Closing is not the end of the run
    expect(onFinished).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole('button', { name: 'See progress' }));
    expect(await screen.findByRole('dialog')).toBeInTheDocument();
    await advance(300);
    fireEvent.click(screen.getByRole('button', { name: 'Hide' }));
    expect(onFinished).not.toHaveBeenCalled();

    run = { ...run, ...ENDED };
    await advance(3300);
    expect(onFinished).toHaveBeenCalledTimes(1);
    expect(onEnded.mock.calls.map(([title, end]) => [title, end.outcome])).toEqual([['Regenerate orders', 'completed']]);
    expect(screen.queryByRole('button', { name: 'See progress' })).not.toBeInTheDocument();
    const read = gets;
    await advance(10_000);
    expect(gets).toBe(read);
  });

  it('a run deleted meanwhile (404) ends the status', async () => {
    await startAndHide();
    await screen.findByRole('button', { name: 'See progress' });
    getStatus = 404;
    await advance(3300);
    expect(onEnded.mock.calls.map(([, end]) => end.outcome)).toEqual(['gone']);
    expect(onFinished).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole('button', { name: 'See progress' })).not.toBeInTheDocument();
  });
});

describe('a regeneration that worked before the page opened (#822)', () => {
  function Page() {
    const { status, dialogs, start } = useRegenerationFlow({ modelId: 'm1', modelVersion: 1, failedTables: [], onFinished: () => undefined });
    return (
      <>
        <button onClick={() => start({ scope: 'datasets', datasets: ['orders'] })}>open</button>
        {status}
        {dialogs}
      </>
    );
  }
  const serveModelRuns = (answer: () => Response | Promise<Response>) => server.use(http.get('*/api/semantic-models/m1/runs', answer));
  const show = () => render(<Page />, { wrapperOptions: { user: userWith() } });

  it('is found by its live run and shown again', async () => {
    run = liveRun({ kind: 'regenerate' }, { id: 'r1', semanticModelId: 'm1' });
    serveModelRuns(() => HttpResponse.json({ data: [run, { ...run, ...ENDED, id: 'r0' }] }));
    show();
    const status = await screen.findByRole('region', { name: 'Regeneration in progress' });
    expect(await within(status).findByText('A regeneration of this model · Step 2 of 6 · Describe tables and fields')).toBeInTheDocument();
    expect(within(status).getByText('Regenerating')).toBeInTheDocument();
    fireEvent.click(within(status).getByRole('button', { name: 'See progress' }));
    expect(await screen.findByRole('dialog', { name: 'A regeneration of this model' })).toHaveTextContent('Regenerating part of this model');
  });

  it('shows nothing when no run works, or the runs cannot be read', async () => {
    let asked = 0;
    serveModelRuns(() => {
      asked += 1;
      return HttpResponse.json({ data: [{ ...run, ...ENDED }] });
    });
    const { unmount } = show();
    await waitFor(() => expect(asked).toBe(1));
    unmount();
    serveModelRuns(() => HttpResponse.json({ message: 'no' }, { status: 500 }));
    show();
    await advance(500);
    expect(screen.queryByRole('region', { name: 'Regeneration in progress' })).not.toBeInTheDocument();
    expect(document.body.textContent).toBe('open');
  });

  it('does not take the place of a run that was started meanwhile', async () => {
    let release = () => {};
    serveModelRuns(async () => {
      await new Promise<void>((resolve) => (release = resolve));
      return HttpResponse.json({ data: [{ ...run, id: 'other' }] });
    });
    server.use(http.post('*/api/semantic-models/m1/runs', () => HttpResponse.json({ data: { id: 'r1', status: 'executing' } }, { status: 201 })));
    show();
    fireEvent.click(screen.getByText('open'));
    fireEvent.click(await screen.findByRole('button', { name: 'Regenerate' }));
    expect(await screen.findByRole('list', { name: 'Steps of the run' })).toBeInTheDocument();
    release();
    await advance(300);
    expect(screen.getByRole('dialog', { name: 'Regenerate orders' })).toBeInTheDocument();
  });
});

describe('one view of a run (#822)', () => {
  const card = async () => {
    const list = await screen.findByRole('list', { name: 'Steps of the run' });
    return list.closest('section') as HTMLElement;
  };
  function Dialog() {
    const { start, dialogs } = useRegenerationFlow({ modelId: 'm1', modelVersion: 1, failedTables: [], onFinished: () => undefined });
    return (
      <>
        <button onClick={() => start({ scope: 'datasets', datasets: ['orders'] })}>open</button>
        {dialogs}
      </>
    );
  }
  const places: [string, () => Promise<() => void>][] = [
    ['the wizard', async () => {
      serveCatalog();
      return render(<NewSemanticModelPage />, { wrapperOptions: { user: userWith(), route: '/semantic-models/new?run=r1' } }).unmount;
    }],
    ['the run page', async () =>
      render(<Routes><Route path="/semantic-models/runs/:runId" element={<SemanticModelRunPage />} /></Routes>, { wrapperOptions: { user: userWith(), route: '/semantic-models/runs/r1' } }).unmount],
    ['the regeneration dialog', async () => {
      server.use(
        http.get('*/api/semantic-models/m1/runs', () => HttpResponse.json({ data: [] })),
        http.post('*/api/semantic-models/m1/runs', () => HttpResponse.json({ data: { id: 'r1', status: 'executing' } }, { status: 201 })),
      );
      const { unmount } = render(<Dialog />, { wrapperOptions: { user: userWith() } });
      fireEvent.click(screen.getByText('open'));
      fireEvent.click(await screen.findByRole('button', { name: 'Regenerate' }));
      return unmount;
    }],
  ];

  it('is the same card in the wizard, on the run page and in the regeneration dialog', async () => {
    const seen: string[] = [];
    for (const [, open] of places) {
      const unmount = await open();
      const section = await card();
      expect(section).toHaveAccessibleName('Generation run');
      expect(within(section).getByRole('button', { name: 'Stop the run' })).toBeInTheDocument();
      seen.push(section.textContent!);
      // The chip and the times by the server, once
      expect(screen.getAllByText(/^Started by María López at/)).toHaveLength(1);
      expect(screen.getByText(/^Started by /)).toHaveTextContent(/ · Running for /);
      unmount();
    }
    expect(seen[0]).toContain('Generating this semantic modelStep 2 of 6');
    expect(seen[0]).toContain('46 of 120, 2 failed');
    expect(seen[0]).toContain('You can leave this page or close the browser: the run continues.');
    expect(new Set(seen).size).toBe(1);
  });

  it.each(places)('works on a phone in %s', async (_place, open) => {
    const restore = mockViewportWidth(390);
    const unmount = await open();
    const stop = within(await card()).getByRole('button', { name: 'Stop the run' });
    expect(stop).toHaveStyle({ minHeight: '44px' });
    unmount();
    restore();
  });
});

describe('the list of semantic models', () => {
  let live: RunWithReport[];
  let models: number;
  const MODEL = { id: 'm1', name: 'Compras', status: 'ready', connectionId: 'wh', databaseName: 'sales', tableCount: 5, fieldCount: 20, updatedAt: '2026-12-01T00:00:00Z', connection: { name: 'Almacén', dbType: 'postgresql' } };

  beforeEach(() => {
    models = 0;
    live = [run, liveRun({ kind: 'regenerate', at: 'check_metrics', percent: 70 }, { id: 'r2', name: 'Compras', semanticModelId: 'm1' })];
    server.use(
      http.get('*/api/semantic-models', () => {
        models += 1;
        return HttpResponse.json({ data: { items: [MODEL], total: 1, page: 1, pageSize: 20, totalPages: 1 } });
      }),
      http.get('*/api/semantic-models/runs', ({ request }) => {
        expect(new URL(request.url).searchParams.get('status')).toBe('executing');
        return HttpResponse.json({ data: { items: live, total: live.length, page: 1, pageSize: 50, totalPages: 1 } });
      }),
    );
  });
  const show = () => render(<><SemanticModelsPage /><Address /></>, { wrapperOptions: { user: userWith() } });

  it('shows how far each live run is, also of a model that does not exist yet, and leads to it', async () => {
    show();
    const row = (await screen.findByText('Ventas')).closest('tr')!;
    expect(row).toHaveTextContent('Started by María López');
    expect(row).toHaveTextContent('Generating40%');
    expect(row).toHaveTextContent('Step 2 of 6 · Describe tables and fields');
    expect(screen.getByText('Compras').closest('tr')).toHaveTextContent(/Regenerating.*Step 5 of 6 · Propose and check metrics/);
    fireEvent.click(screen.getByRole('button', { name: 'See progress of Compras' }));
    expect(screen.getByTestId('address')).toHaveTextContent('/semantic-models/runs/r2');
  });

  it('reads the models again when a run ends, and stops asking', async () => {
    show();
    await screen.findByText('Ventas');
    const before = models;
    live = [];
    await advance(3300);
    await waitFor(() => expect(models).toBe(before + 1));
    expect(screen.queryByRole('button', { name: /See progress/ })).not.toBeInTheDocument();
    expect(screen.getByText('Compras').closest('tr')).toHaveTextContent('Ready');
  });

  it('keeps a run without a model to the search', async () => {
    show();
    await screen.findByText('Ventas');
    fireEvent.change(screen.getByLabelText('Search'), { target: { value: 'comp' } });
    expect(screen.queryByText('Ventas')).not.toBeInTheDocument();
  });
});

describe('the Runs list', () => {
  /** Reads of the tab; the Models tab asks for the live runs only. */
  let lists: number;
  let listStatus: number;

  beforeEach(() => {
    lists = 0;
    listStatus = 200;
    serveCatalog();
    server.use(
      http.get('*/api/semantic-models/runs', ({ request }) => {
        if (new URL(request.url).searchParams.get('status')) return HttpResponse.json({ data: { items: [], total: 0, page: 1, pageSize: 50, totalPages: 1 } });
        lists += 1;
        return listStatus === 200 ? HttpResponse.json({ data: { items: [run], total: 1, page: 1, pageSize: 20, totalPages: 1 } }) : HttpResponse.json({ message: 'no' }, { status: listStatus });
      }),
    );
  });

  const openRuns = async () => {
    render(<SemanticModelsPage />, { wrapperOptions: { user: userWith() } });
    fireEvent.click(screen.getByRole('tab', { name: 'Runs' }));
    await advance(300);
  };

  it('says how far a run is, or at which step it stopped', async () => {
    await openRuns();
    const list = screen.getByLabelText('Semantic model runs');
    expect(list).toHaveTextContent('Step 2 of 6 · Describe tables and fields');
    expect(within(list).getByRole('progressbar', { name: 'Progress of: Ventas' })).toHaveAttribute('aria-valuenow', '40');
    expect(within(list).getByRole('button', { name: 'See progress of Ventas' })).toHaveStyle({ minHeight: '44px' });
    run = stoppedRun('failed', { at: 'prove_relationships', errorCode: 'llm_error' }, { id: 'r1' });
    await advance(3100);
    expect(list).toHaveTextContent('Run stoppedStopped at step 3 of 6');
    expect(list).toHaveTextContent('The AI provider could not be reached or did not answer. Ask an administrator to test it, then try again.');
  });

  it('is read again only while a run is live', async () => {
    await openRuns();
    expect(lists).toBe(1);
    await advance(3100);
    expect(lists).toBe(2);
    run = { ...run, ...ENDED };
    await advance(3100);
    expect(lists).toBe(3);
    await advance(20_000);
    expect(lists).toBe(3);
  });

  it('is not polled when nothing is live, nor from the other tab', async () => {
    run = stoppedRun('failed', {}, { id: 'r1' });
    await openRuns();
    await advance(10_000);
    expect(lists).toBe(1);

    run = { ...RUN };
    fireEvent.click(screen.getByRole('tab', { name: /models/i }));
    fireEvent.click(screen.getByRole('tab', { name: 'Runs' }));
    await advance(300);
    fireEvent.click(screen.getByRole('tab', { name: /models/i }));
    const read = lists;
    await advance(10_000);
    expect(lists).toBe(read);
  });

  it('keeps the rows and says the connection is lost while it cannot be read', async () => {
    await openRuns();
    listStatus = 500;
    await advance(22_000);
    expect(screen.getByRole('status')).toHaveTextContent('Connection lost. This does not stop what runs.');
    expect(screen.getByLabelText('Semantic model runs')).toBeInTheDocument();
    listStatus = 200;
    await advance(15_500);
    await waitFor(() => expect(screen.queryByText('Connection lost.')).not.toBeInTheDocument());
  });
});
