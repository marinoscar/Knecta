/** #816: the wizard, the regeneration dialog and the Runs list around a run that works on the server. */
import { StrictMode } from 'react';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { act, fireEvent, screen, waitFor } from '@testing-library/react';
import { useLocation } from 'react-router-dom';
import { http, HttpResponse } from 'msw';
import { server } from '../../mocks/server';
import { render } from '../../utils/test-utils';
import NewSemanticModelPage from '../../../pages/NewSemanticModelPage';
import SemanticModelsPage from '../../../pages/SemanticModelsPage';
import { useRegenerationFlow } from '../../../components/semantic-models/regeneration/useRegenerationFlow';
import type { RunEnd } from '../../../components/semantic-models/runs/useFollowRun';
import { ref, serveCatalog, userWith } from './wizard/fixtures';

const RUN = {
  id: 'r1',
  name: 'Ventas',
  status: 'executing',
  semanticModelId: null as string | null,
  createdAt: '2026-01-01T00:00:00Z',
  startedAt: '2026-01-01T00:00:00Z',
  connectionId: 'wh',
  databaseName: 'sales',
  selectedTables: ['public.orders'],
  selectedSchemas: ['public'],
  selection: [ref('orders')],
  instructions: null,
  progress: { currentStep: 'describe_datasets', currentStepLabel: 'Describing Datasets', percentComplete: 40 },
};

let run: typeof RUN;
let gets: number;
let posts: number;
let getStatus: number;
const advance = (ms: number) => act(() => vi.advanceTimersByTimeAsync(ms));

beforeEach(() => {
  run = { ...RUN };
  gets = posts = 0;
  getStatus = 200;
  Element.prototype.scrollIntoView = vi.fn();
  vi.useFakeTimers({ shouldAdvanceTime: true });
  // The run already works, so every request to start it is refused
  server.use(
    http.get('*/api/semantic-models/runs/r1', () => {
      gets += 1;
      return getStatus === 200 ? HttpResponse.json({ data: run }) : HttpResponse.json({ message: 'Run not found' }, { status: getStatus });
    }),
    http.post('*/api/semantic-models/runs/r1/stream', () => {
      posts += 1;
      return HttpResponse.json({ code: 'RUN_ALREADY_EXECUTING', message: 'x' }, { status: 409 });
    }),
  );
});
afterEach(() => vi.useRealTimers());

function Address() {
  const { pathname, search } = useLocation();
  return <i data-testid="address">{pathname + search}</i>;
}

