/** From the wizard to the New connection page and back (#895): the card, the draft, and what the return shows. */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { act, fireEvent, screen, waitFor } from '@testing-library/react';
import { http } from 'msw';
import { readWizardDraft } from '../../../../components/semantic-models/wizard/wizardDraft';
import { liveRun } from '../../../../components/semantic-models/runs/__tests__/fixtures';
import { server } from '../../../mocks/server';
import {
  ALL_PERMISSIONS, LAKE, WAREHOUSE, card, click, fail, findCard, findDatabase, goToGenerate, ok, openWarehouse, ref, renderRoutes, retryOf, selectedCount,
  serveCatalog, tableBox, type, type FakeConnection, type RenderWizardOptions,
} from './fixtures';

const without = (permission: string) => ALL_PERMISSIONS.filter((p) => p !== permission);
const leave = () => fireEvent.click(screen.getByRole('link', { name: 'New connection' }));
const onPage = () => screen.findByRole('button', { name: 'Save and choose tables' });
const contextBox = () => screen.findByRole('textbox', { name: /context/i });
const FRESH: FakeConnection = { id: 'new', name: 'Fresh', databaseName: 'db', lastTestedAt: null, databases: { db: { public: ['t'] } } };

/** The API takes a new connection, which is `made`; a test of it answers `success`. */
function serve(made: FakeConnection = FRESH, success = true, others = [WAREHOUSE]) {
  const connections = [...others];
  const log = serveCatalog({ connections });
  server.use(
    http.post('*/api/connections', () => {
      connections.push(made);
      return ok({ id: made.id, name: made.name }, 201);
    }),
    http.post('*/api/connections/:id/test', ({ params }) => {
      log.tests.push(String(params.id));
      return ok({ success, message: success ? 'Connection successful' : 'password refused', latencyMs: 1 });
    }),
  );
  return log;
}
async function save() {
  leave();
  await onPage();
  type('Connection Name *', 'Fresh');
  type('Host *', 'db.example.test');
  click('Save and choose tables');
}
/** Chooses Warehouse's orders, then goes back to the sources. */
async function chooseOrders() {
  await openWarehouse();
  fireEvent.click(tableBox('orders'));
  click('All sources, from Warehouse');
}
async function start(options?: RenderWizardOptions) {
  const view = renderRoutes(options);
  await findCard('Warehouse');
  return view;
}

afterEach(() => vi.restoreAllMocks());

describe('the New connection card', () => {
  it('is the last card and leaves for the page, not a dialog', async () => {
    serve();
    const { router } = await start();
    const items = screen.getByRole('list', { name: 'Sources' }).querySelectorAll('li');
    expect(items[items.length - 1]).toHaveTextContent('New connection');
    leave();
    await onPage();
    expect(router.state.location).toMatchObject({ pathname: '/connections/new', state: { from: 'semantic-model-wizard' } });
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  });

  it('is not there without connections:write', async () => {
    serve();
    await start({ permissions: without('connections:write') });
    expect(screen.queryByText('New connection')).not.toBeInTheDocument();
  });

  it('leaves from the empty state too', async () => {
    serve(FRESH, true, []);
    renderRoutes();
    fireEvent.click(await screen.findByRole('button', { name: 'New connection' }));
    await onPage();
  });
});

