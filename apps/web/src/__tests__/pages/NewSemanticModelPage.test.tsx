/**
 * The "New semantic model" page (#641, #1340): permission, the five steps,
 * starting a run from a draft, its errors, and a run that is tried again. Each
 * step is covered in components/semantic-models/wizard/.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import { delay, http } from 'msw';
import { server } from '../mocks/server';
import {
  ALL_PERMISSIONS, DRAFT_ID, LAKE, SEARCH, WAREHOUSE, click, closeReview, draftOf, fail, findLevelItem, findStep, goToGenerate, ok, openSchema, openWarehouse,
  ref, renderRoutes, renderWizard, review, selectedCount, serveCatalog, stepGroup, summary, tableBox, type FakeConnection,
} from '../components/semantic-models/wizard/fixtures';

const mockNavigate = vi.fn();
vi.mock('react-router-dom', async () => {
  const actual = await vi.importActual('react-router-dom');
  return { ...actual, useNavigate: () => mockNavigate };
});

// The view of the run has its own tests
vi.mock('../../components/semantic-models/runs/RunProgressView', () => ({
  RunProgressView: ({ runId, onStartAgain }: { runId: string; onStartAgain: () => void }) => (
    <div data-testid="run-view">
      Following run {runId}
      <button onClick={onStartAgain}>Start again</button>
    </div>
  ),
}));

beforeEach(() => vi.clearAllMocks());

const startButton = () => screen.getByRole('button', { name: /^(Generate|Starting\.\.\.)$/ });
/** "Generate" waits until the connections are listed. */
const start = async () => {
  await waitFor(() => expect(startButton()).toBeEnabled());
  fireEvent.click(startButton());
};
const run = { draftId: DRAFT_ID };

/** At the last step with "orders" chosen. */
async function toGenerate(connections: FakeConnection[] = [WAREHOUSE]) {
  const log = serveCatalog({ connections });
  renderWizard({ draft: draftOf([ref('orders')], { name: 'My Sales Model', step: 'generate' }) });
  await findStep('Generate');
  return log;
}

describe('permission', () => {
  it('shows an error and asks for nothing without semantic_models:generate', async () => {
    const log = serveCatalog();
    renderWizard({ permissions: ALL_PERMISSIONS.filter((p) => p !== 'semantic_models:generate') });
    expect(screen.getByRole('alert')).toHaveTextContent('You do not have permission to generate semantic models.');
    expect(screen.getByRole('heading', { name: 'New semantic model' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /next/i })).not.toBeInTheDocument();
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(log.connections).toBe(0);
    expect(log.made).toEqual([]);
  });
});

describe('steps', () => {
  it('names the five steps and marks the one on screen', async () => {
    serveCatalog();
    renderWizard({ draft: null });
    await findStep('Name');
    const steps = screen.getByLabelText('Steps');
    for (const label of ['Name', 'Context', 'Connections', 'Tables', 'Generate']) expect(within(steps).getByText(label)).toBeInTheDocument();
    expect(steps.querySelector('[aria-current="step"]')).toHaveTextContent('Name');
    expect(screen.getByRole('link', { name: /Semantic models/ })).toHaveAttribute('href', '/semantic-models');
  });

  it('goes to the tables and back, keeping the selection', async () => {
    serveCatalog();
    renderWizard({ draft: { name: 'Sales' } });
    await openWarehouse();
    fireEvent.click(tableBox('orders'));
    await goToGenerate();
    expect(stepGroup('Generate')).toHaveFocus();
    click('Back');
    await waitFor(() => expect(tableBox('orders')).toBeChecked());
    click('Back');
    await findStep('Connections');
    click('Next: tables');
    expect(await screen.findByLabelText('Select orders, Warehouse, sales / public')).toBeChecked();
  });
});

