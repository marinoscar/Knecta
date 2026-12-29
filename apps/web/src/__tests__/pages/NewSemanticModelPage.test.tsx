/**
 * The "New semantic model" page (#641): permission, steps, name and context,
 * starting a run, its errors and retries. The "Choose tables" step is covered in
 * components/semantic-models/wizard/.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import { delay, http } from 'msw';
import { server } from '../mocks/server';
import {
  ALL_PERMISSIONS, LAKE, WAREHOUSE, bar, card, click, closeReview, fail, findCard, findDatabase, ok, openWarehouse, ref, renderWizard,
  goToGenerate, retryOf, review, serveCatalog, tableBox, type, type FakeConnection,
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

const nameField = () => screen.getByRole('textbox', { name: /model name/i });
const contextField = () => screen.getByRole('textbox', { name: /generation context/i });
const nextToName = () => screen.getByRole('button', { name: 'Next: name and context' });
const nextToGenerate = () => screen.getByRole('button', { name: 'Next: generate' });
const startButton = () => screen.getByRole('button', { name: /start(ing)? agent/i });

/** From a chosen "orders" to the last step. */
async function toGenerate(name = 'My Sales Model', context = '') {
  const log = serveCatalog();
  renderWizard();
  await openWarehouse();
  fireEvent.click(tableBox('orders'));
  fireEvent.click(nextToName());
  fireEvent.change(nameField(), { target: { value: name } });
  if (context) fireEvent.change(contextField(), { target: { value: context } });
  await goToGenerate();
  return log;
}

/** A context given as one text, as the run carries it. */
const oneText = (text: string) => [{ kind: 'text', title: '', text }];

describe('permission', () => {
  it('shows an error and asks the catalog nothing without semantic_models:generate', async () => {
    const log = serveCatalog();
    renderWizard({ permissions: ALL_PERMISSIONS.filter((p) => p !== 'semantic_models:generate') });
    expect(screen.getByRole('alert')).toHaveTextContent('You do not have permission to generate semantic models.');
    expect(screen.getByRole('heading', { name: 'New semantic model' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /next/i })).not.toBeInTheDocument();
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(log.connections).toBe(0);
  });
});

describe('steps', () => {
  it('names the three steps and starts at the tables with nothing to go on to', async () => {
    serveCatalog();
    renderWizard();
    const steps = screen.getByLabelText('Steps');
    for (const label of ['Choose tables', 'Name and context', 'Generate']) expect(within(steps).getByText(label)).toBeInTheDocument();
    expect(await findCard('Warehouse')).toBeInTheDocument();
    expect(nextToName()).toBeDisabled();
    expect(screen.queryByRole('textbox', { name: /model name/i })).not.toBeInTheDocument();
  });

  it('leaves for the list of models on Cancel', async () => {
    serveCatalog();
    renderWizard();
    click('Cancel');
    expect(mockNavigate).toHaveBeenCalledWith('/semantic-models');
  });

  it('asks for a name before the last step and keeps name and context on the way back', async () => {
    serveCatalog();
    renderWizard();
    await openWarehouse();
    fireEvent.click(tableBox('orders'));
    fireEvent.click(nextToName());
    expect(screen.getByText(/Every AI step reads all of it, and it is saved with the model/)).toBeInTheDocument();
    expect(nextToGenerate()).toBeDisabled();
    type('Model name *', '   ');
    expect(nextToGenerate()).toBeDisabled();
    type('Model name *', 'Sales');
    fireEvent.change(contextField(), { target: { value: 'Amounts are in cents.' } });
    click('Back to tables');
    // The same screen, with the same selection
    await waitFor(() => expect(tableBox('orders')).toBeChecked());
    fireEvent.click(nextToName());
    expect(nameField()).toHaveValue('Sales');
    expect(contextField()).toHaveValue('Amounts are in cents.');
    await goToGenerate();
    click('Back');
    expect(nameField()).toHaveValue('Sales');
  });
});