describe('the draft', () => {
  it.each([
    ['Cancel', () => click('Cancel')],
    ['the back link', () => fireEvent.click(screen.getByRole('link', { name: /Back to New semantic model/ }))],
    ['the browser’s Back', 'back'],
  ] as const)('comes back whole after %s', async (_way, go) => {
    serve();
    const writes = [localStorage, sessionStorage].map((storage) => vi.spyOn(storage, 'setItem').mockClear());
    const { router } = await start();
    await chooseOrders();
    click('Next: name and context');
    fireEvent.change(await screen.findByLabelText(/^Model name/i), { target: { value: 'Ventas y clientes' } });
    type('Short description (optional)', 'Pedidos');
    fireEvent.change(await contextBox(), { target: { value: 'Un pedido es una venta.' } });
    click('Back to tables');
    leave();
    await onPage();
    expect(screen.getByText('Your selection is kept while you are here: 1 table from 1 source.')).toBeInTheDocument();
    if (go === 'back') await act(() => router.navigate(-1));
    else go();

    await findCard('Warehouse');
    expect(selectedCount()).toBe('1 table');
    click('Next: name and context');
    expect(await screen.findByLabelText(/^Model name/i)).toHaveValue('Ventas y clientes');
    expect(screen.getByLabelText('Short description (optional)')).toHaveValue('Pedidos');
    expect(await contextBox()).toHaveValue('Un pedido es una venta.');
    writes.forEach((write) => expect(write).not.toHaveBeenCalled());
  });

  it('keeps the step and the place when the person goes elsewhere in the app', async () => {
    serve();
    const { router } = await start();
    await openWarehouse();
    fireEvent.click(tableBox('orders'));
    await act(() => router.navigate('/elsewhere'));
    await act(() => router.navigate('/semantic-models/new'));
    expect(await screen.findByLabelText('Select orders, Warehouse, sales / public')).toBeChecked();
    click('Next: name and context');
    await act(() => router.navigate('/elsewhere'));
    await act(() => router.navigate('/semantic-models/new'));
    expect(await screen.findByRole('button', { name: 'Back to tables' })).toBeInTheDocument();
  });

  it('is forgotten on Cancel in the wizard', async () => {
    serve();
    const { router } = await start();
    await chooseOrders();
    expect(readWizardDraft()?.selection.size).toBe(1);
    click('Cancel');
    await screen.findByText('Elsewhere');
    expect(readWizardDraft()).toBeNull();
    await act(() => router.navigate('/semantic-models/new'));
    await findCard('Warehouse');
    expect(selectedCount()).toBe('0 tables');
  });

  it('is forgotten when a run starts, not when it is refused', async () => {
    serve();
    server.use(http.post('*/api/semantic-models/runs', () => fail(422, 'SOURCE_NOT_DISCOVERABLE'), { once: true }));
    renderRoutes({ state: retryOf([ref('orders')]) });
    await screen.findByRole('button', { name: 'Back to tables' });
    await goToGenerate();
    click('Start Agent');
    await screen.findByRole('alert');
    expect(readWizardDraft()?.name).toBe('Retried');
    click('Start Agent');
    await waitFor(() => expect(readWizardDraft()).toBeNull());
  });

  it('gives way to a retried run, and wins when the person comes back to that one', async () => {
    serve();
    const { router } = await start();
    await chooseOrders();
    await act(() => router.navigate('/elsewhere'));
    await act(() => router.navigate('/semantic-models/new', { state: retryOf([ref('customers'), ref('employees', { schema: 'hr' })]) }));
    fireEvent.click(await screen.findByRole('button', { name: 'Back to tables' }));
    expect(selectedCount()).toBe('2 tables');

    await openWarehouse();
    fireEvent.click(tableBox('orders'));
    click('All sources, from Warehouse');
    leave();
    await onPage();
    await act(() => router.navigate(-1));
    await findCard('Warehouse');
    expect(selectedCount()).toBe('3 tables');
  });

  it('goes on waiting while a run is opened by its address (#816)', async () => {
    serve();
    server.use(http.get('*/api/semantic-models/runs/run-9', () => ok(liveRun({ at: 'prove_relationships' }, { id: 'run-9', name: 'Another', selection: [ref('customers')] }))));
    const { router } = await start();
    await chooseOrders();
    await act(() => router.navigate('/elsewhere'));
    await act(() => router.navigate('/semantic-models/new?run=run-9'));
    await screen.findByRole('list', { name: 'Steps of the run' });
    expect([...(readWizardDraft()?.selection.values() ?? [])].map(({ table }) => table)).toEqual(['orders']);
    await act(() => router.navigate('/elsewhere'));
    await act(() => router.navigate('/semantic-models/new'));
    await findCard('Warehouse');
    expect(selectedCount()).toBe('1 table');
  });
});