describe('starting a run', () => {
  it('reviews the choices', async () => {
    await toGenerate();
    expect(summary('Name')).toBe('My Sales Model');
    expect(summary('Context')).toBe('None');
    expect(summary('Connections')).toBe('1');
    expect(summary('Tables')).toBe('1');
  });

  it('starts from the draft, which holds the name, context and selection, then follows the run', async () => {
    const log = await toGenerate();
    await start();
    expect(await screen.findByTestId('run-view')).toHaveTextContent('Following run run-new');
    expect(log.runs).toStrictEqual([run]);
    expect(log.drafts.has(DRAFT_ID)).toBe(false);
  });

  it('saves the tables of two sources, added one after the other, before the run starts', async () => {
    const log = serveCatalog({ connections: [WAREHOUSE, LAKE] });
    renderWizard({ draft: { name: 'Both' } });
    await openWarehouse();
    fireEvent.click(tableBox('orders'));
    fireEvent.mouseDown(screen.getByRole('combobox', { name: /Connection to browse/ }));
    fireEvent.click(await screen.findByRole('option', { name: 'Lake' }));
    fireEvent.click(await findLevelItem('buckets', 'raw'));
    await openSchema('Top folder', 'folder');
    fireEvent.click(await screen.findByLabelText('Select orders, Lake, raw / Top folder'));
    expect(selectedCount()).toBe('2 tables');
    await goToGenerate();
    expect(summary('Connections')).toBe('2');
    await start();
    await screen.findByTestId('run-view');
    expect(log.runs).toStrictEqual([run]);
    expect(log.saved.filter((body) => 'selection' in body).pop()).toMatchObject({
      connectionIds: ['wh', 'lake'],
      selection: [ref('orders'), ref('orders', { connectionId: 'lake', database: 'raw', schema: '_root' })],
    });
  });

  it('cannot be started twice while it is being created', async () => {
    await toGenerate();
    server.use(
      http.post('*/api/semantic-models/runs', async () => {
        await delay(100);
        return ok({ id: 'slow-run' }, 201);
      }),
    );
    await start();
    expect(screen.getByRole('button', { name: 'Starting...' })).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Back' })).toBeDisabled();
    expect(await screen.findByTestId('run-view')).toHaveTextContent('slow-run');
  });

  it('follows the run that is already live when only its answer was lost', async () => {
    await toGenerate();
    server.use(http.post('*/api/semantic-models/runs', () => fail(409, 'RUN_IN_PROGRESS', { runId: 'run-live' })));
    await start();
    expect(await screen.findByTestId('run-view')).toHaveTextContent('run-live');
  });

  it('asks the run view to try again with a new draft of that run', async () => {
    await toGenerate();
    await start();
    await screen.findByTestId('run-view');
    click('Start again');
    expect(mockNavigate).toHaveBeenCalledWith('/semantic-models/new', { replace: true, state: { fromRunId: 'run-new' } });
  });
});