describe('starting a run', () => {
  it('reviews the choices', async () => {
    await toGenerate();
    expect(screen.getByRole('heading', { name: 'Review and Generate' })).toBeInTheDocument();
    expect(screen.getByText('My Sales Model')).toBeInTheDocument();
    const byConnection = screen.getByRole('list', { name: 'Selected tables by connection' });
    expect(within(byConnection).getByRole('listitem')).toHaveTextContent('Warehouse1 table');
  });

  it('sends the trimmed name, the context and the selection, then follows the run', async () => {
    const log = await toGenerate('  My Sales Model  ', 'Amounts are in cents.');
    fireEvent.click(startButton());
    expect(await screen.findByTestId('run-view')).toHaveTextContent('Following run run-new');
    expect(log.runs).toStrictEqual([{ name: 'My Sales Model', contextParts: oneText('Amounts are in cents.'), selection: [ref('orders')] }]);
  });

  it('leaves out an empty context', async () => {
    const log = await toGenerate();
    fireEvent.click(startButton());
    await screen.findByTestId('run-view');
    expect(log.runs).toStrictEqual([{ name: 'My Sales Model', selection: [ref('orders')] }]);
  });

  it('sends the tables of two sources, added one after the other', async () => {
    const log = serveCatalog({ connections: [WAREHOUSE, LAKE] });
    renderWizard();
    await openWarehouse();
    fireEvent.click(tableBox('orders'));
    click('Add from another source');
    fireEvent.click(card('Lake'));
    fireEvent.click(await findDatabase('raw'));
    fireEvent.click(await screen.findByLabelText('Select orders, Lake, raw / Top folder'));
    expect(bar()).toHaveTextContent('2 tables from 2 sources');
    fireEvent.click(nextToName());
    type('Model name *', 'Both');
    await goToGenerate();
    expect(screen.getByText('Connections')).toBeInTheDocument();
    fireEvent.click(startButton());
    await screen.findByTestId('run-view');
    expect(log.runs).toStrictEqual([
      { name: 'Both', selection: [ref('orders'), ref('orders', { connectionId: 'lake', database: 'raw', schema: '_root' })] },
    ]);
  });

  it('sends the data import when the whole selection comes from one', async () => {
    const log = serveCatalog({ connections: [LAKE], imports: [{ id: 'import-ready-1', connectionId: 'lake' }] });
    const table = ref('orders', { connectionId: 'lake', database: 'raw', schema: '_root' });
    renderWizard({ state: retryOf([table]) });
    // The import list has answered once the card labels the connection
    fireEvent.click(await screen.findByRole('button', { name: 'Back to tables' }));
    await waitFor(() => expect(card('Lake')).toHaveAccessibleName(/Data import/));
    fireEvent.click(nextToName());
    await goToGenerate();
    fireEvent.click(startButton());
    await screen.findByTestId('run-view');
    expect(log.runs).toStrictEqual([{ name: 'Retried', selection: [table], dataImportId: 'import-ready-1' }]);
  });

  it('sends no data import when another connection is selected too', async () => {
    const log = serveCatalog({ connections: [LAKE, WAREHOUSE], imports: [{ id: 'import-ready-1', connectionId: 'lake' }] });
    renderWizard({ state: retryOf([ref('orders', { connectionId: 'lake', database: 'raw', schema: '_root' }), ref('orders')]) });
    fireEvent.click(await screen.findByRole('button', { name: 'Back to tables' }));
    await waitFor(() => expect(card('Lake')).toHaveAccessibleName(/Data import/));
    fireEvent.click(nextToName());
    await goToGenerate();
    fireEvent.click(startButton());
    await screen.findByTestId('run-view');
    expect(log.runs[0]).not.toHaveProperty('dataImportId');
  });

  it('cannot be started twice while it is being created', async () => {
    await toGenerate();
    server.use(
      http.post('*/api/semantic-models/runs', async () => {
        await delay(100);
        return ok({ id: 'slow-run' }, 201);
      }),
    );
    fireEvent.click(startButton());
    expect(screen.getByRole('button', { name: 'Starting Agent...' })).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Back' })).toBeDisabled();
    expect(await screen.findByTestId('run-view')).toHaveTextContent('slow-run');
  });

  it('returns to the review when the run page asks to retry', async () => {
    const log = await toGenerate();
    fireEvent.click(startButton());
    await screen.findByTestId('run-view');
    click('Start again');
    expect(screen.queryByTestId('run-view')).not.toBeInTheDocument();
    fireEvent.click(startButton());
    await screen.findByTestId('run-view');
    expect(log.runs).toHaveLength(2);
  });
});