describe('coming back with the connection', () => {
  const SAVED = 'Fresh was saved and tested. Your earlier selection is kept.';

  it('tests it and opens its tables when it has one database', async () => {
    const log = serve();
    const { router } = await start();
    await chooseOrders();
    await save();
    expect(await screen.findByText(SAVED)).toBeInTheDocument();
    expect(await screen.findByLabelText('Select t, Fresh, db / public')).toBeInTheDocument();
    expect(log.tests).toEqual(['new']);
    expect(selectedCount()).toBe('1 table');
    // Taken in: a reload of the address does not do it again
    expect(router.state.location.state).toBeNull();

    click('All sources, from Fresh');
    expect(screen.queryByText(SAVED)).not.toBeInTheDocument();
    expect(card('Warehouse')).toHaveAccessibleName(/1 selected/);
    expect(screen.queryByText(/Not tested|test failed/)).not.toBeInTheDocument();
    // Nor does coming back to the wizard
    await act(() => router.navigate('/elsewhere'));
    await act(() => router.navigate(-1));
    await findCard('Fresh');
    expect(screen.queryByText(SAVED)).not.toBeInTheDocument();
    expect(log.tests).toEqual(['new']);
  });

  it('opens its databases when it has several, and names no selection when there is none', async () => {
    serve({ ...FRESH, databases: { db: { public: ['t'] }, other: { public: ['u'] } } });
    await start();
    await save();
    await findDatabase('other');
    expect(screen.getByText('Fresh was saved and tested.')).toBeInTheDocument();
    click('Close');
    expect(screen.queryByText('Fresh was saved and tested.')).not.toBeInTheDocument();
  });

  it('opens it without "and tested" for a person who cannot test', async () => {
    const log = serve();
    await start({ permissions: without('connections:test') });
    await save();
    expect(await screen.findByText('Fresh was saved.')).toBeInTheDocument();
    expect(log.tests).toEqual([]);
    click('All sources, from Fresh');
    expect(screen.getByText('Not tested. A run needs a tested connection.')).toBeInTheDocument();
  });

  it('stays with the sources when the test failed, and offers another', async () => {
    const log = serve(FRESH, false);
    await start();
    await chooseOrders();
    await save();
    expect(await screen.findByText('The last test failed: password refused')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Test again: Fresh' })).toBeInTheDocument();
    expect(screen.queryByText(/was saved/)).not.toBeInTheDocument();
    expect(selectedCount()).toBe('1 table');
    expect(log.tree.filter((t) => t.id === 'new')).toEqual([]);
  });

  it('stays with the sources when Knecta cannot list its tables, and says so on its card', async () => {
    const log = serve({ ...FRESH, dbType: 'mysql', discovery: false });
    await start();
    await save();
    expect(await screen.findByRole('group', { name: 'Fresh' })).toHaveTextContent('Knecta cannot list its tables yet.');
    expect(log.tests).toEqual([]);
  });

  it.each([
    ['opens another source', () => openWarehouse(), 'Choose tables'],
    ['goes on and comes back', async () => {
      click('Next: name and context');
      fireEvent.click(await screen.findByRole('button', { name: 'Back to tables' }));
    }, 'Where are the tables?'],
  ])('does not move a person who meanwhile %s', async (_what, move, heading) => {
    serve({ ...FRESH }, true, [WAREHOUSE, LAKE]);
    let release!: () => void;
    const held = new Promise<void>((resolve) => (release = resolve));
    server.use(
      http.post('*/api/connections/:id/test', async () => {
        await held;
        return ok({ success: true, message: 'Connection successful', latencyMs: 1 });
      }),
    );
    await start();
    await chooseOrders();
    await save();
    await screen.findByText('Testing the connection...');
    await move();
    release();
    await act(() => new Promise<void>((resolve) => setTimeout(resolve, 100)));
    expect(screen.getByRole('heading', { name: heading })).toBeInTheDocument();
    expect(screen.queryByText(/was saved/)).not.toBeInTheDocument();
    expect(screen.queryByText('Testing the connection...')).not.toBeInTheDocument();
  });
});