describe('a run that cannot be created', () => {
  const refuse = (status: number, code?: string, details?: unknown, message?: string) =>
    server.use(http.post('*/api/semantic-models/runs', () => fail(status, code, details, message), { once: true }));

  async function failing(...answer: Parameters<typeof refuse>) {
    const log = await toGenerate();
    refuse(...answer);
    await start();
    return { log, alert: await screen.findByRole('alert') };
  }

  it('offers to test a connection that was never tested, then to start again', async () => {
    const { log, alert } = await failing(422, 'SOURCE_NOT_DISCOVERABLE', { connectionId: 'wh', reason: 'not_tested' });
    expect(alert).toHaveTextContent('Warehouse was never tested successfully. Test it, then start again.');
    fireEvent.click(within(alert).getByRole('button', { name: 'Test the connection' }));
    await waitFor(() => expect(alert).toHaveTextContent('The connection works. Start the agent again.'));
    expect(log.tests).toEqual(['wh']);
    await start();
    expect(await screen.findByTestId('run-view')).toBeInTheDocument();
  });

  it('says why that test failed', async () => {
    const { alert } = await failing(422, 'SOURCE_NOT_DISCOVERABLE', { connectionId: 'wh', reason: 'not_tested' });
    server.use(http.post('*/api/connections/:id/test', () => ok({ success: false, message: 'password refused', latencyMs: 1 })));
    fireEvent.click(within(alert).getByRole('button', { name: 'Test the connection' }));
    await waitFor(() => expect(alert).toHaveTextContent('The test failed: password refused'));
  });

  it.each([
    ['a connection without discovery', 422, 'SOURCE_NOT_DISCOVERABLE', { connectionId: 'wh', reason: 'no_discovery' }, 'Knecta cannot list the tables of Warehouse yet. Choose tables from other connections.', 'Change connections', 'Connections'],
    ['tables outside Unity Catalog', 422, 'SOURCE_NOT_DISCOVERABLE', { connectionId: 'wh', reason: 'unity_catalog_required' }, 'Knecta reads Databricks tables only from Unity Catalog, and those chosen from Warehouse are not in it. Choose tables that are, or another connection.', 'Change tables', 'Tables'],
    ['too many tables', 422, 'SELECTION_TOO_LARGE', { max: 2000, limit: 'tables' }, 'A model takes at most 2,000 tables. Remove some to go on.', 'Change tables', 'Tables'],
    ['too many connections', 422, 'SELECTION_TOO_LARGE', { max: 20, limit: 'connections' }, 'A model takes at most 20 connections. Remove some to go on.', 'Change connections', 'Connections'],
    ['a deleted connection', 404, undefined, undefined, 'A connection of the selection was deleted, or you have no access to it any more. Take it out, then start again.', 'Change connections', 'Connections'],
    ['no tables', 422, 'DRAFT_INCOMPLETE', { missing: ['selection'] }, 'No tables are chosen. Choose some, then start again.', 'Change tables', 'Tables'],
    ['no name', 422, 'DRAFT_INCOMPLETE', { missing: ['name'] }, 'The model has no name. Give it one, then start again.', 'Add a name', 'Name'],
    ['a file that is still read', 409, 'CONTEXT_FILE_READING', undefined, 'A file is still being read. Start again when it is done, or remove it.', 'See the files', 'Context'],
  ])('leads back to the step that solves %s', async (_label, status, code, details, words, button, step) => {
    const { alert } = await failing(status, code, details);
    expect(alert).toHaveTextContent(words);
    expect(within(alert).queryByRole('button', { name: 'Test the connection' })).not.toBeInTheDocument();
    fireEvent.click(within(alert).getByRole('button', { name: button }));
    await findStep(step);
    expect(screen.queryByText(words)).not.toBeInTheDocument();
  });

  it('says that another tab is changing the draft, without a step to go to', async () => {
    const { alert } = await failing(409, 'DRAFT_CHANGED');
    expect(alert).toHaveTextContent('This draft is being changed in another tab. Reload the page to see the changes, then start again.');
    expect(within(alert).queryByRole('button')).not.toBeInTheDocument();
    expect(startButton()).toBeEnabled();
  });

  it('says that the draft is gone, and offers a new model', async () => {
    await toGenerate();
    refuse(404, 'DRAFT_NOT_FOUND');
    await start();
    expect(await screen.findByRole('alert')).toHaveTextContent('This draft no longer exists. It started a run, was deleted, or was not changed for 7 days.');
    expect(screen.getAllByRole('alert')).toHaveLength(1);
    expect(screen.getByRole('button', { name: 'Start a new model' })).toBeInTheDocument();
  });

  it('says the user may not, without offering other tables', async () => {
    const { alert } = await failing(403);
    expect(alert).toHaveTextContent('You do not have permission to generate a model from these connections.');
    expect(within(alert).queryByRole('button')).not.toBeInTheDocument();
  });

  it('shows the message of any other failure and lets the run be started again', async () => {
    const { alert } = await failing(500, undefined, undefined, 'The server is busy');
    expect(alert).toHaveTextContent('The server is busy');
    await start();
    expect(await screen.findByTestId('run-view')).toBeInTheDocument();
  });

  it.each([
    ['413', 413, undefined, undefined, /too large to send in one request \(the limit is 20 MB\)/],
    ['the window with its number', 422, 'CONTEXT_EXCEEDS_MODEL_WINDOW', { modelWindowTokens: 128000 }, /does not fit the AI model, which reads at most 128,000 tokens in one call/],
    ['the window without a number', 422, 'CONTEXT_EXCEEDS_MODEL_WINDOW', undefined, /^The context does not fit the AI model, so nothing was sent\. Shorten the context, or ask an administrator for a model that reads more\./],
  ])('says in words why a run was refused for its size: %s', async (_label, status, code, details, words) => {
    const { alert } = await failing(status, code, details);
    expect(alert).toHaveTextContent(words);
    expect(within(alert).getByRole('button', { name: 'Change the context' })).toBeInTheDocument();
    expect(screen.queryByTestId('run-view')).not.toBeInTheDocument();
  });

  it('starts nothing when the last change could not be saved', async () => {
    const log = serveCatalog();
    renderWizard({ draft: { name: 'Sales' } });
    await openWarehouse();
    server.use(http.patch('*/api/semantic-models/drafts/:id', () => fail(500, undefined, undefined, 'The server is busy')));
    fireEvent.click(tableBox('orders'));
    await goToGenerate();
    await start();
    expect(await screen.findByText('Your last changes could not be saved, so nothing was started. Try again.')).toBeInTheDocument();
    expect(log.runs).toEqual([]);
  });
});