describe('a run that cannot be created', () => {
  const refuse = (status: number, code?: string, details?: unknown, message?: string) =>
    server.use(http.post('*/api/semantic-models/runs', () => fail(status, code, details, message), { once: true }));

  async function failing(...answer: Parameters<typeof refuse>) {
    const log = await toGenerate();
    refuse(...answer);
    fireEvent.click(startButton());
    return { log, alert: await screen.findByRole('alert') };
  }

  it('offers to test a connection that was never tested, then to start again', async () => {
    const { log, alert } = await failing(422, 'SOURCE_NOT_DISCOVERABLE', { connectionId: 'wh', reason: 'not_tested' });
    expect(alert).toHaveTextContent('Warehouse was never tested successfully. Test it, then start again.');
    fireEvent.click(within(alert).getByRole('button', { name: 'Test the connection' }));
    await waitFor(() => expect(alert).toHaveTextContent('The connection works. Start the agent again.'));
    expect(log.tests).toEqual(['wh']);
    fireEvent.click(startButton());
    expect(await screen.findByTestId('run-view')).toBeInTheDocument();
  });

  it('says why that test failed', async () => {
    const { alert } = await failing(422, 'SOURCE_NOT_DISCOVERABLE', { connectionId: 'wh', reason: 'not_tested' });
    server.use(http.post('*/api/connections/:id/test', () => ok({ success: false, message: 'password refused', latencyMs: 1 })));
    fireEvent.click(within(alert).getByRole('button', { name: 'Test the connection' }));
    await waitFor(() => expect(alert).toHaveTextContent('The test failed: password refused'));
  });

  it.each([
    ['a connection without discovery', 422, 'SOURCE_NOT_DISCOVERABLE', { connectionId: 'wh', reason: 'no_discovery' }, 'Knecta cannot list the tables of Warehouse yet. Choose tables from other connections.'],
    ['tables outside Unity Catalog', 422, 'SOURCE_NOT_DISCOVERABLE', { connectionId: 'wh', reason: 'unity_catalog_required' }, 'Knecta reads Databricks tables only from Unity Catalog, and those chosen from Warehouse are not in it. Choose tables that are, or another connection.'],
    ['too many tables', 422, 'SELECTION_TOO_LARGE', { max: 2000, limit: 'tables' }, 'A model takes at most 2,000 tables. Remove some to go on.'],
    ['too many connections', 422, 'SELECTION_TOO_LARGE', { max: 20, limit: 'connections' }, 'A model takes at most 20 connections. Remove some to go on.'],
    ['a deleted connection', 404, undefined, undefined, 'A connection of the selection no longer exists. Remove its tables, then start again.'],
  ])('leads back to the tables for %s', async (_label, status, code, details, words) => {
    const { alert } = await failing(status, code, details);
    expect(alert).toHaveTextContent(words);
    expect(within(alert).queryByRole('button', { name: 'Test the connection' })).not.toBeInTheDocument();
    fireEvent.click(within(alert).getByRole('button', { name: 'Change tables' }));
    await waitFor(() => expect(bar()).toHaveTextContent('1 table from 1 source'));
  });

  it('says the user may not, without offering other tables', async () => {
    const { alert } = await failing(403);
    expect(alert).toHaveTextContent('You do not have permission to generate a model from these connections.');
    expect(within(alert).queryByRole('button')).not.toBeInTheDocument();
  });

  it('shows the message of any other failure and lets the run be started again', async () => {
    const { alert } = await failing(500, undefined, undefined, 'The server is busy');
    expect(alert).toHaveTextContent('The server is busy');
    expect(startButton()).toBeEnabled();
    fireEvent.click(startButton());
    expect(await screen.findByTestId('run-view')).toBeInTheDocument();
  });
});

