/**
 * SMQ.14 (#322): a run reopened from the Runs list. A running run shows live
 * progress, a completed run with a model moves to the model's Run report tab,
 * and a run that saved no model keeps its card, with Start again (name and
 * instructions kept) and its report.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { act, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { http, HttpResponse } from 'msw';
import { server } from '../mocks/server';
import { render, mockUser } from '../utils/test-utils';
import * as runs from '../../services/semanticModelRuns';
import { RUN_POLL_MS } from '../../components/semantic-models/runs/useFollowRun';
import SemanticModelRunPage from '../../pages/SemanticModelRunPage';
import { FAILED_REPORT, liveRun, progressAt, run, stoppedRun } from '../../components/semantic-models/runs/__tests__/fixtures';

const mockNavigate = vi.fn();
vi.mock('react-router-dom', async () => {
  const actual = await vi.importActual('react-router-dom');
  return { ...actual, useNavigate: () => mockNavigate, useParams: () => ({ runId: 'run-1' }) };
});

const generator = { ...mockUser, permissions: [...mockUser.permissions, 'semantic_models:read', 'semantic_models:generate'] };

function serveRun(body: unknown) {
  server.use(http.get('*/api/semantic-models/runs/run-1', () => HttpResponse.json({ data: body })));
}

describe('SemanticModelRunPage (SMQ.14)', () => {
  beforeEach(() => vi.clearAllMocks());

  it('shows a running run: chip, who started it, its card with Stop', async () => {
    serveRun(liveRun({}, { startedAt: '2026-12-21T09:14:00Z' }));
    render(<SemanticModelRunPage />, { wrapperOptions: { user: generator } });
    expect(await screen.findByText('Generating this semantic model')).toBeInTheDocument();
    expect(screen.getByText('Generating')).toBeInTheDocument();
    expect(screen.getByText(/^Started by /)).toHaveTextContent(/^Started by María López at 21 December, \d\d:14 · Running for \d/);
    expect(screen.getByRole('button', { name: 'Stop the run' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Start again' })).not.toBeInTheDocument();
  });

  it('opens the model Run report tab for a completed run', async () => {
    serveRun(run());
    render(<SemanticModelRunPage />, { wrapperOptions: { user: generator } });
    await vi.waitFor(() => expect(mockNavigate).toHaveBeenCalledWith('/semantic-models/model-1/run-report', { replace: true }));
  });

  it('shows the report of a run that saved no model, and Start again keeps name and instructions', async () => {
    const user = userEvent.setup();
    serveRun(stoppedRun('failed', { at: 'verify_and_save', percent: 90, errorCode: 'model_invalid' }, { report: FAILED_REPORT }));
    render(<SemanticModelRunPage />, { wrapperOptions: { user: generator } });
    expect(await screen.findByText('The model was not saved: 1 fatal issue')).toBeInTheDocument();
    expect(screen.getByText('The run stopped at step 6')).toBeInTheDocument();
    expect(screen.getByText('Run stopped')).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Back to Semantic models' })).toHaveAttribute('href', '/semantic-models');
    await user.click(screen.getByRole('button', { name: 'Start again' }));
    expect(mockNavigate).toHaveBeenCalledWith('/semantic-models/new', {
      state: {
        retryRun: expect.objectContaining({ name: 'retail_sales', instructions: 'Amounts are in cents.', databaseName: 'retail', connectionId: 'conn-1' }),
      },
    });
  });

  it('names the connections of a run over several (#646)', async () => {
    const selection = [
      { connectionId: 'wh', database: 'sales', schema: 'public', table: 'orders' },
      { connectionId: 'crm', database: 'crm', schema: 'public', table: 'accounts' },
    ];
    server.use(http.get('*/api/catalog/connections', () => HttpResponse.json({ data: [{ id: 'wh', name: 'Sales warehouse' }, { id: 'crm', name: 'CRM lake' }] })));
    serveRun(liveRun({ across: true, at: 'cross_source_relationships' }, { selection }));
    render(<SemanticModelRunPage />, { wrapperOptions: { user: { ...generator, permissions: [...generator.permissions, 'connections:read'] } } });
    expect(await screen.findByText('Sales warehouse, CRM lake · 2 tables in 2 connections')).toBeInTheDocument();
    expect(screen.getByRole('status')).toHaveTextContent('Step 4 of 7: Relationships across connections');
  });

  it('names them without `connections:read` when the run gives the names', async () => {
    const at = (connectionId: string, database: string, table: string) => ({ connectionId, database, schema: 'public', table });
    serveRun(liveRun({ across: true }, {
      selection: [at('wh', 'sales', 'orders'), at('crm', 'crm', 'accounts')],
      sources: [
        { key: null, connectionId: 'wh', connectionName: 'Ventas', dbType: 'postgresql', databaseName: 'sales' },
        { key: null, connectionId: 'crm', connectionName: 'Operaciones', dbType: 'snowflake', databaseName: 'crm' },
      ],
    }));
    render(<SemanticModelRunPage />, { wrapperOptions: { user: generator } });
    expect(await screen.findByText('Ventas, Operaciones · 2 tables in 2 connections')).toBeInTheDocument();
  });

  it('shows a cancelled run as cancelled', async () => {
    serveRun(stoppedRun('cancelled'));
    render(<SemanticModelRunPage />, { wrapperOptions: { user: generator } });
    expect(await screen.findByText('The run was cancelled')).toBeInTheDocument();
    expect(screen.getByText(/ · stopped at /)).toBeInTheDocument();
    expect(screen.queryByText('This run was cancelled')).not.toBeInTheDocument();
  });

  it('keeps the card when the run stops while it is open', async () => {
    const user = userEvent.setup();
    serveRun(liveRun());
    server.use(http.post('*/api/semantic-models/runs/run-1/cancel', () => HttpResponse.json({ data: stoppedRun('cancelled') }, { status: 202 })));
    render(<SemanticModelRunPage />, { wrapperOptions: { user: generator } });
    await user.click(await screen.findByRole('button', { name: 'Stop the run' }));
    await user.click(within(await screen.findByRole('dialog')).getByRole('button', { name: 'Stop the run' }));
    expect(await screen.findByText('The run was cancelled')).toBeInTheDocument();
    expect(screen.getByText('Cancelled')).toBeInTheDocument();
    expect(await screen.findByRole('button', { name: 'Start again' })).toBeInTheDocument();
  });

  it('does not offer to start a regeneration as a new model', async () => {
    serveRun(stoppedRun('failed', { kind: 'regenerate', errorCode: 'merge_failed' }, { semanticModelId: 'model-1' }));
    render(<SemanticModelRunPage />, { wrapperOptions: { user: generator } });
    expect(await screen.findByText(/The model was not changed\.$/)).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Start again' })).not.toBeInTheDocument();
    expect(screen.getByText('Open the model')).toBeInTheDocument();
  });
});

describe('SemanticModelRunPage when a poll fails (#814)', () => {
  const live = run({ status: 'executing', report: null, completedAt: null, progress: progressAt({ steps: { describe_datasets: { done: 5, total: 13 } } }) });
  const advance = (ms: number) => act(async () => { await vi.advanceTimersByTimeAsync(ms); });
  const gone = Object.assign(new Error('Not found'), { status: 404 });

  beforeEach(() => {
    vi.clearAllMocks();
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  const open = async () => {
    const read = vi.spyOn(runs, 'getRun').mockResolvedValue(live as never);
    render(<SemanticModelRunPage />, { wrapperOptions: { user: generator } });
    await advance(0);
    expect(screen.getByText('5 of 13')).toBeInTheDocument();
    read.mockClear();
    return read;
  };

  it('keeps the progress, shows the notice and no error after 3 failures, and clears it', async () => {
    const read = await open();
    read.mockRejectedValue(new Error('down'));
    await advance(RUN_POLL_MS);
    await advance(RUN_POLL_MS * 2);
    expect(screen.queryByText('Connection lost.')).not.toBeInTheDocument();
    await advance(RUN_POLL_MS * 4);

    expect(screen.getByText('Connection lost.').closest('[role="status"]')).toHaveTextContent('This does not stop the run.');
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
    expect(screen.queryByText(/down/)).not.toBeInTheDocument();
    expect(screen.getByText('5 of 13')).toBeInTheDocument();

    read.mockResolvedValue(live as never);
    await advance(15_000);
    expect(screen.queryByText('Connection lost.')).not.toBeInTheDocument();
  });

  it('says that the run was deleted and stops asking', async () => {
    const read = await open();
    read.mockRejectedValue(gone);
    await advance(RUN_POLL_MS);
    expect(screen.getByRole('alert')).toHaveTextContent('This run was deleted while it was open here.');

    await advance(60_000);
    expect(read).toHaveBeenCalledTimes(1);
    expect(screen.queryByText('Connection lost.')).not.toBeInTheDocument();
    expect(mockNavigate).not.toHaveBeenCalled();
  });
});
