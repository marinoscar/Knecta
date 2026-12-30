/** From the step "Connections" to the New connection page and back (#895, #1340): the draft, and what the return shows. */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { act, fireEvent, screen, waitFor } from '@testing-library/react';
import { http } from 'msw';
import { openedDraft } from '../../../../components/semantic-models/wizard/draftSession';
import { server } from '../../../mocks/server';
import {
  ALL_PERMISSIONS, DRAFT_ID, WAREHOUSE, click, draftOf, fail, findStep, ok, ref, renderRoutes, serveCatalog, type, type FakeConnection,
  type RenderWizardOptions, type SeededDraft,
} from './fixtures';

const without = (permission: string) => ALL_PERMISSIONS.filter((p) => p !== permission);
const link = () => screen.findByRole('link', { name: 'New connection' });
const leave = async () => fireEvent.click(await link());
const onPage = () => screen.findByRole('button', { name: 'Save and go back' });
const box = (name: string) => screen.getByRole('checkbox', { name: new RegExp(`^${name}`) }) as HTMLInputElement;
const FRESH: FakeConnection = { id: 'new', name: 'Fresh', databaseName: 'db', lastTestedAt: null, databases: { db: { public: ['t'] } } };
const chosen = draftOf([ref('orders')], { step: 'connections', connectionIds: ['wh'], name: 'Ventas y clientes', description: 'Pedidos' });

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
async function start(draft: SeededDraft = chosen, options: Omit<RenderWizardOptions, 'draft'> = {}) {
  const view = renderRoutes({ ...options, draft });
  await findStep('Connections');
  return view;
}
async function save() {
  await leave();
  await onPage();
  type('Connection Name *', 'Fresh');
  type('Host *', 'db.example.test');
  click('Save and go back');
  await findStep('Connections');
}

afterEach(() => vi.restoreAllMocks());

describe('the way to a new connection', () => {
  it('leaves for the page, not a dialog, with the draft and counts only', async () => {
    serve();
    const { router } = await start();
    await leave();
    await onPage();
    expect(router.state.location).toMatchObject({ pathname: '/connections/new', state: { from: 'semantic-model-wizard', draftId: DRAFT_ID, tables: 1, sources: 1 } });
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(screen.getByText('Your selection is kept while you are here: 1 table from 1 source.')).toBeInTheDocument();
  });

  it('is not there without connections:write', async () => {
    serve();
    await start(chosen, { permissions: without('connections:write') });
    await screen.findByRole('list', { name: 'Connections' });
    expect(screen.queryByRole('link', { name: 'New connection' })).not.toBeInTheDocument();
  });

  it('leaves from the empty state too', async () => {
    serve(FRESH, true, []);
    await start({ step: 'connections' });
    await screen.findByText('There are no connections yet');
    await leave();
    await onPage();
  });
});

describe('the draft', () => {
  it.each([
    ['Cancel', () => click('Cancel')],
    ['the back link', () => fireEvent.click(screen.getByRole('link', { name: /Back to New semantic model/ }))],
    ['the browser’s Back', 'back'],
  ] as const)('comes back whole after %s', async (_way, go) => {
    const log = serve();
    const writes = [localStorage, sessionStorage].map((storage) => vi.spyOn(storage, 'setItem').mockClear());
    const { router } = await start();
    await leave();
    await onPage();
    if (go === 'back') await act(() => router.navigate(-1));
    else go();

    await findStep('Connections');
    expect(router.state.location.search).toBe(`?draft=${DRAFT_ID}`);
    await waitFor(() => expect(box('Warehouse')).toBeChecked());
    click('Back');
    click('Back');
    expect(await screen.findByLabelText(/^Model name/i)).toHaveValue('Ventas y clientes');
    expect(screen.getByLabelText('Short description (optional)')).toHaveValue('Pedidos');
    expect(log.drafts.get(DRAFT_ID)?.draft.selection).toEqual([ref('orders')]);
    writes.forEach((write) => expect(write).not.toHaveBeenCalled());
  });

  it('is kept on the server while the person is elsewhere in the app', async () => {
    serve();
    const { router } = await start();
    await act(() => router.navigate('/elsewhere'));
    // Nothing was under way: the browser forgets it, the server has it
    await waitFor(() => expect(openedDraft(DRAFT_ID)).toBeUndefined());
    await act(() => router.navigate(`/semantic-models/new?draft=${DRAFT_ID}`));
    await findStep('Connections');
    await waitFor(() => expect(box('Warehouse')).toBeChecked());
  });

  it('is forgotten when a run starts, not when it is refused', async () => {
    const log = serve();
    server.use(http.post('*/api/semantic-models/runs', () => fail(500), { once: true }));
    renderRoutes({ draft: { ...chosen, step: 'generate' } });
    await findStep('Generate');
    await waitFor(() => expect(screen.getByRole('button', { name: 'Generate' })).toBeEnabled());
    click('Generate');
    await screen.findByRole('alert');
    expect(openedDraft(DRAFT_ID)).toBeDefined();
    expect(log.drafts.has(DRAFT_ID)).toBe(true);
    click('Generate');
    await waitFor(() => expect(openedDraft(DRAFT_ID)).toBeUndefined());
  });
});

