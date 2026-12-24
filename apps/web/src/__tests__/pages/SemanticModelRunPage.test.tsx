/**
 * SMQ.14 (#322): a run reopened from the Runs list. A running run shows live
 * progress, a completed run with a model moves to the model's Run report tab,
 * and a run that saved no model shows its report with Retry (name and
 * instructions kept).
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { http, HttpResponse } from 'msw';
import { server } from '../mocks/server';
import { render, mockUser } from '../utils/test-utils';
import SemanticModelRunPage from '../../pages/SemanticModelRunPage';
import { FAILED_REPORT, run } from '../../components/semantic-models/runs/__tests__/fixtures';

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

  it('reattaches to a running run with live progress and Cancel', async () => {
    serveRun(run({ status: 'executing', report: null, completedAt: null, progress: { currentStepLabel: 'Profiling Tables', percentComplete: 20 } }));
    render(<SemanticModelRunPage />, { wrapperOptions: { user: generator } });
    expect(await screen.findByText('This run is still going')).toBeInTheDocument();
    expect(screen.getByText('Profiling Tables')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Cancel run' })).toBeInTheDocument();
  });

  it('opens the model Run report tab for a completed run', async () => {
    serveRun(run());
    render(<SemanticModelRunPage />, { wrapperOptions: { user: generator } });
    await vi.waitFor(() => expect(mockNavigate).toHaveBeenCalledWith('/semantic-models/model-1/run-report', { replace: true }));
  });

  it('shows the report of a run that saved no model, and Retry keeps name and instructions', async () => {
    const user = userEvent.setup();
    serveRun(run({ status: 'failed', semanticModelId: null, report: FAILED_REPORT }));
    render(<SemanticModelRunPage />, { wrapperOptions: { user: generator } });
    expect(await screen.findByText('The model was not saved: 1 fatal issue')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Retry' }));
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
    serveRun(run({ status: 'executing', report: null, completedAt: null, selection, progress: { currentStep: 'cross_source_relationships', currentStepLabel: 'Relationships Across Connections', percentComplete: 89 } }));
    render(<SemanticModelRunPage />, { wrapperOptions: { user: { ...generator, permissions: [...generator.permissions, 'connections:read'] } } });
    expect(await screen.findByText('Sales warehouse, CRM lake · 2 tables in 2 connections')).toBeInTheDocument();
    expect(screen.getByText('Comparing keys between Sales warehouse and CRM lake')).toBeInTheDocument();
  });

  it('names them without `connections:read` when the run gives the names', async () => {
    const at = (connectionId: string, database: string, table: string) => ({ connectionId, database, schema: 'public', table });
    serveRun(run({
      status: 'executing', report: null, completedAt: null, selection: [at('wh', 'sales', 'orders'), at('crm', 'crm', 'accounts')],
      sources: [
        { key: null, connectionId: 'wh', connectionName: 'Ventas', dbType: 'postgresql', databaseName: 'sales' },
        { key: null, connectionId: 'crm', connectionName: 'Operaciones', dbType: 'snowflake', databaseName: 'crm' },
      ],
    }));
    render(<SemanticModelRunPage />, { wrapperOptions: { user: generator } });
    expect(await screen.findByText('Ventas, Operaciones · 2 tables in 2 connections')).toBeInTheDocument();
  });

  it('shows a cancelled run as cancelled', async () => {
    serveRun(run({ status: 'cancelled', semanticModelId: null, report: null }));
    render(<SemanticModelRunPage />, { wrapperOptions: { user: generator } });
    expect(await screen.findByText('This run was cancelled')).toBeInTheDocument();
  });
});
