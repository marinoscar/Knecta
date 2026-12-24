/** #646: step 3 of the wizard while the run works, fed by the stream; and a retried run over several connections. */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import { api } from '../../../../services/api';
import { LAKE, WAREHOUSE, goToGenerate, last, ref, renderWizard, retryOf, serveCatalog } from './fixtures';

vi.mock('react-router-dom', async () => ({ ...(await vi.importActual('react-router-dom')), useNavigate: () => vi.fn() }));

const LAKE_TABLE = ref('orders', { connectionId: 'lake', database: 'raw', schema: '_root' });
const ACROSS = {
  type: 'relationship_checked',
  relationship: { fromDataset: 'lake_orders', fromColumns: ['id'], toDataset: 'orders', toColumns: ['id'], crossSource: true, outcome: 'passed', engine: 'duckdb', sampledKeys: 5000, matchRate: 0.987 },
};

/** The stream answers these events and stays open unless `end`; everything else goes to MSW. */
function stream(events: object[], end = false) {
  const real = globalThis.fetch;
  vi.spyOn(globalThis, 'fetch').mockImplementation((input, init) => {
    if (!String(input instanceof Request ? input.url : input).endsWith('/stream')) return real(input, init);
    const body = new ReadableStream({
      start(c) {
        for (const e of events) c.enqueue(new TextEncoder().encode(`data: ${JSON.stringify(e)}\n\n`));
        if (end) c.close();
      },
    });
    return Promise.resolve(new Response(body));
  });
}

beforeEach(() => {
  vi.spyOn(api, 'getAccessToken').mockReturnValue('token');
  Element.prototype.scrollIntoView = vi.fn();
});
afterEach(() => vi.restoreAllMocks());

async function startRun(selection = [ref('orders'), LAKE_TABLE]) {
  const log = serveCatalog({ connections: [WAREHOUSE, LAKE] });
  renderWizard({ state: retryOf(selection) });
  await goToGenerate();
  const start = screen.getByRole('button', { name: 'Start Agent' });
  await waitFor(() => expect(start).toBeEnabled());
  fireEvent.click(start);
  await screen.findByRole('list', { name: 'Phases of the run' });
  return log;
}

describe('step 3 while the run works', () => {
  it('sends the tables of both connections of a retried run, then follows it', async () => {
    stream([{ type: 'run_start' }, { type: 'step_start', step: 'cross_source_relationships', label: 'Relationships Across Connections' }, { type: 'token_update', tokensUsed: { prompt: 1200, completion: 300, total: 1500 } }, ACROSS]);
    const log = await startRun();
    expect((last(log.runs) as { selection: unknown }).selection).toEqual([ref('orders'), LAKE_TABLE]);
    expect(await screen.findByText('Proved in DuckDB: 98.7% of 5,000 sampled keys match')).toBeInTheDocument();
    expect(screen.getByText('2 tables in 2 connections')).toBeInTheDocument();
    expect(screen.getByText('Relationships across connections').closest('li')).toHaveTextContent('Comparing keys between Warehouse and Lake · 1 checked: 1 provedIn progress');
    expect(screen.getByText('The agent is building the model across its connections.')).toBeInTheDocument();
    expect(screen.getAllByRole('button', { name: 'Cancel run' })).toHaveLength(1);
    expect(Element.prototype.scrollIntoView).not.toHaveBeenCalled();
    // The log is one press away
    expect(screen.queryByText('Overall Progress')).not.toBeInTheDocument();
    const toggle = screen.getByRole('button', { name: 'Show the detailed log' });
    fireEvent.click(toggle);
    expect(toggle).toHaveAttribute('aria-expanded', 'true');
  });

  it('shows no part about connections over one', async () => {
    stream([{ type: 'step_start', step: 'prove_relationships', label: 'Proving Relationships' }]);
    await startRun([ref('orders')]);
    expect(await screen.findByText('Proving Relationships')).toBeInTheDocument();
    expect(screen.queryByText(/across/i)).not.toBeInTheDocument();
    expect(screen.queryByText('Relationships found so far')).not.toBeInTheDocument();
  });

  it('puts a failure before the phases it reached, and stops them', async () => {
    stream([{ type: 'step_start', step: 'propose_metrics', label: 'Proposing Metrics' }, { type: 'run_error', message: 'The model could not be reached' }], true);
    await startRun();
    const alert = (await screen.findByText('The model could not be reached')).closest('[role="alert"]')!;
    const phases = screen.getByRole('list', { name: 'Phases of the run' });
    expect(alert.compareDocumentPosition(phases) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(within(phases).getByText('Propose and check metrics').closest('li')).toHaveTextContent('Stopped');
    expect(screen.queryByRole('button', { name: 'Cancel run' })).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Retry' }));
    expect(await screen.findByRole('list', { name: 'Selected tables by connection' })).toHaveTextContent('Warehouse1 tableLake1 table');
  });
});