describe('coming back with the connection', () => {
  const SAVED = 'Fresh was saved and tested.';

  it('chooses it and tests it, once', async () => {
    const log = serve();
    const { router } = await start();
    await save();
    expect(await screen.findByText(SAVED)).toBeInTheDocument();
    await waitFor(() => expect(box('Fresh')).toBeChecked());
    expect(box('Warehouse')).toBeChecked();
    expect(log.tests).toEqual(['new']);
    await waitFor(() => expect(log.drafts.get(DRAFT_ID)?.draft.connectionIds).toEqual(['wh', 'new']), { timeout: 4000 });
    // Taken in: a reload of the address does not do it again
    expect(router.state.location.state).toBeNull();
    await act(() => router.navigate('/elsewhere'));
    await act(() => router.navigate(-1));
    await findStep('Connections');
    expect(screen.queryByText(SAVED)).not.toBeInTheDocument();
    expect(log.tests).toEqual(['new']);
  });

  it('comes to "Connections" also when the draft was left at another step', async () => {
    serve();
    const { router } = renderRoutes({ draft: { ...chosen, step: 'tables' } });
    await findStep('Tables');
    await act(() => router.navigate(`/semantic-models/new?draft=${DRAFT_ID}`, { state: { addedConnection: 'wh' } }));
    await act(() => router.navigate('/elsewhere'));
    await act(() => router.navigate(`/semantic-models/new?draft=${DRAFT_ID}`, { state: { addedConnection: 'wh' } }));
    await findStep('Connections');
  });

  it('chooses it without "and tested" for a person who cannot test', async () => {
    const log = serve();
    await start(chosen, { permissions: without('connections:test') });
    await save();
    expect(await screen.findByText('Fresh was saved.')).toBeInTheDocument();
    await waitFor(() => expect(box('Fresh')).toBeChecked());
    expect(screen.getByText('Not tested. A run needs a tested connection: ask its owner or an administrator to test it.')).toBeInTheDocument();
    expect(log.tests).toEqual([]);
  });

  it('says that the test failed, and offers another', async () => {
    const log = serve(FRESH, false);
    await start();
    await save();
    expect(await screen.findByText('The last test failed: password refused')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Test again: Fresh' })).toBeInTheDocument();
    expect(screen.queryByText(/was saved and tested/)).not.toBeInTheDocument();
    expect(log.drafts.get(DRAFT_ID)?.draft.selection).toEqual([ref('orders')]);
  });

  it('leaves one that Knecta cannot list unticked, and says so on its card', async () => {
    const log = serve({ ...FRESH, dbType: 'mysql', discovery: false });
    await start();
    await save();
    await screen.findByText('Knecta cannot list its tables yet.');
    expect(box('Fresh')).not.toBeChecked();
    expect(box('Fresh')).toBeDisabled();
    expect(log.tests).toEqual([]);
  });
});