describe('a run that is tried again (#1340)', () => {
  const table = ref('order.items');

  it('makes one draft from the run and opens it at "Generate"', async () => {
    const log = serveCatalog({ fromRun: { name: 'Retail sales', selection: [ref('orders'), table], connectionIds: ['wh'], parts: [{ id: 'p-1', kind: 'text', title: '', text: 'Amounts are in cents.' }] } });
    const { router } = renderRoutes({ state: { fromRunId: 'run-old' } });
    await findStep('Generate');
    expect(log.made).toEqual([{ fromRunId: 'run-old' }]);
    expect(router.state.location.search).toBe('?draft=d-new-1');
    expect(summary('Name')).toBe('Retail sales');
    expect(summary('Context')).toBe('Your notes');
    expect(summary('Tables')).toBe('2');
    await start();
    await screen.findByTestId('run-view');
    expect(log.runs).toStrictEqual([{ draftId: 'd-new-1' }]);
  });

  it('says that the run is gone', async () => {
    serveCatalog();
    server.use(http.post('*/api/semantic-models/drafts', () => fail(404, 'NOT_FOUND')));
    renderRoutes({ state: { fromRunId: 'run-old' } });
    expect(await screen.findByText('This run does not exist. It may have been deleted.')).toBeInTheDocument();
  });

  const blocked: FakeConnection = { ...WAREHOUSE, discovery: false };
  it.each([
    ['cannot be listed', [blocked], 'Knecta cannot list the tables of this type of connection yet. Remove them to go on.'],
    ['is not available any more', [LAKE], 'This connection was deleted, or you have no access to it any more. Remove its tables to go on.'],
  ])('shows at the tables that a connection %s', async (_label, connections, words) => {
    const log = serveCatalog({ connections });
    renderWizard({ draft: draftOf([ref('orders'), ref('order.items')]) });
    expect(await screen.findByText('Some tables come from a connection Knecta cannot read. Remove them to go on.')).toBeInTheDocument();
    // The connection is chosen, so the step does not say that none is
    expect(screen.getByText('No chosen connection can be listed')).toBeInTheDocument();
    expect(screen.queryByRole('searchbox', { name: SEARCH })).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Next: generate' })).toBeDisabled();
    expect(log.tree).toEqual([]);
    await review();
    expect(screen.getByText(words)).toBeInTheDocument();
    click(/^Remove all tables of/);
    expect(screen.queryByText(words)).not.toBeInTheDocument();
    await closeReview();
    expect(screen.queryByText(/Remove them to go on/)).not.toBeInTheDocument();
  });
});