describe('a generation context without a length limit (#642)', () => {
  const long = `${'Amounts are in cents.\n'.repeat(5000)}END OF CONTEXT`;

  it('sends a context of over 100,000 characters whole', async () => {
    const log = serveCatalog();
    renderWizard();
    await openWarehouse();
    fireEvent.click(tableBox('orders'));
    fireEvent.click(nextToName());
    type('Model name *', 'My Sales Model');
    expect(contextField()).not.toHaveAttribute('maxlength');
    fireEvent.change(contextField(), { target: { value: long } });
    await goToGenerate();
    fireEvent.click(startButton());
    await screen.findByTestId('run-view');
    expect(long.length).toBeGreaterThan(100_000);
    expect((log.runs[0] as { contextParts: unknown }).contextParts).toStrictEqual(oneText(long));
  });

  it.each([
    ['413', 413, undefined, undefined, /too large to send in one request \(the limit is 20 MB\)/],
    [
      'the window with its number',
      422,
      'CONTEXT_EXCEEDS_MODEL_WINDOW',
      { modelWindowTokens: 128000 },
      /does not fit the AI model, which reads at most 128,000 tokens in one call/,
    ],
    ['the window without a number', 422, 'CONTEXT_EXCEEDS_MODEL_WINDOW', undefined, /does not fit the AI model\. Knecta never cuts it/],
  ])('says in words why a run was refused for its size: %s', async (_label, status, code, details, words) => {
    await toGenerate();
    server.use(http.post('*/api/semantic-models/runs', () => fail(status, code, details)));
    fireEvent.click(startButton());
    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent(words);
    expect(within(alert).getByRole('button', { name: 'Change the context' })).toBeInTheDocument();
    expect(screen.queryByTestId('run-view')).not.toBeInTheDocument();
  });
});

describe('a retried run (SMQ.14)', () => {
  const old = (over: Record<string, unknown> = {}) => ({
    retryRun: {
      connectionId: 'wh',
      databaseName: 'sales',
      selectedSchemas: ['public'],
      selectedTables: ['public.orders', 'public.order.items'],
      name: 'Retail sales',
      instructions: 'Amounts are in cents.',
      ...over,
    },
  });

  it.each([
    ['a selection', retryOf([ref('orders'), ref('order.items')], { name: 'Retail sales', instructions: 'Amounts are in cents.' })],
    ['the older form of one connection (dots stay in the table name)', old()],
    ['an older run with a null selection', old({ selection: null })],
  ])('keeps the tables, name and context from %s', async (_label, state) => {
    const log = serveCatalog();
    renderWizard({ state });
    expect(await screen.findByRole('textbox', { name: /model name/i })).toHaveValue('Retail sales');
    expect(contextField()).toHaveValue('Amounts are in cents.');
    await waitFor(() => expect(nextToGenerate()).toBeEnabled());
    await goToGenerate();
    await waitFor(() => expect(screen.getByRole('list', { name: 'Selected tables by connection' })).toHaveTextContent('Warehouse2 tables'));
    fireEvent.click(startButton());
    await screen.findByTestId('run-view');
    expect(log.runs).toStrictEqual([
      { name: 'Retail sales', contextParts: oneText('Amounts are in cents.'), selection: [ref('orders'), ref('order.items')] },
    ]);
  });

  it('starts at the tables when it brings none', async () => {
    serveCatalog();
    renderWizard({ state: old({ selectedTables: [] }) });
    await findCard('Warehouse');
    expect(screen.queryByRole('textbox', { name: /model name/i })).not.toBeInTheDocument();
    expect(nextToName()).toBeDisabled();
  });

  const blocked: FakeConnection = { ...WAREHOUSE, discovery: false };
  it.each([
    ['cannot be listed', [blocked], 'Knecta cannot list the tables of this type of connection yet. Remove them to go on.'],
    ['no longer exists', [LAKE], 'This connection no longer exists. Remove its tables to go on.'],
  ])('goes back to the tables when its connection %s', async (_label, connections, words) => {
    const log = serveCatalog({ connections });
    renderWizard({ state: old() });
    expect(await screen.findByText('Some tables come from a connection Knecta cannot read. Remove them to go on.')).toBeInTheDocument();
    expect(screen.getByRole('heading', { name: 'Where are the tables?' })).toBeInTheDocument();
    expect(screen.queryByRole('textbox', { name: /model name/i })).not.toBeInTheDocument();
    expect(nextToName()).toBeDisabled();
    expect(log.tree).toEqual([]);
    await review();
    expect(screen.getByText(words)).toBeInTheDocument();
    click(/^Remove all tables of/);
    expect(screen.queryByText(words)).not.toBeInTheDocument();
    await closeReview();
    expect(screen.queryByText(/Remove them to go on/)).not.toBeInTheDocument();
  });
});