function openWizard(route = '/semantic-models/new?run=r1') {
  const log = serveCatalog();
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
    expect(await screen.findByRole('list', { name: 'Phases of the run' })).toBeInTheDocument();
    expect(screen.getByText('Ventas')).toBeInTheDocument();
    expect(await screen.findByText(/You can leave this page/)).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /^(Retry|Start again)$/ })).not.toBeInTheDocument();
    expect(posts).toBe(1);

    run = { ...run, status: 'cancelled' };
    await advance(3300);
    expect(screen.getByTestId('address')).toHaveTextContent('/semantic-models/new?run=r1');
    expect(screen.queryByText(/You can leave this page/)).not.toBeInTheDocument();
    fireEvent.click(await screen.findByRole('button', { name: 'Start again' }));
    await screen.findByRole('heading', { name: 'Review and Generate' });
    expect(screen.getByTestId('address').textContent).toBe('/semantic-models/new');
    expect(log.runs).toHaveLength(0);

    server.use(
      http.get('*/api/semantic-models/runs/run-new', () => HttpResponse.json({ data: { ...run, id: 'run-new', status: 'executing' } })),
      http.post('*/api/semantic-models/runs/run-new/stream', () => new Promise<Response>(() => {})),
    );
    const start = screen.getByRole('button', { name: 'Start Agent' });
    await waitFor(() => expect(start).toBeEnabled());
    fireEvent.click(start);
    await waitFor(() => expect(screen.getByTestId('address')).toHaveTextContent('?run=run-new'));
    expect(await screen.findByRole('list', { name: 'Phases of the run' })).toBeInTheDocument();
    expect(log.runs).toHaveLength(1);
  });

  it('a completed run opens its run report', async () => {
    run = { ...run, status: 'completed', semanticModelId: 'm1' };
    const log = openWizard();
    await waitFor(() => expect(screen.getByTestId('address')).toHaveTextContent('/semantic-models/m1/run-report'));
    expect(posts).toBe(0);
    expect(log.runs).toHaveLength(0);
  });

  it('a run that cannot be read offers to try again, not to start another', async () => {
    getStatus = 500;
    const log = openWizard();
    const retry = await screen.findByRole('button', { name: 'Try again' });
    expect(screen.queryByRole('button', { name: 'Start Agent' })).not.toBeInTheDocument();
    getStatus = 200;
    fireEvent.click(retry);
    expect(await screen.findByRole('list', { name: 'Phases of the run' })).toBeInTheDocument();
    expect(log.runs).toHaveLength(0);
  });

  it('a deleted run offers a new model, which clears the address', async () => {
    getStatus = 404;
    const log = openWizard();
    expect(await screen.findByRole('alert')).toHaveTextContent('This run does not exist. It may have been deleted.');
    expect(screen.queryByRole('button', { name: 'Try again' })).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Start a new model' }));
    expect(await screen.findByRole('button', { name: 'Next: name and context' })).toBeInTheDocument();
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
    server.use(http.post('*/api/semantic-models/m1/runs', () => HttpResponse.json({ data: { id: 'r1', status: 'pending' } }, { status: 201 })));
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
    expect(await screen.findByText('Regenerate orders · Describing Datasets')).toBeInTheDocument();
    expect(screen.getByRole('progressbar')).toHaveAttribute('aria-valuenow', '40');
    // Closing is not the end of the run
    expect(onFinished).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole('button', { name: 'See progress' }));
    expect(await screen.findByRole('dialog')).toBeInTheDocument();
    await advance(300);
    fireEvent.click(screen.getByRole('button', { name: 'Hide' }));
    expect(onFinished).not.toHaveBeenCalled();

    run = { ...run, status: 'completed', semanticModelId: 'm1' };
    await advance(3300);
    expect(onFinished).toHaveBeenCalledTimes(1);
    expect(onEnded.mock.calls.map(([title, end]) => [title, end.outcome])).toEqual([['Regenerate orders', 'completed']]);
    expect(screen.queryByRole('button', { name: 'See progress' })).not.toBeInTheDocument();
    const read = gets;
    await advance(10_000);
    expect(gets).toBe(read);
  });

  it('starts the same run when the view was closed before its request arrived, and asks no more once it works', async () => {
    run = { ...run, status: 'pending' };
    let asked = 0;
    let arrives = false;
    server.use(
      http.post('*/api/semantic-models/runs/r1/stream', () => {
        asked += 1;
        if (!arrives) return HttpResponse.error();
        run = { ...run, status: 'executing' };
        return new HttpResponse(new ReadableStream({ start: () => undefined }), { headers: { 'Content-Type': 'text/event-stream' } });
      }),
    );
    await startAndHide();
    const before = asked;
    arrives = true;
    await advance(6500);
    expect(run.status).toBe('executing');
    expect(asked).toBe(before + 1);
    await advance(10_000);
    expect(asked).toBe(before + 1);
    expect(onFinished).not.toHaveBeenCalled();
  });

  it('says why a pending run could not be started, and does not ask again', async () => {
    run = { ...run, status: 'pending' };
    let asked = 0;
    server.use(
      http.post('*/api/semantic-models/runs/r1/stream', () => {
        asked += 1;
        return HttpResponse.json({ code: 'FORBIDDEN', message: 'Not allowed' }, { status: 403 });
      }),
    );
    await startAndHide();
    expect(await screen.findByText('The run could not be started: Not allowed')).toBeInTheDocument();
    const before = asked;
    await advance(10_000);
    expect(asked).toBe(before);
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

describe('the Runs list', () => {
  let lists: number;
  let listStatus: number;

  beforeEach(() => {
    lists = 0;
    listStatus = 200;
    serveCatalog();
    server.use(
      http.get('*/api/semantic-models/runs', () => {
        lists += 1;
        return listStatus === 200 ? HttpResponse.json({ data: { runs: [run], total: 1, page: 1, pageSize: 20 } }) : HttpResponse.json({ message: 'no' }, { status: listStatus });
      }),
    );
  });

  const openRuns = async () => {
    render(<SemanticModelsPage />, { wrapperOptions: { user: userWith() } });
    fireEvent.click(screen.getByRole('tab', { name: 'Runs' }));
    await advance(300);
  };

  it('is read again only while a run is live', async () => {
    await openRuns();
    expect(lists).toBe(1);
    await advance(3100);
    expect(lists).toBe(2);
    run = { ...run, status: 'completed' };
    await advance(3100);
    expect(lists).toBe(3);
    await advance(20_000);
    expect(lists).toBe(3);
  });

  it('is not polled when nothing is live, nor from the other tab', async () => {
    run = { ...run, status: 'failed' };
    await openRuns();
    await advance(10_000);
    expect(lists).toBe(1);

    run = { ...run, status: 'executing' };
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
