/** #646, #822: step 3 of the wizard while the run works, by the polled run; and a retried run over several connections. */
import { describe, it, expect, vi } from 'vitest';
import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import { http } from 'msw';
import { server } from '../../../mocks/server';
import { liveRun, stoppedRun } from '../../../../components/semantic-models/runs/__tests__/fixtures';
import type { RunWithReport } from '../../../../services/semanticModelRuns';
import { DRAFT_ID, LAKE, WAREHOUSE, draftOf, ok, ref, renderWizard, serveCatalog } from './fixtures';

const navigate = vi.fn();

vi.mock('react-router-dom', async () => ({ ...(await vi.importActual('react-router-dom')), useNavigate: () => navigate }));

const LAKE_TABLE = ref('orders', { connectionId: 'lake', database: 'raw', schema: '_root' });
const ACROSS = { fromDataset: 'lake_orders', fromColumns: ['id'], toDataset: 'orders', toColumns: ['id'], crossSource: true, outcome: 'passed' as const, engine: 'duckdb' as const, sampledKeys: 5000, matchRate: 0.987 };

/** What the API says of the run the wizard starts; its log is not there. */
let served: RunWithReport;
const serveRun = () =>
  server.use(
    http.get('*/api/semantic-models/runs/run-new', () => ok(served)),
    http.post('*/api/semantic-models/runs/run-new/stream', () => ok(null, 503)),
  );
const over = (selection = [ref('orders'), LAKE_TABLE]): Partial<RunWithReport> => ({ id: 'run-new', name: 'Retried', selection });

async function startRun(selection = [ref('orders'), LAKE_TABLE]) {
  const log = serveCatalog({ connections: [WAREHOUSE, LAKE] });
  serveRun();
  renderWizard({ draft: draftOf(selection, { step: 'generate' }) });
  const start = await screen.findByRole('button', { name: 'Generate' });
  await waitFor(() => expect(start).toBeEnabled());
  fireEvent.click(start);
  await screen.findByRole('list', { name: 'Steps of the run' });
  return log;
}

describe('step 3 while the run works', () => {
  it('starts the run of a draft with tables of both connections, then follows it', async () => {
    served = liveRun({ at: 'cross_source_relationships', across: true, steps: { cross_source_relationships: { done: 1, total: 3 } }, relationships: [ACROSS] }, over());
    const log = await startRun();
    expect(log.runs).toEqual([{ draftId: DRAFT_ID }]);
    expect(await screen.findByText('Proved in DuckDB: 98.7% of 5,000 sampled keys match')).toBeInTheDocument();
    expect(screen.getByText('2 tables in 2 connections')).toBeInTheDocument();
    expect(screen.getByText('Relationships across connections').closest('li')).toHaveTextContent('1 of 3');
    expect(screen.getByText('The agent is building the model across its connections.')).toBeInTheDocument();
    expect(screen.getAllByRole('button', { name: 'Stop the run' })).toHaveLength(1);
  });

  it('shows no part about connections over one', async () => {
    served = liveRun({ at: 'prove_relationships' }, over([ref('orders')]));
    await startRun([ref('orders')]);
    expect(await screen.findByText('Find and prove relationships')).toBeInTheDocument();
    expect(screen.queryByText(/across/i)).not.toBeInTheDocument();
    expect(screen.queryByText('Relationships found so far')).not.toBeInTheDocument();
  });

  it('says why the run failed above its steps, and starts again with the same choices', async () => {
    served = stoppedRun('failed', { at: 'check_metrics', errorCode: 'llm_error', steps: { check_metrics: { state: 'failed', errorCode: 'llm_error' } } }, over());
    await startRun();
    const reason = await screen.findByText(/^The AI provider could not be reached or did not answer\. Ask an administrator to test it, then try again\./);
    const steps = screen.getByRole('list', { name: 'Steps of the run' });
    expect(reason.compareDocumentPosition(steps) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(within(steps).getByText('Propose and check metrics').closest('li')).toHaveTextContent('Failed');
    expect(screen.queryByRole('button', { name: 'Stop the run' })).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Back to Semantic models' })).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Start again' }));
    // A new draft is made of the run
    expect(navigate).toHaveBeenCalledWith('/semantic-models/new', { replace: true, state: { fromRunId: 'run-new' } });
  });
});
